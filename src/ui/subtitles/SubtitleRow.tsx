import { memo, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import { isTooFast, subtitleEnd } from '../../core/subtitles';
import { formatTimecode } from '../../core/time';
import type { Id, Rational, Subtitle, SubtitleTrack } from '../../core/types';
import { IconButton } from '../components/Button';
import { ui, useUi } from '../components/ui-state';
import { Icon } from '../icons';
import { openMenu } from '../timeline/ContextMenu';
import { type Drawn, drawnClip, drawnClips, firstAfter, isPlain } from '../timeline/lane-geometry';
import { live } from '../timeline/live';
import { Toggle } from '../timeline/TrackHeader';
import { TimelineIcon } from '../timeline/TimelineIcon';
import { useValue } from '../timeline/value';
import { view, type ViewWindow } from '../timeline/view';
import { useFramePosition } from '../timeline/Ruler';
import { addSubtitle, subtitlesOf } from './actions';
import { onRowContextMenu, onRowDoubleClick, onRowKeyDown, onRowPointerDown, rowMenu } from './row-events';
import { SubtitleText } from './SubtitleText';
import './subtitles.css';

const WITH_HANDLES = 14;
const WITH_LABEL = 26;
const NO_ITEMS: Subtitle[] = [];

interface Props {
  track: SubtitleTrack | undefined;
  window: ViewWindow;
  fps: Rational;
  selection: ReadonlySet<Id>;
  ghosts: ReadonlySet<Id>;
}

/** The subtitle track, above the others. It stays in sight when the tracks scroll. */
export const SubtitleRow = memo(function SubtitleRow({ track, window: seen, fps, selection, ghosts }: Props) {
  const items = track?.items ?? NO_ITEMS;
  const { hidden = false, locked = false } = track ?? {};
  const row = useRef<HTMLDivElement>(null);
  const editing = useUi((s) => s.subtitleToEdit);
  const edited = editing === null ? undefined : items.find((s) => s.id === editing);
  useLayoutEffect(() => {
    view.row = row.current;
    return () => { view.row = null; };
  }, []);

  return (
    <div className="tl-subtitles" data-testid="subtitle-row">
      <div className="tl-header tl-header--subtitle is-low" role="group" aria-label="Subtitle track"
        onContextMenu={(e) => {
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          openMenu(e.clientX || box.left + 20, e.clientY || box.top + 20, rowMenu(null));
        }}
      >
        <div className="tl-header-row">
          <span className="tl-subtitle-name">Subtitles</span>
          <span className="tl-header-buttons">
            <button type="button" className="tl-button tl-button--small" aria-label="Add a subtitle at the playhead" title="Add a subtitle at the playhead"
              disabled={locked} onClick={() => addSubtitle()}><Icon name="plus" size={13} /></button>
            <button type="button" className="tl-button tl-button--small" aria-label="Subtitle menu" title="Import, look and list" aria-haspopup="menu"
              onClick={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                openMenu(box.left, box.bottom + 2, rowMenu(null));
              }}><Icon name="list" size={13} /></button>
            <Toggle on={hidden} label="Hide subtitles" tone="warn"
              onClick={() => store.edit(hidden ? 'Show subtitles' : 'Hide subtitles', (p) => ops.setSubtitleTrack(p, { hidden: !hidden }))}>
              <Icon name={hidden ? 'eye-off' : 'eye'} size={13} />
            </Toggle>
            <Toggle on={locked} label="Lock subtitles" tone="warn"
              onClick={() => store.edit(locked ? 'Unlock subtitles' : 'Lock subtitles', (p) => ops.setSubtitleTrack(p, { locked: !locked }))}>
              {locked ? <Icon name="lock" size={13} /> : <TimelineIcon name="unlock" size={13} />}
            </Toggle>
          </span>
        </div>
      </div>
      <Items ref={row} items={items} hidden={hidden} locked={locked} window={seen} fps={fps} selection={selection} ghosts={ghosts} />
      {edited && !locked && <Editor key={edited.id} subtitle={edited} row={row} />}
    </div>
  );
});

interface ItemsProps extends Omit<Props, 'track'> {
  ref: RefObject<HTMLDivElement | null>;
  items: Subtitle[];
  hidden: boolean;
  locked: boolean;
}

