import '../media/worker-url';
import { AudioSample, AudioSampleSource, Output, Quality, TextSubtitleSource, VideoSample, VideoSampleSource } from 'mediabunny';
import { MixRenderer } from '../audio';
import type { Compositor, ExportOptions, ExportProgress, MediaService } from '../core/contracts';
import { cuesOf, formatSubtitles } from '../core/subtitle-files';
import { fpsValue, framesToSeconds } from '../core/time';
import type { Project } from '../core/types';
import { yieldToPage } from '../core/yield-to-page';
import { tagVp9KeyFrame, VP9_BT709 } from '../media/colour-tags';
import { type LoadedScene, SceneLoader } from '../playback/scene-loader';
import { damagedParts, describeDamage } from './damage';
import { ContextLostError, ExportError } from './errors';
import { CONTAINERS } from './formats';
import type { OutputFile } from './output-file';
import { SpeedMeter } from './pacing';
import type { ExportPlan } from './preflight';
import { outputColorSpace, YuvConverter } from './yuv-converter';

export interface ExportDeps {
  media: Pick<MediaService, 'status' | 'problem' | 'damage' | 'createFrameSource' | 'openAudio'>;
  createCompositor(canvas: OffscreenCanvas): Compositor;
}

const PROGRESS_INTERVAL = 100;
/** Milliseconds of work after which the page gets a turn. */
const WORK_SLICE = 30;
/** Decoders of clips that appear within this many frames are opened beforehand. */
const LOOK_AHEAD = 20;
const KEY_FRAME_SECONDS = 2;
/** The sound is kept at least this far ahead of the picture, so that the muxer never has to hold back frames. */
const AUDIO_LEAD = 1;
/** Pieces in which sound goes to the encoder. */
const AUDIO_PIECE = 0.5;
/** A graphics driver that restarts normally gives the context back within a second or two. */
const CONTEXT_WAIT = 10_000;

/** Rejects as soon as the signal is aborted, whatever `work` is still doing. */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason as Error);
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * Writes frames [plan.from, plan.to) with their sound and finalises the file; returns its MIME type. Everything it
 * opened is closed again when it returns or throws.
 */
export async function renderTimeline(
  project: Project, plan: ExportPlan, file: OutputFile, onProgress: (p: ExportProgress) => void, signal: AbortSignal,
  deps: ExportDeps,
  /** Factor for the finished mix. */
  gain = 1,
): Promise<string> {
  const { options, from, to } = plan;
  const { fps } = project.settings;
  const totalFrames = to - from;
  const seconds = framesToSeconds(totalFrames, fps);
  const output = new Output({
    format: CONTAINERS[options.container].create({
      inMemory: file.inMemory,
      expectedBytes: (options.audio?.codec === 'pcm-s16' ? seconds * plan.sampleRate * 4 : 0),
    }),
    target: file.target,
  });
  // A failure of one part stops the other one too.
  const stop = new AbortController();
  const combined = AbortSignal.any([signal, stop.signal]);
  const drawn = (options.subtitles ?? 'picture') === 'picture' ? project : { ...project, subtitles: undefined };
  const video = options.video ? new VideoPart(drawn, plan, options.video, deps) : null;
  const audio = options.audio ? new AudioPart(project, plan, options.audio, deps, gain) : null;
  if (video) output.addVideoTrack(video.source, { frameRate: fpsValue(fps) });
  if (audio) output.addAudioTrack(audio.source);
  const cues = options.subtitles === 'track' ? cuesOf(project.subtitles?.items ?? [], fps, { from, to }) : [];
  // The muxer learns what the track holds from its first text, so without any there is no track.
  const subtitles = cues.length > 0 ? new TextSubtitleSource('webvtt') : null;
  if (subtitles) output.addSubtitleTrack(subtitles);

  const speed = new SpeedMeter();
  let reported = 0;
  let sliceStart = performance.now();
  const between = async (frame: number): Promise<void> => {
    combined.throwIfAborted();
    const now = performance.now();
    if (now - reported >= PROGRESS_INTERVAL) {
      reported = now;
      onProgress({ phase: 'rendering', frame, totalFrames, speed: speed.add(frame) });
    }
    if (now - sliceStart >= WORK_SLICE) {
      await yieldToPage();
      sliceStart = performance.now();
    }
  };

  const work = async (): Promise<void> => {
    await output.start();
    if (subtitles) {
      // All at once and closed: the muxer puts them in their place, and never waits for this track.
      await subtitles.add(formatSubtitles(cues, 'vtt'));
      subtitles.close();
    }
    if (video) {
      for (let i = 0; i < totalFrames; i++) {
        while (audio && !audio.done && audio.position < framesToSeconds(i, fps) + AUDIO_LEAD) await audio.next(combined);
        await video.next(combined);
        await between(i + 1);
      }
    }
    while (audio && !audio.done) {
      await audio.next(combined);
      if (!video) await between(Math.min(totalFrames, Math.floor((audio.position * fps.num) / fps.den)));
      else combined.throwIfAborted();
    }
  };

  try {
    onProgress({ phase: 'rendering', frame: 0, totalFrames, speed: 0 });
    await abortable(work(), signal);
    onProgress({ phase: 'finalising', frame: totalFrames, totalFrames, speed: speed.add(totalFrames) });
    await abortable(output.finalize(), signal);
    return await output.getMimeType();
  } catch (error) {
    stop.abort();
    file.abandon();
    video?.dispose();
    audio?.dispose();
    await output.cancel().catch(() => {});
    throw error;
  } finally {
    video?.dispose();
    audio?.dispose();
  }
}

