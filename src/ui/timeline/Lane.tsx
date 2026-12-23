import { memo } from 'react';
import type { Asset, Clip, Id, Rational, Track } from '../../core/types';
import { ClipView } from './ClipView';
import type { ViewWindow } from './view';

interface LaneProps {
  track: Track;
  index: number;
  top: number;
  height: number;
  window: ViewWindow;
  assets: Record<Id, Asset>;
  fps: Rational;
  selection: ReadonlySet<Id>;
  ghosts: ReadonlySet<Id>;
  offline: ReadonlySet<Id>;
  /** The clip that Tab reaches; null = the first one drawn. */
  focusId: Id | null;
}

/** First clip that ends after `frame`; clips are sorted and do not overlap. */
export function firstVisible(clips: readonly Clip[], frame: number): number {
  let lo = 0;
  let hi = clips.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const clip = clips[mid]!;
    if (clip.start + clip.duration > frame) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export const Lane = memo(function Lane(props: LaneProps) {
  const { track, index, top, height, window: view, assets, fps, selection, ghosts, offline, focusId } = props;
  const { zoom, origin, from, to } = view;
  const clips = [];
  const first = firstVisible(track.clips, from / zoom);
  for (let i = first; i < track.clips.length; i++) {
    const clip = track.clips[i]!;
    if (clip.start * zoom >= to) break;
    const start = Math.round(clip.start * zoom);
    const end = Math.max(start + 1, Math.round((clip.start + clip.duration) * zoom));
    // Only the part near the view gets an element: a long clip zoomed in would be wider than browsers allow.
    const left = Math.max(start, from);
    const right = Math.min(end, to);
    clips.push(
      <ClipView
        key={clip.id} clip={clip} asset={clip.kind === 'media' ? assets[clip.assetId] : undefined}
        kind={track.kind} trackName={track.name} locked={track.locked}
        left={left - origin} width={Math.max(1, right - left)} cut={left - start} full={end - start} height={height}
        zoom={zoom} fps={fps} selected={selection.has(clip.id)} ghost={ghosts.has(clip.id)}
        offline={clip.kind === 'media' && offline.has(clip.assetId)}
        focusable={focusId === null ? i === first : focusId === clip.id}
      />,
    );
  }
  const off = track.kind === 'video' ? track.hidden : track.muted;
  return (
    <div
      className={`tl-lane tl-lane--${track.kind}${track.locked ? ' is-locked' : ''}${off ? ' is-off' : ''}`}
      style={{ top, height }} data-testid={`track-${index}`} data-track-id={track.id}
      role="group" aria-label={`Track ${track.name}${track.locked ? ', locked' : ''}`}
    >
      <div className="tl-strip">{clips}</div>
    </div>
  );
});
