import { canDecodeVideo, canEncodeVideo, Mp4OutputFormat, Output, Quality, VideoSample, VideoSampleSink, VideoSampleSource } from 'mediabunny';
import type { Id } from '../core/types';
import { ContextLostError } from '../export/errors';
import { outputColorSpace } from '../export/yuv-converter';
import { tagVp9KeyFrame, VP9_BT709 } from '../media/colour-tags';
import { isUnreadable, MediaError } from '../media/errors';
import { type OpenMedia, openFile } from '../media/open-file';
import { markOf, newProxyName, proxyFolder, readProxy, removeVideo } from '../media/proxy-files';
import { toDecodedFrame } from '../media/decoded-frame';
import { holdSpareRoom, NO_SPARE_ROOM } from '../media/spare-room';
import { writeNote } from './note';
import type { Refusal } from './protocol';
import { Shrinker } from './shrinker';
import { proxyBitrate, proxySize, type Size } from './size';
import { StoreTarget } from './store-target';

/**
 * The quickest first, as measured with key frames only: Chrome encodes H.264 at 260 pictures per second and decodes it
 * at 1300. Firefox on Linux has no encoder for H.264; it makes 120 pictures of VP8 per second, and decodes 700. AV1 is
 * left out, because Firefox encodes three pictures of it in a second.
 */
const CODECS = ['avc', 'vp8', 'vp9'] as const;
type Codec = (typeof CODECS)[number];

/** The largest number of ticks in a second that the muxer takes. */
const MOST_TICKS = 1_000_000;
/** How often a film is begun again after the graphics card failed, and the milliseconds that the card gets to recover. */
const MOST_RESTARTS = 3;
const RECOVERY = 1000;

export class RefusedError extends Error {
  constructor(readonly reason: Refusal, cause?: unknown) {
    super(reason, { cause });
  }
}

export interface MakeOptions {
  assetId: Id;
  file: File;
  signal: AbortSignal;
  /** Resolves when the work may go on. */
  turn(): Promise<void>;
  onProgress(seconds: number): void;
}

/** Makes and stores the proxy of a file, all of it or nothing. */
export async function makeProxy(options: MakeOptions): Promise<void> {
  const { assetId, file } = options;
  // Another tab may have made it while this one waited.
  if (await readProxy(assetId, file)) return;
  const media = await openFile(file).catch((error: unknown) => { throw new RefusedError('unreadable', error); });
  let spare = NO_SPARE_ROOM;
  try {
    const { video } = media;
    if (!video?.decodable) throw new RefusedError('undecodable');
    if (await video.track.canBeTransparent()) throw new RefusedError('transparent');
    const folder = await proxyFolder(true);
    if (!folder) throw new MediaError('This browser, or this private window, does not let the page store files.');
    const source = await markOf(file);
    spare = await holdSpareRoom();
    const manner: Manner = { latencyMode: 'realtime', useless: new Set() };
    let restarts = 0;
    for (;;) {
      const name = newProxyName(assetId);
      const film = new ProxyFilm({ ...media, video }, manner, options);
      try {
        const made = await film.write(await StoreTarget.open(folder, name, spare));
        options.signal.throwIfAborted();
        if (made && await isReadable(folder, name)) {
          options.signal.throwIfAborted();
          await writeNote(assetId, { version: 1, name, source, origin: media.origin, ...made });
          return;
        }
        if (made) manner.useless.add(film.codec!);
        else if (manner.latencyMode === 'realtime') manner.latencyMode = 'quality';
        else throw new MediaError('The video encoder of this browser left out pictures.');
      } catch (error) {
        await removeVideo(folder, name);
        if (!(error instanceof ContextLostError)) throw error;
        // What was drawn since then cannot be relied on, and the decoder may have failed along with the graphics card.
        if (++restarts > MOST_RESTARTS) throw new RefusedError('graphics', error);
        await new Promise((resolve) => setTimeout(resolve, RECOVERY));
        options.signal.throwIfAborted();
        continue;
      }
      await removeVideo(folder, name);
    }
  } finally {
    media.input.dispose();
    await spare.release();
  }
}

/** Whether this browser can read what it has just written. Chrome's H.264 of very small pictures it cannot. */
async function isReadable(folder: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  const media = await openFile(await (await folder.getFileHandle(name)).getFile()).catch(() => null);
  media?.input.dispose();
  return media?.video?.decodable === true;
}

/** How a film is encoded. It changes when that did not work out. */
interface Manner {
  /** An encoder that has to be quick may leave out pictures. None was seen to do that with key frames only. */
  latencyMode: 'realtime' | 'quality';
  /** Codecs whose result this browser could not read. */
  readonly useless: Set<Codec>;
}

async function chooseCodec(size: Size, quality: Quality, { latencyMode, useless }: Manner, fps: number): Promise<Codec> {
  for (const codec of CODECS) {
    if (!useless.has(codec) && await canEncodeVideo(codec, { ...size, quality, latencyMode, frameRate: fps }) && await canDecodeVideo(codec)) return codec;
  }
  throw new RefusedError('codec');
}

