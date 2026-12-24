import { useEffect, useLayoutEffect, useRef } from 'react';
import { store } from '../../core/store';
import { player } from '../services';
import { useRecorder } from '../voice/useRecorder';
import type { TrackLayout } from './layout';
import { live, type Live } from './live';
import { isDragging } from './pointer';
import { useFramePosition } from './Ruler';
import { useValue } from './value';
import { view } from './view';

/** The accent line over everything. Moves without rendering React. */
export function Playhead() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    let last = store.getState().playhead;
    let shown = '';
    const place = () => {
      const x = view.xOf(store.getState().playhead);
      const visible = x >= -10 && x <= view.width + 10;
      const transform = visible ? `translate3d(${x}px, 0, 0)` : 'translate3d(-100px, 0, 0)';
      if (transform !== shown && ref.current) {
        shown = transform;
        ref.current.style.transform = transform;
      }
    };
    const onStore = () => {
      const { playhead } = store.getState();
      if (playhead === last) return;
      const before = view.xOf(last);
      last = playhead;
      // Someone who has scrolled away during playback wants to look there; the view then stays.
      const wasThere = before >= 0 && before <= view.width;
      if (!isDragging() && (wasThere || !player.getState().playing)) view.reveal(playhead);
      place();
    };
    place();
    const stop = [store.subscribe(onStore), view.subscribe(place)];
    return () => stop.forEach((fn) => fn());
  }, []);
  return <div ref={ref} className="tl-playhead" data-testid="playhead" aria-hidden="true" />;
}

function FrameLine({ frame, className }: { frame: number; className: string }) {
  const ref = useFramePosition<HTMLDivElement>((el) => {
    el.style.transform = `translateX(${view.xOf(frame)}px)`;
  }, [frame]);
  return <div ref={ref} className={className} aria-hidden="true" />;
}

export function SnapLine() {
  const snap = useValue(live, (l) => l.snap);
  return snap === null ? null : <FrameLine frame={snap} className="tl-snap" />;
}

/** Inside the track area, so that it scrolls down with the tracks. */
export function LaneOverlays({ layout, trackIds }: { layout: TrackLayout; trackIds: string[] }) {
  const band = useValue(live, (l) => l.band);
  const razor = useValue(live, (l) => l.razor);
  const dropMark = useValue(live, (l) => l.dropMark);
  return (
    <>
      <Recording layout={layout} trackIds={trackIds} />
      {band && band.bottom > band.top && <Band from={band.from} to={band.to} top={band.top} bottom={band.bottom} />}
      {razor && <TrackLine {...razor} className="tl-razor" layout={layout} trackIds={trackIds} />}
      {dropMark && <TrackLine {...dropMark} className="tl-drop-mark" layout={layout} trackIds={trackIds} />}
    </>
  );
}

function Band({ from, to, top, bottom }: Omit<NonNullable<Live['band']>, 'subtitles'>) {
  const ref = useFramePosition<HTMLDivElement>((el) => {
    const left = Math.max(-4, view.xOf(from));
    const right = Math.min(view.width + 4, view.xOf(to));
    el.style.transform = `translate(${left}px, ${top}px)`;
    el.style.width = `${Math.max(0, right - left)}px`;
    el.style.height = `${bottom - top}px`;
  }, [from, to, top, bottom]);
  return <div ref={ref} className="tl-band" aria-hidden="true" />;
}

/** Grows with the playhead while a voice-over is recorded: on its track, or over all that have sound when that is not decided yet. */
function Recording({ layout, trackIds }: { layout: TrackLayout; trackIds: string[] }) {
  const on = useRecorder((s) => s.phase === 'recording');
  const start = useRecorder((s) => s.start);
  const trackId = useRecorder((s) => s.trackId);
  const ref = useRef<HTMLDivElement>(null);
  const index = trackId === null ? -1 : trackIds.indexOf(trackId);
  const top = index < 0 ? layout.divider ?? 0 : layout.tops[index]!;
  const height = index < 0 ? layout.total - top : layout.heights[index]!;
  useLayoutEffect(() => {
    if (!on) return;
    const place = () => {
      const left = Math.max(-4, view.xOf(start));
      const right = Math.min(view.width + 4, view.xOf(store.getState().playhead));
      ref.current!.style.transform = `translate(${left}px, ${top}px)`;
      ref.current!.style.width = `${Math.max(0, right - left)}px`;
    };
    place();
    const stop = [store.subscribe(place), view.subscribe(place)];
    return () => stop.forEach((fn) => fn());
  }, [on, start, top]);
  return on ? <div ref={ref} className="tl-recording" data-testid="recording" style={{ height }} aria-hidden="true" /> : null;
}

