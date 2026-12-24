import '../media/worker-url';
import {
  canEncodeAudio, canEncodeVideo, MkvOutputFormat, MovOutputFormat, Mp3OutputFormat, Mp4OutputFormat, OggOutputFormat,
  type OutputFormat, WavOutputFormat, WebMOutputFormat,
} from 'mediabunny';
import type { ExportCapabilities, ExportContainer, ExportOptions } from '../core/contracts';
import { askBrowser } from './aac';

type VideoCodec = NonNullable<ExportOptions['video']>['codec'];
type AudioCodec = NonNullable<ExportOptions['audio']>['codec'];

interface ContainerInfo {
  /** In order of preference, and only what players commonly accept: the container could hold more. */
  video: VideoCodec[];
  audio: AudioCodec[];
  /**
   * Whether players read the WebVTT track that mediabunny writes. In Matroska it has an old codec name that FFmpeg does
   * not know, and of an MP4 file neither FFmpeg nor mpv shows it.
   */
  subtitles?: boolean;
  create(o: { inMemory: boolean; expectedBytes: number }): OutputFormat;
}

/** Larger WAV files need the 64-bit variant of the format. */
const WAV_LIMIT = 4e9;

export const CONTAINERS: Record<ExportContainer, ContainerInfo> = {
  mp4: {
    // VP9 before AV1: without help from the graphics card browsers encode AV1 at a few pictures per second.
    video: ['avc', 'hevc', 'vp9', 'av1'],
    audio: ['aac', 'opus', 'mp3'],
    create: ({ inMemory }) => new Mp4OutputFormat({ fastStart: inMemory ? 'in-memory' : false }),
  },
  webm: { video: ['vp9', 'av1', 'vp8'], audio: ['opus'], subtitles: true, create: () => new WebMOutputFormat() },
  mov: {
    video: ['avc', 'hevc'],
    audio: ['aac', 'pcm-s16', 'mp3'],
    create: ({ inMemory }) => new MovOutputFormat({ fastStart: inMemory ? 'in-memory' : false }),
  },
  mkv: {
    video: ['avc', 'hevc', 'vp9', 'av1', 'vp8'],
    audio: ['aac', 'opus', 'mp3', 'pcm-s16'],
    create: () => new MkvOutputFormat(),
  },
  wav: { video: [], audio: ['pcm-s16'], create: ({ expectedBytes }) => new WavOutputFormat({ large: expectedBytes > WAV_LIMIT }) },
  mp3: { video: [], audio: ['mp3'], create: () => new Mp3OutputFormat() },
  ogg: { video: [], audio: ['opus'], create: () => new OggOutputFormat() },
};

/** Codecs halve the resolution of the colours, so sizes are even. */
export const evenSize = (value: number): number => Math.max(2, Math.round(value / 2) * 2);

export async function exportCapabilities(width: number, height: number): Promise<ExportCapabilities> {
  const size = { width: evenSize(width), height: evenSize(height) };
  const all = Object.entries(CONTAINERS) as [ExportContainer, ContainerInfo][];
  const videoCodecs = new Set(all.flatMap(([, c]) => c.video));
  const audioCodecs = new Set(all.flatMap(([, c]) => c.audio));
  const working = async <T>(codecs: Set<T>, test: (codec: T) => Promise<boolean>): Promise<Set<T>> => {
    const results = await Promise.all([...codecs].map(async (codec) => ((await test(codec).catch(() => false)) ? [codec] : [])));
    return new Set(results.flat());
  };
  const [video, audio] = await Promise.all([
    working(videoCodecs, (codec) => canEncodeVideo(codec, size)),
    working(audioCodecs, async (codec) => (await encodableSampleRate(codec, 48000)) !== null),
  ]);
  return {
    containers: all
      .map(([container, info]) => ({
        container,
        video: info.video.filter((c) => video.has(c)),
        audio: info.audio.filter((c) => audio.has(c)),
        subtitles: info.subtitles ?? false,
      }))
      .filter((c) => c.video.length > 0 || c.audio.length > 0)
      // A video format without a single usable video codec would be offered as a strange audio file.
      .filter((c) => CONTAINERS[c.container].video.length === 0 || c.video.length > 0),
  };
}

/** The sample rate to export at: the project's if the encoder takes it, else a common one. Null if none works. */
export async function encodableSampleRate(codec: AudioCodec, preferred: number, bitrate = 128_000): Promise<number | null> {
  if (codec === 'pcm-s16') return preferred;
  // Opus works at 48 kHz inside whatever goes in; anything else would only be resampled twice.
  const rates = codec === 'opus' ? [48000] : [preferred, 48000, 44100];
  for (const sampleRate of new Set(rates)) {
    if (codec === 'aac') await askBrowser(2, sampleRate, bitrate);
    if (await canEncodeAudio(codec, { numberOfChannels: 2, sampleRate, bitrate })) return sampleRate;
  }
  return null;
}
