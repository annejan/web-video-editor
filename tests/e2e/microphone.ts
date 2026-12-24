import type { Page } from '@playwright/test';

/** What a made-up microphone does. */
export interface FakeMicrophone {
  /** Parts per million that its clock runs fast. */
  ppm?: number;
  /** Name of the error that the browser gives in its place. */
  error?: string;
}

declare global {
  interface Window {
    __mic: { asked: MediaTrackConstraints[]; unplug: () => void; error: string | null };
  }
}

/**
 * Replaces the microphone by one that hears a click each time playback comes past a half second, so that a recording can
 * be compared with the timeline to the millisecond. It counts its samples with a clock of its own.
 */
export async function installMicrophone(page: Page, options: FakeMicrophone = {}): Promise<void> {
  await page.addInitScript(({ ppm = 0, error = null }) => {
    const RATE = 48000;
    const PIECE = 480;
    let stop = () => {};
    const mic = { asked: [] as MediaTrackConstraints[], unplug: () => stop(), error: error as string | null };
    window.__mic = mic;
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      mic.asked.push(constraints!.audio as MediaTrackConstraints);
      if (mic.error) throw new DOMException('Made up', mic.error);
      return new AudioContext().createMediaStreamDestination().stream;
    };

    class Processor {
      readable = new ReadableStream<AudioData>({
        start(controller) {
          const rate = (RATE * (1 + ppm * 1e-6)) / 1000;
          const origin = performance.now();
          let made = 0;
          // Playback as it was just now, to know where it was when a sample was "heard".
          let seen: { time: number; position: number } | null = null;
          const work = () => {
            const now = performance.now();
            const position = window.__vidr?.player.position()?.heard ?? null;
            seen = position === null ? null : { time: now, position };
            while (origin + (made + PIECE) / rate < now) {
              const start = origin + made / rate;
              const data = new Float32Array(PIECE);
              for (let i = 0; i < PIECE; i++) {
                data[i] = 0.002 * Math.sin(i);
                if (!seen) continue;
                const at = seen.position + (start + i / rate - seen.time) / 1000 - 0.5;
                if (at >= 0 && at % 1 < 0.004) data[i] = i % 2 ? 0.6 : -0.6;
              }
              // Time stamps of real devices are not exact either.
              const timestamp = Math.round((start + (Math.random() - 0.5)) * 1000);
              controller.enqueue(new AudioData({ format: 'f32-planar', sampleRate: RATE, numberOfFrames: PIECE, numberOfChannels: 1, timestamp, data }));
              made += PIECE;
            }
          };
          const timer = setInterval(work, 5);
          stop = () => {
            clearInterval(timer);
            controller.close();
          };
        },
        cancel: () => stop(),
      }, { highWaterMark: 100 });
    }
    Object.assign(window, { MediaStreamTrackProcessor: Processor });
  }, options);
}

export interface RecordedClip {
  track: string;
  start: number;
  duration: number;
  name: string;
  sampleRate: number;
  /** Seconds in the file. */
  seconds: number;
  /** Where the clicks are heard, in timeline seconds. */
  clicks: number[];
}

/** The recorded clips on the timeline, with what is really in their files. */
export const recordedClips = (page: Page): Promise<RecordedClip[]> => page.evaluate(async () => {
  const { store, media } = window.__vidr;
  const { project } = store.getState();
  const frame = project.settings.fps.den / project.settings.fps.num;
  const found: RecordedClip[] = [];
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (clip.kind !== 'media' || !project.assets[clip.assetId]?.recorded) continue;
      const file = (await media.file(clip.assetId))!;
      const view = new DataView(await file.arrayBuffer());
      const sampleRate = view.getUint32(24, true);
      const samples = view.getUint32(40, true) / 3;
      const clicks: number[] = [];
      for (let i = 0; i < samples; i++) {
        const value = view.getInt16(45 + i * 3, true) / 32768;
        if (Math.abs(value) < 0.3) continue;
        clicks.push(clip.start * frame + i / sampleRate - clip.sourceIn);
        i += sampleRate / 4;
      }
      found.push({
        track: track.name, start: clip.start, duration: clip.duration, name: file.name, sampleRate, seconds: samples / sampleRate, clicks,
      });
    }
  }
  return found;
});

/** Milliseconds between each click inside the clip and the half second at which it belongs. */
export const clickErrors = ({ clicks, start }: RecordedClip, fps = 25): number[] =>
  clicks.filter((t) => t > start / fps).map((t) => (t - (Math.round(t - 0.5) + 0.5)) * 1000);
