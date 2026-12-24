import { memo, useState } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import type { Track } from '../../core/types';
import { Icon } from '../icons';
import { openMenu } from './ContextMenu';
import { heightOf, layoutTracks, nearestTrackIndex, saveTrackHeights, setTrackHeights, trackHeights } from './layout';
import { setLive } from './live';
import { moveTrack, removeTrack, trackMenu } from './menus';
import { beginDrag } from './pointer';
import { TimelineIcon } from './TimelineIcon';
import { view } from './view';

/** From this height on there is room for a second row, with the volume. */
const TWO_ROWS = 46;

interface Props {
  track: Track;
  index: number;
  top: number;
  height: number;
  /** Line that shows where a dragged header lands. */
  drop: 'above' | 'below' | null;
  dragged: boolean;
}

export const TrackHeader = memo(function TrackHeader({ track, index, top, height, drop, dragged }: Props) {
  const [renaming, setRenaming] = useState(false);
  const audio = track.kind === 'audio';
  const patch = (label: string, change: Partial<Omit<Track, 'id' | 'kind' | 'clips'>>) =>
    store.edit(label, (p) => ops.updateTrack(p, track.id, change));

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    openMenu(e.clientX || box.left + 20, e.clientY || box.top + 20, trackMenu(track, index, () => setRenaming(true)));
  };

  const rename = (value: string) => {
    setRenaming(false);
    const name = value.trim();
    if (name && name !== track.name) patch('Rename track', { name });
  };

  return (
    <div
      className={`tl-header tl-header--${track.kind}${height < TWO_ROWS ? ' is-low' : ''}${drop ? ` is-drop-${drop}` : ''}${dragged ? ' is-dragged' : ''}`}
      style={{ top, height }} data-testid={`track-header-${index}`} role="group" aria-label={`Track ${track.name}`}
      onContextMenu={onContextMenu}
    >
      <div className="tl-header-row">
        <span className="tl-grip" title="Drag to reorder" onPointerDown={(e) => e.button === 0 && reorderGesture(e, track, index)}>
          <TimelineIcon name="grip" size={12} />
        </span>
        {renaming ? (
          <input
            className="tl-rename" type="text" autoFocus defaultValue={track.name} aria-label="Track name"
            onFocus={(e) => e.currentTarget.select()} onBlur={(e) => rename(e.currentTarget.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') rename(e.currentTarget.value);
              else if (e.key === 'Escape') setRenaming(false);
            }}
          />
        ) : (
          <button type="button" className="tl-track-name" title={`${track.name}: double-click to rename`} aria-label={`${track.name}, rename`}
            onDoubleClick={() => setRenaming(true)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== 'F2') return;
              e.preventDefault();
              setRenaming(true);
            }}>
            {track.name}
          </button>
        )}
        <span className="tl-header-buttons">
          {audio ? (
            <>
              <Toggle on={track.muted} label={`Mute ${track.name}`} tone="warn" onClick={() => patch(track.muted ? 'Unmute track' : 'Mute track', { muted: !track.muted })}>
                <Icon name={track.muted ? 'muted' : 'volume'} size={13} />
              </Toggle>
              <Toggle on={track.solo} label={`Solo ${track.name}`} tone="solo" onClick={() => patch('Solo track', { solo: !track.solo })}>
                <TimelineIcon name="solo" size={13} />
              </Toggle>
            </>
          ) : (
            <Toggle on={track.hidden} label={`Hide ${track.name}`} tone="warn" onClick={() => patch(track.hidden ? 'Show track' : 'Hide track', { hidden: !track.hidden })}>
              <Icon name={track.hidden ? 'eye-off' : 'eye'} size={13} />
            </Toggle>
          )}
          <Toggle on={track.locked} label={`Lock ${track.name}`} tone="warn" onClick={() => patch(track.locked ? 'Unlock track' : 'Lock track', { locked: !track.locked })}>
            {track.locked ? <Icon name="lock" size={13} /> : <TimelineIcon name="unlock" size={13} />}
          </Toggle>
          <button type="button" className="tl-button tl-button--small tl-delete-track" disabled={track.locked}
            aria-label={`Delete ${track.name}`} title="Delete track" onClick={() => removeTrack(track.id)}>
            <Icon name="close" size={12} />
          </button>
        </span>
      </div>
      {audio && height >= TWO_ROWS && <Volume track={track} />}
      <div className="tl-height-grip" title="Drag to change the height; Shift for all tracks of this kind, double-click to reset"
        onPointerDown={(e) => e.button === 0 && heightGesture(e, track)}
        onDoubleClick={() => { setTrackHeights([track.id], null); saveTrackHeights(); }} />
    </div>
  );
});

interface ToggleProps {
  on: boolean;
  label: string;
  tone: 'warn' | 'solo';
  onClick: () => void;
  children: React.ReactNode;
}

export function Toggle({ on, label, tone, onClick, children }: ToggleProps) {
  return (
    <button type="button" className={`tl-button tl-button--small${on ? ` is-on is-${tone}` : ''}`} aria-pressed={on} aria-label={label} title={label} onClick={onClick}>
      {children}
    </button>
  );
}

function decibels(gain: number): string {
  return gain <= 0 ? '−∞ dB' : `${(20 * Math.log10(gain)).toFixed(1).replace('-', '−')} dB`;
}

function Volume({ track }: { track: Track }) {
  const change = (volume: number) => store.edit('Track volume', (p) => ops.updateTrack(p, track.id, { volume }), `track-volume-${track.id}`);
  const done = () => store.endCoalesce();
  return (
    <div className="tl-header-row tl-volume">
      <input
        type="range" min={0} max={2} step={0.01} value={track.volume} aria-label={`Volume of ${track.name}`}
        aria-valuetext={decibels(track.volume)} title="Double-click for 0 dB"
        onChange={(e) => change(Number(e.currentTarget.value))}
        onPointerUp={done} onBlur={done} onDoubleClick={() => { change(1); done(); }}
      />
      <output>{decibels(track.volume)}</output>
    </div>
  );
}

function heightGesture(e: PointerEvent, track: Track): void {
  e.preventDefault();
  const before = trackHeights.get();
  const original = heightOf(before, track);
  const kin = store.getState().project.tracks.filter((t) => t.kind === track.kind).map((t) => t.id);
  beginDrag(e.nativeEvent, {
    threshold: 2,
    move(p) {
      setLive({ gesture: 'height' });
      trackHeights.set(before);
      setTrackHeights(p.shift ? kin : [track.id], original + p.clientY - e.clientY);
    },
    end: saveTrackHeights,
    cancel: () => trackHeights.set(before),
  });
}

function reorderGesture(e: PointerEvent, track: Track, index: number): void {
  e.preventDefault();
  const { tracks } = store.getState().project;
  const layout = layoutTracks(tracks, trackHeights.get());
  const first = tracks.findIndex((t) => t.kind === track.kind);
  const last = tracks.findLastIndex((t) => t.kind === track.kind);
  let to = index;
  beginDrag(e.nativeEvent, {
    autoScroll: 'y',
    move(p) {
      to = Math.min(last, Math.max(first, nearestTrackIndex(layout, view.yAt(p.clientY))));
      setLive({ gesture: 'track', trackMove: { id: track.id, to } });
    },
    end: () => { if (to !== index) moveTrack(track.id, to); },
  });
}
