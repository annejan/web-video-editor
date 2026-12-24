import {
  ALL_FORMATS, BlobSource, EncodedPacketSink, Input, type InputAudioTrack, type InputTrack, type InputVideoTrack, MatroskaInputFormat,
} from 'mediabunny';
import type { Id } from '../core/types';
import { tagAvcDescription } from './colour-tags';
import { describeError, isUnreadable, MediaError } from './errors';
import { reopen } from './locate';
import { fileOf, getEntry, onFileChange, reportDecodable, setStatus } from './registry';
import { tagPackets } from './tagging-decoder';

/** Parsed files that nobody is using but that are kept open, because each holds an index and some megabytes of cache. */
const MAX_IDLE = 8;
/** Attached pictures show up as "video" with a packet or a few per hour. */
const COVER_ART_MAX_RATE = 0.5;
/**
 * Firefox leaves the colour space of a decoder's configuration out of account. Should that change, it does no harm that
 * the video says the same.
 */
const IGNORES_COLOUR_SPACE = /Firefox\//.test(navigator.userAgent);

export interface OpenMedia {
  readonly input: Input;
  /**
   * Container time stamp of source time 0. Transport streams and cut recordings start at any number; subtracting it
   * from picture and sound alike keeps them in step. Never negative: what lies before 0 is encoder padding.
   */
  readonly origin: number;
  readonly video: { readonly track: InputVideoTrack; readonly decodable: boolean; readonly packets: EncodedPacketSink } | null;
  readonly audio: {
    readonly track: InputAudioTrack;
    readonly decodable: boolean;
    /** Time stamps are rounded, and packets are equally long: see FrameGrid. The packets of Vorbis are not. */
    readonly onGrid: boolean;
  } | null;
}

export interface MediaLease {
  readonly media: OpenMedia;
  release(): void;
}

interface PoolEntry {
  opening: Promise<OpenMedia | null>;
  media: OpenMedia | null;
  users: number;
}

const pool = new Map<Id, PoolEntry>();

/** Reads the tracks of a file. Throws a MediaError with a readable message if it is not usable. The caller disposes `input`. */
export async function openFile(file: Blob): Promise<OpenMedia> {
  // Read errors that happen while nobody waits come back at the next read, so there is no need to report them twice.
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file, { handleUnhandledError: () => undefined }) });
  try {
    if (!(await input.canRead())) throw new MediaError('This is not a video, audio or picture file that the editor knows.');
    const audioTrack = await pickTrack(await input.getAudioTracks(), () => input.getPrimaryAudioTrack());
    const candidates: InputVideoTrack[] = [];
    for (const track of await input.getVideoTracks()) {
      if (!audioTrack || !(await isCoverArt(track))) candidates.push(track);
    }
    const videoTrack = await pickTrack(candidates, () => input.getPrimaryVideoTrack());
    if (!videoTrack && !audioTrack) throw new MediaError('The file contains no picture or sound.');
    if (videoTrack) assumeColourMatrix(videoTrack);
    const used: InputTrack[] = [videoTrack, audioTrack].filter((track) => track !== null);
    const first = await input.getFirstTimestamp(used);
    return {
      input,
      origin: Number.isFinite(first) ? Math.max(0, first) : 0,
      video: videoTrack && {
        track: videoTrack, decodable: await canDecode(videoTrack), packets: new EncodedPacketSink(videoTrack),
      },
      audio: audioTrack && {
        track: audioTrack,
        decodable: await canDecode(audioTrack),
        onGrid: (await input.getFormat()) instanceof MatroskaInputFormat && (await audioTrack.getCodec()) !== 'vorbis',
      },
    };
  } catch (error) {
    input.dispose();
    throw error;
  }
}

/** Shares one open input per asset. Null if the file is not available or not readable; the status then says why. */
export async function acquireMedia(assetId: Id): Promise<MediaLease | null> {
  let entry = pool.get(assetId);
  if (entry) {
    pool.delete(assetId);
  } else {
    entry = { opening: Promise.resolve(null), media: null, users: 0 };
    entry.opening = openAsset(assetId, entry);
  }
  pool.set(assetId, entry);
  const own = entry;
  own.users++;
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    own.users--;
    trimIdle();
  };
  const media = await own.opening;
  if (media && !media.input.disposed) return { media, release };
  release();
  // A failure caused by a missing file must not stick; a file that cannot be parsed fails again quickly.
  if (pool.get(assetId) === own && own.users === 0) pool.delete(assetId);
  return null;
}

