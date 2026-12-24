import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { contentEnd } from '../../core/evaluate';
import type { Id } from '../../core/types';
import { media } from '../../media';
import { useUi } from '../components/ui-state';
import { isRowShown, SubtitleRow } from '../subtitles/SubtitleRow';
import { useEditor } from '../useEditor';
import { store } from '../../core/store';
import { useClipFocus } from './clip-focus';
import { ContextMenu, openMenu } from './ContextMenu';
import { endDrop, onDragLeave, onDragOver, onDrop } from './drop';
import {
  hideRazor, onLaneContextMenu, onLaneDoubleClick, onLaneKeyDown, onLanePointerDown, onLanePointerMove,
} from './lane-events';
import { Lane } from './Lane';
import { layoutTracks, trackHeights } from './layout';
import { live } from './live';
import { addTrackEntries } from './menus';
import { Hint, LaneOverlays, Playhead, ScrollBar, SnapLine } from './Overlays';
import { Ruler } from './Ruler';
import './timeline.css';
import { Toolbar } from './Toolbar';
import { TrackHeader } from './TrackHeader';
import { useValue } from './value';
import { view, watchZoom } from './view';

export function Timeline() {
  const committed = useEditor((s) => s.project);
  const selected = useEditor((s) => s.selection);
  const tool = useEditor((s) => s.tool);
  const preview = useValue(live, (l) => l.preview);
  const ghosts = useValue(live, (l) => l.ghosts);
  const gesture = useValue(live, (l) => l.gesture);
  const trackMove = useValue(live, (l) => l.trackMove);
  const heights = useValue(trackHeights, (h) => h);
  const drawn = useValue(view.window, (w) => w);
  const offline = useOffline();
  const ratio = useSyncExternalStore(subscribeRatio, () => devicePixelRatio || 1);
  const body = useRef<HTMLDivElement>(null);
  const lanes = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);

  const project = preview ?? committed;
  const { tracks, assets, settings, subtitles } = project;
  const withSubtitles = isRowShown(subtitles, useUi((s) => s.subtitleRow));
  const layout = useMemo(() => layoutTracks(tracks, heights), [tracks, heights]);
  const selection = useMemo(() => new Set(selected), [selected]);
  const trackIds = useMemo(() => tracks.map((t) => t.id), [tracks]);
  const { stops, onFocus, moveFocus } = useClipFocus(project);

  useSize(lanes, body);
  useStripScroll(root, drawn.origin);
  useWheel(root);

  useLayoutEffect(() => {
    view.setContent(Math.max(1, contentEnd(project)));
  }, [project]);

  // A project just opened is shown whole.
  const projectId = committed.id;
  useEffect(() => {
    if (contentEnd(store.getState().project) > 0) view.fit();
    else view.scrollTo(0);
  }, [projectId]);

  const movedFrom = trackMove ? trackIds.indexOf(trackMove.id) : -1;
  const classes = `tl is-tool-${tool}${withSubtitles ? ' has-subtitles' : ''}${gesture ? ` is-busy is-${gesture}` : ''}`;

  return (
    <div ref={root} className={classes} data-testid="timeline" role="region" aria-label="Timeline">
      <Toolbar />
      <div className="tl-corner" />
      <Ruler />
      {withSubtitles && <SubtitleRow track={subtitles} window={drawn} fps={settings.fps} selection={selection} ghosts={ghosts} />}
      <div
        ref={body} className="tl-body" tabIndex={-1}
        onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}
      >
        <div className="tl-headers" style={{ height: layout.total }}
          onContextMenu={(e) => {
            if (e.defaultPrevented) return;
            e.preventDefault();
            openMenu(e.clientX, e.clientY, addTrackEntries());
          }}>
          {tracks.map((track, i) => (
            <TrackHeader
              key={track.id} track={track} index={i} top={layout.tops[i]!} height={layout.heights[i]!}
              dragged={i === movedFrom}
              drop={trackMove && i === trackMove.to && i !== movedFrom ? (trackMove.to < movedFrom ? 'above' : 'below') : null}
            />
          ))}
          {layout.divider !== null && <div className="tl-divider" style={{ top: layout.divider }} />}
        </div>
        <div
          ref={lanes} id="tl-lanes" className="tl-lanes" data-testid="lanes" style={{ minHeight: layout.total }}
          onPointerDown={onLanePointerDown} onPointerMove={onLanePointerMove} onPointerLeave={hideRazor}
          onMouseDown={(e) => e.preventDefault()}
          onDoubleClick={onLaneDoubleClick} onContextMenu={onLaneContextMenu} onKeyDown={(e) => onLaneKeyDown(e, moveFocus)}
          onFocus={(e) => {
            const id = (e.target as HTMLElement).dataset['clipId'];
            if (id) onFocus(id);
          }}
        >
          {tracks.map((track, i) => (
            <Lane
              key={track.id} track={track} index={i} top={layout.tops[i]!} height={layout.heights[i]!} window={drawn}
              assets={assets} fps={settings.fps} selection={selection} ghosts={ghosts} fading={gesture === 'move' || gesture === 'drop'}
              offline={offline} tabStop={stops[i]!} ratio={ratio}
            />
          ))}
          {layout.divider !== null && <div className="tl-divider" style={{ top: layout.divider }} />}
          <LaneOverlays layout={layout} trackIds={trackIds} />
        </div>
      </div>
      <div className="tl-overlay" aria-hidden="true">
        <SnapLine />
        <Playhead />
      </div>
      <div className="tl-corner tl-corner--bottom" />
      <ScrollBar />
      <Hint />
      <ContextMenu />
    </div>
  );
}

