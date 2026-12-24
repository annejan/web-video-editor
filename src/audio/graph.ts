import type { AudioSegment } from '../core/contracts';
import type { Rational } from '../core/types';
import { Automation, constantCurve, pointCurve } from './automation';
import { cancelAutoMakeup, compressorLatency, connectBindings, createEffectStage, type EffectStage, keepRunning } from './effects';

const LIMIT_THRESHOLD = -1.5;
const LIMIT_RATIO = 20;
/** What the limiter lets through above this is bent smoothly towards full scale. */
const CLIP_KNEE = 0.95;
/** The largest input of the soft clipper, 12 dB over full scale. A limited signal stays far below it. */
const CLIP_RANGE = 4;

function softClipCurve(): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(8193);
  const middle = (curve.length - 1) / 2;
  for (let i = 0; i < curve.length; i++) {
    const x = ((i - middle) / middle) * CLIP_RANGE;
    const over = Math.abs(x) - CLIP_KNEE;
    curve[i] = over <= 0 ? x : Math.sign(x) * (CLIP_KNEE + (1 - CLIP_KNEE) * Math.tanh(over / (1 - CLIP_KNEE)));
  }
  return curve;
}

/** Track gains, sum and limiter: segment chains go in, the finished stereo mix comes out. Without the limiter, to measure. */
export class Mix {
  /** Seconds the limiter delays everything by. */
  readonly latency: number;
  private readonly sum: GainNode;
  private readonly tracks = new Map<string, GainNode>();
  private readonly stopIdleSignal: () => void = () => {};

  constructor(readonly ctx: BaseAudioContext, destination: AudioNode, limited = true) {
    this.latency = limited ? compressorLatency(ctx.sampleRate) : 0;
    const sum = ctx.createGain();
    sum.channelCount = 2;
    sum.channelCountMode = 'explicit';
    this.sum = sum;
    if (!limited) {
      sum.connect(destination);
      return;
    }
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = LIMIT_THRESHOLD;
    limiter.knee.value = 0;
    limiter.ratio.value = LIMIT_RATIO;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.12;
    const drive = ctx.createGain();
    drive.gain.value = cancelAutoMakeup(LIMIT_THRESHOLD, LIMIT_RATIO) / CLIP_RANGE;
    const clip = ctx.createWaveShaper();
    clip.curve = softClipCurve();
    sum.connect(limiter).connect(drive).connect(clip).connect(destination);
    this.stopIdleSignal = keepRunning(ctx, limiter, 2);
  }

  dispose(): void {
    this.stopIdleSignal();
    this.sum.disconnect();
  }

  track(id: string): GainNode {
    let node = this.tracks.get(id);
    if (!node) {
      node = this.ctx.createGain();
      node.connect(this.sum);
      this.tracks.set(id, node);
    }
    return node;
  }

  /** `glide`: change without a click while playing. */
  setTrackVolume(id: string, volume: number, glide: boolean): void {
    const { gain } = this.track(id);
    if (glide) gain.setTargetAtTime(volume, this.ctx.currentTime, 0.01);
    else gain.value = volume;
  }
}

/** What cannot change without building the chain anew. */
export function chainShape(segment: AudioSegment): string {
  return JSON.stringify([
    segment.trackId, segment.assetId, segment.start, segment.end, segment.sourceIn, segment.speed,
    segment.reversed, segment.keepPitch, segment.clipStartFrame, segment.effects.map((e) => [e.id, e.type]), hasPan(segment),
  ]);
}

const hasPan = (segment: AudioSegment) => segment.pan.some((p) => p.gain !== 0);

/**
 * One segment: samples, then effects, volume, pan and the track's gain. Timeline sample n leaves the chain at
 * context sample n + shift, whatever delay the effects have: the samples go in earlier by that much.
 */
export class SegmentChain {
  private readonly input: AudioNode;
  private readonly edge: GainNode;
  private readonly stages: { stage: EffectStage; id: string; automations: Automation[] }[] = [];
  private readonly gain: Automation;
  private readonly pan: Automation | null = null;
  private readonly latencySamples: number;
  private readonly sources = new Set<AudioBufferSourceNode>();

