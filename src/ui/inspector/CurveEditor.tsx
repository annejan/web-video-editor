import { type KeyboardEvent as ReactKeyboardEvent, type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  addCurvePoint, curveFunction, isRemovable, isStraight, MAX_CURVE_POINTS, moveCurvePoint, removeCurvePoint, straightCurve, widestGap,
} from '../../core/curves';
import type { EffectCurveDef } from '../../core/effect-defs';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import type { CurvePoint, EffectInstance, Id, Project } from '../../core/types';
import { IconButton } from '../components/Button';
import { findClip } from '../components/clips';
import { NumberField } from '../components/NumberField';
import './curves.css';

/** Levels are shown as in the scopes, 0 to 255. */
const LEVELS = 255;
const level = (v: number): number => Math.round(v * LEVELS);

/** The curve in a square of LEVELS on each side, for an SVG path. */
function pathOf(points: readonly CurvePoint[]): string {
  const read = curveFunction(points);
  const steps = 128;
  return Array.from({ length: steps + 1 }, (_, i) =>
    `${i ? 'L' : 'M'}${((i / steps) * LEVELS).toFixed(2)} ${((1 - read(i / steps)) * LEVELS).toFixed(2)}`).join('');
}

interface Drag {
  index: number;
  original: CurvePoint[];
  /** Before the point was moved or added. */
  before: Project;
  /** Where the pointer went down, in pixels of the screen. */
  from: { x: number; y: number };
  /** From the pointer to the middle of the point. */
  grip: CurvePoint;
  moved: boolean;
}

/** Pixels that the pointer may move before a click becomes a drag. */
const UNSTEADY = 3;

interface CurveEditorProps {
  clipId: Id;
  effect: EffectInstance;
  defs: readonly EffectCurveDef[];
}

