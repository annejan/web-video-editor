import type { Damage, ExportOptions, MediaService } from '../core/contracts';
import { evaluateAudio } from '../core/evaluate';
import { clipEnd, pictureTime, sourceStep } from '../core/ops/query';
import { formatTimecode, fpsValue } from '../core/time';
import type { Id, MediaClip, Project, Rational } from '../core/types';

/** Room for the rounding of times on the way from frames to the decoder and back. */
const TOLERANCE = 1e-3;

/** Frames [from, to) of the timeline that need a damaged stretch of a file. */
export interface DamagedPart {
  stream: Damage['stream'];
  assetId: Id;
  from: number;
  to: number;
}

/** The frames [from, to) of a clip, counted from its start, whose pictures lie in a stretch of the source. */
function framesShowing(clip: MediaClip, damage: Pick<Damage, 'from' | 'to'>, fps: Rational): { from: number; to: number } {
  const step = sourceStep(clip, fps);
  const first = pictureTime(clip, 0, fps) + TOLERANCE;
  if (step === 0) return first >= damage.from && first < damage.to ? { from: 0, to: Infinity } : { from: 0, to: 0 };
  // Frame n shows the picture at first + n × step.
  const at = (time: number): number => (time - first) / step;
  return step > 0
    ? { from: Math.ceil(at(damage.from)), to: Math.ceil(at(damage.to)) }
    : { from: Math.floor(at(damage.to)) + 1, to: Math.floor(at(damage.from)) + 1 };
}

/** What is known to be damaged in frames [from, to) of the timeline. Damage that no clip uses does not matter. */
export function damagedParts(
  project: Project, from: number, to: number, options: Pick<ExportOptions, 'video' | 'audio'>, media: Pick<MediaService, 'damage'>,
): DamagedPart[] {
  const { fps } = project.settings;
  const parts: DamagedPart[] = [];
  const add = (
    stream: Damage['stream'], assetId: Id, start: number, end: number, framesOf: (damage: Damage) => { from: number; to: number },
  ): void => {
    for (const damage of media.damage(assetId)) {
      if (damage.stream !== stream) continue;
      const frames = framesOf(damage);
      const part = { from: Math.max(from, start, frames.from), to: Math.min(to, end, frames.to) };
      if (part.from < part.to) parts.push({ stream, assetId, ...part });
    }
  };
  if (options.video) {
    for (const track of project.tracks) {
      if (track.kind !== 'video' || track.hidden) continue;
      track.clips.forEach((clip, i) => {
        if (clip.kind !== 'media') return;
        const next = track.clips[i + 1];
        // Under a transition the clip plays on.
        const end = clipEnd(clip) + (next?.start === clipEnd(clip) ? next.transitionIn?.duration ?? 0 : 0);
        add('picture', clip.assetId, clip.start, end, (damage) => {
          const frames = framesShowing(clip, damage, fps);
          return { from: clip.start + frames.from, to: clip.start + frames.to };
        });
      });
    }
  }
  if (options.audio) {
    for (const s of evaluateAudio(project)) {
      const rate = fpsValue(fps);
      const frameOf = (time: number): number => (s.start + (s.reversed ? s.sourceIn - time : time - s.sourceIn) / s.speed) * rate;
      add('sound', s.assetId, Math.floor(s.start * rate), Math.ceil(s.end * rate), (damage) => (s.reversed
        ? { from: Math.floor(frameOf(damage.to)), to: Math.ceil(frameOf(damage.from)) }
        : { from: Math.floor(frameOf(damage.from)), to: Math.floor(frameOf(damage.to)) }));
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
