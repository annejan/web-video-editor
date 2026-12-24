import { useSyncExternalStore } from 'react';
import type { AssetStatus } from '../../core/contracts';
import type { Asset, Id } from '../../core/types';
import { media } from '../../media';

export const useAssetStatus = (id: Id): AssetStatus => useSyncExternalStore(media.subscribe, () => media.status(id));
export const useAssetProblem = (id: Id): string | null => useSyncExternalStore(media.subscribe, () => media.problem(id));

/** How many of these assets have the given status. */
export const useStatusCount = (assets: readonly Asset[], status: AssetStatus): number =>
  useSyncExternalStore(media.subscribe, () => assets.reduce((n, a) => n + (media.status(a.id) === status ? 1 : 0), 0));

const CODECS: Record<string, string> = {
  avc: 'H.264', hevc: 'H.265', vp8: 'VP8', vp9: 'VP9', av1: 'AV1', prores: 'ProRes', mpeg4: 'MPEG-4', mp4v: 'MPEG-4',
  aac: 'AAC', opus: 'Opus', mp3: 'MP3', vorbis: 'Vorbis', flac: 'FLAC', ac3: 'AC-3', eac3: 'E-AC-3',
};

export const codecName = (codec: string | null | undefined): string => {
  if (!codec) return 'unknown format';
  return CODECS[codec] ?? (codec.startsWith('pcm') ? 'PCM' : codec.toUpperCase());
};

/** Every browser decodes common H.264, so a file that fails has 10 bits, 4:2:2 colour or the like. */
const videoName = (codec: string | null | undefined): string => (codec === 'avc' ? 'this kind of H.264' : codecName(codec));

/** Says which part of a file cannot be used in this browser and what still works; null when all is well. */
export function decodeProblem(asset: Asset): string | null {
  const picture = asset.video && !asset.video.decodable;
  const sound = asset.audio && !asset.audio.decodable;
  if (!picture && !sound) return null;
  const advice = 'Convert the file to H.264 (8 bits, 4:2:0) with AAC, or VP9 with Opus.';
  if (picture && sound) return `This browser cannot decode ${videoName(asset.video?.codec)} video or ${codecName(asset.audio?.codec)} sound. ${advice}`;
  if (picture) {
    return `This browser cannot decode ${videoName(asset.video?.codec)} video. ${asset.audio ? 'Only the sound can be used. ' : ''}${advice}`;
  }
  return `This browser cannot decode ${codecName(asset.audio?.codec)} sound. ${asset.video ? 'Only the picture can be used. ' : ''}${advice}`;
}
