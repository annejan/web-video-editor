import { useRef, useState, useSyncExternalStore } from 'react';
import { projectDuration } from '../../core/evaluate';
import { unsavedProjects } from '../../persist';
import { pickAndImport } from '../bin/import';
import { previewWithProxies } from '../bin/proxies';
import { IconButton } from '../components/Button';
import { Menu, type MenuEntry } from '../components/Menu';
import { openDialog, showScopes, ui, useUi } from '../components/ui-state';
import { Icon, Logo } from '../icons';
import { keyLabel, type ShortcutId, tip } from '../keys';
import { editStyle, joinWithNext, pickSubtitles, saveSubtitles, selectedSubtitle, subtitlesOf } from '../subtitles/actions';
import { useEditor } from '../useEditor';
import { addColour, addTitle, addTrack, hasClipboard, linkSelection, runShortcut, unlinkSelection } from './actions';
import './menu.css';
import { recordingsOf, saveRecordings } from '../voice/save';
import { newProject, openFromFile, saveProject, saveToFileAs } from './project-files';
import { directionOf } from './time-actions';

const MENUS = ['Project', 'Edit', 'Add', 'Subtitles', 'View', 'Help'] as const;
type MenuName = (typeof MENUS)[number];

const item = (id: ShortcutId, label: string, disabled = false): MenuEntry => ({ label, keys: keyLabel(id), disabled, run: () => runShortcut(id) });