/** Draws the timeline frame by frame and feeds the video encoder. */
class VideoPart {
  readonly source: VideoSampleSource;
  private readonly compositor: Compositor;
  private readonly canvas: OffscreenCanvas;
  private readonly converter: YuvConverter;
  private readonly loader: SceneLoader;
  private index = 0;
  private upcoming: ReturnType<SceneLoader['load']> | null = null;
  private sample: VideoSample | null = null;
  private disposed = false;

  constructor(
    private readonly project: Project, private readonly plan: ExportPlan, config: NonNullable<ExportOptions['video']>,
    private readonly deps: ExportDeps,
  ) {
    this.canvas = new OffscreenCanvas(config.width, config.height);
    const colorSpace = outputColorSpace(config.codec);
    this.converter = new YuvConverter(config.width, config.height, colorSpace);
    this.compositor = deps.createCompositor(this.canvas);
    this.compositor.setSize(config.width, config.height);
    this.loader = new SceneLoader(deps.media.createFrameSource());
    this.source = new VideoSampleSource({
      codec: config.codec,
      quality: new Quality({ bitrate: config.bitrate }),
      keyFrameInterval: KEY_FRAME_SECONDS,
      latencyMode: 'quality',
      alpha: 'discard',
      // Some encoders leave out part of the colour description, and players then guess. Many of those believe a VP9 frame
      // rather than the file around it. The muxer reads the packet and its description after this call.
      onEncodedPacket(packet, meta) {
        if (meta?.decoderConfig) meta.decoderConfig.colorSpace = colorSpace;
        if (config.codec === 'vp9' && packet.type === 'key') tagVp9KeyFrame(packet.data, VP9_BT709);
      },
    });
  }

