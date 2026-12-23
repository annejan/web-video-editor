import { effectDef } from '../core/effect-defs';
import type { Animated, EffectInstance, Rational } from '../core/types';
import { Automation, parameterCurve, type Curve } from './automation';

/** The look-ahead of a DynamicsCompressorNode, the same in every browser engine. */
export function compressorLatency(sampleRate: number): number {
  return Math.floor(0.006 * sampleRate) / sampleRate;
}

/**
 * Firefox stops running a compressor while its input is silent: the last 6 ms stay in its delay line until the next
 * sound begins. It also starts afresh, slowly, when the number of channels changes. A fixed number of channels and a
 * signal of -180 dB avoid both. Returns the function that ends the signal.
 */
export function keepRunning(ctx: BaseAudioContext, node: DynamicsCompressorNode, channels: number): () => void {
  node.channelCount = channels;
  node.channelCountMode = 'explicit';
  const source = ctx.createConstantSource();
  source.offset.value = 1e-9;
  source.connect(node);
  source.start();
  return () => {
    source.stop();
    source.disconnect();
  };
}

const dbToGain = (db: number) => 10 ** (db / 20);

/**
 * A DynamicsCompressorNode adds make-up gain of its own that cannot be switched off. This factor takes it out
 * again. Valid for knee 0: full scale comes out at threshold + -threshold / ratio decibels, and the node applies
 * that to the power of -0.6.
 */
export function cancelAutoMakeup(threshold: number, ratio: number): number {
  return dbToGain(threshold - threshold / ratio) ** 0.6;
}

export interface EffectStage {
  input: AudioNode;
  output: AudioNode;
  /** Seconds between a sample going in and coming out. */
  latency: number;
  /** The parameters to automate and what drives them. */
  bindings(effect: EffectInstance): { param: AudioParam; curve: Curve }[];
  dispose?(): void;
}

type StageFactory = (ctx: BaseAudioContext, channels: number) => Omit<EffectStage, 'bindings'> & {
  bindings(curve: (keys: string[], value?: (numbers: number[]) => number) => Curve): { param: AudioParam; curve: Curve }[];
};

function filter(ctx: BaseAudioContext, type: BiquadFilterType, frequency: number, q: number): BiquadFilterNode {
  const node = ctx.createBiquadFilter();
  node.type = type;
  node.frequency.value = frequency;
  node.Q.value = q;
  return node;
}

/** For high-pass and low-pass filters Q is in decibels; this is the flattest (Butterworth) response. */
const BUTTERWORTH_Q = 20 * Math.log10(Math.SQRT1_2);

const cutoffFilter = (type: 'highpass' | 'lowpass'): StageFactory => (ctx) => {
  const node = filter(ctx, type, type === 'highpass' ? 20 : 20000, BUTTERWORTH_Q);
  return { input: node, output: node, latency: 0, bindings: (curve) => [{ param: node.frequency, curve: curve(['frequency']) }] };
};

const FACTORIES: Record<string, StageFactory> = {
  eq(ctx) {
    const low = filter(ctx, 'lowshelf', 250, 1);
    const mid = filter(ctx, 'peaking', 1000, 0.6);
    const high = filter(ctx, 'highshelf', 4000, 1);
    low.connect(mid).connect(high);
    return {
      input: low,
      output: high,
      latency: 0,
      bindings: (curve) => [
        { param: low.gain, curve: curve(['low']) },
        { param: mid.gain, curve: curve(['mid']) },
        { param: high.gain, curve: curve(['high']) },
      ],
    };
  },
  highpass: cutoffFilter('highpass'),
  lowpass: cutoffFilter('lowpass'),
  compressor(ctx, channels) {
    const node = ctx.createDynamicsCompressor();
    const gain = ctx.createGain();
    node.knee.value = 0;
    node.connect(gain);
    const seconds = ([ms]: number[]) => ms! / 1000;
    return {
      input: node,
      output: gain,
      latency: compressorLatency(ctx.sampleRate),
      dispose: keepRunning(ctx, node, channels),
      bindings: (curve) => [
        { param: node.threshold, curve: curve(['threshold']) },
        { param: node.ratio, curve: curve(['ratio']) },
        { param: node.attack, curve: curve(['attack'], seconds) },
        { param: node.release, curve: curve(['release'], seconds) },
        {
          param: gain.gain,
          curve: curve(['makeup', 'threshold', 'ratio'], ([makeup, threshold, ratio]) =>
            dbToGain(makeup!) * cancelAutoMakeup(threshold!, ratio!)),
        },
      ],
    };
  },
};

/** Null for an effect this version does not know; the sound then passes unchanged. */
export function createEffectStage(
  ctx: BaseAudioContext, type: string, channels: number, clipStartFrame: number, fps: Rational,
): EffectStage | null {
  const def = effectDef(type);
  const factory = FACTORIES[type];
  if (!def || !factory) return null;
  const stage = factory(ctx, channels);
  return {
    ...stage,
    bindings: (effect) => stage.bindings((keys, value = ([v]) => v!) => {
      const defs = keys.map((key) => def.params.find((p) => p.key === key)!);
      const params = defs.map((p): Animated => effect.params[p.key] ?? { value: p.default, keyframes: [] });
      return parameterCurve(params, clipStartFrame, fps, (numbers) =>
        value(numbers.map((v, i) => Math.min(defs[i]!.max, Math.max(defs[i]!.min, v)))));
    }),
  };
}

export function connectBindings(stage: EffectStage, effect: EffectInstance, offset: number): Automation[] {
  return stage.bindings(effect).map(({ param, curve }) => new Automation(param, curve, offset));
}

/** Seconds until an effect has forgotten where the sound before it began. */
export function settlingTime(effects: readonly EffectInstance[]): number {
  let time = 0.5;
  for (const effect of effects) {
    if (effect.type !== 'compressor') continue;
    const release = effect.params['release'];
    const longest = release ? Math.max(release.value, ...release.keyframes.map((k) => k.value)) : 200;
    time = Math.max(time, 0.5 + (4 * longest) / 1000);
  }
  return time;
}
