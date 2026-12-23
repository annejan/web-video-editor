import { useState, type KeyboardEvent } from 'react';

interface NumberFieldProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string | undefined;
  /** Digits after the point; follows from `step` when left out. */
  digits?: number;
  /** Text for special values, e.g. −∞ for silence. */
  format?: (value: number) => string | null;
  disabled?: boolean;
  onChange: (value: number) => void;
  /** The end of a series of changes. */
  onDone?: () => void;
  className?: string;
  id?: string;
}

const digitsOf = (step: number): number => Math.max(0, Math.min(4, -Math.floor(Math.log10(step) + 1e-9)));

/** Text field for a number. Takes effect on Enter or on leaving; the arrow keys step, with Shift ten times as far. */
export function NumberField({
  label, value, min = -Infinity, max = Infinity, step = 1, unit, digits = digitsOf(step), format, disabled, onChange, onDone, className = '', id,
}: NumberFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? format?.(value) ?? String(Number(value.toFixed(digits)));

  const apply = (n: number) => {
    const clamped = Math.min(max, Math.max(min, Number(n.toFixed(digits))));
    if (clamped !== value) onChange(clamped);
  };
  const commit = () => {
    if (draft === null) return;
    const n = parseFloat(draft.replace(',', '.').replace('−', '-'));
    if (Number.isFinite(n)) apply(n);
    setDraft(null);
    onDone?.();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      commit();
      e.currentTarget.select();
    } else if (e.key === 'Escape' && draft !== null) {
      // Gives up the draft only; a dialog around the field stays open.
      e.preventDefault();
      e.stopPropagation();
      setDraft(null);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const typed = draft === null ? NaN : parseFloat(draft.replace(',', '.'));
      setDraft(null);
      apply((Number.isFinite(typed) ? typed : value) + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1));
    }
  };

  return (
    <span className={`number-field ${className}`}>
      <input
        id={id} type="text" inputMode="decimal" autoComplete="off" spellCheck={false} aria-label={label} title={label}
        value={shown} disabled={disabled}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onBlur={() => { commit(); onDone?.(); }} onKeyDown={onKeyDown}
      />
      {unit && <span className="unit" aria-hidden="true">{unit}</span>}
    </span>
  );
}
