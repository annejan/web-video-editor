import { useId, useRef, type ReactNode } from 'react';

interface SelectProps<T extends string | number> {
  label: string;
  value: T;
  options: readonly { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
  id?: string;
  title?: string;
}

/** A native select for strings or numbers. */
export function Select<T extends string | number>({ label, value, options, onChange, disabled, className = '', id, title }: SelectProps<T>) {
  const byKey = useRef(false);
  return (
    <select
      id={id} className={`select ${className}`} aria-label={label} title={title ?? label} value={String(value)} disabled={disabled}
      onPointerDown={() => { byKey.current = false; }}
      onKeyDown={() => { byKey.current = true; }}
      onChange={(e) => {
        const chosen = options.find((o) => String(o.value) === e.currentTarget.value);
        if (chosen) onChange(chosen.value);
        // After a mouse click the next letter key is for a tool. With the keyboard every arrow or letter is a change, and
        // the next one belongs here too.
        if (!byKey.current) e.currentTarget.blur();
      }}
    >
      {options.map((o) => <option key={String(o.value)} value={String(o.value)} disabled={o.disabled}>{o.label}</option>)}
    </select>
  );
}

interface ColourFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onDone?: () => void;
  disabled?: boolean;
}

/** Colour picker with the hex value next to it. */
export function ColourField({ label, value, onChange, onDone, disabled }: ColourFieldProps) {
  return (
    <span className="colour-field">
      <input type="color" aria-label={label} title={label} value={value} disabled={disabled}
        onChange={(e) => onChange(e.currentTarget.value)} onBlur={onDone} />
      <input
        key={value} type="text" aria-label={`${label}, hexadecimal`} defaultValue={value} maxLength={7} spellCheck={false} disabled={disabled}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        onBlur={(e) => {
          const hex = normaliseHex(e.currentTarget.value);
          if (hex && hex !== value) onChange(hex);
          else e.currentTarget.value = value;
          onDone?.();
        }}
      />
    </span>
  );
}

function normaliseHex(text: string): string | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim());
  if (!m?.[1]) return null;
  const digits = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return `#${digits.toLowerCase()}`;
}

export function Check({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.currentTarget.checked)} />
      <span>{label}</span>
    </label>
  );
}

/** A label in the left column and its control in the right one. */
export function Row({ label, children, hint }: { label: string; children: ReactNode | ((id: string) => ReactNode); hint?: string }) {
  const id = useId();
  return (
    <div className="row">
      {typeof children === 'function' ? <label htmlFor={id}>{label}</label> : <span className="row-label">{label}</span>}
      <div className="row-control">{typeof children === 'function' ? children(id) : children}</div>
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}
