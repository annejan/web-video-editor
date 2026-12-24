import type { Input, InputTrack } from 'mediabunny';
import type { ImportItem } from '../core/contracts';
import type { Asset } from '../core/types';
import { describeError, isUnreadable, MediaError } from './errors';
import { decodeImage, looksLikeImage } from './images';
import { keep } from './locate';
import { openFile, type OpenMedia } from './open-media';
import { attachFile } from './registry';

const PARALLEL_IMPORTS = 3;
/** Finding the exact end of a file without an index means reading all of it; after this the header's value will do. */
const EXACT_DURATION_TIMEOUT = 4000;
/** Packets looked at for the frame rate. */
const FRAME_RATE_PACKETS = 300;

export async function importFiles(
  items: ImportItem[], onProgress?: (done: number, total: number) => void,
): Promise<{ assets: Asset[]; errors: { name: string; message: string }[] }> {
  const results: (Asset | { name: string; message: string })[] = [];
  let next = 0;
  let done = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      const item = items[index]!;
      try {
        const asset = await probe(item.file);
        attachFile(asset, item.file, item.handle ?? null);
        keep(asset.id, item);
        results[index] = asset;
      } catch (error) {
        results[index] = { name: item.file.name, message: describeError(error) };
      }
      onProgress?.(++done, items.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL_IMPORTS, items.length) }, worker));
  const assets: Asset[] = [];
  const errors: { name: string; message: string }[] = [];
  for (const result of results) {
    if ('id' in result) assets.push(result);
    else errors.push(result);
  }
  return { assets, errors };
}

/** Whether `file` can stand in for `asset`: readable, and with the streams that the project uses. */
export async function checkFile(asset: Asset, file: File): Promise<boolean> {
  try {
    if (asset.kind === 'image') {
      (await decodeImage(file)).bitmap.close();
      return true;
    }
    const media = await openFile(file);
    media.input.dispose();
    return (asset.kind !== 'video' || media.video !== null) && (!asset.audio || media.audio !== null);
  } catch {
    return false;
  }
}

export async function probe(file: File): Promise<Asset> {
  if (file.size === 0) throw new MediaError('The file is empty.');
  if (looksLikeImage(file)) return probeImage(file);
  let media: OpenMedia;
  try {
    media = await openFile(file);
  } catch (error) {
    if (isUnreadable(error)) throw error;
    // It may still be a picture with an unusual name.
    const asset = file.type === '' ? await probeImage(file).catch(() => null) : null;
    if (asset) return asset;
    throw error;
  }
  try {
    return await probeMedia(file, media);
  } finally {
    media.input.dispose();
  }
}

const baseAsset = (file: File, mime: string): Pick<Asset, 'id' | 'name' | 'size' | 'lastModified' | 'mime'> =>
  ({ id: crypto.randomUUID(), name: file.name, size: file.size, lastModified: file.lastModified, mime });

async function probeImage(file: File): Promise<Asset> {
  const { bitmap, width, height } = await decodeImage(file);
  bitmap.close();
  return {
    ...baseAsset(file, file.type || 'image/*'),
    kind: 'image',
    duration: 0,
    video: { width, height, fps: 0, codec: null, decodable: true },
  };
}

async function probeMedia(file: File, media: OpenMedia): Promise<Asset> {
  const { input, origin, video, audio } = media;
  const tracks = [video?.track, audio?.track].filter((track) => track !== undefined);
  const fps = video ? await frameRate(media) : 0;
  let duration = (await endOf(input, tracks)) - origin;
  if (!(duration > 0)) duration = video ? 1 / (fps || 25) : 0;
  if (!(duration > 0)) throw new MediaError('The file contains no sound.');
  const mime = file.type || (await input.getMimeType().catch(() => '')).split(';')[0]!;
  const asset: Asset = { ...baseAsset(file, mime), kind: video ? 'video' : 'audio', duration };
  if (video) {
    asset.video = {
      width: Math.round(await video.track.getDisplayWidth()),
      height: Math.round(await video.track.getDisplayHeight()),
      fps,
      codec: await codecName(video.track),
      decodable: video.decodable,
    };
  }
  if (audio) {
    asset.audio = {
      channels: await audio.track.getNumberOfChannels(),
      sampleRate: await audio.track.getSampleRate(),
      codec: await codecName(audio.track),
      decodable: audio.decodable,
    };
  }
  return asset;
}

/** End of the last packet in container time. NaN if it cannot be found. */
async function endOf(input: Input, tracks: InputTrack[]): Promise<number> {
  const fromHeader = await input.getDurationFromMetadata(tracks).catch(() => null);
  const exact = input.computeDuration(tracks).catch(() => null);
  let end: number | null;
  if (fromHeader !== null && fromHeader > 0 && Number.isFinite(fromHeader)) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), EXACT_DURATION_TIMEOUT); });
    end = (await Promise.race([exact, timeout])) ?? fromHeader;
    clearTimeout(timer);
  } else {
    end = await exact;
  }
  return end !== null && Number.isFinite(end) ? end : NaN;
}

/** The nominal rate if there is one, else the average; 0 if it cannot be told. */
async function frameRate(media: OpenMedia): Promise<number> {
  try {
    const metrics = await media.video!.track.computeFrameRateMetrics({ targetPacketCount: FRAME_RATE_PACKETS });
    if (metrics.probedPacketCount < 2) return 0;
    const fps = metrics.underlyingFrameRate ?? metrics.averageFrameRate;
    return Number.isFinite(fps) && fps > 0 && fps <= 1000 ? fps : 0;
  } catch {
    return 0;
  }
}

async function codecName(track: InputTrack): Promise<string | null> {
  const codec = await track.getCodec();
  if (codec) return codec;
  const internal = await track.getInternalCodecId();
  return typeof internal === 'string' || typeof internal === 'number' ? String(internal) : null;
}
