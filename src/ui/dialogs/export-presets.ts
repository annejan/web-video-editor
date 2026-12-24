import type { ExportCapabilities, ExportContainer, ExportOptions } from '../../core/contracts';
import { fpsValue } from '../../core/time';
import type { Project, ProjectSettings } from '../../core/types';

export type VideoCodec = NonNullable<ExportOptions['video']>['codec'];
export type AudioCodec = NonNullable<ExportOptions['audio']>['codec'];
export type Quality = 'low' | 'medium' | 'high' | 'best' | 'custom';

/** What the form holds. `ExportOptions` follow from it. */
export interface ExportForm {
  container: ExportContainer;
  video: VideoCodec | null;
  audio: AudioCodec | null;
  width: number;
  height: number;
  quality: Quality;
  /** Used when quality is `custom`. */
  videoKbps: number;
  audioKbps: number;
}

export interface Preset {
  id: string;
  label: string;
  hint: string;
  /** In order of preference; the first one this browser can make is used. */
  containers: readonly ExportContainer[];
  size: (s: ProjectSettings) => { width: number; height: number };
  picture: boolean;
  quality: Quality;
}

const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2);

/** Keeps the shape of the project; `side` is its shorter side. */
export function sizeForSide({ width, height }: { width: number; height: number }, side: number): { width: number; height: number } {
  const scale = side / Math.min(width, height);
  return { width: even(width * scale), height: even(height * scale) };
}

const own = ({ width, height }: ProjectSettings) => ({ width: even(width), height: even(height) });

export const PRESETS: readonly Preset[] = [
  { id: 'web-1080', label: 'Web 1080p', hint: 'For most uses', containers: ['mp4', 'webm', 'mkv'], size: (s) => sizeForSide(s, 1080), picture: true, quality: 'high' },
  { id: 'web-720', label: 'Web 720p', hint: 'Smaller file', containers: ['mp4', 'webm', 'mkv'], size: (s) => sizeForSide(s, 720), picture: true, quality: 'medium' },
  { id: 'vertical', label: 'Vertical', hint: '1080 × 1920 for telephones', containers: ['mp4', 'webm', 'mkv'], size: () => ({ width: 1080, height: 1920 }), picture: true, quality: 'high' },
  { id: 'master', label: 'Best quality', hint: 'Project size, large file', containers: ['mp4', 'webm', 'mkv'], size: own, picture: true, quality: 'best' },
  { id: 'webm', label: 'WebM', hint: 'Open format', containers: ['webm', 'mkv'], size: (s) => sizeForSide(s, 1080), picture: true, quality: 'high' },
  { id: 'audio', label: 'Sound only', hint: 'No picture', containers: ['mp3', 'ogg', 'wav'], size: own, picture: false, quality: 'high' },
];

export const CONTAINER_LABELS: Record<ExportContainer, string> = {
  mp4: 'MP4', webm: 'WebM', mov: 'QuickTime (MOV)', mkv: 'Matroska (MKV)', wav: 'WAV', mp3: 'MP3', ogg: 'Ogg',
};
export const VIDEO_LABELS: Record<VideoCodec, string> = { avc: 'H.264', hevc: 'H.265', vp9: 'VP9', av1: 'AV1', vp8: 'VP8' };
export const AUDIO_LABELS: Record<AudioCodec, string> = { aac: 'AAC', opus: 'Opus', mp3: 'MP3', 'pcm-s16': 'Uncompressed, 16 bits' };