/** The window can go to a screen with another density without a change of size. */
function subscribeRatio(fn: () => void): () => void {
  let query: MediaQueryList | null = null;
  const watch = () => {
    query?.removeEventListener('change', changed);
    query = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    query.addEventListener('change', changed);
  };
  const changed = () => {
    watch();
    fn();
  };
  watch();
  return () => query?.removeEventListener('change', changed);
}

/** Tells the view how much room there is, and connects it to the zoom in the store. */
function useSize(lanes: React.RefObject<HTMLDivElement | null>, body: React.RefObject<HTMLDivElement | null>): void {
  useLayoutEffect(() => {
    const el = lanes.current;
    if (!el) return;
    view.lanes = el;
    view.body = body.current;
    view.setWidth(el.clientWidth);
    const observer = new ResizeObserver(() => view.setWidth(el.clientWidth));
    observer.observe(el);
    const stopZoom = watchZoom();
    const fit = () => view.fit();
    addEventListener('vidr:zoom-fit', fit);
    addEventListener('dragend', endDrop);
    return () => {
      observer.disconnect();
      stopZoom();
      removeEventListener('vidr:zoom-fit', fit);
      removeEventListener('dragend', endDrop);
      view.lanes = null;
      view.body = null;
    };
  }, [lanes, body]);
}

/**
 * Scrolling moves the strips by a transform. React only draws again when the view nears the end of what is drawn;
 * the origin it has drawn for is used until then, so that both change in the same picture.
 */
function useStripScroll(root: React.RefObject<HTMLDivElement | null>, origin: number): void {
  const drawnFor = useRef(origin);
  const place = useCallback(() => {
    const el = root.current;
    if (!el) return;
    const shift = drawnFor.current - view.scroll;
    for (const strip of el.querySelectorAll<HTMLElement>('.tl-strip')) strip.style.transform = `translate3d(${shift}px, 0, 0)`;
    // Names stay in sight while the start of their clip is not.
    for (const label of el.querySelectorAll<HTMLElement>('.tl-clip-label')) {
      const hidden = -shift - Number(label.dataset['clipLeft']);
      const room = Number(label.dataset['clipWidth']) - 60;
      const move = hidden > 0 && room > 0 ? `translateX(${Math.min(hidden, room)}px)` : '';
      if (label.style.transform !== move) label.style.transform = move;
    }
  }, [root]);
  // After every render: clips may be new, or have another place.
  useLayoutEffect(() => {
    drawnFor.current = origin;
    place();
  });
  useLayoutEffect(() => view.subscribe(place), [place]);
}

function useWheel(root: React.RefObject<HTMLDivElement | null>): void {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('.tl-body, .tl-ruler, .tl-scrollbar, .tl-subtitles')) return;
      const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 32 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? view.width : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        // A pinch on a touchpad arrives as small steps with Ctrl, a wheel as large ones.
        const step = Math.max(-120, Math.min(120, dy || dx));
        view.zoomBy(Math.exp(-step * (Math.abs(step) < 30 ? 0.01 : 0.0022)), e.clientX - (view.lanes?.getBoundingClientRect().left ?? 0));
      } else if (e.shiftKey || Math.abs(dx) > Math.abs(dy) || !e.target.closest('.tl-body')) {
        e.preventDefault();
        view.scrollBy(Math.abs(dx) > Math.abs(dy) ? dx : dy);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [root]);
}

const NOTHING: ReadonlySet<Id> = new Set();
let offlineNow: ReadonlySet<Id> = NOTHING;
let offlineFor: unknown = null;
let offlineDirty = true;

/** Assets without a usable file. Media changes arrive many times a second; the set only changes when its content does. */
function readOffline(): ReadonlySet<Id> {
  const { assets } = store.getState().project;
  if (!offlineDirty && offlineFor === assets) return offlineNow;
  offlineDirty = false;
  offlineFor = assets;
  const next = Object.keys(assets).filter((id) => {
    const status = media.status(id);
    return status === 'missing' || status === 'needs-permission' || status === 'error';
  });
  if (next.length !== offlineNow.size || next.some((id) => !offlineNow.has(id))) offlineNow = next.length ? new Set(next) : NOTHING;
  return offlineNow;
}

function useOffline(): ReadonlySet<Id> {
  return useSyncExternalStore(subscribeOffline, readOffline);
}

function subscribeOffline(fn: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stopMedia = media.subscribe(() => {
    timer ??= setTimeout(() => {
      timer = undefined;
      offlineDirty = true;
      fn();
    }, 100);
  });
  const stopStore = store.subscribe(() => {
    if (store.getState().project.assets !== offlineFor) fn();
  });
  return () => {
    clearTimeout(timer);
    stopMedia();
    stopStore();
  };
}
