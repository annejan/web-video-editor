import type { AudioSample } from 'mediabunny';
import type { Waveform } from '../core/contracts';
import type { Id } from '../core/types';
import { idbDelete, idbGet, idbPut } from '../persist/db';
import { decodeAudio } from './audio-decode';
import { isDisposed } from './errors';
import { acquireMedia } from './open-media';
import { getEntry, notify, onFileChange } from './registry';

const STORE = 'waveforms';
/** Peaks per second. */
const RATE = 100;
const MAX_PARALLEL = 2;
/** Milliseconds of work before the main thread gets a turn, and between updates of the interface. */
const SLICE = 6;
const UPDATE_INTERVAL = 200;

interface StoredWaveform {
  rate: number;
  peaks: Float32Array;
  /** The file it was made from: a relinked file may be a different one. */
  size: number;
  lastModified: number;
}

interface Analysis {
  waveform: Waveform | null;
  abort: AbortController;
}

const analyses = new Map<Id, Analysis>();
const queue: Id[] = [];
let running = 0;

/** A new object is returned after each step of progress, so that comparing by identity shows changes. */
export function waveform(assetId: Id): Waveform | null {
  const known = analyses.get(assetId);
  if (known) return known.waveform;
  const entry = getEntry(assetId);
  // While the file is being looked for, or missing, a later call has to start the analysis.
  if (!entry?.file || entry.asset.kind === 'image' || !entry.asset.audio) return null;
  analyses.set(assetId, { waveform: null, abort: new AbortController() });
  queue.push(assetId);
  pump();
  return null;
}

export async function forgetWaveform(assetId: Id): Promise<void> {
  drop(assetId);
  await idbDelete(STORE, assetId);
}

function drop(assetId: Id): void {
  analyses.get(assetId)?.abort.abort();
  analyses.delete(assetId);
}

onFileChange(drop);

function pump(): void {
  while (running < MAX_PARALLEL) {
    const assetId = queue.shift();
    if (assetId === undefined) return;
    const analysis = analyses.get(assetId);
    if (!analysis || analysis.abort.signal.aborted) continue;
    running++;
    void analyse(assetId, analysis)
      .catch((error: unknown) => {
        if (!analysis.abort.signal.aborted && !isDisposed(error)) console.warn('The waveform could not be made.', error);
        // What was found so far stays visible; there is no point in trying again in this session.
        if (analysis.waveform) publish(analysis, { ...analysis.waveform, done: true });
      })
      .finally(() => {
        running--;
        pump();
      });
  }
}

function publish(analysis: Analysis, waveform: Waveform): void {
  if (analysis.abort.signal.aborted) return;
  analysis.waveform = waveform;
  notify();
}

async function analyse(assetId: Id, analysis: Analysis): Promise<void> {
  const file = getEntry(assetId)?.file;
  const { signal } = analysis.abort;
  if (!file) return;
  const stored = (await idbGet(STORE, assetId).catch(() => undefined)) as StoredWaveform | undefined;
  if (stored?.rate === RATE && stored.size === file.size && stored.lastModified === file.lastModified) {
    publish(analysis, { rate: RATE, peaks: stored.peaks, filled: stored.peaks.length, done: true });
    return;
  }
  const lease = await acquireMedia(assetId);
  try {
    const audio = lease?.media.audio;
    if (!lease || !audio?.decodable || signal.aborted) return;
    const { origin } = lease.media;
    const builder = new PeakBuilder(getEntry(assetId)?.asset.duration ?? 0);
    let sliceStart = performance.now();
    let lastUpdate = 0;
    for await (const sample of decodeAudio(audio.track, origin, Infinity, signal)) {
      try {
        builder.add(sample, sample.timestamp - origin);
      } finally {
        sample.close();
      }
      const now = performance.now();
      if (now - lastUpdate > UPDATE_INTERVAL) {
        lastUpdate = now;
        publish(analysis, builder.snapshot(false));
      }
      if (now - sliceStart > SLICE) {
        await nextTask();
        sliceStart = performance.now();
      }
    }
    if (signal.aborted) return;
    const result = builder.snapshot(true);
    publish(analysis, result);
    const record: StoredWaveform = {
      rate: RATE, peaks: result.peaks, size: file.size, lastModified: file.lastModified,
    };
    await idbPut(STORE, assetId, record).catch(() => undefined);
  } finally {
    lease?.release();
  }
}

class PeakBuilder {
  private peaks: Float32Array;
  private filled = 0;
  private scratch = new Float32Array(0);

  constructor(duration: number) {
    this.peaks = new Float32Array(Math.max(1, Math.ceil(duration * RATE)));
  }

  add(sample: AudioSample, start: number): void {
    const { numberOfFrames, numberOfChannels, sampleRate } = sample;
    const last = Math.floor((start + (numberOfFrames - 1) / sampleRate) * RATE);
    if (last >= this.peaks.length) {
      // The container announced a shorter duration.
      const larger = new Float32Array(Math.max(last + 1, Math.ceil(this.peaks.length * 1.5)));
      larger.set(this.peaks);
      this.peaks = larger;
    }
    if (this.scratch.length < numberOfFrames) this.scratch = new Float32Array(numberOfFrames);
    const data = this.scratch.subarray(0, numberOfFrames);
    for (let channel = 0; channel < numberOfChannels; channel++) {
      sample.copyTo(data, { planeIndex: channel, format: 'f32-planar' });
      let index = 0;
      while (index < numberOfFrames) {
        const bucket = Math.floor((start + index / sampleRate) * RATE + 1e-6);
        const bucketEnd = Math.min(numberOfFrames, Math.max(index + 1, Math.ceil(((bucket + 1) / RATE - start) * sampleRate)));
        let peak = 0;
        for (; index < bucketEnd; index++) {
          const value = Math.abs(data[index]!);
          if (value > peak) peak = value;
        }
        if (bucket >= 0 && peak > this.peaks[bucket]!) this.peaks[bucket] = Math.min(1, peak);
      }
    }
    this.filled = Math.max(this.filled, last + 1);
  }

  snapshot(done: boolean): Waveform {
    const peaks = done ? this.peaks.slice(0, Math.max(1, this.filled)) : this.peaks;
    return { rate: RATE, peaks, filled: this.filled, done };
  }
}

/** Lets the browser handle input and painting. Unlike setTimeout it is not slowed down in a background tab. */
function nextTask(): Promise<void> {
  const { scheduler } = globalThis as { scheduler?: { yield?(): Promise<void> } };
  if (scheduler?.yield) return scheduler.yield();
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}
