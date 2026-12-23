import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Tool } from '../../core/contracts';
import { store } from '../../core/store';
import { formatTimecode, parseTimecode } from '../../core/time';
import { projectDuration } from '../../core/evaluate';
import { Icon } from '../icons';
import { tip } from '../keys';
import type { ShortcutId } from '../keys';
import { runShortcut } from '../menu/actions';
import { useEditor } from '../useEditor';
import { openMenu } from './ContextMenu';
import { addTrackEntries } from './menus';
import { scrubTo } from './Ruler';
import { TimelineIcon } from './TimelineIcon';
import { clampZoom, MAX_ZOOM, MIN_ZOOM, view } from './view';

const TOOLS: { tool: Tool; label: string; hint: string }[] = [
  { tool: 'select', label: 'Select', hint: 'Move and trim clips. Shift while trimming closes the gap.' },
  { tool: 'razor', label: 'Razor', hint: 'Click a clip to cut it. Shift cuts all tracks.' },
  { tool: 'spacer', label: 'Spacer', hint: 'Drag to insert or remove space on all tracks. Ctrl for one track.' },
  { tool: 'slip', label: 'Slip', hint: 'Drag a clip to show another part of its source.' },
];

const SLIDER_STEPS = 1000;
const toSlider = (zoom: number, lo: number) => (Math.log(zoom / lo) / Math.log(MAX_ZOOM / lo)) * SLIDER_STEPS;
const fromSlider = (at: number, lo: number) => lo * (MAX_ZOOM / lo) ** (at / SLIDER_STEPS);

export function Toolbar() {
  const tool = useEditor((s) => s.tool);
  const snapping = useEditor((s) => s.snapping);
  const empty = useEditor((s) => s.selection.length === 0);
  return (
    <div className="tl-toolbar" role="toolbar" aria-label="Timeline tools">
      <div className="tl-group" role="radiogroup" aria-label="Tool">
        {TOOLS.map((t) => (
          <button
            key={t.tool} type="button" role="radio" aria-checked={tool === t.tool} aria-label={`${t.label} tool`} data-testid={`tool-${t.tool}`}
            title={`${tip(`tool-${t.tool}`)}: ${t.hint}`} className={`tl-button${tool === t.tool ? ' is-on' : ''}`}
            onClick={() => store.set({ tool: t.tool })}
          >
            <TimelineIcon name={t.tool} />
          </button>
        ))}
      </div>
      <div className="tl-group">
        <button type="button" className={`tl-button${snapping ? ' is-on' : ''}`} aria-pressed={snapping} aria-label="Snapping" title={tip('snapping')}
          data-testid="snapping" onClick={() => runShortcut('snapping')}>
          <TimelineIcon name="magnet" />
        </button>
      </div>
      <div className="tl-group">
        <Action id="split"><TimelineIcon name="split" /></Action>
        <Action id="delete" disabled={empty}><Icon name="bin" /></Action>
        <Action id="marker"><TimelineIcon name="marker" /></Action>
        <button type="button" className="tl-button" aria-label="Add track" aria-haspopup="menu" title="Add track" data-testid="add-track"
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            openMenu(box.left, box.bottom + 2, addTrackEntries());
          }}>
          <Icon name="plus" />
        </button>
      </div>
      <Timecode />
      <Zoom />
    </div>
  );
}

function Action({ id, disabled, children }: { id: ShortcutId; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" className="tl-button" disabled={disabled} aria-label={tip(id).replace(/ \([^)]*\)$/, '')} title={tip(id)}
      data-testid={`tl-${id}`} onClick={() => runShortcut(id)}>
      {children}
    </button>
  );
}

/** Written straight into the page: during playback it changes with every picture. */
function Timecode() {
  const ref = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (editing) return;
    const update = () => {
      const { playhead, project } = store.getState();
      const text = formatTimecode(playhead, project.settings.fps);
      if (ref.current && ref.current.textContent !== text) ref.current.textContent = text;
    };
    update();
    return store.subscribe(update);
  }, [editing]);

  if (!editing) {
    return (
      <button ref={ref} type="button" className="tl-timecode" data-testid="timecode" title="Position of the playhead. Click to type one." onClick={() => setEditing(true)} />
    );
  }
  const { playhead, project } = store.getState();
  const accept = (text: string) => {
    const frames = parseTimecode(text, project.settings.fps);
    setEditing(false);
    if (frames === null) return;
    const target = /^\s*[+-]/.test(text) ? playhead + frames : frames;
    scrubTo(target);
    view.reveal(store.getState().playhead);
  };
  return (
    <input
      className="tl-timecode" type="text" autoFocus defaultValue={formatTimecode(playhead, project.settings.fps)} aria-label="Go to time code"
      onFocus={(e) => e.currentTarget.select()} onBlur={() => setEditing(false)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') accept(e.currentTarget.value);
        else if (e.key === 'Escape') setEditing(false);
      }}
    />
  );
}

function Zoom() {
  const zoom = useEditor((s) => s.zoom);
  // The slider starts where the whole project fits, so that its length is of use for short projects too.
  const lowest = useEditor((s) => {
    const frames = projectDuration(s.project);
    return frames > 0 ? Math.max(MIN_ZOOM, Math.min(1, 2 ** Math.floor(Math.log2(400 / frames)))) : 0.05;
  });
  const lo = Math.min(lowest, zoom);
  return (
    <div className="tl-group tl-zoom">
      <button type="button" className="tl-button" aria-label="Zoom out" title={tip('zoom-out')} onClick={() => view.zoomTo(zoom / 1.4)}>
        <TimelineIcon name="minus" />
      </button>
      <input
        type="range" min={0} max={SLIDER_STEPS} step={1} value={Math.round(toSlider(clampZoom(zoom), lo))} aria-label="Zoom of the timeline"
        data-testid="zoom" onChange={(e) => view.zoomTo(fromSlider(Number(e.currentTarget.value), lowest))}
      />
      <button type="button" className="tl-button" aria-label="Zoom in" title={tip('zoom-in')} onClick={() => view.zoomTo(zoom * 1.4)}>
        <Icon name="plus" />
      </button>
      <button type="button" className="tl-button" aria-label="Fit the whole timeline" title={tip('zoom-fit')} data-testid="zoom-fit" onClick={() => view.fit()}>
        <TimelineIcon name="fit" />
      </button>
    </div>
  );
}