/** The tone curves of an effect, one at a time. The square handles the mouse and the keys for its points. */
export function CurveEditor({ clipId, effect, defs }: CurveEditorProps) {
  const [key, setKey] = useState(defs[0]!.key);
  const [chosen, setChosen] = useState(0);
  const square = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  /** The point that gets the focus after the next change. */
  const focus = useRef<number | null>(null);
  const curveOf = (e: EffectInstance, curve: string): CurvePoint[] => e.curves?.[curve] ?? straightCurve();
  const points = curveOf(effect, key);
  const index = Math.min(chosen, points.length - 1);
  const point = points[index]!;
  const label = defs.find((d) => d.key === key)!.label;

  useLayoutEffect(() => {
    const wanted = focus.current;
    focus.current = null;
    if (wanted !== null) square.current?.querySelector<HTMLElement>(`[data-index="${wanted}"]`)?.focus({ preventScroll: true });
  }, [effect]);

  /** Returns the curve as it is after the change. */
  const change = (what: string, fn: (points: CurvePoint[]) => CurvePoint[], coalesce = false): CurvePoint[] => {
    let result = points;
    store.edit(what, (p) => ops.updateEffect(p, clipId, effect.id, (e) => {
      const old = curveOf(e, key);
      result = fn(old);
      return result === old ? e : { ...e, curves: { ...e.curves, [key]: result } };
    }), coalesce ? `curve:${effect.id}:${key}` : undefined);
    return result;
  };
  const move = (x: number, y: number) => change('Change curve', (old) => moveCurvePoint(old, index, x, y), true);
  const add = (x: number, y?: number, coalesce = false): number | null => {
    const next = change('Add curve point', (old) => addCurvePoint(old, x, y), coalesce);
    if (next === points) return null;
    const added = next.findIndex((p) => !points.includes(p));
    setChosen(added);
    focus.current = added;
    return added;
  };
  const remove = (from: number) => {
    if (!isRemovable(points, from)) return;
    setChosen(from - 1);
    focus.current = from - 1;
    change('Remove curve point', (old) => removeCurvePoint(old, from));
  };

  const at = (e: PointerEvent): CurvePoint => {
    const { left, top, width, height } = square.current!.getBoundingClientRect();
    return { x: (e.clientX - left) / width, y: 1 - (e.clientY - top) / height };
  };
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    store.endCoalesce();
    const hit = (e.target as HTMLElement).dataset['index'];
    const { x, y } = at(e);
    const before = store.getState().project;
    const started = hit === undefined ? add(x, y, true) : Number(hit);
    if (started === null) return;
    setChosen(started);
    if (hit !== undefined) (e.target as HTMLElement).focus({ preventScroll: true });
    square.current!.setPointerCapture(e.pointerId);
    const now = findClip(store.getState().project, clipId)?.clip.effects.find((f) => f.id === effect.id);
    const original = now ? curveOf(now, key) : [];
    const grabbed = original[started];
    drag.current = grabbed ? {
      index: started, original, before, from: { x: e.clientX, y: e.clientY }, grip: { x: grabbed.x - x, y: grabbed.y - y }, moved: false,
    } : null;
  };
  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (!(e.buttons & 1)) {
      endDrag();
      return;
    }
    if (!d.moved && Math.hypot(e.clientX - d.from.x, e.clientY - d.from.y) < UNSTEADY) return;
    d.moved = true;
    const { x, y } = at(e);
    change('Change curve', () => moveCurvePoint(d.original, d.index, x + d.grip.x, y + d.grip.y), true);
  };
  const endDrag = () => {
    if (!drag.current) return;
    drag.current = null;
    store.endCoalesce();
  };

  useEffect(() => {
    const onEscape = (e: KeyboardEvent) => {
      const d = drag.current;
      if (!d || e.key !== 'Escape') return;
      e.preventDefault();
      drag.current = null;
      store.endCoalesce();
      if (store.getState().project !== d.before) store.undo();
    };
    window.addEventListener('keydown', onEscape, true);
    return () => window.removeEventListener('keydown', onEscape, true);
  }, []);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const from = Number((e.target as HTMLElement).dataset['index'] ?? NaN);
    if (Number.isNaN(from)) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      // Also for a point that has to stay: the clip is not what is meant here.
      e.preventDefault();
      remove(from);
      return;
    }
    const step = e.shiftKey ? 10 : 1;
    const right = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0;
    const up = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0;
    if (!right && !up) return;
    e.preventDefault();
    const { x, y } = points[from]!;
    move(right ? (level(x) + right) / LEVELS : x, up ? (level(y) + up) / LEVELS : y);
  };

  return (
    <div className="curves">
      <div className="curve-tabs" role="group" aria-label="Curve to change">
        {defs.map((d) => (
          <button key={d.key} type="button" className={`curve-${d.key}`} aria-pressed={d.key === key} onClick={() => { setKey(d.key); setChosen(0); }}>
            {d.label}{isStraight(curveOf(effect, d.key)) ? '' : ' •'}
          </button>
        ))}
      </div>
      <div
        ref={square} className="curve-square" role="group" aria-label={`${label} curve`} title="Click to add a point"
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onLostPointerCapture={endDrag}
        onKeyDown={onKeyDown} onBlur={() => { if (!drag.current) store.endCoalesce(); }}
        // The browser would take the focus away from the point that was just added.
        onMouseDown={(e) => e.preventDefault()}
      >
        <svg viewBox={`0 0 ${LEVELS} ${LEVELS}`} preserveAspectRatio="none" aria-hidden="true">
          <path className="curve-grid" d="M64 0V255M128 0V255M192 0V255M0 63H255M0 127H255M0 191H255M0 255L255 0" />
          {defs.map((d) => (d.key === key ? null : <path key={d.key} className={`curve-line is-behind curve-${d.key}`} d={pathOf(curveOf(effect, d.key))} />))}
          <path className={`curve-line curve-${key}`} d={pathOf(points)} />
        </svg>
        {points.map((p, i) => (
          <button
            key={i} type="button" className="curve-point" data-index={i} aria-pressed={i === index}
            style={{ left: `${p.x * 100}%`, top: `${(1 - p.y) * 100}%` }}
            aria-label={`Point ${i + 1}: ${level(p.x)} becomes ${level(p.y)}`}
            title={`${level(p.x)} becomes ${level(p.y)}. Drag or use the arrow keys to move${isRemovable(points, i) ? ', Delete to remove' : ''}`}
            onFocus={() => setChosen(i)}
          />
        ))}
      </div>
      <div className="curve-values">
        <NumberField label="From level" value={level(point.x)} min={0} max={LEVELS} onChange={(v) => move(v / LEVELS, point.y)} onDone={() => store.endCoalesce()} />
        <Arrow />
        <NumberField label="To level" value={level(point.y)} min={0} max={LEVELS} onChange={(v) => move(point.x, v / LEVELS)} onDone={() => store.endCoalesce()} />
        <span className="curve-buttons">
          <IconButton icon="plus" size={14} label="Add a point" tip="Add a point where there is most room" disabled={points.length >= MAX_CURVE_POINTS}
            onClick={() => add(widestGap(points))} />
          <IconButton icon="bin" size={14} label="Remove the point" disabled={!isRemovable(points, index)} onClick={() => remove(index)} />
          <IconButton icon="reset" size={14} label={`Reset the ${label.toLowerCase()} curve`} disabled={isStraight(points) && points.length === 2}
            onClick={() => { setChosen(0); change('Reset curve', straightCurve); }} />
        </span>
      </div>
    </div>
  );
}

const Arrow = () => <span className="curve-arrow" aria-hidden="true">→</span>;