export const QUALITIES: readonly { value: Quality; label: string }[] = [
  { value: 'low', label: 'Low, small file' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' },
  { value: 'best', label: 'Best, large file' }, { value: 'custom', label: 'Own bitrate' },
];

const MIME: Record<ExportContainer, { picture: string; sound: string }> = {
  mp4: { picture: 'video/mp4', sound: 'audio/mp4' }, webm: { picture: 'video/webm', sound: 'audio/webm' },
  mov: { picture: 'video/quicktime', sound: 'video/quicktime' }, mkv: { picture: 'video/x-matroska', sound: 'audio/x-matroska' },
  wav: { picture: 'audio/wav', sound: 'audio/wav' }, mp3: { picture: 'audio/mpeg', sound: 'audio/mpeg' }, ogg: { picture: 'audio/ogg', sound: 'audio/ogg' },
};
export const mimeOf = (form: ExportForm): string => MIME[form.container][form.video ? 'picture' : 'sound'];

/** Bits per pixel that H.264 needs, and what the newer codecs need in comparison. */
const BITS = { low: 0.045, medium: 0.09, high: 0.16, best: 0.3 } as const;
const COST: Record<VideoCodec, number> = { avc: 1, hevc: 0.65, vp9: 0.7, av1: 0.55, vp8: 1.15 };
const SOUND = { low: 96, medium: 160, high: 192, best: 320 } as const;

export function videoBitrate(form: ExportForm, fps: number): number {
  if (form.quality === 'custom') return form.videoKbps * 1000;
  // At twice the rate the pictures differ less from each other, so it does not take twice the bits.
  const rate = 25 * (fps / 25) ** 0.7;
  return Math.round(BITS[form.quality] * COST[form.video ?? 'avc'] * form.width * form.height * rate);
}

export function audioBitrate(form: ExportForm, sampleRate: number): number {
  if (form.audio === 'pcm-s16') return sampleRate * 16 * 2;
  return (form.quality === 'custom' ? form.audioKbps : SOUND[form.quality]) * 1000;
}

/** Fits a form to what the browser can make, changing as little as possible. Null when nothing at all is possible. */
export function allowed(form: ExportForm, caps: ExportCapabilities, wantPicture: boolean): ExportForm | null {
  const usable = caps.containers.filter((c) => (wantPicture ? c.video.length > 0 : c.audio.length > 0));
  const c = usable.find((u) => u.container === form.container) ?? usable[0];
  if (!c) return null;
  const video = wantPicture ? (form.video && c.video.includes(form.video) ? form.video : c.video[0] ?? null) : null;
  const audio = form.audio === null && video ? null : form.audio && c.audio.includes(form.audio) ? form.audio : c.audio[0] ?? null;
  return { ...form, container: c.container, video, audio };
}

export function fromPreset(preset: Preset, settings: ProjectSettings, caps: ExportCapabilities): ExportForm | null {
  const container = preset.containers.find((id) => caps.containers.some((c) => c.container === id && (preset.picture ? c.video.length : c.audio.length)));
  const codecs = caps.containers.find((c) => c.container === container);
  const form: ExportForm = {
    container: container ?? preset.containers[0]!, video: codecs?.video[0] ?? 'avc', audio: codecs?.audio[0] ?? 'aac',
    ...preset.size(settings), quality: preset.quality, videoKbps: 8000, audioKbps: 192,
  };
  return allowed(form, caps, preset.picture);
}

export function toOptions(form: ExportForm, project: Project, range: { from: number; to: number } | null): ExportOptions {
  const { fps, sampleRate } = project.settings;
  return {
    container: form.container,
    video: form.video && { codec: form.video, width: even(form.width), height: even(form.height), bitrate: videoBitrate(form, fpsValue(fps)) },
    audio: form.audio && { codec: form.audio, bitrate: audioBitrate(form, sampleRate) },
    ...(range ? { range } : {}),
  };
}

export const sameShape = (a: { width: number; height: number }, b: { width: number; height: number }): boolean =>
  Math.abs(a.width / a.height / (b.width / b.height) - 1) < 0.01;

/**
 * The project in a frame of another shape: the smallest one that holds the whole picture, which keeps its place in
 * the middle. The renderer would otherwise stretch it.
 */
export function inShape(project: Project, target: { width: number; height: number }): Project {
  const { width, height } = project.settings;
  if (sameShape(target, project.settings)) return project;
  const ratio = target.width / target.height;
  const settings = ratio > width / height
    ? { ...project.settings, width: even(height * ratio) }
    : { ...project.settings, height: even(width / ratio) };
  const { subtitles } = project;
  if (!subtitles) return { ...project, settings };
  // Their margins count from the edge of the frame, and that has moved away from the picture.
  const { style } = subtitles;
  return {
    ...project, settings,
    subtitles: {
      ...subtitles,
      style: {
        ...style, margin: style.margin + (settings.height - height) / 2, sideMargin: style.sideMargin + (settings.width - width) / 2,
      },
    },
  };
}
