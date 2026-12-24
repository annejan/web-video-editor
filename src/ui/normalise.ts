import { fromDecibels, gainFor, type Loudness, measureClip, type NormaliseTarget } from '../audio';
import { scaleAnimated } from '../core/animated';
import { ops } from '../core/ops';
import { store } from '../core/store';
import type { Clip, Id, MediaClip, Project } from '../core/types';
import { media } from '../media';
import { withPartners } from './components/clips';
import { formatLoudness, formatPeak } from './components/format';
import { isAbort, toast, toastError, ui } from './components/ui-state';

export const TARGETS: readonly { value: NormaliseTarget; label: string; short: string }[] = [
  { value: -14, label: '−14 LUFS, music and video sites', short: '−14 LUFS' },
  { value: -16, label: '−16 LUFS, podcasts and speech', short: '−16 LUFS' },
  { value: -23, label: '−23 LUFS, television (EBU R 128)', short: '−23 LUFS' },
  { value: 'peak', label: 'Peaks to −1 dB', short: 'peaks at −1 dB' },
];

/** The most that the volume of a clip can be raised to. */
const MAX_VOLUME = fromDecibels(24);

/** The sounds among these clips and their partners that can be changed. */
export const soundsOf = (project: Project, ids: readonly Id[]): MediaClip[] =>
  withPartners(project, ids).flatMap(({ clip, track }) => (track.kind === 'audio' && !track.locked && clip.kind === 'media' ? [clip] : []));

let running: AbortController | null = null;

export const cancelNormalise = (): void => running?.abort();

/** Measures each clip by itself and sets its volume, all in one step. */
export async function normaliseClips(ids: readonly Id[], target: NormaliseTarget): Promise<void> {
  if (running) return;
  const { project } = store.getState();
  const clips = soundsOf(project, ids);
  if (clips.length === 0) return;
  const controller = new AbortController();
  running = controller;
  ui.set({ measuring: 0 });
  try {
    const results: { clip: MediaClip; loudness: Loudness }[] = [];
    for (const clip of clips) {
      const loudness = await measureClip(project, clip.id, media, {
        signal: controller.signal,
        onProgress: (share) => ui.set({ measuring: (results.length + share) / clips.length }),
      });
      results.push({ clip, loudness });
    }
    apply(results, target);
  } catch (error) {
    if (!isAbort(error)) toastError('The loudness could not be measured.', error);
  } finally {
    running = null;
    ui.set({ measuring: null });
  }
}

const highest = ({ volume }: MediaClip): number => Math.max(...(volume.keyframes.length ? volume.keyframes.map((k) => k.value) : [volume.value]));

function apply(results: { clip: MediaClip; loudness: Loudness }[], target: NormaliseTarget): void {
  const gains = new Map<Clip, number>();
  const remarks = new Set<string>();
  let last = '';
  for (const { clip, loudness } of results) {
    if (loudness.truePeak === -Infinity || (target !== 'peak' && loudness.integrated === -Infinity)) {
      remarks.add(`“${clip.name}” has no sound to measure.`);
      continue;
    }
    const wanted = gainFor(loudness, target);
    const gain = Math.min(fromDecibels(wanted.gain), MAX_VOLUME / highest(clip));
    const change = 20 * Math.log10(gain);
    if (change < wanted.gain - 0.05) remarks.add(`“${clip.name}” is too soft: its volume cannot go above +24 dB.`);
    else if (wanted.limitedByPeak) {
      remarks.add(`“${clip.name}” stays at ${formatLoudness(loudness.integrated + change)}, because its peaks would go over −1 dB. A compressor among its effects makes room.`);
    }
    gains.set(clip, gain);
    last = `It was ${formatLoudness(loudness.integrated)} with peaks at ${formatPeak(loudness.truePeak)}, and is ${formatLoudness(loudness.integrated + change)} with peaks at ${formatPeak(loudness.truePeak + change)} now.`;
  }
  const now = store.getState().project;
  const unchanged = new Set(now.tracks.filter((t) => !t.locked).flatMap((t) => t.clips));
  const valid = [...gains].filter(([clip]) => unchanged.has(clip));
  if (valid.length < gains.size) remarks.add('Clips that you changed in the meantime were left alone.');
  store.edit('Normalise', (p) => valid.reduce((q, [clip, gain]) => ops.updateClip(q, clip.id, (c) =>
    (c.kind === 'media' ? { ...c, volume: scaleAnimated(c.volume, gain) } : c)), p));
  const detail = [valid.length === 1 ? last : '', ...remarks].filter(Boolean).join(' ');
  if (valid.length > 0) toast(valid.length === 1 ? 'The clip is normalised.' : `${valid.length} clips are normalised.`, 'info', detail);
  else toast('Nothing was normalised.', 'error', detail);
}
