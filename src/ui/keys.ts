/** The one table of keyboard shortcuts: the handler, the tooltips, the menus and the help all read it. */
import { leaveField } from './components/focus';

export type ShortcutGroup = 'Playback' | 'Marks and placing' | 'Tools' | 'Editing' | 'View' | 'Project';

const T = (group: ShortcutGroup, label: string, ...keys: string[]) => ({ group, label, keys });

export const SHORTCUTS = {
  play: T('Playback', 'Play or pause', 'Space'),
  reverse: T('Playback', 'Play backwards; again for faster', 'J'),
  stop: T('Playback', 'Pause', 'K'),
  forward: T('Playback', 'Play forwards; again for faster', 'L'),
  'frame-back': T('Playback', 'One frame back', 'Left'),
  'frame-forward': T('Playback', 'One frame forward', 'Right'),
  'second-back': T('Playback', 'One second back', 'Shift+Left'),
  'second-forward': T('Playback', 'One second forward', 'Shift+Right'),
  'previous-cut': T('Playback', 'Previous cut or marker', 'Up', 'Alt+Left'),
  'next-cut': T('Playback', 'Next cut or marker', 'Down', 'Alt+Right'),
  'go-start': T('Playback', 'Go to the start', 'Home'),
  'go-end': T('Playback', 'Go to the end', 'End'),

  'mark-in': T('Marks and placing', 'Mark in', 'I'),
  'mark-out': T('Marks and placing', 'Mark out', 'O'),
  insert: T('Marks and placing', 'Insert the clip monitor’s clip at the playhead', 'V'),
  overwrite: T('Marks and placing', 'Overwrite with the clip monitor’s clip at the playhead', 'B'),
  'voice-over': T('Marks and placing', 'Voice-over: open the recorder; then record and stop', 'R'),
  marker: T('Marks and placing', 'Add a marker at the playhead', 'G'),

  'tool-select': T('Tools', 'Select tool', 'S'),
  'tool-razor': T('Tools', 'Razor tool', 'X'),
  'tool-spacer': T('Tools', 'Spacer tool', 'M'),
  'tool-slip': T('Tools', 'Slip tool', 'Y'),
  snapping: T('Tools', 'Snapping on or off', 'N'),

  undo: T('Editing', 'Undo', 'Ctrl+Z'),
  redo: T('Editing', 'Redo', 'Ctrl+Shift+Z', 'Ctrl+Y'),
  cut: T('Editing', 'Cut', 'Ctrl+X'),
  copy: T('Editing', 'Copy', 'Ctrl+C'),
  paste: T('Editing', 'Paste at the playhead', 'Ctrl+V'),
  delete: T('Editing', 'Delete', 'Delete', 'Backspace'),
  'ripple-delete': T('Editing', 'Delete and close the gap', 'Shift+Delete', 'Shift+Backspace'),
  'select-all': T('Editing', 'Select all clips', 'Ctrl+A'),
  subtitle: T('Editing', 'Add a subtitle at the playhead', 'Shift+S'),
  split: T('Editing', 'Split at the playhead', 'Shift+R'),
  'reverse-clip': T('Editing', 'Play the selected clips backwards or forwards', 'Shift+B'),
  'freeze-frame': T('Editing', 'Freeze frame at the playhead', 'Shift+F'),

  'zoom-in': T('View', 'Zoom in on the timeline', '+'),
  'zoom-out': T('View', 'Zoom out of the timeline', '-'),
  'zoom-fit': T('View', 'Fit the whole timeline', 'Shift+Z'),

  save: T('Project', 'Save to file', 'Ctrl+S'),
  shortcuts: T('Project', 'Keyboard shortcuts', 'F1', '?'),
} satisfies Record<string, { group: ShortcutGroup; label: string; keys: string[] }>;

export type ShortcutId = keyof typeof SHORTCUTS;

const onMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
const SYMBOLS: Record<string, string> = { Left: '←', Right: '→', Up: '↑', Down: '↓', '-': '−', Delete: 'Del' };

/** A combination as shown to people. */
export const showKeys = (combination: string): string =>
  combination.split(/\+(?=.)/).map((k) => (k === 'Ctrl' && onMac ? '⌘' : SYMBOLS[k] ?? k)).join('+');

/** The first combination of a shortcut, as shown in menus. */
export const keyLabel = (id: ShortcutId): string => showKeys(SHORTCUTS[id].keys[0] ?? '');