async function openAsset(assetId: Id, entry: PoolEntry): Promise<OpenMedia | null> {
  for (let attempt = 0; ; attempt++) {
    const file = await fileOf(assetId);
    if (!file) return null;
    try {
      const media = await openFile(file);
      if (pool.get(assetId) !== entry) {
        media.input.dispose();
        return null;
      }
      entry.media = media;
      if (!media.video?.decodable && !media.audio?.decodable) {
        // The project may come from a browser that could decode it.
        const { video, audio } = getEntry(assetId)?.asset ?? {};
        reportDecodable(assetId, video && { ...video, decodable: false }, audio && { ...audio, decodable: false });
      }
      return media;
    } catch (error) {
      if (attempt === 0 && isUnreadable(error) && (await reopen(assetId))) {
        // Reopening replaced the file, which took this entry out of the pool.
        if (!pool.has(assetId)) pool.set(assetId, entry);
        continue;
      }
      if (getEntry(assetId)?.file === file) setStatus(assetId, 'error', describeError(error));
      return null;
    }
  }
}

function trimIdle(): void {
  let idle = 0;
  for (const entry of pool.values()) if (entry.users === 0) idle++;
  for (const [assetId, entry] of pool) {
    if (idle <= MAX_IDLE) return;
    if (entry.users > 0) continue;
    pool.delete(assetId);
    entry.media?.input.dispose();
    idle--;
  }
}

onFileChange((assetId) => {
  const entry = pool.get(assetId);
  if (!entry) return;
  pool.delete(assetId);
  // Whoever still reads from it gets an InputDisposedError and opens the new file.
  entry.media?.input.dispose();
});

/** The container's main track, unless this browser can only decode another one. */
async function pickTrack<T extends InputTrack>(tracks: T[], primary: () => Promise<T | null>): Promise<T | null> {
  if (tracks.length <= 1) return tracks[0] ?? null;
  const main = await primary();
  const ordered = main && tracks.includes(main) ? [main, ...tracks.filter((track) => track !== main)] : tracks;
  for (const track of ordered) if (await canDecode(track)) return track;
  return ordered[0] ?? null;
}

/**
 * Small video that does not say how its colours are coded uses the standard-definition matrix, BT.601. Players and
 * ffmpeg assume so, but browsers decode it as BT.709 here, which makes green darker and red more orange.
 */
function assumeColourMatrix(track: InputVideoTrack): void {
  const read = track.getDecoderConfig.bind(track);
  track.getDecoderConfig = async () => {
    const config = await read();
    if (!config) return config;
    const { codedWidth = 0, codedHeight = 0 } = config;
    const { primaries, transfer, matrix, fullRange } = config.colorSpace ?? {};
    if (!matrix && (!codedWidth || codedWidth >= 1280 || codedHeight > 576)) return config;
    const assumed: VideoDecoderConfig = matrix ? config : {
      ...config,
      colorSpace: { primaries: primaries ?? 'bt709', transfer: transfer ?? 'bt709', matrix: 'smpte170m', fullRange: fullRange ?? false },
    };
    return IGNORES_COLOUR_SPACE ? tagStream(track, assumed) : assumed;
  };
}

/** For a browser that goes by what the video itself says of its colours: says it there, where that was left open. */
async function tagStream(track: InputVideoTrack, config: VideoDecoderConfig): Promise<VideoDecoderConfig> {
  const { matrix } = config.colorSpace ?? {};
  // Two names for the same numbers.
  if (matrix !== 'smpte170m' && matrix !== 'bt470bg') return config;
  const codec = await track.getCodec();
  if (codec === 'avc' && config.description) {
    try {
      return { ...config, description: tagAvcDescription(toUint8Array(config.description)) };
    } catch (error) {
      console.warn('The colours of this video may be slightly off.', error);
      return config;
    }
  }
  // The decoder that changes packets does not know about transparency. The other codecs come out right by themselves.
  if (codec === 'avc' || (codec === 'vp9' && !(await track.canBeTransparent()))) tagPackets(config.colorSpace!);
  return config;
}

const toUint8Array = (source: AllowSharedBufferSource): Uint8Array =>
  (ArrayBuffer.isView(source) ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength) : new Uint8Array(source));

async function canDecode(track: InputTrack): Promise<boolean> {
  try {
    return await track.canDecode();
  } catch {
    return false;
  }
}

async function isCoverArt(track: InputVideoTrack): Promise<boolean> {
  if ((await track.getCodec()) !== null) return false;
  try {
    const stats = await track.computePacketStats(16);
    return stats.packetCount <= 1 || stats.averagePacketRate < COVER_ART_MAX_RATE;
  } catch {
    return true;
  }
}
