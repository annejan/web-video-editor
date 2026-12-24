import '../media/worker-url';
import { canEncodeVideo, Quality } from 'mediabunny';
import type { ExportOptions, MediaService } from '../core/contracts';
import { evaluateAudio, projectDuration } from '../core/evaluate';
import { fpsValue, framesToSeconds } from '../core/time';
import type { Project } from '../core/types';
import { damagedParts, describeDamage } from './damage';
import { AUDIO_CODEC_NAMES, ExportError, VIDEO_CODEC_NAMES } from './errors';
import { CONTAINERS, encodableSampleRate, evenSize } from './formats';

export interface ExportPlan {
  options: ExportOptions;
  from: number;
  to: number;
  /** Of the audio track; also valid without one. */
  sampleRate: number;
}

/** Frames [from, to) that the export covers. */
function exportRange(project: Project, range: ExportOptions['range']): { from: number; to: number } {
  const duration = projectDuration(project);
  if (duration === 0) throw new ExportError('The timeline is empty: there is nothing to export.');
  const from = Math.max(0, Math.round(range?.from ?? 0));
  const to = Math.min(duration, Math.round(range?.to ?? duration));
  if (to <= from) throw new ExportError('The chosen range lies outside the timeline: there is nothing to export.');
  return { from, to };
}

/** Assets whose picture (sound) is needed between two frames. */
function usedAssets(project: Project, from: number, to: number, options: ExportOptions): { video: Set<string>; audio: Set<string> } {
  const video = new Set<string>();
  const audio = new Set<string>();
  if (options.video) {
    for (const track of project.tracks) {
      if (track.kind !== 'video' || track.hidden) continue;
      track.clips.forEach((clip, i) => {
        if (clip.kind !== 'media') return;
        const next = track.clips[i + 1];
        const end = clip.start + clip.duration;
        const until = next?.start === end ? end + (next.transitionIn?.duration ?? 0) : end;
        if (clip.start < to && until > from) video.add(clip.assetId);
      });
    }
  }
  if (options.audio) {
    const { fps } = project.settings;
    const [start, end] = [framesToSeconds(from, fps), framesToSeconds(to, fps)];
    for (const s of evaluateAudio(project)) if (s.start < end && s.end > start) audio.add(s.assetId);
  }
  return { video, audio };
}

/** Refuses to start with files that are not there, instead of leaving them black or silent in the result. */
export function checkMedia(
  project: Project, from: number, to: number, options: ExportOptions,
  media: Pick<MediaService, 'status' | 'problem' | 'damage'>,
): void {
  const used = usedAssets(project, from, to, options);
  const missing: string[] = [];
  const loading: string[] = [];
  const unusable: string[] = [];
  for (const id of new Set([...used.video, ...used.audio])) {
    const asset = project.assets[id];
    const name = asset?.name ?? id;
    const status = media.status(id);
    if (status === 'loading') loading.push(name);
    else if (status === 'missing' || status === 'needs-permission' || !asset) missing.push(name);
    else if (status === 'error') unusable.push(`${name} (${media.problem(id) ?? 'it cannot be read'})`);
    else if (used.video.has(id) && asset.video?.decodable === false) unusable.push(`${name} (this browser cannot decode its picture)`);
    else if (used.audio.has(id) && asset.audio?.decodable === false) unusable.push(`${name} (this browser cannot decode its sound)`);
  }
  const parts: string[] = [];
  if (missing.length > 0) parts.push(`These files are missing: ${missing.join(', ')}. Find them again or remove their clips.`);
  if (unusable.length > 0) parts.push(`These files cannot be used: ${unusable.join(', ')}.`);
  if (loading.length > 0) parts.push(`These files are still being opened: ${loading.join(', ')}. Try again in a moment.`);
  const damage = describeDamage(project, damagedParts(project, from, to, options, media));
  if (damage) parts.push(damage);
  if (parts.length > 0) throw new ExportError(parts.join(' '));
}

const wholeBitrate = (bitrate: number) => Math.max(1000, Math.round(bitrate));

/** Checks the settings against the timeline and the browser before anything is written. */
export async function planExport(project: Project, requested: ExportOptions): Promise<ExportPlan> {
  const range = exportRange(project, requested.range);
  const video = requested.video && {
    codec: requested.video.codec,
    width: evenSize(requested.video.width),
    height: evenSize(requested.video.height),
    bitrate: wholeBitrate(requested.video.bitrate),
  };
  const audio = requested.audio && { codec: requested.audio.codec, bitrate: wholeBitrate(requested.audio.bitrate) };
  if (!video && !audio) throw new ExportError('Choose a picture, sound, or both to export.');

  const container = CONTAINERS[requested.container];
  const label = requested.container.toUpperCase();
  if (video) {
    if (!container.video.includes(video.codec)) {
      throw new ExportError(container.video.length === 0
        ? `A ${label} file holds sound only.`
        : `${label} files cannot hold ${VIDEO_CODEC_NAMES[video.codec]} video.`);
    }
    const supported = await canEncodeVideo(video.codec, {
      width: video.width, height: video.height, quality: new Quality({ bitrate: video.bitrate }),
      frameRate: fpsValue(project.settings.fps),
    });
    if (!supported) {
      throw new ExportError(`This browser cannot encode ${VIDEO_CODEC_NAMES[video.codec]} at ${video.width} × ${video.height}. `
        + 'Choose another codec or a smaller size.');
    }
  }
  if (requested.subtitles === 'track' && !container.subtitles) throw new ExportError(`${label} files cannot hold subtitles that players show.`);
  let { sampleRate } = project.settings;
  if (audio) {
    if (!container.audio.includes(audio.codec)) {
      throw new ExportError(`${label} files cannot hold ${AUDIO_CODEC_NAMES[audio.codec]} sound.`);
    }
    const usable = await encodableSampleRate(audio.codec, sampleRate, audio.bitrate);
    if (usable === null) {
      throw new ExportError(`This browser cannot encode ${AUDIO_CODEC_NAMES[audio.codec]} sound. Choose another audio codec.`);
    }
    sampleRate = usable;
  }
  return { options: { ...requested, video, audio }, ...range, sampleRate };
}