export function MenuBar() {
  const [open, setOpen] = useState<{ name: MenuName; at: { x: number; y: number } } | null>(null);
  const buttons = useRef(new Map<MenuName, HTMLButtonElement>());
  const name = useEditor((s) => s.project.name);
  const undo = useEditor((s) => s.undoLabel);
  const redo = useEditor((s) => s.redoLabel);
  const some = useEditor((s) => s.selection.length > 0);
  const several = useEditor((s) => s.selection.length > 1);
  const direction = useEditor((s) => directionOf(s.project, s.selection));
  const empty = useEditor((s) => projectDuration(s.project) === 0);
  const snapping = useEditor((s) => s.snapping);
  const subtitle = useEditor(selectedSubtitle);
  const subtitled = useEditor((s) => subtitlesOf(s).length);
  const listed = useUi((s) => s.subtitleList);
  const shown = useUi((s) => s.subtitleRow);
  const scopes = useUi((s) => s.scopes);
  const proxies = useUi((s) => s.proxies);
  const recordings = useEditor((s) => recordingsOf(s.project).length);

  const show = (menu: MenuName) => {
    const box = buttons.current.get(menu)?.getBoundingClientRect();
    if (box) setOpen({ name: menu, at: { x: box.left, y: box.bottom + 2 } });
  };
  const close = () => {
    if (open) buttons.current.get(open.name)?.focus({ preventScroll: true });
    setOpen(null);
  };
  const step = (from: MenuName, direction: -1 | 1): MenuName => MENUS[(MENUS.indexOf(from) + direction + MENUS.length) % MENUS.length]!;

  const entries: Record<MenuName, MenuEntry[]> = {
    Project: [
      { label: 'New project', run: newProject },
      { label: 'Open project…', run: () => openDialog('projects') },
      { label: 'Open from file…', run: openFromFile },
      'separator',
      item('save', 'Save to file'),
      { label: 'Save to file as…', run: saveToFileAs },
      { label: 'Save with all files…', run: () => openDialog('bundle') },
      { label: 'Save recordings…', disabled: recordings === 0, run: () => saveRecordings() },
      'separator',
      { label: 'Import media…', run: pickAndImport },
      { label: 'Project settings…', run: () => openDialog('settings') },
      { label: 'Export…', disabled: empty, run: () => openDialog('export') },
    ],
    Edit: [
      item('undo', undo ? `Undo: ${undo}` : 'Undo', !undo),
      item('redo', redo ? `Redo: ${redo}` : 'Redo', !redo),
      'separator',
      item('cut', 'Cut', !some),
      item('copy', 'Copy', !some),
      item('paste', 'Paste at the playhead', !hasClipboard()),
      'separator',
      item('delete', 'Delete', !some),
      item('ripple-delete', 'Delete and close the gap', !some),
      item('split', 'Split at the playhead', empty),
      'separator',
      {
        label: 'Reverse', keys: keyLabel('reverse-clip'), disabled: direction === null, checked: direction === 'backwards',
        run: () => runShortcut('reverse-clip'),
      },
      item('freeze-frame', 'Freeze frame at the playhead', empty),
      'separator',
      { label: 'Link clips', disabled: !several, run: linkSelection },
      { label: 'Unlink clips', disabled: !some, run: unlinkSelection },
      item('select-all', 'Select all', empty),
    ],
    Add: [
      { label: 'Title', run: () => addTitle() },
      { label: 'Colour', run: addColour },
      item('voice-over', 'Voice-over…'),
      'separator',
      { label: 'Video track', run: () => addTrack('video') },
      { label: 'Audio track', run: () => addTrack('audio') },
      'separator',
      item('marker', 'Marker at the playhead'),
    ],
    Subtitles: [
      item('subtitle', 'Add at the playhead'),
      { label: 'Join with the next', disabled: !subtitle, run: () => subtitle && joinWithNext(subtitle.id) },
      { label: 'Look of the subtitles', run: editStyle },
      'separator',
      { label: 'Import…', run: pickSubtitles },
      { label: 'Save as .srt', disabled: subtitled === 0, run: () => saveSubtitles('srt') },
      { label: 'Save as .vtt', disabled: subtitled === 0, run: () => saveSubtitles('vtt') },
      'separator',
      { label: 'List of subtitles', checked: listed, run: () => ui.set({ subtitleList: !listed }) },
      { label: 'Subtitle track', checked: shown || subtitled > 0, disabled: subtitled > 0, run: () => ui.set({ subtitleRow: !shown }) },
    ],
    View: [
      item('zoom-in', 'Zoom in'),
      item('zoom-out', 'Zoom out'),
      item('zoom-fit', 'Fit the whole timeline'),
      'separator',
      { label: 'Snapping', keys: keyLabel('snapping'), checked: snapping, run: () => runShortcut('snapping') },
      { label: 'Scopes', checked: scopes, run: () => showScopes(!scopes) },
      { label: 'Preview with proxies', checked: proxies, run: () => previewWithProxies(!proxies) },
    ],
    Help: [
      item('shortcuts', 'Keyboard shortcuts'),
      { label: 'About', run: () => openDialog('about') },
    ],
  };

  return (
    <header className="menu-bar">
      <span className="brand"><Logo /> <span>vidr <b>editor</b></span></span>
      <nav role="menubar" aria-label="Main menu">
        {MENUS.map((menu) => (
          <button
            key={menu} ref={(el) => { if (el) buttons.current.set(menu, el); else buttons.current.delete(menu); }}
            type="button" role="menuitem" aria-haspopup="menu" aria-expanded={open?.name === menu}
            onClick={() => { if (open?.name === menu) close(); else show(menu); }}
            onPointerEnter={() => { if (open && open.name !== menu) show(menu); }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') buttons.current.get(step(menu, 1))?.focus();
              else if (e.key === 'ArrowLeft') buttons.current.get(step(menu, -1))?.focus();
              else if (e.key === 'ArrowDown') show(menu);
              else return;
              e.preventDefault();
            }}
          >
            {menu}
          </button>
        ))}
      </nav>
      <button type="button" className="project-name" title="Project settings" onClick={() => openDialog('settings')}>{name}</button>
      <NotSaved />
      <div className="menu-actions">
        <IconButton icon="undo" label="Undo" tip={tip('undo', undo ? `Undo: ${undo}` : 'Undo')} disabled={!undo} onClick={() => runShortcut('undo')} />
        <IconButton icon="redo" label="Redo" tip={tip('redo', redo ? `Redo: ${redo}` : 'Redo')} disabled={!redo} onClick={() => runShortcut('redo')} />
        <button type="button" className="button button-primary" disabled={empty} title={empty ? 'Put something on the timeline first' : 'Make a video file'} onClick={() => openDialog('export')}>Export</button>
      </div>
      {open && (
        <Menu key={open.name} label={open.name} at={open.at} entries={entries[open.name]} onClose={close}
          onSideways={(d) => show(step(open.name, d))} />
      )}
    </header>
  );
}

/** Stays as long as there is work that the browser has refused to store. */
function NotSaved() {
  const open = useEditor((s) => s.project.id);
  const projects = useSyncExternalStore(unsavedProjects.subscribe, unsavedProjects.get);
  const project = projects.find((p) => p.id === open) ?? projects[0];
  if (!project) return null;
  return (
    <button type="button" className="not-saved" onClick={() => saveProject(project)}
      title={`This browser could not store ${projects.map((p) => `“${p.name}”`).join(', ')}. The changes are lost when you close this window. Click to save to a file.`}
    >
      <Icon name="warning" size={14} /> Not saved{project.id === open ? '' : `: ${project.name}`}
    </button>
  );
}
