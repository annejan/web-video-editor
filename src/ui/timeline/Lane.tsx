import { memo, useMemo } from 'react';
import { fpsValue } from '../../core/time';
import type { Asset, Id, Rational, Track } from '../../core/types';
import { ClipView } from './ClipView';
import { LaneCanvas } from './LaneCanvas';
import { drawnClip, drawnClips, isPlain, showsMedia } from './lane-geometry';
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
  /** Ghosts are drawn a little transparent. */
  fading: boolean;
  offline: ReadonlySet<Id>;
  /** The clip that Tab reaches; it has an element wherever it is, so that it can keep the focus. */
  tabStop: Id | null;
  /** Device pixels per CSS pixel. */
  ratio: number;
}

const NONE: ReadonlySet<Id> = new Set();

export const Lane = memo(function Lane(props: LaneProps) {
  const { track, index, top, height, window: view, assets, fps, selection, ghosts, fading, offline, tabStop, ratio } = props;
  const drawn = useMemo(() => drawnClips(track.clips, view), [track.clips, view]);
  const plain = useMemo(() => drawn.some(isPlain), [drawn]);
  const withElement = drawn.filter((d) => !isPlain(d) || d.clip.id === tabStop);
  if (tabStop !== null && !withElement.some((d) => d.clip.id === tabStop)) {
    const clip = track.clips.find((c) => c.id === tabStop);
    const next = clip ? withElement.findIndex((d) => d.clip.start > clip.start) : -1;
    // In the order of time, as the others are.
    if (clip) withElement.splice(next < 0 ? withElement.length : next, 0, drawnClip(clip, view));
  }
  const off = track.kind === 'video' ? track.hidden : track.muted;
  return (
    <div
      className={`tl-lane tl-lane--${track.kind}${track.locked ? ' is-locked' : ''}${off ? ' is-off' : ''}`}
      style={{ top, height }} data-testid={`track-${index}`} data-track-id={track.id}
      role="group" aria-label={`Track ${track.name}${track.locked ? ', locked' : ''}`}
    >
      <div className="tl-strip">
        <LaneCanvas
          left={view.from - view.origin} from={view.from} width={view.room} height={height - 3} ratio={ratio}
          kind={track.kind} clips={drawn} zoom={view.zoom} fps={fpsValue(fps)} assets={assets} offline={offline}
          selection={plain ? selection : NONE} faded={fading ? ghosts : NONE}
        />
        {withElement.map((d) => (
          <ClipView
            key={d.clip.id} clip={d.clip} kind={track.kind} trackName={track.name} locked={track.locked}
            left={d.left - view.origin} width={d.right - d.left} cut={d.left - d.start} full={d.end - d.start} height={height}
            zoom={view.zoom} fps={fps} selected={selection.has(d.clip.id)} ghost={ghosts.has(d.clip.id)}
            plain={isPlain(d)} media={showsMedia(d, assets, offline)}
            offline={d.clip.kind === 'media' && offline.has(d.clip.assetId)} focusable={d.clip.id === tabStop}
          />
        ))}
      </div>
    </div>
  );
});
