import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

/** What ffmpeg and ffprobe say about a file, for checking what the editor made. */

const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const mediaPath = (name: string): string => path.join(root, 'tests/media', name);

/** Bytes. Not the same everywhere: each version of ffmpeg writes a little more or less into a file. */
export const mediaSize = (name: string): number => statSync(mediaPath(name)).size;

export type Rgb = [number, number, number];

/** Playwright's global setup: makes the test media when it is not there. */
export default async function makeMedia(): Promise<void> {
  if (!existsSync(mediaPath('broken.mp4'))) await run('sh', [path.join(root, 'scripts/make-test-media.sh')]);
}

async function raw(args: string[]): Promise<Buffer> {
  const { stdout } = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args, '-'], { encoding: 'buffer', maxBuffer: 2 ** 30 });
  return stdout;
}

export interface Probe {
  format: string;
  duration: number;
  video: { codec: string; width: number; height: number; fps: string; frames: number; range: string | undefined; space: string | undefined } | null;
  audio: { codec: string; channels: number; sampleRate: number } | null;
}

export async function probe(file: string): Promise<Probe> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-count_frames', '-show_format', '-show_streams', '-of', 'json', file]);
  const { format, streams } = JSON.parse(stdout) as { format: Record<string, string>; streams: Record<string, string>[] };
  const video = streams.find((s) => s['codec_type'] === 'video');
  const audio = streams.find((s) => s['codec_type'] === 'audio');
  return {
    format: format['format_name']!,
    duration: Number(format['duration']),
    video: video ? {
      codec: video['codec_name']!, width: Number(video['width']), height: Number(video['height']), fps: video['avg_frame_rate']!,
      frames: Number(video['nb_read_frames']), range: video['color_range'], space: video['color_space'],
    } : null,
    audio: audio ? { codec: audio['codec_name']!, channels: Number(audio['channels']), sampleRate: Number(audio['sample_rate']) } : null,
  };
}

/** Every picture of a file, made small; `at` takes shares of the width and height. */
export class Pictures {
  static readonly width = 64;
  static readonly height = 36;
  private constructor(private readonly data: Buffer) {}

  static async read(file: string): Promise<Pictures> {
    const { width, height } = Pictures;
    return new Pictures(await raw(['-i', file, '-fps_mode', 'passthrough', '-vf', `scale=${width}:${height}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24']));
  }

  get count(): number {
    return this.data.length / (Pictures.width * Pictures.height * 3);
  }

  at(frame: number, x: number, y: number): Rgb {
    const { width, height } = Pictures;
    const o = (frame * width * height + Math.floor(y * height) * width + Math.floor(x * width)) * 3;
    return [this.data[o]!, this.data[o + 1]!, this.data[o + 2]!];
  }

  /** The lightest and darkest level anywhere in a picture, e.g. to find a title. */
  extremes(frame: number): { min: number; max: number } {
    const size = Pictures.width * Pictures.height * 3;
    const part = this.data.subarray(frame * size, (frame + 1) * size);
    let min = 255;
    let max = 0;
    for (let i = 0; i < part.length; i += 3) {
      const level = (part[i]! + part[i + 1]! + part[i + 2]!) / 3;
      min = Math.min(min, level);
      max = Math.max(max, level);
    }
    return { min, max };
  }
}

const RATE = 48000;

/** The sound of a file as one channel. */
export class Sound {
  private constructor(readonly samples: Float32Array) {}

  static async read(file: string): Promise<Sound> {
    const data = await raw(['-i', file, '-vn', '-ac', '1', '-ar', String(RATE), '-f', 'f32le']);
    return new Sound(new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)));
  }

  get seconds(): number {
    return this.samples.length / RATE;
  }

  private part(from: number, to: number): Float32Array {
    return this.samples.subarray(Math.round(from * RATE), Math.round(to * RATE));
  }

  level(from: number, to: number): number {
    const part = this.part(from, to);
    return Math.sqrt(part.reduce((sum, v) => sum + v * v, 0) / Math.max(1, part.length));
  }

  /** The frequency of a pure tone, from the times at which it crosses zero. */
  tone(from: number, to: number): number {
    const part = this.part(from, to);
    let first = -1;
    let last = -1;
    let count = 0;
    for (let i = 1; i < part.length; i++) {
      const a = part[i - 1]!;
      const b = part[i]!;
      if (a >= 0 || b < 0) continue;
      last = i - b / (b - a);
      if (first < 0) first = last;
      else count++;
    }
    return count ? (count * RATE) / (last - first) : 0;
  }

  /** Seconds at which the sound is first louder than `level`. */
  onset(level = 0.02): number {
    return this.samples.findIndex((v) => Math.abs(v) > level) / RATE;
  }
}

/** The pixels of a PNG. */
export async function decodePng(png: Buffer, width: number, height: number): Promise<(x: number, y: number) => Rgb> {
  const data = await new Promise<Buffer>((resolve, reject) => {
    const child = execFile('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'png_pipe', '-i', '-', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
      { encoding: 'buffer', maxBuffer: 2 ** 28 }, (error, out) => (error ? reject(error) : resolve(out)));
    child.stdin!.end(png);
  });
  const actual = data.length / 3 / height;
  if (actual !== width) throw new Error(`Expected a picture of ${width} × ${height}, got ${actual} × ${height}`);
  return (x, y) => {
    const o = (Math.min(height - 1, Math.floor(y * height)) * width + Math.min(width - 1, Math.floor(x * width))) * 3;
    return [data[o]!, data[o + 1]!, data[o + 2]!];
  };
}

/** One picture of a file in its full size, as RGB. */
export const fullPicture = (file: string, frame: number): Promise<Buffer> =>
  raw(['-i', file, '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24']);

/**
 * The subtitles inside a video as FFmpeg reads them, or null when it finds none. Times are those of the file: FFmpeg
 * would move everything by the few milliseconds that Opus sound starts before zero.
 */
export async function subtitlesIn(file: string): Promise<{ codec: string; text: string } | null> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 's', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file]);
  if (!stdout.trim()) return null;
  return { codec: stdout.trim(), text: (await raw(['-copyts', '-i', file, '-map', '0:s:0', '-f', 'srt'])).toString().replaceAll('\r', '') };
}