function Items({ ref, items, hidden, locked, window: seen, fps, selection, ghosts }: ItemsProps) {
  const { stop, setFocus, moveFocus } = useFocus(ref, items, seen);
  const drawn = useMemo(() => drawnClips(items, seen), [items, seen]);
  const wide = drawn.filter((d) => !isPlain(d) || d.clip.id === stop);
  if (stop !== null && !wide.some((d) => d.clip.id === stop)) {
    const item = items.find((s) => s.id === stop);
    const next = item ? wide.findIndex((d) => d.clip.start > item.start) : -1;
    if (item) wide.splice(next < 0 ? wide.length : next, 0, drawnClip(item, seen));
  }
  const band = useValue(live, (l) => (l.band?.subtitles ? l.band : null));
  return (
    <div
      ref={ref} className={`tl-lane tl-lane--subtitle${hidden ? ' is-off' : ''}${locked ? ' is-locked' : ''}`} data-testid="subtitle-lane"
      role="group" aria-label={`Subtitles${locked ? ', locked' : ''}`}
      onPointerDown={onRowPointerDown} onMouseDown={(e) => e.preventDefault()} onDoubleClick={onRowDoubleClick} onContextMenu={onRowContextMenu}
      onKeyDown={(e) => onRowKeyDown(e, moveFocus)}
      onFocus={(e) => {
        const item = items.find((s) => s.id === (e.target as HTMLElement).dataset['subtitleId']);
        if (item) setFocus(item);
      }}
    >
      {items.length === 0 && <p className="tl-subtitle-hint">Double-click to add a subtitle, or drop an .srt or .vtt file</p>}
      <div className="tl-strip">
        <Narrow drawn={drawn} origin={seen.origin} selection={selection} />
        {wide.map((d) => (
          <Item key={d.clip.id} subtitle={d.clip} left={d.left - seen.origin} width={d.right - d.left} cut={d.left - d.start} full={d.end - d.start}
            fps={fps} selected={selection.has(d.clip.id)} ghost={ghosts.has(d.clip.id)} locked={locked} focusable={d.clip.id === stop} />
        ))}
      </div>
      {band && <Band from={band.from} to={band.to} />}
    </div>
  );
}

function Band({ from, to }: { from: number; to: number }) {
  const ref = useFramePosition<HTMLDivElement>((el) => {
    const left = Math.max(-4, view.xOf(from));
    el.style.transform = `translateX(${left}px)`;
    el.style.width = `${Math.max(0, Math.min(view.width + 4, view.xOf(to)) - left)}px`;
  }, [from, to]);
  return <div ref={ref} className="tl-band tl-subtitle-band" aria-hidden="true" />;
}

const HEIGHT = 27;
const bars = (drawn: readonly Drawn<Subtitle>[], origin: number): string =>
  drawn.map((d) => `M${d.left - origin} 0h${Math.max(1, d.right - d.left - (d.right - d.left > 2 ? 1 : 0))}v${HEIGHT}H${d.left - origin}z`).join('');

/** Subtitles of a few pixels are one drawing: with an element each, a long film would zoom slowly. */
const Narrow = memo(function Narrow({ drawn, origin, selection }: { drawn: Drawn<Subtitle>[]; origin: number; selection: ReadonlySet<Id> }) {
  const plain = drawn.filter(isPlain);
  if (plain.length === 0) return null;
  const chosen = plain.filter((d) => selection.has(d.clip.id));
  return (
    <svg className="tl-subtitle-narrow" aria-hidden="true">
      <path d={bars(plain, origin)} />
      {chosen.length > 0 && <path className="is-selected" d={bars(chosen, origin)} />}
    </svg>
  );
});

interface ItemProps {
  subtitle: Subtitle;
  left: number;
  width: number;
  cut: number;
  full: number;
  fps: Rational;
  selected: boolean;
  ghost: boolean;
  locked: boolean;
  focusable: boolean;
}

