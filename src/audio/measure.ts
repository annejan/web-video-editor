import type { MediaService } from '../core/contracts';
import { clipEnd } from '../core/ops/query';
import { framesToSeconds } from '../core/time';
import type { Id, Project } from '../core/types';
import { yieldToPage } from '../core/yield-to-page';
import { type Loudness, LoudnessMeter } from './loudness';
import { MixRenderer } from './offline';

export interface MeasureOptions {
  /** Share that is done, 0..1. */
  onProgress?: (share: number) => void;
  signal?: AbortSignal;
}

type Media = Pick<MediaService, 'openAudio'>;

/** Loudness of the finished mix, as an export writes it. `from` and `to` in frames. */
export const measureMix = (project: Project, media: Media, from: number, to: number, sampleRate: number, options?: MeasureOptions): Promise<Loudness> => {
  const { fps } = project.settings;
  return measure(new MixRenderer(project, media, sampleRate, framesToSeconds(from, fps), framesToSeconds(to, fps)), sampleRate, options);
};

/** Loudness of one clip by itself, with its effects, volume, pan and fades, but before the volume of the track and the limiter. */
export function measureClip(project: Project, clipId: Id, media: Media, options?: MeasureOptions): Promise<Loudness> {
  const { fps, sampleRate } = project.settings;
  for (const track of project.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (!clip) continue;
    const alone: Project = { ...project, tracks: [{ ...track, volume: 1, muted: false, solo: false, clips: [clip] }] };
    const [from, to] = [framesToSeconds(clip.start, fps), framesToSeconds(clipEnd(clip), fps)];
    return measure(new MixRenderer(alone, media, sampleRate, from, to, false), sampleRate, options);
  }
  return Promise.reject(new Error('The clip is no longer there.'));
}

async function measure(mix: MixRenderer, sampleRate: number, { onProgress, signal }: MeasureOptions = {}): Promise<Loudness> {
  const meter = new LoudnessMeter(sampleRate);
  try {
    for (;;) {
      signal?.throwIfAborted();
      const chunk = await mix.next();
      if (!chunk) return meter.finish();
      const { start, left, right } = chunk;
      for (let at = 0; at < left.length; at += sampleRate) {
        meter.add([left.subarray(at, at + sampleRate), right.subarray(at, at + sampleRate)]);
        await yieldToPage();
        signal?.throwIfAborted();
      }
      onProgress?.((start + left.length) / mix.length);
    }
  } finally {
    mix.dispose();
  }
}
