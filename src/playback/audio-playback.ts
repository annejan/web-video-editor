import { BlockCache, chainShape, compressorLatency, createStream, Mix, type SampleStream, SegmentChain } from '../audio';
import type { AudioReader, AudioSegment, MediaService } from '../core/contracts';
import { evaluateAudio } from '../core/evaluate';
import type { Project } from '../core/types';

/** Seconds of sound kept scheduled. Enough for a background tab, whose timers run once a second. */
const HORIZON = 1.6;
const BLOCK = 0.4;
const PUMP_INTERVAL = 80;
/** Lead between deciding on a context time and sound starting there. */
const LEAD = 0.06;
/** Playback starts without waiting longer than this for the sound device. Some take seconds to wake up. */
const DEVICE_TIMEOUT = 500;
/** Playback starts without waiting longer than this for sound to be decoded. */
const PREROLL_TIMEOUT = 1000;
const EDGE_FADE = 0.008;
/**
 * Firefox on Linux may not be asked for the latency: at the first read it asks the sound system, and if its own sound
 * thread wants to go on at that moment, the two wait for each other and the page hangs for good.
 */
const LATENCY_HANGS = /X11;.*Firefox\//.test(navigator.userAgent);
/** Seconds that it reported for ordinary outputs, when it did not hang. */
const USUAL_LATENCY = 0.03;

interface Voice {
  segment: AudioSegment;
  shape: string;
  settings: string;
  reader: AudioReader | null;
  stream: SampleStream | null;
  chain: SegmentChain | null;
  /** Next timeline sample to schedule. */
  next: number;
  /** Decoded ahead of the start of playback. */
  ready: { from: number; samples: Float32Array<ArrayBuffer>[] } | null;
  busy: boolean;
  done: boolean;
  /** The voice this one takes over from, once it can sound. */
  replaces: Voice | null;
}

