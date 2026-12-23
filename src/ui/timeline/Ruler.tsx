import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import { formatTimecode } from '../../core/time';
import type { Id, Marker, Rational } from '../../core/types';
import { useUi } from '../components/ui-state';
import { Icon } from '../icons';
import { useEditor } from '../useEditor';
import { openMenu } from './ContextMenu';
import { RULER_HEIGHT } from './layout';
import { live, setLive } from './live';
import { beginDrag, commit } from './pointer';
import { drawTicks } from './ruler-ticks';
import { createSnapper } from './snapping';
import { useValue } from './value';
import { view } from './view';

const MARKER_COLOURS = ['#f5c542', '#ff7a3d', '#e5484d', '#d864d8', '#7c6cf0', '#3d9bff', '#2fbf8f', '#a3b0bf'];

export function scrubTo(frame: number): void {
  const playhead = Math.max(0, Math.round(frame));
  const state = store.getState();
  if (state.playhead !== playhead || state.activeMonitor !== 'project') store.set({ playhead, activeMonitor: 'project' });
}

/** Follows the pointer from the press on, also outside the ruler. */
export function scrubGesture(ev: globalThis.PointerEvent): void {
  const snap = createSnapper(store.getState().project, [], { withPlayhead: false });
  beginDrag(ev, {
    threshold: 0,
    autoScroll: 'x',
    move(p) {
      const frame = Math.max(0, Math.round(p.frame));
      // Playing along with every edge would make scrubbing jumpy: only with Shift.
      const { delta, snappedTo } = p.shift ? snap([frame], 0) : { delta: 0, snappedTo: null };
      setLive({ gesture: 'scrub', snap: snappedTo });
      scrubTo(frame + delta);
    },
    end: () => {},
  });
}

export function Ruler() {
  const fps = useEditor((s) => s.project.settings.fps);
  const markers = useEditor((s) => s.project.markers);
  const preview = useValue(live, (l) => l.preview);
  const range = useUi((s) => s.range);
  const [editing, setEditing] = useState<{ id: Id; x: number; y: number } | null>(null);
  const shown = preview?.markers ?? markers;

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    view.body?.focus({ preventScroll: true });
    e.preventDefault();
    const id = (e.target as Element).closest<HTMLElement>('[data-marker-id]')?.dataset['markerId'];
    const marker = markers.find((m) => m.id === id);
    if (marker) markerGesture(e.nativeEvent, marker);
    else scrubGesture(e.nativeEvent);
  };

  const onDoubleClick = (e: MouseEvent) => {
    const id = (e.target as Element).closest<HTMLElement>('[data-marker-id]')?.dataset['markerId'];
    if (id) setEditing({ id, x: e.clientX, y: e.clientY });
  };

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    const el = (e.target as Element).closest<HTMLElement>('[data-marker-id]');
    const marker = markers.find((m) => m.id === el?.dataset['markerId']);
    const box = el?.getBoundingClientRect();
    // The menu key on the keyboard gives no useful position.
    const x = e.clientX || box?.left || 0;
    const y = e.clientY || box?.bottom || 0;
    const frame = Math.max(0, Math.round(view.frameAt(x)));
    openMenu(x, y, marker ? [
      { label: 'Edit marker…', run: () => setEditing({ id: marker.id, x, y }) },
      { label: 'Go to marker', run: () => scrubTo(marker.frame) },
      { label: 'Delete marker', run: () => removeMarker(marker.id) },
    ] : [
      { label: 'Add marker here', run: () => store.edit('Add marker', (p) => ops.addMarker(p, frame)) },
      { label: 'Delete all markers', disabled: markers.length === 0, run: removeAllMarkers },
      'separator',
      { label: 'Fit the whole timeline', run: () => view.fit() },
    ]);
  };

  return (
    <div
      className="tl-ruler" data-testid="ruler" role="group" aria-label="Time ruler and markers"
      onPointerDown={onPointerDown} onDoubleClick={onDoubleClick} onContextMenu={onContextMenu}
    >
      <RulerCanvas fps={fps} />
      <RangeBar from={range.in} to={range.out} />
      {shown.map((m) => <MarkerFlag key={m.id} marker={m} fps={fps} onEdit={(x, y) => setEditing({ id: m.id, x, y })} />)}
      {editing && <MarkerEditor key={editing.id} {...editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function RulerCanvas({ fps }: { fps: Rational }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    let raf = 0;
    const draw = () => {
      raf = 0;
      const ratio = devicePixelRatio || 1;
      const width = canvas.clientWidth;
      if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio);
      if (canvas.height !== Math.round(RULER_HEIGHT * ratio)) canvas.height = Math.round(RULER_HEIGHT * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      const style = getComputedStyle(canvas);
      drawTicks(ctx, { width, height: RULER_HEIGHT, scroll: view.scroll, zoom: view.zoom, fps }, {
        text: style.getPropertyValue('--soft').trim() || '#aaa',
        tick: style.getPropertyValue('--tl-tick').trim() || '#777',
        minor: style.getPropertyValue('--tl-tick-minor').trim() || '#555',
      });
    };
    draw();
    const unsubscribe = view.subscribe(() => { raf ||= requestAnimationFrame(draw); });
    return () => {
      unsubscribe();
      cancelAnimationFrame(raf);
    };
  }, [fps]);
  return <canvas ref={ref} className="tl-ruler-canvas" aria-hidden="true" />;
}

/** Keeps an element at a frame without rendering React on every scroll. */
export function useFramePosition<T extends HTMLElement>(place: (el: T) => void, deps: unknown[]) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const update = () => ref.current && place(ref.current);
    update();
    return view.subscribe(update);
    // The caller lists what `place` depends on.
  }, deps);
  return ref;
}

