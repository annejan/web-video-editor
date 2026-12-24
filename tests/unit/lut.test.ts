import { describe, expect, it } from 'vitest';
import { parseCube } from '../../src/core/cube';
import { evaluateScene } from '../../src/core/evaluate';
import { MAX_LUT_POINTS, sameLut } from '../../src/core/lut';
import { ops } from '../../src/core/ops';
import { createStore } from '../../src/core/store';
import type { Lut, Project } from '../../src/core/types';
import { fromFile, toFile } from '../../src/persist/files';
import { clipAt, deepFreeze, lock, newProject, put, track } from './helpers';

/** A table that gives one level for every colour. */
const flat = (level: number, name = `flat ${level}`): Lut =>
  deepFreeze(parseCube(`LUT_3D_SIZE 2\n${`${level} ${level} ${level}\n`.repeat(8)}`, `${name}.cube`));

/** Two clips on V1, both with a LUT effect that has no table yet. */
function project(): Project {
  const p = put(put(newProject(), 'silent', 'V1', 0, 50), 'silent', 'V1', 100, 50);
  return deepFreeze(ops.addEffect(ops.addEffect(p, clipAt(p, 'V1', 0).id, 'lut'), clipAt(p, 'V1', 1).id, 'lut'));
}
const effect = (p: Project, index = 0) => clipAt(p, 'V1', index).effects[0]!;
const give = (p: Project, index: number, lut: Lut | null): Project => deepFreeze(ops.setLut(p, clipAt(p, 'V1', index).id, effect(p, index).id, lut));
const tables = (p: Project): string[] => Object.values(p.luts ?? {}).map((l) => l.name);

