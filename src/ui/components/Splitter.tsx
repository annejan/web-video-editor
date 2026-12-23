import { useRef, type KeyboardEvent, type PointerEvent } from 'react';

interface SplitterProps {
  label: string;
  /** `vertical` is a standing bar between a left and a right pane. */
  orientation: 'vertical' | 'horizontal';
  /** Size of the pane it controls, in pixels. */
  value: number;
  min: number;
  max: number;
  /** The pane is on the right of or below the bar, so it grows the other way. */
  reversed?: boolean;
  onChange: (value: number) => void;
  onReset: () => void;
}

export function Splitter({ label, orientation, value, min, max, reversed = false, onChange, onReset }: SplitterProps) {
  const drag = useRef<{ from: number; value: number } | null>(null);
  const vertical = orientation === 'vertical';
  const clamp = (v: number) => Math.round(Math.min(Math.max(min, max), Math.max(min, v)));
  const at = (e: PointerEvent) => (vertical ? e.clientX : e.clientY);

  const onKeyDown = (e: KeyboardEvent) => {
    const [less, more] = vertical ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    const sign = e.key === more ? 1 : e.key === less ? -1 : 0;
    if (sign) onChange(clamp(value + sign * (reversed ? -1 : 1) * (e.shiftKey ? 50 : 10)));
    else if (e.key === 'Home') onChange(min);
    else if (e.key === 'End') onChange(max);
    else return;
    e.preventDefault();
  };

  return (
    <div
      className={`splitter splitter-${orientation}`} role="separator" tabIndex={0} aria-label={label}
      aria-orientation={orientation} aria-valuenow={Math.round(value)} aria-valuemin={min} aria-valuemax={Math.round(max)}
      title="Drag to resize, double-click to reset"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { from: at(e), value };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d) onChange(clamp(d.value + (at(e) - d.from) * (reversed ? -1 : 1)));
      }}
      onPointerUp={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
      onDoubleClick={onReset} onKeyDown={onKeyDown}
    />
  );
}
