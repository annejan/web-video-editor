import { fromDecibels, gainFor, measureMix } from '../audio';
import type { ExportProgress, MediaService, MixLoudness } from '../core/contracts';
import type { Project } from '../core/types';
import type { ExportPlan } from './preflight';

export interface NormalisedMix {
  /** Factor for every sample. */
  gain: number;
  before: MixLoudness;
  after: MixLoudness;
}

/** What becomes of a mix. Silence, or what is as good as silent, stays as it is. */
export function afterNormalise(before: MixLoudness, target: number): NormalisedMix & { limitedByPeak: boolean } {
  const { gain, limitedByPeak } = gainFor(before, target);
  if (before.integrated === -Infinity) return { gain: 1, before, after: before, limitedByPeak: false };
  return {
    gain: fromDecibels(gain), before, limitedByPeak,
    after: { integrated: before.integrated + gain, truePeak: before.truePeak + gain },
  };
}

/** Null when the export has no sound, or should leave it as it is. */
export async function normaliseMix(
  project: Project, plan: ExportPlan, onProgress: (p: ExportProgress) => void, signal: AbortSignal, media: Pick<MediaService, 'openAudio'>,
): Promise<NormalisedMix | null> {
  const { options: { normalise, audio }, from, to, sampleRate } = plan;
  if (!normalise || !audio) return null;
  const totalFrames = to - from;
  const report = (share: number) => onProgress({ phase: 'measuring', frame: Math.floor(share * totalFrames), totalFrames, speed: 0 });
  if (!normalise.measured) report(0);
  const before = normalise.measured ?? await measureMix(project, media, from, to, sampleRate, { signal, onProgress: report });
  return afterNormalise(before, normalise.target);
}
