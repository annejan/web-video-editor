import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { evalAnimated, setAnimated } from '../../core/animated';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import type { Id, Transform } from '../../core/types';
import { selectedGroup, withPartners } from '../components/clips';
import { leaveField } from '../components/focus';
import { useSize } from '../components/useSize';
import { editTitle } from '../menu/actions';
import { shallowEqual, useEditor } from '../useEditor';
import { clipAtPoint, pictureBox, type PictureBox } from './box';
import { usePlaying } from './transport';

type Grip = 'move' | 'scale' | 'rotate';

interface Drag {
  grip: Grip;
  id: Id;
  from: { x: number; y: number };
  box: PictureBox;
  /** Transform values at the start. */
  x: number;
  y: number;
  scale: number;
  changed: boolean;
}

interface Target extends PictureBox {
  id: Id;
  locked: boolean;
}

const LABELS: Record<Grip, string> = { move: 'Move picture', scale: 'Scale picture', rotate: 'Rotate picture' };
/** Screen pixels within which a moved picture jumps to the middle or an edge. */
const SNAP = 7;

const nearest = (value: number, stops: number[], within: number): number | null => {
  const best = stops.reduce((a, b) => (Math.abs(b - value) < Math.abs(a - value) ? b : a));
  return Math.abs(best - value) <= within ? best : null;
};

/**
 * The frame around the selected picture, with grips. Lies over the project monitor's canvas and uses project
 * pixels as its own coordinates.
 */
