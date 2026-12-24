import type { Collected } from './collector.worklet';
// The browser needs an address for it, from our own origin.
import collectorUrl from './collector.worklet.ts?worker&url';
import { GapFinder } from './gaps';

/** A piece of sound from the microphone, as one channel. */
export interface Block {
  samples: Float32Array<ArrayBuffer>;
  /** When its first sample was picked up, in milliseconds of `performance.now()`. */
  time: number;
}

export interface Source {
  sampleRate: number;
  stop(): void;
}

/** Milliseconds that a microphone's sound takes to arrive, measured in Firefox on Linux, where the browser does not tell. */
const USUAL_LATENCY = 40;
/** Longer without sound from the microphone than this, in milliseconds, is a fault. */
const FIRST_SOUND_TIMEOUT = 5000;
/** Pieces of 10 ms or so that the browser keeps for a page that is busy. */
const WAITING_PIECES = 1000;
/** After more seconds than this without sound the computer has been asleep. */
const ASLEEP = 30;

type AudioProcessor = new (init: { track: MediaStreamTrack; maxBufferSize: number }) => { readable: ReadableStream<AudioData> };

const audioProcessor = (): AudioProcessor | undefined =>
  (globalThis as { MediaStreamTrackProcessor?: AudioProcessor }).MediaStreamTrackProcessor;

/** Milliseconds between a sound and its arrival in the page, as far as the browser tells. */
function latencyOf(track: MediaStreamTrack): number {
  const { stats } = track as { stats?: { latency?: number } };
  const { latency } = track.getSettings() as { latency?: number };
  if (stats?.latency) return stats.latency;
  return latency ? latency * 1000 : USUAL_LATENCY;
}

/** Starts to deliver the sound of a microphone. `onEnd` hears about it when no more will come, unless stop() was called. */
export async function openSource(track: MediaStreamTrack, onBlock: (block: Block) => void, onEnd: () => void): Promise<Source> {
  const Processor = audioProcessor();
  if (Processor) {
    try {
      return await openProcessor(new Processor({ track, maxBufferSize: WAITING_PIECES }), track, onBlock, onEnd);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      // This browser has it for pictures only.
    }
  }
  return openWorklet(track, onBlock, onEnd);
}

/**
 * Chromium's own way to the samples. They come with the time at which they were picked up, and as the microphone
 * delivers them: an AudioContext would run on the clock of the loudspeakers, and there Chromium drops or invents 10 ms
 * whenever the two clocks have grown that far apart.
 */
async function openProcessor(
  processor: { readable: ReadableStream<AudioData> }, track: MediaStreamTrack, onBlock: (block: Block) => void, onEnd: () => void,
): Promise<Source> {
  const reader = processor.readable.getReader();
  let sampleRate = 0;
  const gaps = new GapFinder();
  let stopped = false;

  /** False when it is of no use to go on. */
  const take = (data: AudioData): boolean => {
    const now = performance.now();
    try {
      if (data.sampleRate !== sampleRate) return false;
      const samples = monoOf(data);
      let time = data.timestamp / 1000;
      // The time stamps count from the start of the page. Should that ever change, there is still the time of arrival.
      if (!(now - time > -5 && now - time < 60_000)) time = now - latencyOf(track);
      const missing = gaps.before(time / 1000, samples.length / sampleRate);
      if (missing > ASLEEP) return false;
      if (missing > 0) onBlock({ samples: new Float32Array(Math.round(missing * sampleRate)), time: time - missing * 1000 });
      onBlock({ samples, time });
      return true;
    } finally {
      data.close();
    }
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const silence = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DOMException('The microphone gives no sound.', 'NotReadableError')), FIRST_SOUND_TIMEOUT);
  });
  const first = await Promise.race([reader.read(), silence]).catch((error: unknown) => {
    void reader.cancel().catch(() => {});
    throw error;
  }).finally(() => clearTimeout(timer));
  if (first.done) throw new DOMException('The microphone was disconnected.', 'NotReadableError');
  ({ sampleRate } = first.value);

  void (async () => {
    let more = take(first.value);
    while (more) {
      const { done, value } = await reader.read();
      if (done) return;
      if (stopped) value.close();
      else more = take(value);
    }
  })().catch(() => {}).finally(() => { if (!stopped) onEnd(); });

  return {
    sampleRate,
    stop() {
      stopped = true;
      void reader.cancel().catch(() => {});
    },
  };
}

function monoOf(data: AudioData): Float32Array<ArrayBuffer> {
  const samples = new Float32Array(data.numberOfFrames);
  data.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
  if (data.numberOfChannels === 1) return samples;
  const other = new Float32Array(data.numberOfFrames);
  for (let c = 1; c < data.numberOfChannels; c++) {
    data.copyTo(other, { planeIndex: c, format: 'f32-planar' });
    for (let i = 0; i < other.length; i++) samples[i]! += other[i]!;
  }
  for (let i = 0; i < samples.length; i++) samples[i]! /= data.numberOfChannels;
  return samples;
}

/** For all other browsers. Firefox keeps the two clocks in step by itself. */
async function openWorklet(track: MediaStreamTrack, onBlock: (block: Block) => void, onEnd: () => void): Promise<Source> {
  // At its own rate: Firefox refuses a microphone in a context with another one.
  const ctx = new AudioContext();
  let stopped = false;
  try {
    await ctx.audioWorklet.addModule(collectorUrl);
    const input = ctx.createMediaStreamSource(new MediaStream([track]));
    const collector = new AudioWorkletNode(ctx, 'collector', { numberOfOutputs: 1 });
    const start = new RenderClock();
    collector.port.onmessage = ({ data: { samples, at } }: MessageEvent<Collected>) => {
      if (stopped) return;
      const rendered = start.timeOf(at, at + samples.length / ctx.sampleRate);
      onBlock({ samples, time: rendered - latencyOf(track) });
    };
    // Nothing comes out of it, but without a way to the output it would not run.
    input.connect(collector).connect(ctx.destination);
    await ctx.resume();
  } catch (error) {
    void ctx.close();
    throw error;
  }
  const ended = () => { if (!stopped) onEnd(); };
  track.addEventListener('ended', ended);
  return {
    sampleRate: ctx.sampleRate,
    stop() {
      stopped = true;
      track.removeEventListener('ended', ended);
      void ctx.close().catch(() => {});
    },
  };
}

/** Tells when the context computed something. Messages arrive late at times but never early, so the earliest one counts. */
class RenderClock {
  /** Milliseconds between the start of the context and that of the page, as the last pieces showed it. */
  private readonly recent: number[] = [];

  timeOf(start: number, end: number): number {
    this.recent.push(performance.now() - end * 1000);
    if (this.recent.length > 200) this.recent.shift();
    return Math.min(...this.recent) + start * 1000;
  }
}