/** A tooltip: the name of the action and its key. */
export const tip = (id: ShortcutId, label: string = SHORTCUTS[id].label): string => `${label} (${keyLabel(id)})`;

const NAMES: Record<string, string> = {
  ' ': 'Space', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', '=': '+', _: '-', '−': '-',
};

/** What the browser itself would do something else with. These work in every field, menu and dialog. */
const EVERYWHERE = new Set(['Ctrl+S', 'F1']);

/** The event in the notation of the table, e.g. `Ctrl+Shift+Z`. */
export function combinationOf(e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): string {
  let key = NAMES[e.key] ?? e.key;
  // Keyboards for other scripts: go by the position of the key.
  if (key.length === 1 && key > '~' && /^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  const letter = /^[a-z]$/i.test(key);
  if (letter) key = key.toUpperCase();
  // For signs such as + and ? Shift is only the way to type them.
  const shift = e.shiftKey && (letter || key.length > 1);
  return `${e.ctrlKey || e.metaKey ? 'Ctrl+' : ''}${e.altKey ? 'Alt+' : ''}${shift ? 'Shift+' : ''}${key}`;
}

const BY_COMBINATION = new Map<string, ShortcutId>(
  (Object.keys(SHORTCUTS) as ShortcutId[]).flatMap((id) => SHORTCUTS[id].keys.map((k) => [k, id] as const)),
);

export const shortcutFor = (combination: string): ShortcutId | undefined => BY_COMBINATION.get(combination);

/** Actions that make sense when the key is held down. */
const REPEATS: ReadonlySet<ShortcutId> = new Set<ShortcutId>([
  'frame-back', 'frame-forward', 'second-back', 'second-forward', 'previous-cut', 'next-cut', 'undo', 'redo', 'zoom-in', 'zoom-out',
]);

const TEXT_INPUTS = new Set(['text', 'search', 'number', 'email', 'url', 'password', 'tel', 'date', 'time']);
const VALUE_KEYS = new Set(['Left', 'Right', 'Up', 'Down', 'Home', 'End']);

function belongsToControl(target: EventTarget | null, combination: string, pointerFocus: boolean): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true;
  // Letters choose from a list, but it has no undo of its own.
  if (target instanceof HTMLSelectElement) return !combination.startsWith('Ctrl+');
  if (target instanceof HTMLInputElement) {
    if (TEXT_INPUTS.has(target.type)) return true;
    if (target.type === 'range') return VALUE_KEYS.has(combination.replace('Shift+', ''));
  }
  // Space presses a button that was reached with the keyboard. After a mouse click it goes on being "play".
  return combination === 'Space' && !pointerFocus && target.matches('button, a[href], input, summary, [role="menuitem"], [role="option"]');
}

/** Listens on the window and calls `run`. Returns a function that stops it. */
export function installKeys(run: (id: ShortcutId) => void): () => void {
  let pointerFocus = false;
  const onPointer = () => { pointerFocus = true; };
  const onEverywhere = (e: KeyboardEvent) => {
    const combination = combinationOf(e);
    const id = shortcutFor(combination);
    if (!id || !EVERYWHERE.has(combination) || e.isComposing) return;
    e.preventDefault();
    // Help is a dialog too, and would close the one that is open.
    if (e.repeat || (id === 'shortcuts' && document.querySelector('dialog[open]'))) return;
    const field = document.activeElement;
    leaveField();
    run(id);
    if (id === 'save' && field instanceof HTMLElement) field.focus({ preventScroll: true });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Tab') pointerFocus = false;
    if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return;
    const combination = combinationOf(e);
    if (belongsToControl(e.target, combination, pointerFocus)) return;
    const id = shortcutFor(combination);
    if (!id) return;
    e.preventDefault();
    if (e.repeat && !REPEATS.has(id)) return;
    run(id);
  };
  // A button clicked with the mouse would also be pressed when Space comes up again.
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key === ' ' && pointerFocus && e.target instanceof HTMLButtonElement) e.preventDefault();
  };
  window.addEventListener('pointerdown', onPointer, true);
  // Before menus and fields, which keep keys to themselves.
  window.addEventListener('keydown', onEverywhere, true);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  return () => {
    window.removeEventListener('pointerdown', onPointer, true);
    window.removeEventListener('keydown', onEverywhere, true);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
  };
}
