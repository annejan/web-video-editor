import { useRef, useState } from 'react';
import { formatTimecode, parseTimecode } from '../../core/time';
import type { Rational } from '../../core/types';

interface TimecodeFieldProps {
  label: string;
  frame: number;
  fps: Rational;
  disabled?: boolean;
  onCommit: (frame: number) => void;
  className?: string;
}

/** A time code that can be typed over; a sign makes it relative. */
export function TimecodeField({ label, frame, fps, disabled, onCommit, className = '' }: TimecodeFieldProps) {
  /** From the moment the field has the focus: it stands still then, also while the film plays. */
  const [draft, setDraft] = useState<string | null>(null);
  const before = useRef('');
  const commit = () => {
    if (draft === null) return;
    if (draft === before.current) {
      setDraft(null);
      return;
    }
    const typed = parseTimecode(draft, fps);
    setDraft(null);
    if (typed === null) return;
    const next = Math.max(0, /^\s*[+-]/.test(draft) ? frame + typed : typed);
    if (next !== frame) onCommit(next);
  };
  return (
    <input
      type="text" className={`timecode ${className}`} aria-label={label} autoComplete="off" spellCheck={false} disabled={disabled}
      title={`${label}. Type 1:02 (minutes and seconds), 12.5 (seconds), 125 (frames), +10 or -10`}
      value={draft ?? formatTimecode(frame, fps)}
      onFocus={(e) => { before.current = formatTimecode(frame, fps); setDraft(before.current); e.currentTarget.select(); }}
      onChange={(e) => setDraft(e.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          // Leaving the field commits. Doing so here as well would apply the change twice.
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          setDraft(null);
          // Blur would commit the draft of this render.
          const field = e.currentTarget;
          setTimeout(() => field.blur());
        }
      }}
    />
  );
}
