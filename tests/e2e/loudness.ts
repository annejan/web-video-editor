import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { type Loudness, LoudnessMeter } from '../../src/audio/loudness';

const run = promisify(execFile);

async function report(input: string[], filter: string): Promise<string> {
  const { stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', ...input, '-vn', '-af', filter, '-f', 'null', '-'], { maxBuffer: 2 ** 28 });
  return stderr;
}

/**
 * What ffmpeg measures in a file, or in a sound that one of its generators makes. The loudness comes from its ebur128
 * filter: loudnorm converts the sound first and then reads up to 0.3 LU less. The peak comes from loudnorm, because
 * ebur128 gives it with three digits only.
 */
export async function ffmpegLoudness(input: string[]): Promise<Loudness> {
  const [ebur128, loudnorm] = await Promise.all([
    report(input, 'ebur128=metadata=1:framelog=quiet,ametadata=print:key=lavfi.r128.I'), report(input, 'loudnorm=print_format=json'),
  ]);
  const integrated = Number([...ebur128.matchAll(/lavfi\.r128\.I=(\S+)/g)].at(-1)![1]);
  const { input_tp } = JSON.parse(loudnorm.slice(loudnorm.lastIndexOf('{'), loudnorm.lastIndexOf('}') + 1)) as Record<string, string>;
  return { integrated, truePeak: Number(input_tp) };
}

/** The same sound through the editor's own meter, in pieces of an odd length. */
export async function ownLoudness(input: string[], rate: number, channels: number): Promise<Loudness> {
  const { stdout } = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...input, '-vn', '-ac', String(channels), '-ar', String(rate), '-f', 'f32le', '-'],
    { encoding: 'buffer', maxBuffer: 2 ** 30 });
  const all = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.byteLength));
  const meter = new LoudnessMeter(rate, channels);
  const frames = all.length / channels;
  for (let from = 0; from < frames; from += 77_777) {
    const count = Math.min(77_777, frames - from);
    meter.add(Array.from({ length: channels }, (_, c) => Float32Array.from({ length: count }, (__, i) => all[(from + i) * channels + c]!)));
  }
  return meter.finish();
}

const lavfi = (graph: string) => ['-f', 'lavfi', '-i', graph];
/** Bursts of a buzz with pauses, a third of it soft: like someone who talks. */
const speech = (level: number, rate = 48000) => lavfi(
  `aevalsrc='${level}*(0.35+0.65*gt(sin(2*PI*0.13*t),-0.3))*pow(max(0,sin(2*PI*2.7*t)),0.6)*gt(sin(2*PI*0.31*t),-0.5)`
  + `*(sin(2*PI*130*t)+0.7*sin(2*PI*260*t)+0.5*sin(2*PI*910*t+1)+0.3*sin(2*PI*2600*t+2)+0.12*sin(2*PI*6100*t))':s=${rate}:d=30,aformat=channel_layouts=stereo`);

/** Name, how ffmpeg makes it, sample rate, channels. */
export const MATERIAL: readonly [string, string[], number, number][] = [
  ['a tone of 1 kHz at −23 dB', lavfi('sine=1000:r=48000:d=10,volume=0.5657,aformat=channel_layouts=stereo'), 48000, 2],
  ['a tone of 60 Hz', lavfi('sine=60:r=48000:d=10,volume=3,aformat=channel_layouts=stereo'), 48000, 2],
  ['a tone whose peaks are between the samples', lavfi("aevalsrc='0.7*min(1,t)*sin(2*PI*12000*t+PI/4)|0.7*min(1,t)*sin(2*PI*11987*t)':s=48000:d=10,afade=t=out:st=9:d=1"), 48000, 2],
  ['white noise', lavfi('anoisesrc=r=48000:a=0.4:d=15:seed=3,aformat=channel_layouts=stereo'), 48000, 2],
  ['pink noise at 44.1 kHz', lavfi('anoisesrc=r=44100:c=pink:a=0.6:d=15:seed=4,aformat=channel_layouts=stereo'), 44100, 2],
  ['noise at 96 kHz', lavfi('anoisesrc=r=96000:c=brown:a=0.6:d=10:seed=5,aformat=channel_layouts=stereo'), 96000, 2],
  ['speech', speech(0.3), 48000, 2],
  ['quiet speech', speech(0.004), 48000, 2],
  ['very quiet noise', lavfi('anoisesrc=r=48000:a=0.002:d=12:seed=6,aformat=channel_layouts=stereo'), 48000, 2],
  ['speech in one channel at 32 kHz', [...speech(0.2, 32000)], 32000, 2],
  ['mono noise', lavfi('anoisesrc=r=48000:c=violet:a=0.3:d=10:seed=8'), 48000, 1],
];
