import type { Damage, ExportOptions, MediaService } from '../core/contracts';
import { evaluateAudio } from '../core/evaluate';
import { clipEnd, sourceStep } from '../core/ops/query';
import { formatTimecode, fpsValue } from '../core/time';
import type { Id, Project } from '../core/types';

/** Room for the rounding of times on the way from frames to the decoder and back. */
const TOLERANCE = 1e-3;

/** Frames [from, to) of the timeline that need a damaged stretch of a file. */
export interface DamagedPart {
  stream: Damage['stream'];
  assetId: Id;
  from: number;
  to: number;
}

/** What is known to be damaged in frames [from, to) of the timeline. Damage that no clip uses does not matter. */
export function damagedParts(
  project: Project, from: number, to: number, options: Pick<ExportOptions, 'video' | 'audio'>, media: Pick<MediaService, 'damage'>,
): DamagedPart[] {
  const { fps } = project.settings;
  const parts: DamagedPart[] = [];
  const add = (stream: Damage['stream'], assetId: Id, start: number, end: number, frameOf: (time: number) => number): void => {
    for (const damage of media.damage(assetId)) {
      if (damage.stream !== stream) continue;
      const part = { from: Math.max(from, start, frameOf(damage.from)), to: Math.min(to, end, frameOf(damage.to)) };
      if (part.from < part.to) parts.push({ stream, assetId, ...part });
    }
  };
  if (options.video) {
    for (const track of project.tracks) {
      if (track.kind !== 'video' || track.hidden) continue;
      track.clips.forEach((clip, i) => {
        if (clip.kind !== 'media') return;
        const next = track.clips[i + 1];
        const step = sourceStep(clip, fps);
        // Under a transition the clip plays on.
        const end = clipEnd(clip) + (next?.start === clipEnd(clip) ? next.transitionIn?.duration ?? 0 : 0);
        add('picture', clip.assetId, clip.start, end, (time) =>
          clip.start + Math.ceil((time - clip.sourceIn - TOLERANCE) / step - 0.25));
      });
    }
  }
  if (options.audio) {
    for (const s of evaluateAudio(project)) {
      const rate = fpsValue(fps);
      add('sound', s.assetId, Math.floor(s.start * rate), Math.ceil(s.end * rate), (time) =>
        Math.floor((s.start + (time - s.sourceIn) / s.speed) * rate));
    }
  }
  return parts.sort((a, b) => a.from - b.from);
}

/** Tells the user what to cut out; null if nothing is damaged. */
export function describeDamage(project: Project, parts: readonly DamagedPart[]): string | null {
  if (parts.length === 0) return null;
  const at = (frame: number): string => formatTimecode(frame, project.settings.fps);
  const list = parts.slice(0, 5).map(({ stream, assetId, from, to }) =>
    `the ${stream} of “${project.assets[assetId]?.name ?? assetId}” from ${at(from)} to ${at(to)}`);
  const more = parts.length > list.length ? ` and ${parts.length - list.length} more` : '';
  return `These parts of the timeline are damaged and cannot be read: ${list.join(', ')}${more}. Cut them out and export again.`;
}
