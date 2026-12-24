import { memo, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import { isTooFast, MAX_READING_SPEED, readingSpeed, subtitleAt, subtitleEnd } from '../../core/subtitles';
import type { Id, Rational, Subtitle } from '../../core/types';
import { IconButton } from '../components/Button';
import { TimecodeField } from '../components/TimecodeField';
import { ui } from '../components/ui-state';
import { Icon } from '../icons';
import { useEditor } from '../useEditor';
import { addSubtitle, deleteSubtitle, goTo, joinWithNext, pickSubtitles, subtitlesOf } from './actions';
import { SubtitleText } from './SubtitleText';
import './subtitles.css';

const ROW = 80;
/** Rows above and below the visible ones, so that Tab and a quick scroll find something there. */
const EXTRA = 4;

/** All subtitles in the order of time. Only the rows in view exist, so that it stays quick with thousands. */
export function SubtitleList() {
  const items = useEditor(subtitlesOf);
  const fps = useEditor((s) => s.project.settings.fps);
  const locked = useEditor((s) => s.project.subtitles?.locked ?? false);
  const current = useEditor((s) => subtitleAt(subtitlesOf(s), s.playhead)?.id ?? null);
  const list = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState<Id | null>(null);
  const { first, last } = useRows(list, items.length);
  const fast = useMemo(() => items.filter((s) => isTooFast(s, fps)), [items, fps]);

  const reveal = useCallback((index: number) => {
    const el = list.current;
    if (!el || index < 0) return;
    const top = index * ROW;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW - el.clientHeight;
  }, []);

  // The list goes along with the playhead, but not away from somebody who is typing in it.
  useEffect(() => {
    if (current !== null && !list.current?.contains(document.activeElement)) reveal(items.findIndex((s) => s.id === current));
  }, [current, items, reveal]);

  const leave = useCallback((id: Id, key: 'Enter' | 'Escape') => {
    const now = subtitlesOf(store.getState());
    const index = now.findIndex((s) => s.id === id) + (key === 'Enter' ? 1 : 0);
    const item = now[index];
    if (key === 'Escape' || !item) {
      list.current?.focus({ preventScroll: true });
      return;
    }
    flushSync(() => setFocused(item.id));
    reveal(index);
    list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(item.id)}"] textarea`)?.focus({ preventScroll: true });
  }, [reveal]);

  /** The keyboard goes to the same button of the one that takes its place. */
  const remove = useCallback((id: Id) => {
    const index = subtitlesOf(store.getState()).findIndex((s) => s.id === id);
    deleteSubtitle(id);
    const now = subtitlesOf(store.getState());
    const item = now[Math.min(index, now.length - 1)];
    if (!item) return;
    flushSync(() => setFocused(item.id));
    reveal(now.indexOf(item));
    list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(item.id)}"] [data-delete]`)?.focus({ preventScroll: true });
  }, [reveal]);

  const nextFast = () => {
    const { playhead } = store.getState();
    const next = fast.find((s) => s.start > playhead) ?? fast[0];
    if (!next) return;
    goTo(next);
    reveal(items.indexOf(next));
  };

  const rows: { item: Subtitle; index: number }[] = [];
  for (let index = first; index < Math.min(last, items.length); index++) rows.push({ item: items[index]!, index });
  const away = focused === null ? -1 : items.findIndex((s) => s.id === focused);
  // The row with the keyboard stays, also when it scrolls out of sight.
  if (away >= 0 && away < first) rows.unshift({ item: items[away]!, index: away });
  else if (away >= last) rows.push({ item: items[away]!, index: away });

  return (
    <section className="pane subtitle-list" aria-label="List of subtitles">
      <header className="pane-head">
        <h2>Subtitles</h2>
        <span className="pane-count">{items.length || ''}</span>
        {fast.length > 0 && (
          <button type="button" className="button button-small subtitle-fast" onClick={nextFast} aria-label={`${fast.length} too fast, go to the next`}
            title={`More than ${MAX_READING_SPEED} characters per second is hard to follow. ${fast.length === 1 ? 'One subtitle has' : `${fast.length} subtitles have`} more. Click for the next.`}>
            <Icon name="warning" size={13} /> {fast.length}
          </button>
        )}
        <IconButton icon="plus" label="Add a subtitle at the playhead" disabled={locked} onClick={() => addSubtitle()} />
        <IconButton icon="import" label="Import subtitles" tip="Import subtitles from an .srt or .vtt file" disabled={locked} onClick={pickSubtitles} />
        <IconButton icon="close" label="Close the list" tip="Back to the bin" onClick={() => ui.set({ subtitleList: false })} />
      </header>
      {items.length === 0 ? (
        <div className="empty">
          <p><strong>No subtitles yet</strong></p>
          <p>Add one at the playhead, or open an .srt or .vtt file.</p>
          <button type="button" className="button button-primary" disabled={locked} onClick={pickSubtitles}><Icon name="import" /> Import subtitles…</button>
        </div>
      ) : (
        <div ref={list} className="subtitle-rows" tabIndex={-1} data-testid="subtitle-list">
          <div role="list" aria-label="Subtitles" style={{ height: items.length * ROW }}
            onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(null); }}>
            {rows.map(({ item, index }) => (
              <Row key={item.id} item={item} index={index} count={items.length} fps={fps} locked={locked} current={item.id === current}
                onFocus={setFocused} onLeave={leave} onDelete={remove} />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

/** The rows to draw: changes only when the view has moved by a whole row. */
function useRows(list: RefObject<HTMLDivElement | null>, count: number): { first: number; last: number } {
  const [range, setRange] = useState({ first: 0, last: 30 });
  const some = count > 0;
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const update = () => {
      const first = Math.max(0, Math.floor(el.scrollTop / ROW) - EXTRA);
      const last = Math.ceil((el.scrollTop + el.clientHeight) / ROW) + EXTRA;
      setRange((old) => (old.first === first && old.last === last ? old : { first, last }));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    el.addEventListener('scroll', update, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', update);
    };
  }, [list, some]);
  return range;
}

interface RowProps {
  item: Subtitle;
  index: number;
  count: number;
  fps: Rational;
  locked: boolean;
  current: boolean;
  onFocus: (id: Id) => void;
  onLeave: (id: Id, key: 'Enter' | 'Escape') => void;
  onDelete: (id: Id) => void;
}

const Row = memo(function Row({ item, index, count, fps, locked, current, onFocus, onLeave, onDelete }: RowProps) {
  const { id, start } = item;
  const end = subtitleEnd(item);
  const number = index + 1;
  const speed = Math.round(readingSpeed(item, fps));
  const fast = isTooFast(item, fps);
  const trim = (edge: 'start' | 'end', delta: number) => store.edit('Trim subtitle', (p) => ops.trimSubtitle(p, { id, edge, delta }));
  const go = () => {
    const { playhead } = store.getState();
    // Not back to the start for somebody who works at a moment in it.
    if (playhead < start || playhead >= end) goTo(item);
    else store.set({ selection: [id], activeMonitor: 'project' });
  };
  return (
    <div
      className={`subtitle-item${current ? ' is-current' : ''}`} style={{ top: index * ROW, height: ROW }} role="listitem" data-row={id}
      aria-setsize={count} aria-posinset={number} aria-current={current || undefined}
      onFocus={(e) => {
        onFocus(id);
        // The buttons do their own work, wherever the playhead is.
        if (!(e.target as Element).closest('button')) go();
      }}
      onClick={(e) => { if (!(e.target as Element).closest('button, input, textarea')) goTo(item); }}
    >
      <div className="subtitle-times">
        <button type="button" className="subtitle-number" aria-label={`Go to subtitle ${number}`} title="Go to its start" onClick={() => goTo(item)}>{number}</button>
        <TimecodeField label={`Start of subtitle ${number}`} frame={start} fps={fps} disabled={locked} onCommit={(f) => trim('start', f - start)} />
        <TimecodeField label={`End of subtitle ${number}`} frame={end} fps={fps} disabled={locked} onCommit={(f) => trim('end', f - end)} />
        <span className={`subtitle-speed${fast ? ' is-fast' : ''}`}
          title={`${speed} characters per second${fast ? `: more than ${MAX_READING_SPEED} is hard to follow` : ''}`}>
          {fast && <Icon name="warning" size={12} />}{speed}<span className="visually-hidden"> characters per second{fast ? ', too fast to read' : ''}</span>
        </span>
      </div>
      <SubtitleText subtitle={item} label={`Text of subtitle ${number}`} rows={2} disabled={locked} onLeave={(key) => onLeave(id, key)} />
      <div className="subtitle-buttons">
        <IconButton icon="close" label={`Delete subtitle ${number}`} tip="Delete" size={13} disabled={locked} data-delete onClick={() => onDelete(id)} />
        <IconButton icon="down" label={`Join subtitle ${number} with the next`} tip="Join with the next" size={13} disabled={locked || number === count} onClick={() => joinWithNext(id)} />
      </div>
    </div>
  );
});