interface TrackLineProps {
  frame: number;
  trackId: string | null;
  className: string;
  layout: TrackLayout;
  trackIds: string[];
}

function TrackLine({ frame, trackId, className, layout, trackIds }: TrackLineProps) {
  const index = trackId === null ? -1 : trackIds.indexOf(trackId);
  const top = index < 0 ? 0 : layout.tops[index]!;
  const height = index < 0 ? layout.total : layout.heights[index]!;
  const ref = useFramePosition<HTMLDivElement>((el) => {
    el.style.transform = `translate(${view.xOf(frame)}px, ${top}px)`;
    el.style.height = `${height}px`;
  }, [frame, top, height]);
  return <div ref={ref} className={className} aria-hidden="true" />;
}

/** Time codes beside the pointer during a gesture. */
export function Hint() {
  const hint = useValue(live, (l) => l.hint);
  if (!hint) return null;
  const flip = hint.x > innerWidth - 230;
  return (
    <div className="tl-hint" role="status" style={{ left: flip ? undefined : hint.x + 14, right: flip ? innerWidth - hint.x + 10 : undefined, top: Math.max(4, hint.y - 34) }}>
      {hint.text}
    </div>
  );
}

const MIN_THUMB = 28;

/** The timeline scrolls sideways by itself, so it also needs a scroll bar of its own. */
export function ScrollBar() {
  const bar = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const place = () => {
      if (!bar.current || !thumb.current) return;
      const { size, travel } = thumbSize(bar.current.clientWidth);
      thumb.current.style.width = `${size}px`;
      thumb.current.style.transform = `translateX(${view.maxScroll > 0 ? Math.min(1, view.scroll / view.maxScroll) * travel : 0}px)`;
      bar.current.classList.toggle('is-idle', view.maxScroll <= 0);
      bar.current.setAttribute('aria-valuenow', String(Math.round((view.scroll / Math.max(1, view.maxScroll)) * 100)));
    };
    place();
    return view.subscribe(place);
  }, []);

  const onPointerDown = (e: React.PointerEvent) => {
    const el = bar.current;
    if (e.button !== 0 || !el) return;
    e.preventDefault();
    const { size, travel } = thumbSize(el.clientWidth);
    if (travel <= 0 || view.maxScroll <= 0) return;
    const x = e.clientX - el.getBoundingClientRect().left;
    let start = view.scroll;
    if (!(e.target as Element).closest('.tl-thumb')) {
      start = ((x - size / 2) / travel) * view.maxScroll;
      view.scrollTo(start);
      start = view.scroll;
    }
    el.setPointerCapture(e.pointerId);
    const max = view.maxScroll;
    const move = (m: PointerEvent) => view.scrollTo(start + ((m.clientX - e.clientX) / travel) * max);
    const stop = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('lostpointercapture', stop);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('lostpointercapture', stop);
  };

  return (
    <div ref={bar} className="tl-scrollbar" role="scrollbar" aria-orientation="horizontal" aria-controls="tl-lanes"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={0} aria-label="Scroll the timeline" onPointerDown={onPointerDown}>
      <div ref={thumb} className="tl-thumb" />
    </div>
  );
}

function thumbSize(length: number): { size: number; travel: number } {
  const share = view.width / Math.max(1, view.maxScroll + view.width);
  const size = Math.max(MIN_THUMB, share * length);
  return { size, travel: length - size };
}