const Item = memo(function Item({ subtitle, left, width, cut, full, fps, selected, ghost, locked, focusable }: ItemProps) {
  const { id, start, duration } = subtitle;
  const text = subtitle.text.replace(/\s+/g, ' ').trim();
  const fast = isTooFast(subtitle, fps);
  return (
    <div
      className={`tl-clip tl-clip--subtitle${selected ? ' is-selected' : ''}${ghost ? ' is-ghost' : ''}${full < 5 ? ' is-plain' : ''}${fast ? ' is-fast' : ''}`}
      style={{ left, width }} data-subtitle-id={id} data-testid={`subtitle-${id}`} role="button" aria-pressed={selected} tabIndex={focusable ? 0 : -1}
      aria-label={`Subtitle ${text || 'without text'}, starts at ${formatTimecode(start, fps)}, length ${formatTimecode(duration, fps)}${fast ? ', too fast to read' : ''}${selected ? ', selected' : ''}`}
    >
      {full >= WITH_LABEL && (
        <div className="tl-clip-label" data-clip-left={left} data-clip-width={width}><span className="tl-clip-name" dir="auto">{text || '…'}</span></div>
      )}
      {(selected || ghost) && <i className="tl-clip-outline" />}
      {full >= WITH_HANDLES && !locked && cut === 0 && <i className="tl-trim tl-trim--start" data-part="trim-start" />}
      {full >= WITH_HANDLES && !locked && cut + width >= full && <i className="tl-trim tl-trim--end" data-part="trim-end" />}
    </div>
  );
});

/** One subtitle can be reached with Tab: the last that had the focus, else the first in view. The arrow keys go on from there. */
function useFocus(ref: RefObject<HTMLDivElement | null>, items: Subtitle[], { from, zoom }: ViewWindow) {
  const [focused, setFocused] = useState<Id | null>(null);
  const kept = focused !== null && items.some((s) => s.id === focused) ? focused : null;
  const first = items[firstAfter(items, from / zoom)] ?? items.at(-1);
  const setFocus = ({ id, start }: Subtitle) => {
    setFocused(id);
    view.reveal(start);
  };
  const moveFocus = (item: Subtitle) => {
    flushSync(() => setFocus(item));
    ref.current?.querySelector<HTMLElement>(`[data-subtitle-id="${CSS.escape(item.id)}"]`)?.focus({ preventScroll: true });
  };
  return { stop: kept ?? first?.id ?? null, setFocus, moveFocus };
}

const EDITOR_WIDTH = 270;

/** The text of one subtitle, right under it. */
function Editor({ subtitle, row }: { subtitle: Subtitle; row: RefObject<HTMLDivElement | null> }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (view.xOf(subtitleEnd(subtitle)) < 0 || view.xOf(subtitle.start) > view.width) view.reveal(subtitle.start);
    const rect = row.current?.getBoundingClientRect();
    if (!rect) return;
    const x = rect.left + Math.max(0, view.xOf(subtitle.start));
    setAt({ left: Math.max(4, Math.min(x, innerWidth - EDITOR_WIDTH - 4)), top: Math.max(4, Math.min(rect.bottom + 2, innerHeight - 96)) });
    // Where it opens is where it stays.
  }, []);

  // As for a title: ready to type another text in its place.
  useEffect(() => { if (at) box.current?.querySelector('textarea')?.select(); }, [at]);

  useEffect(() => {
    const outside = (e: Event) => {
      if (!(e.target instanceof Node && box.current?.contains(e.target))) close();
    };
    addEventListener('pointerdown', outside, true);
    return () => removeEventListener('pointerdown', outside, true);
  }, []);

  if (!at) return null;
  return (
    <div ref={box} className="tl-popover tl-subtitle-editor" style={{ ...at, width: EDITOR_WIDTH }} role="group" aria-label="Edit subtitle">
      <SubtitleText subtitle={subtitle} label="Subtitle text" rows={3} autoFocus onLeave={() => {
        close();
        view.body?.focus({ preventScroll: true });
      }} />
      <IconButton icon="close" label="Close" tip="Close (Enter)" onClick={close} />
    </div>
  );
}

const close = (): void => ui.set({ subtitleToEdit: null });

/** Undo can take away the subtitle whose text is open. Its text must not open by itself when it comes back. */
store.subscribe(() => {
  const { subtitleToEdit } = ui.getState();
  if (subtitleToEdit !== null && !subtitlesOf(store.getState()).some((s) => s.id === subtitleToEdit)) close();
});

/** On the timeline when there are any, or when it was switched on. */
export const isRowShown = (track: SubtitleTrack | undefined, switchedOn: boolean): boolean => switchedOn || (track?.items.length ?? 0) > 0;
