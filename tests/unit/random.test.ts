import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import type { ClipboardData } from '../../src/core/contracts';
import { parseCube } from '../../src/core/cube';
import { EFFECT_DEFS } from '../../src/core/effect-defs';
import { evaluateAudio, evaluateScene, projectDuration, setAnimated } from '../../src/core/evaluate';
import { ops } from '../../src/core/ops';
import { SUBTITLES } from '../../src/core/subtitles';
import { framesToSeconds } from '../../src/core/time';
import type { Clip, Id, Project } from '../../src/core/types';
import { validateProject } from '../../src/persist/validate';
import { ASSETS, checkInvariants, deepFreeze, newProject, overshoot } from './helpers';

/** mulberry32: small, and the same sequence for the same seed. */
function generator(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Where the source's zero lies on the timeline; equal for clips that are in sync. */
const origin = (p: Project, c: Clip): number | null =>
  (c.kind === 'media' && p.assets[c.assetId]!.kind !== 'image'
    ? c.start - c.sourceIn / (framesToSeconds(1, p.settings.fps) * c.speed * (c.reversed ? -1 : 1)) : null);

/** Links whose clips all show the same source at the same time, and touch no locked track. */
function syncedLinks(p: Project): Map<Id, Id[]> {
  const groups = new Map<Id, { ids: Id[]; keys: Set<string>; origins: number[] }>();
  for (const t of p.tracks) {
    for (const c of t.clips) {
      if (c.linkId === null) continue;
      const group = groups.get(c.linkId) ?? { ids: [], keys: new Set(), origins: [] };
      group.ids.push(c.id);
      group.keys.add(t.locked || c.kind !== 'media' ? 'never' : `${c.assetId}@${c.speed}${c.reversed ? ' reversed' : ''}${c.frozen ? ' frozen' : ''}`);
      group.origins.push(origin(p, c) ?? NaN);
      groups.set(c.linkId, group);
    }
  }
  return new Map([...groups].flatMap(([link, g]) => {
    const spread = Math.max(...g.origins) - Math.min(...g.origins);
    return g.keys.size === 1 && !g.keys.has('never') && spread < 0.01 ? [[link, g.ids] as const] : [];
  }));
}

/**
 * Whether a ripple may pull linked clips apart: when somewhere in the project a group has several clips on one track,
 * or clips that are not on screen together, one can lie before the ripple and the other after it.
 */
function mayTear(p: Project, name: string): boolean {
  if (!['place', 'freeze', 'ripple trim', 'ripple delete', 'close gap'].includes(name)) return false;
  const groups = new Map<Id, { tracks: Set<Id>; clips: Clip[] }>();
  for (const t of p.tracks) {
    for (const c of t.clips) {
      if (c.linkId === null) continue;
      const group = groups.get(c.linkId) ?? { tracks: new Set(), clips: [] };
      groups.set(c.linkId, group);
      group.tracks.add(t.id);
      group.clips.push(c);
    }
  }
  return [...groups.values()].some(({ tracks, clips }) => tracks.size < clips.length
    || Math.max(...clips.map((c) => c.start)) >= Math.min(...clips.map((c) => c.start + c.duration)));
}

const LUTS = [0, 0.5, 1].map((v) => deepFreeze(parseCube(`LUT_1D_SIZE 2\n0 0 0\n${v} 1 1`, `${v}.cube`)));

interface Step {
  name: string;
  project: Project;
}

function randomStep(p: Project, random: () => number, clipboard: { data: ClipboardData | null }): Step {
  const int = (low: number, high: number) => low + Math.floor(random() * (high - low + 1));
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const clips = p.tracks.flatMap((t) => t.clips);
  const trackId = () => (random() < 0.15 || !p.tracks.length ? null : pick(p.tracks).id);
  const id = () => (clips.length ? pick(clips).id : 'none');
  const subtitles = p.subtitles?.items ?? [];
  const subtitle = () => (subtitles.length ? pick(subtitles).id : 'none');
  const some = () => Array.from({ length: int(1, 4) }, () => (random() < 0.2 ? subtitle() : id()));
  const step = (name: string, project: Project): Step => ({ name, project });
  const near = () => (clips.length && random() < 0.4 ? (random() < 0.5 ? pick(clips).start : pick(clips).start + pick(clips).duration) : int(0, 500));

  // Placing is given more weight while there is little on the timeline.
  switch (clips.length < 6 ? int(0, 5) : int(0, 41)) {
    case 0: case 1: case 2: case 3: {
      const sourceIn = random() < 0.5 ? undefined : random() * 9;
      return step('place', ops.placeAsset(p, {
        assetId: pick(Object.keys(ASSETS)), trackId: trackId(), start: near(), mode: random() < 0.6 ? 'overwrite' : 'insert',
        sourceIn, sourceOut: random() < 0.5 ? undefined : (sourceIn ?? 0) + random() * 5, streams: pick(['both', 'both', 'both', 'video', 'audio']),
      }).project);
    }
    case 4: return step('title', ops.placeTitle(p, { trackId: trackId(), start: near(), duration: random() < 0.5 ? undefined : int(-3, 60) }).project);
    case 5: return step('colour', ops.placeColor(p, { trackId: trackId(), start: int(-5, 400) + random() }).project);
    case 6: case 7: case 8: case 9: {
      const ids = some();
      return step('move', ops.moveClips(p, { ids, anchorId: pick(ids), deltaFrames: int(-120, 120), trackDelta: int(-3, 3) }));
    }
    case 10: case 11: case 12: return step('trim', ops.trimClip(p, { id: id(), edge: pick(['start', 'end']), delta: int(-150, 150) }));
    case 13: case 14: case 15:
      return step('ripple trim', ops.trimClip(p, { id: id(), edge: pick(['start', 'end']), delta: int(-150, 150), ripple: true }));
    case 16: return step('slip', ops.slipClip(p, { id: id(), delta: int(-100, 100) }));
    case 17: return step('split', ops.splitAt(p, { frame: int(0, 500) }));
    case 18: return step('split', ops.splitAt(p, { frame: int(0, 500), ids: some() }));
    case 19: return step('delete', ops.deleteClips(p, { ids: some() }));
    case 20: case 21: return step('ripple delete', ops.deleteClips(p, { ids: some(), ripple: true }));
    case 22: return step('close gap', ops.closeGap(p, { trackId: pick(p.tracks)?.id ?? 'none', frame: int(0, 500) }));
    case 23: case 24:
      return step('space', ops.insertSpace(p, { frame: near(), delta: int(-80, 80), trackId: random() < 0.5 ? undefined : (trackId() ?? (random() < 0.5 ? SUBTITLES : undefined)) }));
    case 25: {
      if (!clipboard.data || random() < 0.5) {
        clipboard.data = deepFreeze(ops.copyClips(p, some()));
        return step('copy', p);
      }
      return step('paste', ops.pasteClips(p, { data: clipboard.data, frame: near() }).project);
    }
    case 26: return step('link', random() < 0.5 ? ops.unlinkClips(p, some()) : ops.linkClips(p, some()));
    case 27: return step('speed', ops.setSpeed(p, { id: id(), speed: pick([0.1, 0.5, 0.77, 1, 1.5, 2, 3.3, 25]) }));
    case 28:
      return step('update', ops.updateClip(p, id(), (c) => ({
        ...c, fadeIn: int(0, 40) + random(), fadeOut: int(0, 40), start: -5, duration: 0.5,
        transform: { ...c.transform, x: setAnimated({ value: 0, keyframes: [{ frame: 3, value: 1, easing: 'hold' }] }, int(0, 50), 4) },
      })));
    case 29: return step('transition', ops.setTransition(p, id(), random() < 0.2 ? null : { type: 'crossfade', duration: int(0, 60) }));
    case 30: {
      const added = ops.addEffect(p, id(), random() < 0.5 ? 'lut' : pick(EFFECT_DEFS).type);
      const users = added.tracks.flatMap((t) => t.clips).flatMap((c) => c.effects.filter((e) => e.type === 'lut').map((e) => [c.id, e.id] as const));
      if (users.length === 0) return step('effect', added);
      return step('table', ops.setLut(added, ...pick(users), random() < 0.2 ? null : pick(LUTS)));
    }
    case 31: {
      const t = pick(p.tracks);
      if (!t) return step('nothing', p);
      return step('track', random() < 0.75 ? ops.updateTrack(p, t.id, { locked: !t.locked && random() < 0.3 }) : ops.moveTrack(p, t.id, int(-1, 8)));
    }
    case 32: {
      if (random() < 0.5 && p.tracks.length < 9) return step('track', ops.addTrack(p, pick(['video', 'audio']), random() < 0.5 ? undefined : int(-1, 9)));
      return step('track', p.tracks.length > 3 ? ops.removeTrack(p, pick(p.tracks).id) : p);
    }
    case 33: case 34: return step('reverse', ops.setReversed(p, { id: id(), reversed: random() < 0.7 }));
    case 35: {
      const chosen = pick(clips);
      return step('freeze', chosen ? ops.freezeFrame(p, {
        id: chosen.id, frame: chosen.start + int(-1, chosen.duration + 1), duration: random() < 0.5 ? undefined : int(0, 90),
      }).project : p);
    }
    case 36: case 37: return step('subtitle', ops.addSubtitle(p, { start: near(), duration: random() < 0.5 ? undefined : int(-3, 90), text: 'One\ntwo' }).project);
    case 38: {
      const items = Array.from({ length: int(0, 12) }, (_, n) => ({ start: int(-10, 500), duration: int(-1, 80), text: `Text ${n}` }));
      return step('subtitles', ops.addSubtitles(p, { items, replace: random() < 0.3 }).project);
    }
    case 39: return step('trim subtitle', ops.trimSubtitle(p, { id: subtitle(), edge: pick(['start', 'end']), delta: int(-80, 80) }));
    case 40:
      if (random() < 0.7) return step('join subtitles', ops.joinSubtitles(p, subtitle()));
      return step('subtitle track', ops.setSubtitleTrack(p, { locked: !p.subtitles?.locked && random() < 0.3, hidden: random() < 0.3 }));
    default:
      if (random() < 0.7) return step('marker', ops.addMarker(p, int(0, 500)));
      return step('rate', ops.setSettings(p, { fps: pick([{ num: 24, den: 1 }, { num: 25, den: 1 }, { num: 30000, den: 1001 }, { num: 60, den: 1 }]) }));
  }
}

const maxOvershoot = (p: Project): number =>
  Math.max(0, ...p.tracks.flatMap((t) => t.clips.map((c) => overshoot(p, c))));

function run(seed: number, length: number, seen: Map<string, number>): void {
  const random = generator(seed);
  const clipboard: { data: ClipboardData | null } = { data: null };
  let p = newProject();
  let slack = 0;
  const history: string[] = [];
  for (let i = 0; i < length; i++) {
    let step: Step;
    try {
      step = randomStep(p, random, clipboard);
      const next = deepFreeze(step.project);
      history.push(step.name);
      if (next === p) continue;
      seen.set(step.name, (seen.get(step.name) ?? 0) + 1);

      if (step.name === 'rate') slack = Math.max(slack, maxOvershoot(next));
      checkInvariants(next, slack);
      if (step.name !== 'update' && isDeepStrictEqual(next, p)) throw new Error('a new object for an unchanged project');
      for (const old of p.tracks) {
        const now = next.tracks.find((t) => t.id === old.id);
        if (old.locked && step.name !== 'rate' && (!now || (now.locked && now.clips !== old.clips))) throw new Error(`locked track ${old.name} was changed`);
      }
      if (p.subtitles?.locked && next.subtitles?.locked && step.name !== 'rate' && next.subtitles.items !== p.subtitles.items) throw new Error('locked subtitles were changed');
      const places = new Map(next.tracks.flatMap((t) => t.clips.map((c) => [c.id, c] as const)));
      for (const [link, ids] of step.name === 'rate' || step.name === 'link' || mayTear(p, step.name) ? [] : syncedLinks(p)) {
        const origins = ids.flatMap((id) => {
          const c = places.get(id);
          return c && c.linkId === link ? [origin(next, c)!] : [];
        });
        if (origins.length > 1 && Math.max(...origins) - Math.min(...origins) > (step.name === 'speed' ? 1.01 : 0.02)) {
          const show = (q: Project) => q.tracks.map((t) => `${t.name}: ${t.clips.map((c) => `${ids.includes(c.id) ? '*' : ''}${c.start}-${c.start + c.duration}${c.linkId?.slice(0, 3) ?? ''}`).join(' ')}`).join('\n');
          throw new Error(`linked clips lost sync: ${origins.join(', ')}\n${show(p)}\n${show(next)}`);
        }
      }
      if (i % 10 === 0) {
        if (!isDeepStrictEqual(validateProject(JSON.parse(JSON.stringify(next))), next)) throw new Error('does not survive a save');
        const end = projectDuration(next);
        for (let k = 0; k < 5; k++) evaluateScene(next, Math.floor(random() * (end + 10)));
        for (const s of evaluateAudio(next)) {
          if (!(s.end > s.start)) throw new Error('empty audio segment');
          for (const points of [s.gain, s.pan]) {
            points.forEach((point, n) => {
              if (!Number.isFinite(point.gain) || !(n === 0 || point.time > points[n - 1]!.time)) throw new Error(`bad gain points at ${n}: ${JSON.stringify(points)}`);
            });
          }
        }
      }
      p = next;
    } catch (error) {
      throw new Error(`seed ${seed}, step ${i} after ${history.slice(-6).join(', ')}: ${(error as Error).message}`, { cause: error });
    }
  }
}

describe('random editing', () => {
  it('never breaks the document', { timeout: 120_000 }, () => {
    const seen = new Map<string, number>();
    const runs = Number(process.env.RANDOM_RUNS ?? 1000);
    const first = Number(process.env.RANDOM_SEED ?? 1);
    for (let seed = first; seed < first + runs; seed++) run(seed, 60, seen);
    // Every operation really changed something now and then.
    if (runs >= 200) for (const name of ['place', 'move', 'trim', 'ripple trim', 'slip', 'split', 'ripple delete', 'close gap', 'space', 'paste', 'speed', 'reverse', 'freeze', 'rate', 'subtitle', 'subtitles', 'trim subtitle', 'join subtitles', 'table']) {
      expect(seen.get(name), name).toBeGreaterThan(20);
    }
  });
});
