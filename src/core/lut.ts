/** Colour look-up tables: how they are stored, and keeping just those in the project that clips use. */
import { newId } from './factory';
import type { Clip, Id, Lut, Project } from './types';

export const MAX_LUT_SIZE = { 1: 65536, 3: 65 } as const;
/** Points of all tables of a project together: ten of the largest cubes or eighty of the usual ones, 24 MB of text. */
export const MAX_LUT_POINTS = 3_000_000;
/** Values further from 0 have no meaning in a picture, and would leave too few steps for those that have. */
export const MAX_LUT_VALUE = 100;

const LEVELS = 65535;

export const lutPoints = ({ dimensions, size }: Pick<Lut, 'dimensions' | 'size'>): number => size ** dimensions;

/** Length of the text for a table: six bytes for a point, four characters for three bytes. */
export const lutTextLength = (lut: Pick<Lut, 'dimensions' | 'size'>): number => lutPoints(lut) * 8;

/** 16-bit steps between the lowest and the highest value, and at least between 0 and 1: those two are then exact. */
export function packLut(table: Omit<Lut, 'id' | 'low' | 'high' | 'data'>, values: Float64Array): Lut {
  let [low, high] = [0, 1];
  for (const v of values) {
    if (v < low) low = v;
    else if (v > high) high = v;
  }
  const bytes = new Uint8Array(values.length * 2);
  values.forEach((v, i) => {
    const level = Math.round(((v - low) / (high - low)) * LEVELS);
    bytes[i * 2] = level & 255;
    bytes[i * 2 + 1] = level >> 8;
  });
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x6000) text += btoa(String.fromCharCode(...bytes.subarray(i, i + 0x6000)));
  return { id: newId(), ...table, low, high, data: text };
}

/** Red, green and blue for every point, red changing fastest. */
export function lutValues({ low, high, data }: Lut): Float32Array<ArrayBuffer> {
  const bytes = atob(data);
  const values = new Float32Array(bytes.length / 2);
  const step = (high - low) / LEVELS;
  for (let i = 0; i < values.length; i++) {
    values[i] = low + (bytes.charCodeAt(i * 2) | (bytes.charCodeAt(i * 2 + 1) << 8)) * step;
  }
  return values;
}

/** Whether two tables change every colour in the same way. */
export function sameLut(a: Lut, b: Lut): boolean {
  return a === b || (a.dimensions === b.dimensions && a.size === b.size && a.low === b.low && a.high === b.high
    && a.domainMin.every((v, i) => v === b.domainMin[i]) && a.domainMax.every((v, i) => v === b.domainMax[i])
    && a.data === b.data);
}

const totalPoints = (luts: Project['luts'] = {}, without?: Id): number =>
  Object.values(luts).reduce((sum, lut) => sum + (lut.id === without ? 0 : lutPoints(lut)), 0);

/** How often the clips use each table. */
function countUses(clips: Iterable<Clip>): Map<Id, number> {
  const uses = new Map<Id, number>();
  for (const { effects } of clips) {
    for (const { lut } of effects) if (lut !== undefined) uses.set(lut, (uses.get(lut) ?? 0) + 1);
  }
  return uses;
}

const allClips = (p: Project): Clip[] => p.tracks.flatMap((t) => t.clips);

/**
 * Leaves out the tables that no clip uses. Undo is not affected: its versions of the project hold on to theirs, and
 * the memory is free once the last of those is gone.
 */
export function pruneLuts(p: Project): Project {
  if (!p.luts) return p;
  const uses = countUses(allClips(p));
  const all = Object.entries(p.luts);
  const used = all.filter(([id]) => uses.has(id));
  if (used.length === all.length && all.length > 0) return p;
  const { luts: _, ...rest } = p;
  return used.length ? { ...rest, luts: Object.fromEntries(used) } : rest;
}

/** `replaced` is the table that makes way for it, if nothing else uses that one. */
export function hasRoomForLut(p: Project, lut: Lut, replaced?: Id): boolean {
  if (Object.values(p.luts ?? {}).some((known) => sameLut(known, lut))) return true;
  const leaves = replaced !== undefined && countUses(allClips(p)).get(replaced) === 1 ? replaced : undefined;
  return totalPoints(p.luts, leaves) + lutPoints(lut) <= MAX_LUT_POINTS;
}

/** The project with the table in it, and the id it has there. An equal table is used again. Null when there is no room. */
export function adoptLut(p: Project, lut: Lut, replaced?: Id): { project: Project; id: Id } | null {
  const known = Object.values(p.luts ?? {}).find((other) => sameLut(other, lut));
  if (known) return { project: p, id: known.id };
  if (!hasRoomForLut(p, lut, replaced)) return null;
  // Another table may have the id when it comes from a copy of this project.
  const own = p.luts && Object.hasOwn(p.luts, lut.id) ? { ...lut, id: newId() } : lut;
  return { project: { ...p, luts: { ...p.luts, [own.id]: own } }, id: own.id };
}

/** The tables that these clips use; undefined if there are none. */
export function lutsOf(p: Project, clips: readonly Clip[]): Project['luts'] {
  const uses = countUses(clips);
  const found = Object.entries(p.luts ?? {}).filter(([id]) => uses.has(id));
  return found.length ? Object.fromEntries(found) : undefined;
}

/** Brings clips from elsewhere in with their tables. Null when there is no room for those. */
export function adoptClipLuts(p: Project, clips: Clip[], luts: Project['luts']): { project: Project; clips: Clip[] } | null {
  let project = p;
  const ids = new Map<Id, Id>();
  for (const lut of Object.values(luts ?? {})) {
    const adopted = adoptLut(project, lut);
    if (!adopted) return null;
    ({ project } = adopted);
    ids.set(lut.id, adopted.id);
  }
  if (ids.size === 0) return { project, clips };
  return {
    project,
    clips: clips.map((clip) => ({
      ...clip, effects: clip.effects.map((e) => (e.lut === undefined ? e : { ...e, lut: ids.get(e.lut) ?? e.lut })),
    })),
  };
}