  constructor(
    private readonly mix: Mix,
    segment: AudioSegment,
    fps: Rational,
    channels: number,
    private readonly shift: number,
  ) {
    const { ctx } = mix;
    for (const effect of segment.effects) {
      const stage = createEffectStage(ctx, effect.type, channels, segment.clipStartFrame, fps);
      if (stage) this.stages.push({ stage, id: effect.id, automations: [] });
    }
    // Automation of a stage has to run ahead by the delay between it and the end of the chain.
    let ahead = 0;
    for (const entry of [...this.stages].reverse()) {
      ahead += entry.stage.latency;
      const effect = segment.effects.find((e) => e.id === entry.id)!;
      entry.automations = connectBindings(entry.stage, effect, shift / ctx.sampleRate - ahead + entry.stage.latency);
    }
    this.latencySamples = Math.round(ahead * ctx.sampleRate);

    const gain = ctx.createGain();
    this.gain = new Automation(gain.gain, pointCurve(segment.gain, 1), shift / ctx.sampleRate);
    this.edge = ctx.createGain();
    if (hasPan(segment)) {
      const panner = ctx.createStereoPanner();
      this.pan = new Automation(panner.pan, pointCurve(segment.pan, 0), shift / ctx.sampleRate);
      gain.connect(panner).connect(this.edge);
      // The panner takes 3 dB off a mono source in the middle, a stereo one it leaves alone.
      if (channels === 1) this.edge.gain.value = Math.SQRT2;
    } else {
      gain.connect(this.edge);
    }
    this.edge.connect(mix.track(segment.trackId));

    let next: AudioNode = gain;
    for (const { stage } of [...this.stages].reverse()) {
      stage.output.connect(next);
      next = stage.input;
    }
    this.input = next;
  }

  /** First timeline sample that can still be played in time when the context is at sample `now`. */
  earliest(now: number): number {
    return now - this.shift + this.latencySamples;
  }

  /** Adds samples that start at timeline sample `from`, and the automation that goes with them. */
  play(channels: Float32Array<ArrayBuffer>[], from: number): void {
    const { ctx } = this.mix;
    const length = channels[0]!.length;
    if (length === 0) return;
    const at = from + this.shift - this.latencySamples;
    const skip = Math.max(0, -at);
    if (skip >= length) return;
    const buffer = ctx.createBuffer(channels.length, length - skip, ctx.sampleRate);
    channels.forEach((data, c) => buffer.copyToChannel(skip > 0 ? data.subarray(skip) : data, c));
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.input);
    source.onended = () => {
      source.disconnect();
      this.sources.delete(source);
    };
    this.sources.add(source);
    source.start((at + skip) / ctx.sampleRate);

    const t0 = from / ctx.sampleRate;
    const t1 = (from + length) / ctx.sampleRate;
    for (const { automations } of this.stages) for (const a of automations) a.extend(t0, t1);
    this.gain.extend(t0, t1);
    this.pan?.extend(t0, t1);
  }

  /** Takes over changed volume, pan and effect settings of a segment with the same `chainShape`. */
  update(segment: AudioSegment, now: number): void {
    const time = now / this.mix.ctx.sampleRate;
    this.gain.replace(pointCurve(segment.gain, 1), time);
    this.pan?.replace(segment.pan.length > 0 ? pointCurve(segment.pan, 0) : constantCurve(0), time);
    for (const { stage, id, automations } of this.stages) {
      const effect = segment.effects.find((e) => e.id === id);
      if (!effect) continue;
      stage.bindings(effect).forEach(({ curve }, i) => automations[i]!.replace(curve, time));
    }
  }

  /** Short ramps where a chain starts or stops in the middle of a sound. */
  fadeIn(at: number, seconds: number): void {
    const level = this.edge.gain.value;
    this.edge.gain.setValueAtTime(0, 0);
    this.edge.gain.setValueAtTime(0, at);
    this.edge.gain.linearRampToValueAtTime(level, at + seconds);
  }

  fadeOut(at: number, seconds: number): void {
    const { gain } = this.edge;
    gain.cancelScheduledValues(at);
    gain.setTargetAtTime(0, at, seconds / 4);
    for (const source of this.sources) source.stop(at + seconds * 2);
  }

  dispose(): void {
    for (const source of this.sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    this.sources.clear();
    for (const { stage } of this.stages) stage.dispose?.();
    this.edge.disconnect();
  }
}