describe('look-up tables in a project', () => {
  it('stores a table once, however often it is loaded', () => {
    const p = give(give(project(), 0, flat(0.5)), 1, flat(0.5, 'the same'));
    expect(tables(p)).toEqual(['flat 0.5']);
    expect(effect(p, 0).lut).toBe(effect(p, 1).lut);
    expect(sameLut(flat(0.5), flat(0.25))).toBe(false);
  });

  it('gives the table to the scene, but not when the effect is off', () => {
    const p = give(project(), 0, flat(0.5));
    const layer = (q: Project) => { const node = evaluateScene(q, 10).nodes[0]!; return node.kind === 'layer' ? node.layer : null; };
    expect(layer(p)!.effects[0]).toMatchObject({ type: 'lut', params: { strength: 1 } });
    expect(layer(p)!.effects[0]!.lut).toBe(Object.values(p.luts!)[0]);
    expect(layer(project())!.effects[0]).not.toHaveProperty('lut');
    expect(layer(ops.updateEffect(p, clipAt(p, 'V1').id, effect(p).id, (e) => ({ ...e, enabled: false })))!.effects).toEqual([]);
  });

  it('drops a table with the last clip, effect or choice that used it', () => {
    const p = give(give(project(), 0, flat(0.5)), 1, flat(0.25));
    const [first, second] = [clipAt(p, 'V1', 0).id, clipAt(p, 'V1', 1).id];
    expect(tables(p)).toHaveLength(2);
    expect(tables(ops.deleteClips(p, { ids: [first] }))).toEqual(['flat 0.25']);
    expect(tables(ops.removeEffect(p, second, effect(p, 1).id))).toEqual(['flat 0.5']);
    expect(tables(give(p, 0, null))).toEqual(['flat 0.25']);
    expect(effect(give(p, 0, null))).not.toHaveProperty('lut');
    expect(tables(give(p, 0, flat(0.125)))).toEqual(['flat 0.25', 'flat 0.125']);
    expect(tables(ops.removeAsset(p, 'silent'))).toEqual([]);
    expect(ops.removeAsset(p, 'silent')).not.toHaveProperty('luts');
    expect(tables(ops.removeTrack(p, track(p, 'V1').id))).toEqual([]);
    // Both halves of a cut clip go on using it.
    const cut = ops.splitAt(p, { frame: 20 });
    expect(tables(ops.deleteClips(cut, { ids: [first] }))).toHaveLength(2);
  });

  it('keeps the table for undo', () => {
    const store = createStore(project());
    store.edit('load', (p) => give(p, 0, flat(0.5)));
    store.edit('delete', (p) => ops.deleteClips(p, { ids: [clipAt(p, 'V1').id] }));
    expect(tables(store.getState().project)).toEqual([]);
    store.undo();
    expect(tables(store.getState().project)).toEqual(['flat 0.5']);
    store.undo();
    expect(tables(store.getState().project)).toEqual([]);
    store.redo();
    expect(tables(store.getState().project)).toEqual(['flat 0.5']);
  });

  it('comes along on the clipboard, also when the project has lost it or is another one', () => {
    const p = give(project(), 0, flat(0.5));
    const id = clipAt(p, 'V1').id;
    const data = deepFreeze(ops.copyClips(p, [id]));
    for (const target of [ops.deleteClips(p, { ids: [id] }), newProject(), p]) {
      const { project: pasted, clipIds } = ops.pasteClips(deepFreeze(target), { data, frame: 200 });
      const clip = pasted.tracks.flatMap((t) => t.clips).find((c) => c.id === clipIds[0])!;
      expect(tables(pasted)).toEqual(['flat 0.5']);
      expect(pasted.luts![clip.effects[0]!.lut!]!.data).toBe(flat(0.5).data);
    }
    expect(ops.copyClips(project(), [clipAt(project(), 'V1').id])).not.toHaveProperty('luts');
  });

  it('does nothing without room, on a locked track or for another effect', () => {
    const p = project();
    // Only the size is looked at here.
    const large = (name: string): Lut => ({ ...flat(0.5), id: name, name, size: Math.floor(Math.cbrt(MAX_LUT_POINTS * 0.6)), data: name });
    const one = give(p, 0, large('one'));
    expect(tables(one)).toEqual(['one']);
    expect(give(one, 1, large('two'))).toBe(one);
    // It may take the place of the one that leaves.
    expect(tables(give(one, 0, large('two')))).toEqual(['two']);
    const data = ops.copyClips(give(p, 0, large('three')), [clipAt(p, 'V1').id]);
    expect(ops.pasteClips(one, { data, frame: 300 })).toEqual({ project: one, clipIds: [] });
    const locked = lock(p, 'V1');
    expect(give(locked, 0, flat(1))).toBe(locked);
    const other = ops.addEffect(p, clipAt(p, 'V1').id, 'blur');
    expect(ops.setLut(other, clipAt(p, 'V1').id, clipAt(other, 'V1').effects[1]!.id, flat(1))).toBe(other);
  });
});

