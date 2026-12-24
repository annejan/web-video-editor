import { type KeyboardEvent, useRef } from 'react';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import { MAX_SUBTITLE_TEXT } from '../../core/subtitles';
import type { Subtitle } from '../../core/types';

const LABEL = 'Edit subtitle';

interface Props {
  subtitle: Subtitle;
  label: string;
  rows: number;
  className?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Enter or Escape was pressed; without it Enter begins a new line. */
  onLeave?: (key: 'Enter' | 'Escape') => void;
}

/** The text of a subtitle. What is typed shows in the monitor at once, and is one step to undo. */
export function SubtitleText({ subtitle, label, rows, className = '', disabled, autoFocus, onLeave }: Props) {
  const { id, text } = subtitle;
  const before = useRef(text);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const changed = text !== before.current;
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (changed && store.getState().undoLabel === LABEL) store.undo();
      if (onLeave) onLeave('Escape');
      else e.currentTarget.blur();
    } else if (e.key === 'Enter' && !e.shiftKey && onLeave) {
      e.preventDefault();
      onLeave('Enter');
    } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !changed) {
      // The field undoes the typing. Before that there is only what was done to the subtitle itself.
      e.preventDefault();
      store.undo();
    }
  };

  return (
    <textarea
      className={`title-text ${className}`} aria-label={label} dir="auto" value={text} rows={rows} maxLength={MAX_SUBTITLE_TEXT}
      placeholder="Type the text" disabled={disabled} autoFocus={autoFocus} title={onLeave ? 'Shift+Enter for a new line' : undefined}
      onFocus={() => { store.endCoalesce(); before.current = text; }}
      onChange={(e) => {
        const typed = e.currentTarget.value;
        store.edit(LABEL, (p) => ops.setSubtitleText(p, id, typed), `subtitle-text:${id}`);
      }}
      onBlur={() => store.endCoalesce()} onKeyDown={onKeyDown}
    />
  );
}