  async next(signal: AbortSignal): Promise<void> {
    const { fps } = this.project.settings;
    const { scene, frames } = await (this.upcoming ?? this.load(this.index));
    this.upcoming = null;
    // Time stamps are worked out from the frame number every time: adding up durations would drift.
    const timestamp = framesToSeconds(this.index, fps);
    const duration = framesToSeconds(1, fps);
    const frame = await this.draw({ scene, frames }, Math.round(timestamp * 1e6), Math.round(duration * 1e6), signal);
    this.sample = new VideoSample(frame, { timestamp, duration });
    this.index++;
    if (this.index < this.plan.to - this.plan.from) {
      // Decoding goes on while the encoder works.
      this.upcoming = this.load(this.index);
      this.upcoming.catch(() => {});
    }
    try {
      await this.source.add(this.sample);
    } finally {
      this.closeSample();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.closeSample();
    this.loader.dispose();
    this.compositor.dispose();
    this.converter.dispose();
  }

  private async load(index: number): ReturnType<SceneLoader['load']> {
    const missing: string[] = [];
    const result = await this.loader.load(this.project, this.plan.from + index, {
      lookAhead: LOOK_AHEAD,
      onMissing: (assetId, time) => {
        missing.push(`“${this.project.assets[assetId]?.name ?? assetId}” at ${time.toFixed(2)} s`);
      },
    });
    if (missing.length > 0 && !this.disposed) {
      const { from, to, options } = this.plan;
      const damage = damagedParts(this.project, from, to, { ...options, audio: null }, this.deps.media);
      throw new ExportError(describeDamage(this.project, damage) ?? `The picture of ${missing.join(' and ')} could not be read. Check the file, or remove the clip.`);
    }
    return result;
  }

  /** Draws once more if the graphics driver restarted in the middle: a half-drawn frame must not end up in the file. */
  private async draw({ scene, frames }: Pick<LoadedScene, 'scene' | 'frames'>, timestamp: number, duration: number, signal: AbortSignal): Promise<VideoFrame> {
    for (let attempt = 1; ; attempt++) {
      if (this.compositor.contextLost) await this.contextBack(signal);
      signal.throwIfAborted();
      let frame: VideoFrame | null = null;
      try {
        this.compositor.render(scene, frames);
        // In the same task as the drawing: the canvas is empty afterwards.
        frame = this.converter.convert(this.canvas, timestamp, duration);
        if (!this.compositor.contextLost) return frame;
        frame.close();
      } catch (error) {
        // The loss is announced a moment after the first call that fails because of it.
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (!this.compositor.contextLost && !(error instanceof ContextLostError)) throw error;
      }
      if (attempt >= 3) throw new ContextLostError();
    }
  }

  private async contextBack(signal: AbortSignal): Promise<void> {
    const start = performance.now();
    while (this.compositor.contextLost) {
      if (performance.now() - start > CONTEXT_WAIT) throw new ContextLostError();
      signal.throwIfAborted();
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  private closeSample(): void {
    this.sample?.close();
    this.sample = null;
  }
}

/** Renders the mix in chunks and feeds the audio encoder. */
class AudioPart {
  readonly source: AudioSampleSource;
  /** Seconds of sound handed to the encoder. */
  position = 0;
  done = false;
  private readonly mix: MixRenderer;
  private upcoming: ReturnType<MixRenderer['next']>;

  constructor(
    private readonly project: Project, private readonly plan: ExportPlan, config: NonNullable<ExportOptions['audio']>,
    private readonly deps: ExportDeps, private readonly gain: number,
  ) {
    const { fps } = project.settings;
    this.mix = new MixRenderer(
      project, deps.media, plan.sampleRate, framesToSeconds(plan.from, fps), framesToSeconds(plan.to, fps),
    );
    this.source = new AudioSampleSource(config.codec === 'pcm-s16'
      ? { codec: config.codec }
      : { codec: config.codec, quality: new Quality({ bitrate: config.bitrate }) });
    this.upcoming = this.prefetch();
  }

  async next(signal: AbortSignal): Promise<void> {
    const chunk = await this.upcoming;
    this.checkFiles();
    if (!chunk) {
      this.done = true;
      this.source.close();
      return;
    }
    signal.throwIfAborted();
    this.upcoming = this.prefetch();
    const { sampleRate } = this.plan;
    const { start, left, right } = chunk;
    const piece = Math.round(AUDIO_PIECE * sampleRate);
    for (let at = 0; at < left.length; at += piece) {
      const count = Math.min(piece, left.length - at);
      const data = new Float32Array(count * 2);
      data.set(left.subarray(at, at + count));
      data.set(right.subarray(at, at + count), count);
      if (this.gain !== 1) for (let i = 0; i < data.length; i++) data[i]! *= this.gain;
      const sample = new AudioSample({
        data, format: 'f32-planar', numberOfChannels: 2, sampleRate, timestamp: (start + at) / sampleRate,
      });
      try {
        await this.source.add(sample);
      } finally {
        sample.close();
      }
      signal.throwIfAborted();
    }
    this.position = (start + left.length) / sampleRate;
  }

  dispose(): void {
    this.mix.dispose();
  }

  /** A file that breaks off halfway gives silence from there on, and is then marked as faulty or damaged. */
  private checkFiles(): void {
    const { from, to, options } = this.plan;
    const damage = describeDamage(this.project, damagedParts(this.project, from, to, { ...options, video: null }, this.deps.media));
    if (damage) throw new ExportError(damage);
    for (const id of this.mix.assetIds) {
      if (this.deps.media.status(id) === 'ready') continue;
      const name = this.project.assets[id]?.name ?? id;
      throw new ExportError(`The sound of “${name}” could not be read completely. ${this.deps.media.problem(id) ?? ''}`.trim());
    }
  }

  private prefetch(): ReturnType<MixRenderer['next']> {
    const chunk = this.mix.next();
    // Reported when it is this chunk's turn, or not at all after a cancel.
    chunk.catch(() => {});
    return chunk;
  }
}
