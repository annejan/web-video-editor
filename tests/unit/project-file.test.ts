import { describe, expect, it } from 'vitest';
import { ops } from '../../src/core/ops';
import type { Project } from '../../src/core/types';
import { fromFile, toFile } from '../../src/persist/files';
import { clipAt, newProject, put } from './helpers';

function full(): Project {
  let p = put(put(newProject(), 'film', 'V1', 0, 50), 'film', 'V1', 50, 50);
  p = ops.setTransition(p, clipAt(p, 'V1', 1).id, { type: 'circle', duration: 10 });
  p = ops.addEffect(ops.addEffect(p, clipAt(p, 'V1').id, 'chroma-key'), clipAt(p, 'A1').id, 'compressor');
  p = ops.placeTitle(p, { trackId: null, start: 0 }).project;
  p = ops.placeColor(p, { trackId: null, start: 200 }).project;
  return ops.addMarker(p, 12, 'Here');
}

const read = (text: string) => fromFile(new File([text], 'x.vidr.json'));

/** Reads the project after one change somewhere in it. */
function broken(path: string, value: unknown): Promise<Project> {
  const p = JSON.parse(JSON.stringify(full())) as Project;
  const keys = path.split('.');
  const last = keys.pop()!;
  let target = p as unknown as Record<string, never>;
  for (const key of keys) target = target[key]!;
  if (value === undefined) delete target[last];
  else target[last] = value as never;
  return read(JSON.stringify(p));
}

describe('project files', () => {
  it('reads back what it writes', async () => {
    const p = full();
    expect(await fromFile(toFile(p))).toEqual(p);
  });

  it('makes a safe file name', () => {
    const file = (name: string) => toFile(ops.createProject({}, name)).name;
    expect(file('Holiday 2026')).toBe('Holiday 2026.vidr.json');
    expect(file('a/b\\c:d*?"<>|e')).toBe('a_b_c_d_e.vidr.json');
    expect(file(' ../.. ')).toBe('_.vidr.json');
    expect(file('...')).toBe('project.vidr.json');
    expect(file('')).toBe('project.vidr.json');
  });

  it('drops what it does not know', async () => {
    const p = { ...full(), extra: 1 };
    expect(await read(JSON.stringify(p))).not.toHaveProperty('extra');
  });

  it('knows recordings from other files, and refuses nonsense there', async () => {
    const id = Object.keys(full().assets)[0]!;
    const recorded = async (value: unknown) => Object.values((await broken(`assets.${id}.recorded`, value)).assets)[0];
    expect(await recorded(true)).toHaveProperty('recorded', true);
    expect(await recorded(undefined)).not.toHaveProperty('recorded');
    await expect(recorded('yes')).rejects.toThrow('recorded');
  });

  it('fills in parameters that an effect got later', async () => {
    const p = await broken('tracks.1.clips.0.effects.0.params.spill', undefined);
    expect(clipAt(p, 'V1').effects[0]!.params.spill).toEqual({ value: 0.5, keyframes: [] });
  });

  it.each([
    ['version', 2, 'newer version'],
    ['version', 'x', 'version must be 1'],
    ['tracks', {}, 'tracks must be a list, not an object'],
    ['tracks', undefined, 'tracks must be a list, not nothing'],
    ['settings.fps.den', 0, 'settings.fps.den must be between 1'],
    ['settings.width', 1.5, 'settings.width must be a whole number, not 1.5'],
    ['settings.background', 'url(x)', 'settings.background must be a colour'],
    ['assets.film.id', 'other', 'does not match'],
    ['assets.film.duration', '10', 'duration must be a number, not "10"'],
    ['tracks.1.kind', 'subtitle', 'tracks[1].kind has an unknown value, "subtitle"'],
    ['tracks.0.kind', 'audio', 'picture on an audio track'],
    ['tracks.1.clips.0.start', -1, 'tracks[1].clips[0].start must be between 0'],
    ['tracks.1.clips.0.duration', 51, 'tracks[1].clips[1] overlaps'],
    ['tracks.1.clips.0.duration', 0, 'duration must be between 1'],
    ['tracks.1.clips.0.start', 60, 'tracks[1].clips[1] is out of order'],
    ['tracks.1.clips.0.fadeIn', 51, 'fadeIn must be between 0 and 50'],
    ['tracks.1.clips.0.speed', 0, 'speed must be more than 0'],
    ['tracks.1.clips.0.speed', null, 'speed must be a number, not null'],
    ['tracks.1.clips.0.assetId', 'nope', 'refers to media that is not in the project'],
    ['tracks.1.clips.0.assetId', 'toString', 'refers to media that is not in the project'],
    ['tracks.1.clips.0.assetId', 'music', 'has no picture'],
    ['tracks.2.clips.0.assetId', 'silent', 'has no sound'],
    ['tracks.1.clips.0.effects.0.type', 'explode', 'unknown value, "explode"'],
    ['tracks.1.clips.0.effects.0.type', 'eq', 'effect for audio, but the track is video'],
    ['tracks.1.clips.0.transform.x.keyframes', [{ frame: 5, value: 0, easing: 'linear' }, { frame: 5, value: 1, easing: 'linear' }], 'keyframes[1] is out of order'],
    ['tracks.1.clips.0.transform.x.value', 'NaN', 'transform.x.value must be a number'],
    ['tracks.1.clips.1.transitionIn.type', 'explode', 'transitionIn.type has an unknown value'],
    ['tracks.1.clips.1.transitionIn.duration', 51, 'must be between 1 and 50'],
    ['tracks.0.clips.0.title.align', 'top', 'title.align'],
    ['markers.0.frame', 0.5, 'markers[0].frame must be a whole number'],
    ['id', '__proto__', 'id is not a usable id'],
  ])('rejects %s = %j', async (path, value, message) => {
    await expect(broken(path, value)).rejects.toThrow(message);
  });

  it('rejects double ids', async () => {
    const p = full();
    const q = JSON.parse(JSON.stringify(p));
    q.tracks[1].clips[1].id = q.tracks[1].clips[0].id;
    await expect(read(JSON.stringify(q))).rejects.toThrow('twice');
  });

  it('rejects names that reach into the prototype, and does not touch it', async () => {
    const text = JSON.stringify(full()).replace('"assets":{', '"assets":{"__proto__":{"polluted":1},');
    await expect(read(text)).rejects.toThrow('forbidden name, "__proto__"');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it.each(['', '{', 'hello', '[]', 'null', '3', '{}'])('rejects %j with a readable message', async (text) => {
    await expect(read(text)).rejects.toThrow(/^This is not a valid project file: /);
  });
});
