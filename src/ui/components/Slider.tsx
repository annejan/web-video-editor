import { useEffect, useRef } from 'react';

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** Double-click goes back to it. */
  defaultValue?: number;
  valueText?: string;
  disabled?: boolean;
  onChange: (value: number) => void;
  /** The knob was let go: the end of one undo step. */
  onDone?: () => void;
  className?: string;
}

export function Slider({ label, value, min, max, step, defaultValue, valueText, disabled, onChange, onDone, className = '' }: SliderProps) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(onDone);
  useEffect(() => { done.current = onDone; });
  // React's onChange is the `input` event. The real `change` event comes when the knob is let go.
  useEffect(() => {
    const input = ref.current;
    const listener = () => done.current?.();
    input?.addEventListener('change', listener);
    return () => input?.removeEventListener('change', listener);
  }, []);
  const share = (v: number) => (max > min ? Math.min(1, Math.max(0, (v - min) / (max - min))) : 0);
  const origin = min < 0 && max > 0 ? share(0) : 0;
  const now = share(value);

  return (
    <input
      ref={ref} type="range" className={`slider ${className}`} aria-label={label} aria-valuetext={valueText}
      min={min} max={max} step={step} value={value} disabled={disabled}
      title={defaultValue === undefined ? label : `${label} (double-click to reset)`}
      style={{ '--from': `${Math.min(origin, now) * 100}%`, '--to': `${Math.max(origin, now) * 100}%` } as React.CSSProperties}
      onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
      onDoubleClick={() => {
        if (defaultValue === undefined) return;
        onChange(defaultValue);
        onDone?.();
      }}
    />
  );
}
