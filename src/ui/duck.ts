import { findSpeech, fromDecibels, measureLevels, type Stretch } from '../audio';
import { duck } from '../core/duck';
import { ops } from '../core/ops';
import { clipEnd } from '../core/ops/query';
import { store } from '../core/store';
import { fpsValue } from '../core/time';
import type { Id, MediaClip, Project, Track } from '../core/types';
import { media } from '../media';
import { toast } from './components/ui-state';
import { soundsOf } from './normalise';

export interface DuckSettings {
  /** The track with the speech. */
  speech: Id;
  /** Decibels to lower the others by. */
  depth: number;
  /** Seconds to go down, and to come up again. */
  fade: number;
}

/** Shorter pauses than this stay low: a volume that keeps going up and down is a nuisance. In seconds. */
const SHORTEST_PAUSE = 0.8;

/** Audio tracks with something on them that could be the speech over these clips. */
export function speechTracks(project: Project, ids: readonly Id[]): Track[] {
  const chosen = new Set<Id>(soundsOf(project, ids).map((c) => c.id));
  return project.tracks.filter((t) => t.kind === 'audio' && t.clips.length > 0 && !t.clips.every((c) => chosen.has(c.id)));
}

/** The clips that would be lowered: a track is not lowered under itself. */
export function duckedClips(project: Project, ids: readonly Id[], speech: Id): MediaClip[] {
  const own = new Set(project.tracks.find((t) => t.id === speech)?.clips.map((c) => c.id));
  return soundsOf(project, ids).filter((c) => !own.has(c.id));
}

/** Lowers clips where somebody speaks on another track, by writing keyframes for their volume. All in one step. */
export async function autoDuck(
  ids: readonly Id[], { speech, depth, fade }: DuckSettings, onProgress: (share: number) => void, signal: AbortSignal,
): Promise<void> {
  const { project } = store.getState();
  const clips = duckedClips(project, ids, speech);
  if (clips.length === 0) return;
  const fps = fpsValue(project.settings.fps);
  const from = Math.max(0, Math.floor(Math.min(...clips.map((c) => c.start)) - fade * fps));
  const to = Math.ceil(Math.max(...clips.map(clipEnd)) + fade * fps);
  const levels = await measureLevels(project, speech, media, from, to, { onProgress, signal });
  const stretches = findSpeech(levels, Math.max(SHORTEST_PAUSE, 2 * fade));
  const slope = Math.max(1, Math.round(fade * fps));
  const frames = ({ from: a, to: b }: Stretch, start: number) => ({ from: from + a * fps - start, to: from + b * fps - start });

  let lowered = 0;
  store.edit('Auto duck', (p) => clips.reduce((q, clip) => ops.updateClip(q, clip.id, (c) => {
    if (c !== clip) return c;
    const volume = duck(clip.volume, clip.duration, stretches.map((s) => frames(s, clip.start)), fromDecibels(-depth), slope);
    if (volume === clip.volume) return c;
    lowered++;
    return { ...clip, volume };
  }), p));
  if (lowered === 0) {
    toast('Nothing was lowered.', 'error', stretches.length === 0 ? 'No speech was found on that track.' : 'Nobody speaks over these clips.');
    return;
  }
  toast(lowered === 1 ? 'The clip is lowered under the speech.' : `${lowered} clips are lowered under the speech.`, 'info',
    'The keyframes of the volume can be changed like any others.', { label: 'Undo', run: () => { if (store.getState().undoLabel === 'Auto duck') store.undo(); } });
}