/**
 * Ticks per second in which every time stamp of the track is a whole number, so that those of the proxy are the same to
 * the last bit.
 */
async function ticksFor(track: { getTimeResolution(): Promise<number> }): Promise<number> {
  const own = await track.getTimeResolution();
  return Number.isInteger(own) && own > 0 && own <= MOST_TICKS ? own * Math.floor(MOST_TICKS / own) : MOST_TICKS;
}

class ProxyFilm {
  codec: Codec | null = null;
  private shrinker: Shrinker | null = null;
  private source: VideoSampleSource | null = null;
  private output: Output | null = null;
  /** Of the original's pictures. */
  private size: Size | null = null;
  private given = 0;
  private encoded = 0;

  constructor(
    private readonly media: OpenMedia & { video: NonNullable<OpenMedia['video']> },
    private readonly manner: Manner, private readonly options: MakeOptions,
  ) {}

  /** Null if the encoder left out pictures. */
  async write(store: StoreTarget): Promise<(Size & { bytes: number }) | null> {
    try {
      let last: VideoSample | null = null;
      try {
        for await (const sample of this.pictures()) {
          using before = last;
          last = sample;
          // Of two pictures at the same time only the second one is ever shown.
          if (before && sample.timestamp > before.timestamp) await this.add(before, sample.timestamp - before.timestamp, store);
          await this.options.turn();
        }
        if (last) await this.add(last, last.duration, store);
      } finally {
        last?.close();
      }
      if (!this.size || !this.output) throw new RefusedError('damaged');
      await this.output.finalize();
      if (this.encoded !== this.given) return null;
      return { ...this.size, bytes: store.finish() };
    } catch (error) {
      await this.output?.cancel().catch(() => undefined);
      this.options.signal.throwIfAborted();
      if (!store.isFull && (error instanceof ContextLostError || await this.shrinker?.hasFailed())) throw new ContextLostError();
      throw store.isFull ? new RefusedError('full', error) : error;
    } finally {
      this.shrinker?.dispose();
      store.close();
    }
  }

  private async* pictures(): AsyncGenerator<VideoSample, void, unknown> {
    const samples = new VideoSampleSink(this.media.video.track).samples();
    try {
      for (;;) {
        this.options.signal.throwIfAborted();
        const { done, value } = await samples.next().catch((error: unknown) => {
          throw new RefusedError(isUnreadable(error) ? 'unreadable' : 'damaged', error);
        });
        if (done) return;
        yield value;
      }
    } finally {
      await samples.return();
    }
  }

  private async add(sample: VideoSample, duration: number, store: StoreTarget): Promise<void> {
    const { timestamp } = sample;
    const picture = toDecodedFrame(sample, timestamp);
    try {
      const size = { width: picture.width, height: picture.height };
      if (this.size && (this.size.width !== size.width || this.size.height !== size.height)) throw new RefusedError('size-changes');
      if (!this.size) await this.start(size, store);
      const frame = this.shrinker!.shrink(picture, Math.round(timestamp * 1e6), Math.round(duration * 1e6));
      using small = new VideoSample(frame, { timestamp, duration });
      this.given++;
      await this.source!.add(small);
    } finally {
      if ('close' in picture.image) picture.image.close();
    }
    this.options.onProgress(timestamp - this.media.origin);
  }

  private async start(original: Size, store: StoreTarget): Promise<void> {
    const { track } = this.media.video;
    this.size = original;
    const size = proxySize(original);
    const fps = await track.computeFrameRateMetrics({ targetPacketCount: 100 }).then((m) => m.averageFrameRate, () => 0);
    const rate = Number.isFinite(fps) && fps > 0 ? fps : 30;
    const quality = new Quality({ bitrate: proxyBitrate(size, rate) });
    const { latencyMode } = this.manner;
    const codec = this.codec = await chooseCodec(size, quality, this.manner, rate);
    const colorSpace = outputColorSpace(codec);
    try {
      this.shrinker = new Shrinker(size.width, size.height, codec);
    } catch (error) {
      // The page draws with the graphics card too, so it did work. Chrome gives no new context after some failures.
      console.warn('The graphics card cannot be used.', error);
      throw new ContextLostError();
    }
    this.source = new VideoSampleSource({
      codec, quality, latencyMode, keyFrameInterval: 0, alpha: 'discard',
      // It would be the number of ticks.
      onEncoderConfig(config) { config.framerate = rate; },
      onEncodedPacket: (packet, meta) => {
        this.encoded++;
        if (meta?.decoderConfig) meta.decoderConfig.colorSpace = colorSpace;
        if (codec === 'vp9' && packet.type === 'key') tagVp9KeyFrame(packet.data, VP9_BT709);
      },
    });
    this.output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: store.target });
    this.output.addVideoTrack(this.source, { frameRate: await ticksFor(track) });
    await this.output.start();
  }
}
