import { describe, expect, it } from 'vitest';
import { evaluateScene, projectDuration } from '../../src/core/evaluate';
import { ops } from '../../src/core/ops';
import type { SceneLayer, SceneNode } from '../../src/core/contracts';
import type { Project } from '../../src/core/types';
import { clipAt, newProject, put, track } from './helpers';

const nodes = (p: Project, frame: number): SceneNode[] => evaluateScene(p, frame).nodes;
const layer = (p: Project, frame: number, index = 0): SceneLayer => {
  const node = nodes(p, frame)[index];
  if (!node) throw new Error('nothing there');
  return node.kind === 'layer' ? node.layer : node.to;
};
const sourceTime = (l: SceneLayer | null) => (l?.content.kind === 'media' ? l.content.sourceTime : NaN);

describe('evaluateScene', () => {
  it('describes an empty frame', () => {
    expect(evaluateScene(ops.createProject(), 3)).toEqual({ frame: 3, width: 1920, height: 1080, background: '#000000', nodes: [] });
  });

  it('stacks tracks from bottom to top and skips hidden ones', () => {
    let p = put(put(newProject(), 'silent', 'V1', 0, 50), 'still', 'V2', 10, 50);
    expect(nodes(p, 5)).toHaveLength(1);
    expect([layer(p, 10, 0), layer(p, 10, 1)].map((l) => l.clipId)).toEqual([clipAt(p, 'V1').id, clipAt(p, 'V2').id]);
    expect(layer(p, 10, 1).content).toEqual({ kind: 'media', assetId: 'still', sourceTime: 0, still: true });
    p = ops.updateTrack(p, track(p, 'V1').id, { hidden: true });
    expect(nodes(p, 10)).toHaveLength(1);
    expect(nodes(p, 60)).toEqual([]);
  });

  it('samples the source a quarter of a frame in, at the speed of the clip', () => {
    let p = put(newProject(), 'silent', 'V1', 100, 50, 25);
    expect(sourceTime(layer(p, 100))).toBeCloseTo(1.01);
    expect(sourceTime(layer(p, 149))).toBeCloseTo(1 + 49.25 / 25);
    p = ops.setSpeed(p, { id: clipAt(p, 'V1').id, speed: 2 });
    expect(sourceTime(layer(p, 110))).toBeCloseTo(1 + (10.25 * 2) / 25);
  });

  it('applies fades and animation', () => {
    let p = put(newProject(), 'silent', 'V1', 100, 50);
    p = ops.updateClip(p, clipAt(p, 'V1').id, (c) => ({
      ...c, fadeIn: 10, fadeOut: 10,
      transform: { ...c.transform, x: { value: 0, keyframes: [{ frame: 0, value: 0, easing: 'linear' }, { frame: 10, value: 100, easing: 'linear' }] } },
    }));
    const opacities = [100, 109, 110, 139, 140, 149].map((f) => layer(p, f).opacity);
    [0.05, 0.95, 1, 1, 0.95, 0.05].forEach((value, i) => expect(opacities[i]).toBeCloseTo(value));
    expect(layer(p, 105).x).toBe(50);
  });

  it('gives enabled effects with resolved parameters', () => {
    let p = put(newProject(), 'silent', 'V1', 0, 50);
    const { id } = clipAt(p, 'V1');
    p = ops.addEffect(ops.addEffect(p, id, 'chroma-key'), id, 'blur');
    const [key, blur] = clipAt(p, 'V1').effects;
    p = ops.updateEffect(p, id, blur!.id, (e) => ({ ...e, params: { radius: { value: 0, keyframes: [{ frame: 0, value: 0, easing: 'linear' }, { frame: 20, value: 20, easing: 'linear' }] } } }));
    expect(layer(p, 5).effects).toEqual([
      { type: 'chroma-key', params: { similarity: 0.25, smoothness: 0.08, spill: 0.5 }, colors: { key: '#00ff00' } },
      { type: 'blur', params: { radius: 5 }, colors: {} },
    ]);
    p = ops.updateEffect(p, id, key!.id, (e) => ({ ...e, enabled: false }));
    expect(layer(p, 5).effects.map((e) => e.type)).toEqual(['blur']);
  });

  it('runs the previous clip on during a transition', () => {
    let p = put(put(newProject(), 'silent', 'V1', 0, 50), 'silent', 'V1', 50, 50, 100);
    p = ops.setTransition(p, clipAt(p, 'V1', 1).id, { type: 'wipe-left', duration: 10 });
    const node = nodes(p, 54)[0]!;
    if (node.kind !== 'transition') throw new Error('no transition');
    expect(node).toMatchObject({ type: 'wipe-left', progress: 0.45 });
    expect(node.from!.clipId).toBe(clipAt(p, 'V1').id);
    expect(node.from!.key).not.toBe(node.to.key);
    expect(sourceTime(node.from)).toBeCloseTo(54.25 / 25);
    expect(sourceTime(node.to)).toBeCloseTo(104.25 / 25);
    expect([49, 50, 59, 60].map((f) => nodes(p, f)[0]!.kind)).toEqual(['layer', 'transition', 'transition', 'layer']);
  });

  it('holds the last picture when the source runs out', () => {
    let p = put(put(newProject(), 'silent', 'V1', 0, 50, 200), 'silent', 'V1', 50, 50);
    p = ops.setTransition(p, clipAt(p, 'V1', 1).id, { type: 'crossfade', duration: 10 });
    const node = nodes(p, 58)[0]!;
    expect(node.kind === 'transition' && sourceTime(node.from)).toBe(10);
  });

  it('starts from nothing without a clip before it', () => {
    let p = put(newProject(), 'silent', 'V1', 50, 50);
    p = ops.setTransition(p, clipAt(p, 'V1').id, { type: 'crossfade', duration: 10 });
    expect(nodes(p, 50)[0]).toMatchObject({ kind: 'transition', from: null });
  });
});

it('measures the project to the end of the last clip', () => {
  expect(projectDuration(ops.createProject())).toBe(0);
  expect(projectDuration(put(put(newProject(), 'silent', 'V1', 0, 50), 'music', 'A2', 60, 500))).toBe(560);
});