describe('look-up tables and curves in project files', () => {
  const loaded = give(project(), 0, flat(0.5));
  const full = ops.addEffect(loaded, clipAt(loaded, 'V1').id, 'curves');
  type Loose = Record<string, any>;
  const read = async (change: (p: Loose, lut: Loose, effects: Loose[]) => void): Promise<Project> => {
    const p = JSON.parse(await toFile(full).text()) as Loose;
    change(p, Object.values(p['luts'] as Loose)[0] as Loose, p['tracks'][1].clips[0].effects as Loose[]);
    return fromFile(new File([JSON.stringify(p)], 'x.vidr.json'));
  };

  it('reads back what it writes', async () => {
    expect(await fromFile(toFile(full))).toEqual(full);
    expect(await read(() => {})).toStrictEqual(JSON.parse(JSON.stringify(full)));
  });

  it('leaves out what no clip uses', async () => {
    const p = await read((_, __, effects) => { delete effects[0]!['lut']; });
    expect(p).not.toHaveProperty('luts');
  });

  it('gives a project from before the new effects nothing new', async () => {
    const old = put(newProject(), 'silent', 'V1', 0, 50);
    expect(await fromFile(toFile(old))).not.toHaveProperty('luts');
  });

  it('gives lift, gamma and gain from before they had colours neutral ones', async () => {
    const p = put(newProject(), 'silent', 'V1', 0, 50);
    const now = ops.addEffect(p, clipAt(p, 'V1').id, 'lift-gamma-gain');
    const old = JSON.parse(await toFile(now).text()) as Loose;
    const { params } = old['tracks'][1].clips[0].effects[0];
    params.gain.value = 1.5;
    for (const key of Object.keys(params)) if (/(Red|Green|Blue)$/.test(key)) delete params[key];
    expect(Object.keys(params)).toEqual(['lift', 'gamma', 'gain']);
    const opened = await fromFile(new File([JSON.stringify(old)], 'old.vidr.json'));
    const values = Object.entries(effect(opened).params).map(([key, v]) => [key, v.value]);
    expect(values).toEqual([['lift', 0], ['gamma', 1], ['gain', 1.5],
      ...['lift', 'gamma', 'gain'].flatMap((k) => ['Red', 'Green', 'Blue'].map((c) => [k + c, k === 'lift' ? 0 : 1]))]);
  });

  it('puts straight curves where there are none', async () => {
    const p = await read((_, __, effects) => { delete effects[1]!['curves'].red; });
    expect(clipAt(p, 'V1').effects[1]!.curves!['red']).toEqual([{ x: 0, y: 0 }, { x: 1, y: 1 }]);
    const without = await read((_, __, effects) => { delete effects[1]!['curves']; });
    expect(Object.keys(clipAt(without, 'V1').effects[1]!.curves!)).toEqual(['master', 'red', 'green', 'blue']);
  });

  const bad: [string, (p: Loose, lut: Loose, effects: Loose[]) => void, string][] = [
    ['an unknown table', (_, __, e) => { e[0]!['lut'] = 'nope'; }, 'refers to a look-up table that is not in the project'],
    ['a name from the prototype', (_, __, e) => { e[0]!['lut'] = 'toString'; }, 'refers to a look-up table that is not in the project'],
    ['a table under another name', (p, lut) => { p['luts'] = { other: lut }; }, 'does not match its name in the list'],
    ['four dimensions', (_, lut) => { lut['dimensions'] = 4; }, 'dimensions must be 1 or 3, not 4'],
    ['a cube that is too large', (_, lut) => { lut['size'] = 66; }, 'size must be between 2 and 65'],
    ['too little data', (_, lut) => { lut['data'] = 'AAAA'; }, 'data must be 64 characters of base64'],
    ['other characters', (_, lut) => { lut['data'] = `${'A'.repeat(63)}*`; }, 'data must be 64 characters of base64'],
    ['a list for data', (_, lut) => { lut['data'] = []; }, 'data must be text, not a list'],
    ['an impossible range', (_, lut) => { lut['high'] = -1; }, 'high must be between 1 and 100'],
    ['an empty domain', (_, lut) => { lut['domainMax'] = [1, 0, 1]; }, 'must be lower than domainMax'],
    ['a short domain', (_, lut) => { lut['domainMax'] = [1, 1]; }, 'must have 3 numbers, not 2'],
    ['too many tables', (p, lut) => {
      const data = 'A'.repeat(65 ** 3 * 8);
      p['luts'] = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`t${i}`, { ...lut, id: `t${i}`, size: 65, data }]));
    }, 'luts hold more data than a project can have'],
    ['one point in a curve', (_, __, e) => { e[1]!['curves'].red = [{ x: 0, y: 0 }]; }, 'curves.red must have 2 to 32 points, not 1'],
    ['two points in one place', (_, __, e) => { e[1]!['curves'].red = [{ x: 0, y: 0 }, { x: 1e-300, y: 1 }]; }, 'too close to the point before'],
    ['a point outside', (_, __, e) => { e[1]!['curves'].red[1].y = 1.5; }, 'y must be between 0 and 1'],
    ['no numbers', (_, __, e) => { e[1]!['curves'].red[1] = { x: '1', y: 1 }; }, 'x must be a number, not "1"'],
  ];
  it.each(bad)('refuses %s', async (_, change, message) => {
    await expect(read(change)).rejects.toThrow(message);
  });
});