const settingsOf = (s: AudioSegment) => JSON.stringify([s.gain, s.pan, s.effects]);
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Plays the timeline's sound at normal speed, and is the clock while it does. */
export class AudioPlayback {
  private ctx: AudioContext | null = null;
  private analysers: AnalyserNode[] = [];
  private monitor: GainNode | null = null;
  private bus: GainNode | null = null;
  private mix: Mix | null = null;
  private volume = 1;
  private silent = false;
  private voices = new Map<string, Voice>();
  private readonly stretched = new BlockCache();
  /** context sample = timeline sample + shift */
  private shift = 0;
  private project: Project | null = null;
  private segments: AudioSegment[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private suspendTimer: ReturnType<typeof setTimeout> | null = null;
  /** suspend() was called. The context goes on saying that it is running until the device has really stopped. */
  private suspended = false;
  private session = 0;
  private changed = false;

  constructor(private readonly media: Pick<MediaService, 'openAudio'>) {}

  get running(): boolean {
    return this.timer !== null;
  }

  /**
   * Starts sound at `from` timeline seconds. Resolves when it is under way, or to false if there is no working
   * audio output (or another start or stop came in between); the caller then keeps time itself. `ready` holds the
   * start back until the first picture is there too.
   */
  async start(project: Project, from: number, ready: Promise<void>): Promise<boolean> {
    this.halt();
    const session = ++this.session;
    // Before any wait: update() may bring a newer one at any moment from here on.
    this.project = project;
    const ctx = await this.open(project.settings.sampleRate);
    if (!ctx || session !== this.session) return false;

    const rate = ctx.sampleRate;
    const first = Math.round(from * rate);
    this.bus = this.createBus(ctx);
    this.mix = new Mix(ctx, this.bus);
    const opened = this.project;
    this.segments = evaluateAudio(opened);
    this.applyTrackVolumes(false);
    const voices: Voice[] = [];
    for (const segment of this.segments) {
      if (segment.end * rate > first && segment.start * rate < first + HORIZON * rate) {
        const voice = this.createVoice(segment, first);
        this.voices.set(segment.key, voice);
        voices.push(voice);
      }
    }
    await Promise.race([Promise.all(voices.map((v) => this.preload(v))), delay(PREROLL_TIMEOUT)]);
    await ready;
    if (session !== this.session) return false;

    if (this.project !== opened) {
      // Edited while the sound was being opened.
      this.applyTrackVolumes(false);
      this.changed = true;
    }
    this.shift = Math.ceil((ctx.currentTime + LEAD) * rate) - first;
    this.timer = setInterval(() => this.pump(), PUMP_INTERVAL);
    this.pump();
    return true;
  }

  /** After a start() in vain: calls `then` once the sound device is there after all, which may be never. */
  whenAwake(then: () => void): void {
    this.ctx?.resume().then(then, () => {});
  }

  /** Timeline seconds now leaving the loudspeaker. */
  time(): number {
    const { ctx } = this;
    if (!ctx) return 0;
    const output = (LATENCY_HANGS ? USUAL_LATENCY : ctx.outputLatency) || ctx.baseLatency || 0;
    return ctx.currentTime - output - compressorLatency(ctx.sampleRate) - this.shift / ctx.sampleRate;
  }

  /** Timeline seconds that the sound device has taken so far. Null when there is no sound. */
  sent(): number | null {
    const { ctx } = this;
    return ctx && this.running ? ctx.currentTime - this.shift / ctx.sampleRate : null;
  }

  /** Adopts an edited project while playing. Sound that did not change plays on undisturbed. */
  update(project: Project): void {
    if (project === this.project) return;
    this.project = project;
    if (!this.running) return;
    this.applyTrackVolumes(true);
    this.changed = true;
  }

  /** Opens files again that could not be read before, or that were replaced. */
  retry(): void {
    this.stretched.clear();
    for (const voice of this.voices.values()) {
      if (voice.done && !voice.reader) voice.done = false;
    }
  }

  stop(): void {
    this.session++;
    this.halt();
    // An idle context still keeps the audio device busy.
    if (this.suspendTimer !== null) clearTimeout(this.suspendTimer);
    this.suspendTimer = setTimeout(() => {
      this.suspended = true;
      void this.ctx?.suspend().catch(() => {});
    }, 5000);
  }

  setVolume(volume: number): void {
    this.volume = volume;
    this.applyVolume();
  }

  /** Nothing is heard, whatever the volume. The clock and the meters go on. */
  setSilent(silent: boolean): void {
    this.silent = silent;
    this.applyVolume();
  }

  /** Peaks of the mix, before the monitor volume. */
  levels(): [number, number] {
    if (!this.running) return [0, 0];
    return this.analysers.map((analyser) => {
      const data = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(data);
      let peak = 0;
      for (const v of data) peak = Math.max(peak, Math.abs(v));
      return Math.min(1, peak);
    }) as [number, number];
  }

  dispose(): void {
    this.stop();
    if (this.suspendTimer !== null) clearTimeout(this.suspendTimer);
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }

  private async open(sampleRate: number): Promise<AudioContext | null> {
    if (this.suspendTimer !== null) clearTimeout(this.suspendTimer);
    this.suspendTimer = null;
    if (!this.ctx) {
      if (typeof AudioContext === 'undefined') return null;
      try {
        // The project's rate, so that preview and export work on the same samples.
        this.ctx = new AudioContext({ sampleRate });
      } catch {
        try {
          this.ctx = new AudioContext();
        } catch {
          return null;
        }
      }
    }
    const { ctx } = this;
    // Without an output device, or before the first click on the page, resume() can wait for ever.
    if (ctx.state !== 'running' || this.suspended) {
      const awake = await Promise.race([ctx.resume().then(() => true, () => false), delay(DEVICE_TIMEOUT).then(() => false)]);
      if (!awake) return null;
      this.suspended = false;
    }
    return ctx.state === 'running' ? ctx : null;
  }

  /** Where one run of playback ends: the meters, and the monitor volume. */
  private createBus(ctx: AudioContext): GainNode {
    if (!this.monitor) {
      this.monitor = ctx.createGain();
      this.monitor.gain.value = this.silent ? 0 : this.volume;
      this.monitor.connect(ctx.destination);
    }
    const bus = ctx.createGain();
    const splitter = ctx.createChannelSplitter(2);
    this.analysers = [0, 1].map((channel) => {
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      splitter.connect(analyser, channel);
      return analyser;
    });
    bus.connect(splitter);
    bus.connect(this.monitor);
    return bus;
  }

  private applyVolume(): void {
    if (this.monitor && this.ctx) this.monitor.gain.setTargetAtTime(this.silent ? 0 : this.volume, this.ctx.currentTime, 0.01);
  }

  private applyTrackVolumes(glide: boolean): void {
    for (const track of this.project!.tracks) {
      if (track.kind === 'audio') this.mix!.setTrackVolume(track.id, track.volume, glide);
    }
  }

  private halt(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.changed = false;
    const { ctx, bus, mix } = this;
    const voices = [...this.voices.values()];
    this.voices.clear();
    for (const voice of voices) this.closeStream(voice);
    if (ctx && bus) {
      bus.gain.setTargetAtTime(0, ctx.currentTime, EDGE_FADE / 4);
      setTimeout(() => {
        for (const voice of voices) this.disposeChains(voice);
        mix?.dispose();
        bus.disconnect();
      }, 60);
    }
    this.bus = null;
    this.mix = null;
  }

  private createVoice(segment: AudioSegment, from: number): Voice {
    const start = Math.round(segment.start * this.ctx!.sampleRate);
    return {
      segment, shape: chainShape(segment), settings: settingsOf(segment), reader: null, stream: null, chain: null,
      next: Math.max(from, start), ready: null, busy: false, done: false, replaces: null,
    };
  }

  private async preload(voice: Voice): Promise<void> {
    if (voice.busy || voice.done) return;
    voice.busy = true;
    try {
      const from = voice.next;
      const samples = await this.decode(voice, from);
      if (samples) voice.ready = { from, samples };
    } finally {
      voice.busy = false;
    }
  }

  /** Null when the voice has nothing (more) to play. */
  private async decode(voice: Voice, from: number): Promise<Float32Array<ArrayBuffer>[] | null> {
    const rate = this.ctx!.sampleRate;
    try {
      if (!voice.stream) {
        const reader = await this.media.openAudio(voice.segment.assetId);
        if (!reader || this.voices.get(voice.segment.key) !== voice) {
          reader?.dispose();
          voice.done = true;
          return null;
        }
        voice.reader = reader;
        voice.stream = createStream(reader, voice.segment, rate, this.stretched);
      }
      const { stream } = voice;
      const to = Math.min(stream.end, from + Math.round(BLOCK * rate));
      if (to <= from) {
        voice.done = true;
        return null;
      }
      const samples = await stream.render(from, to);
      stream.release(to);
      return samples;
    } catch (error) {
      // One unreadable file must not stop the rest of the mix.
      if (this.voices.get(voice.segment.key) === voice) console.warn(`Sound of “${voice.segment.key}” stopped:`, error);
      voice.done = true;
      return null;
    }
  }

  private pump(): void {
    const { ctx } = this;
    if (!ctx || !this.mix) return;
    const rate = ctx.sampleRate;
    if (this.changed) this.applyChanges();
    const now = Math.ceil(ctx.currentTime * rate) - this.shift;
    const horizon = now + HORIZON * rate;
    for (const segment of this.segments) {
      if (this.voices.has(segment.key) || segment.end * rate <= now || segment.start * rate >= horizon) continue;
      this.voices.set(segment.key, this.createVoice(segment, now));
    }
    for (const [key, voice] of this.voices) {
      if (voice.segment.end * rate < now - rate / 4) {
        this.voices.delete(key);
        this.closeStream(voice);
        this.disposeChains(voice);
      } else if (!voice.busy && !voice.done && voice.next < horizon) {
        void this.fill(voice, this.session);
      }
    }
  }

  private async fill(voice: Voice, session: number): Promise<void> {
    voice.busy = true;
    try {
      while (!voice.done && session === this.session && this.voices.get(voice.segment.key) === voice) {
        const { ctx, mix } = this;
        if (!ctx || !mix || voice.next >= ctx.currentTime * ctx.sampleRate - this.shift + HORIZON * ctx.sampleRate) break;
        const block = voice.ready ?? { from: voice.next, samples: await this.decode(voice, voice.next) };
        voice.ready = null;
        if (!block.samples || session !== this.session || this.voices.get(voice.segment.key) !== voice) break;
        this.schedule(voice, block.from, block.samples);
      }
    } finally {
      voice.busy = false;
    }
  }

  private schedule(voice: Voice, from: number, samples: Float32Array<ArrayBuffer>[]): void {
    const ctx = this.ctx!;
    const rate = ctx.sampleRate;
    const length = samples[0]!.length;
    voice.next = from + length;
    const fresh = !voice.chain;
    voice.chain ??= new SegmentChain(this.mix!, voice.segment, this.project!.settings.fps, samples.length, this.shift);
    // Decoding was too slow: leave out what should have sounded already rather than playing it late.
    const earliest = Math.ceil((ctx.currentTime + 0.01) * rate);
    const skip = Math.max(0, voice.chain.earliest(earliest) - from);
    if (skip >= length) {
      // Continue where the clock will be instead of decoding on behind it.
      if (skip > length + rate / 2) voice.next = from + skip + Math.round(LEAD * rate);
      return;
    }
    const begin = from + skip;
    if (voice.replaces || skip > 0) {
      const at = (begin + this.shift) / rate;
      if (fresh) voice.chain.fadeIn(at, EDGE_FADE);
      if (voice.replaces) this.retire(voice.replaces, at);
      voice.replaces = null;
    }
    voice.chain.play(skip > 0 ? samples.map((s) => s.subarray(skip)) : samples, begin);
  }

  private applyChanges(): void {
    this.changed = false;
    const ctx = this.ctx!;
    const rate = ctx.sampleRate;
    this.segments = evaluateAudio(this.project!);
    const byKey = new Map(this.segments.map((s) => [s.key, s]));
    const now = ctx.currentTime * rate - this.shift;
    for (const [key, voice] of [...this.voices]) {
      const segment = byKey.get(key);
      if (!segment || segment.end * rate <= now || segment.start * rate >= now + 2 * HORIZON * rate) {
        this.voices.delete(key);
        this.retire(voice, ctx.currentTime);
        continue;
      }
      if (segment === voice.segment) continue;
      const shape = chainShape(segment);
      if (shape !== voice.shape) {
        const next = this.createVoice(segment, Math.ceil(now + LEAD * 2 * rate));
        // The old sound goes on until the new one is decoded.
        next.replaces = voice.chain ? voice : voice.replaces;
        if (next.replaces !== voice) this.retire(voice, ctx.currentTime);
        else this.closeStream(voice);
        this.voices.set(key, next);
        if (segment.start * rate > now && voice.chain) {
          this.retire(voice, ctx.currentTime);
          next.replaces = null;
        }
        continue;
      }
      const settings = settingsOf(segment);
      voice.segment = segment;
      if (settings === voice.settings) continue;
      voice.settings = settings;
      voice.chain?.update(segment, Math.ceil(now + 0.01 * rate));
    }
  }

  private retire(voice: Voice, at: number): void {
    this.closeStream(voice);
    if (voice.replaces) this.retire(voice.replaces, at);
    voice.replaces = null;
    const { chain } = voice;
    if (!chain) return;
    chain.fadeOut(at, EDGE_FADE);
    setTimeout(() => chain.dispose(), Math.max(0, at - this.ctx!.currentTime) * 1000 + 100);
  }

  private disposeChains(voice: Voice): void {
    voice.chain?.dispose();
    if (voice.replaces) this.disposeChains(voice.replaces);
  }

  private closeStream(voice: Voice): void {
    voice.done = true;
    voice.stream?.dispose();
    voice.reader?.dispose();
    voice.stream = null;
    voice.reader = null;
  }
}