function RangeBar({ from, to }: { from: number | null; to: number | null }) {
  const ref = useFramePosition<HTMLDivElement>((el) => {
    const start = Math.max(-4, view.xOf(from ?? 0));
    const end = Math.min(view.width + 4, to === null ? view.width + 4 : view.xOf(to));
    el.style.transform = `translateX(${start}px)`;
    el.style.width = `${Math.max(0, end - start)}px`;
  }, [from, to]);
  if (from === null && to === null) return null;
  return <div ref={ref} className="tl-range" aria-hidden="true" />;
}

function MarkerFlag({ marker, fps, onEdit }: { marker: Marker; fps: Rational; onEdit: (x: number, y: number) => void }) {
  const ref = useFramePosition<HTMLButtonElement>((el) => {
    const x = view.xOf(marker.frame);
    const visible = x > -200 && x < view.width + 20;
    el.style.display = visible ? '' : 'none';
    if (visible) el.style.transform = `translateX(${x}px)`;
  }, [marker.frame]);
  return (
    <button
      ref={ref} type="button" className="tl-marker" data-marker-id={marker.id} data-testid={`marker-${marker.id}`}
      style={{ '--marker': marker.color } as React.CSSProperties}
      aria-label={`Marker ${marker.name} at ${formatTimecode(marker.frame, fps)}`} title={`${marker.name}: double-click to edit`}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === 'F2') {
          const box = e.currentTarget.getBoundingClientRect();
          e.preventDefault();
          onEdit(box.left, box.bottom);
        } else if (e.key === 'Delete') {
          e.stopPropagation();
          e.preventDefault();
          removeMarker(marker.id);
        }
      }}
    >
      <span>{marker.name}</span>
    </button>
  );
}

const removeMarker = (id: Id) => store.edit('Delete marker', (p) => ops.removeMarker(p, id));
const removeAllMarkers = () => store.edit('Delete all markers', (p) => p.markers.reduce((q, m) => ops.removeMarker(q, m.id), p));

function markerGesture(ev: globalThis.PointerEvent, marker: Marker): void {
  const { project } = store.getState();
  const others = createSnapper({ ...project, markers: project.markers.filter((m) => m.id !== marker.id) }, []);
  let result = project;
  beginDrag(ev, {
    autoScroll: 'x',
    click: () => scrubTo(marker.frame),
    move(p) {
      const { delta, snappedTo } = others([marker.frame], Math.max(-marker.frame, p.delta));
      const frame = Math.max(0, Math.round(marker.frame + delta));
      result = frame === marker.frame ? project : ops.updateMarker(project, marker.id, { frame });
      setLive({
        gesture: 'marker', preview: result, snap: snappedTo,
        hint: { x: p.clientX, y: p.clientY, text: formatTimecode(frame, project.settings.fps) },
      });
    },
    end: () => commit('Move marker', project, result),
  });
}

function MarkerEditor({ id, x, y, onClose }: { id: Id; x: number; y: number; onClose: () => void }) {
  const marker = useEditor((s) => s.project.markers.find((m) => m.id === id));
  const [name, setName] = useState(marker?.name ?? '');
  const ref = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const save = useRef(() => {});
  save.current = () => {
    const trimmed = name.trim();
    if (marker && trimmed && trimmed !== marker.name) store.edit('Rename marker', (p) => ops.updateMarker(p, id, { name: trimmed }));
    onClose();
  };

  useEffect(() => {
    input.current?.select();
    const outside = (e: Event) => {
      if (!(e.target instanceof Node && ref.current?.contains(e.target))) save.current();
    };
    addEventListener('pointerdown', outside, true);
    return () => removeEventListener('pointerdown', outside, true);
  }, []);

  if (!marker) return null;
  return (
    <form
      ref={ref} className="tl-popover" aria-label="Edit marker"
      style={{ left: Math.max(4, Math.min(x, innerWidth - 236)), top: Math.min(y + 8, innerHeight - 110) }}
      onSubmit={(e) => { e.preventDefault(); save.current(); }}
      onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') onClose();
      }}
    >
      <div className="tl-popover-row">
        <input ref={input} type="text" autoFocus aria-label="Marker name" value={name} onChange={(e) => setName(e.target.value)} />
        <button type="button" className="tl-button" aria-label="Delete marker" title="Delete marker" onClick={() => { onClose(); removeMarker(id); }}>
          <Icon name="bin" size={14} />
        </button>
      </div>
      <div className="tl-popover-row" role="radiogroup" aria-label="Marker colour">
        {MARKER_COLOURS.map((color) => (
          <button
            key={color} type="button" role="radio" aria-checked={marker.color.toLowerCase() === color} aria-label={color}
            className="tl-swatch" style={{ backgroundColor: color }}
            onClick={() => store.edit('Change marker colour', (p) => ops.updateMarker(p, id, { color }))}
          />
        ))}
      </div>
    </form>
  );
}