export function TransformOverlay() {
  const ref = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | null>(null);
  const [guides, setGuides] = useState<{ x: number | null; y: number | null }>({ x: null, y: null });
  const { width: frameWidth, height: frameHeight } = useEditor((s) => s.project.settings, shallowEqual);
  const size = useSize(ref);
  const playing = usePlaying();
  const target = useEditor<Target | null>((s) => {
    const placed = selectedGroup(s)?.video;
    if (!placed || placed.track.hidden) return null;
    const local = s.playhead - placed.clip.start;
    if (local < 0 || local >= placed.clip.duration) return null;
    return { id: placed.clip.id, locked: placed.track.locked, ...pictureBox(s.project, placed.clip, local) };
  }, shallowEqual);
  /** Project pixels per screen pixel. */
  const unit = size.width ? frameWidth / size.width : 1;

  const toProject = (e: { clientX: number; clientY: number }) => {
    const box = ref.current!.getBoundingClientRect();
    return { x: ((e.clientX - box.left) / box.width) * frameWidth, y: ((e.clientY - box.top) / box.height) * frameHeight };
  };

  const write = (d: Drag, values: Partial<Record<keyof Transform, number>>) => {
    d.changed = true;
    store.edit(LABELS[d.grip], (p) => ops.updateClip(p, d.id, (clip) => {
      const local = Math.min(clip.duration - 1, Math.max(0, store.getState().playhead - clip.start));
      const transform = { ...clip.transform };
      for (const key of Object.keys(values) as (keyof Transform)[]) transform[key] = setAnimated(transform[key], local, values[key]!);
      return { ...clip, transform };
    }), `transform:${d.id}`);
  };

  const begin = (grip: Grip, id: Id, e: PointerEvent) => {
    const { project, playhead } = store.getState();
    const placed = withPartners(project, [id]).find((m) => m.clip.id === id);
    if (!placed || placed.track.locked) return;
    const local = playhead - placed.clip.start;
    const box = pictureBox(project, placed.clip, local);
    ref.current?.setPointerCapture(e.pointerId);
    store.endCoalesce();
    drag.current = {
      grip, id, from: toProject(e), box, changed: false,
      x: box.cx - frameWidth / 2, y: box.cy - frameHeight / 2,
      scale: evalAnimated(placed.clip.transform.scale, local),
    };
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    leaveField();
    const grip = (e.target as Element).getAttribute('data-grip') as Grip | null;
    if (grip && target) {
      begin(grip, target.id, e);
      return;
    }
    const at = toProject(e);
    const { project, playhead } = store.getState();
    const id = clipAtPoint(project, playhead, at.x, at.y);
    store.set({ selection: id ? withPartners(project, [id]).map((m) => m.clip.id) : [] });
    if (id) begin('move', id, e);
  };

  const onDoubleClick = (e: MouseEvent) => {
    const at = toProject(e);
    const { project, playhead } = store.getState();
    const id = clipAtPoint(project, playhead, at.x, at.y);
    if (id) editTitle(id);
  };

  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const at = toProject(e);
    // A click with an unsteady hand moves nothing.
    if (!d.changed && Math.hypot(at.x - d.from.x, at.y - d.from.y) < 3 * unit) return;
    const free = e.altKey || !store.getState().snapping;

    if (d.grip === 'move') {
      let dx = at.x - d.from.x;
      let dy = at.y - d.from.y;
      if (e.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      const upright = d.box.rotation % 180 === 0;
      const stops = (frame: number, own: number) => (upright ? [0, (own - frame) / 2, (frame - own) / 2] : [0]);
      const snapX = free ? null : nearest(d.x + dx, stops(frameWidth, d.box.width), SNAP * unit);
      const snapY = free ? null : nearest(d.y + dy, stops(frameHeight, d.box.height), SNAP * unit);
      // A smaller picture that went left touches the left edge; one larger than the frame touches the right.
      const line = (snap: number | null, frame: number, own: number) =>
        (snap === null ? null : snap === 0 ? frame / 2 : (snap < 0) === (own < frame) ? 0 : frame);
      setGuides({ x: line(snapX, frameWidth, d.box.width), y: line(snapY, frameHeight, d.box.height) });
      write(d, { x: Math.round(snapX ?? d.x + dx), y: Math.round(snapY ?? d.y + dy) });
    } else if (d.grip === 'scale') {
      const before = Math.hypot(d.from.x - d.box.cx, d.from.y - d.box.cy);
      const now = Math.hypot(at.x - d.box.cx, at.y - d.box.cy);
      if (before < 1e-3) return;
      const scale = Math.min(20, Math.max(0.01, (d.scale * now) / before));
      write(d, { scale: !free && Math.abs(scale - 1) < 0.015 ? 1 : Number(scale.toFixed(3)) });
    } else {
      const angle = (p: { x: number; y: number }) => (Math.atan2(p.y - d.box.cy, p.x - d.box.cx) * 180) / Math.PI;
      // The short way round, so that a turn past the left side does not jump by 360.
      const turn = ((angle(at) - angle(d.from) + 540) % 360) - 180;
      let rotation = d.box.rotation + turn;
      if (e.shiftKey) rotation = Math.round(rotation / 15) * 15;
      else if (!free) rotation = nearest(rotation, [Math.round(rotation / 90) * 90], 2) ?? rotation;
      write(d, { rotation: Number(rotation.toFixed(1)) });
    }
  };

  const finish = () => {
    if (!drag.current) return;
    drag.current = null;
    setGuides({ x: null, y: null });
    store.endCoalesce();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const d = drag.current;
      if (!d || e.key !== 'Escape') return;
      e.preventDefault();
      finish();
      if (d.changed) store.undo();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const shown = target && !playing ? target : null;
  const grip = 9 * unit;
  const stalk = shown ? stalkLength(shown, unit, frameWidth, frameHeight) : 0;
  return (
    <svg
      ref={ref} className="transform-overlay" viewBox={`0 0 ${frameWidth} ${frameHeight}`} preserveAspectRatio="none" aria-hidden="true"
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={finish} onPointerCancel={finish} onDoubleClick={onDoubleClick}
    >
      {guides.x !== null && <line className="guide" x1={guides.x} x2={guides.x} y1={0} y2={frameHeight} />}
      {guides.y !== null && <line className="guide" y1={guides.y} y2={guides.y} x1={0} x2={frameWidth} />}
      {shown && (
        <g transform={`translate(${shown.cx} ${shown.cy}) rotate(${shown.rotation})`} className={shown.locked ? 'is-locked' : undefined}>
          <rect data-grip="move" className="outline" x={-shown.width / 2} y={-shown.height / 2} width={shown.width} height={shown.height} />
          {!shown.locked && (
            <>
              <line className="stalk" x1={0} x2={0} y1={-shown.height / 2} y2={-shown.height / 2 - stalk} />
              <circle data-grip="rotate" className="grip grip-rotate" cx={0} cy={-shown.height / 2 - stalk} r={grip * 0.6} />
              {[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => (
                <rect
                  key={`${x}${y}`} data-grip="scale" className={x === y ? 'grip grip-nwse' : 'grip grip-nesw'}
                  x={(x! * shown.width) / 2 - grip / 2} y={(y! * shown.height) / 2 - grip / 2} width={grip} height={grip}
                />
              ))}
            </>
          )}
        </g>
      )}
    </svg>
  );
}

/** How far the turning grip stands above the picture. It hangs inside, so negative, when above is outside the frame. */
function stalkLength(box: PictureBox, unit: number, frameWidth: number, frameHeight: number): number {
  const length = 22 * unit;
  const angle = (box.rotation * Math.PI) / 180;
  const reach = box.height / 2 + length;
  const x = box.cx + Math.sin(angle) * reach;
  const y = box.cy - Math.cos(angle) * reach;
  const edge = 5 * unit;
  const visible = x > edge && x < frameWidth - edge && y > edge && y < frameHeight - edge;
  return visible ? length : -Math.min(length, box.height / 4);
}
