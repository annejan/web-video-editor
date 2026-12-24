import type { EditorState, EditorStore } from './contracts';
import { ops } from './ops';
import { fpsValue } from './time';
import type { Id, Project } from './types';

const UNDO_LIMIT = 200;

interface Step {
  label: string;
  /** The project before the step on the undo stack, after it on the redo stack. */
  project: Project;
}

type ViewPatch = Parameters<EditorStore['set']>[0];

const closedMonitor = (): EditorState['clipMonitor'] => ({ assetId: null, in: null, out: null });

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((key) => Object.is(x[key], y[key]));
}

function cleanView(patch: ViewPatch, old: EditorState): ViewPatch {
  const next = { ...patch };
  if (next.playhead !== undefined) {
    next.playhead = Number.isFinite(next.playhead) ? Math.max(0, Math.round(next.playhead)) : old.playhead;
  }
  if (next.zoom !== undefined && !(Number.isFinite(next.zoom) && next.zoom > 0)) next.zoom = old.zoom;
  if (next.selection) next.selection = [...new Set(next.selection)];
  return next;
}

export function createStore(initial: Project = ops.createProject()): EditorStore {
  let past: Step[] = [];
  let future: Step[] = [];
  let openKey: string | null = null;
  let state: EditorState = {
    project: initial,
    selection: [],
    playhead: 0,
    tool: 'select',
    snapping: true,
    zoom: 4,
    activeMonitor: 'project',
    clipMonitor: closedMonitor(),
    canUndo: false,
    canRedo: false,
    undoLabel: null,
    redoLabel: null,
  };
  const listeners = new Set<() => void>();

  const publish = (next: EditorState): void => {
    state = next;
    for (const listener of [...listeners]) listener();
  };

  /** Everything that has to follow when the document changes. */
  const show = (project: Project): void => {
    const clips = new Set<Id>();
    for (const track of project.tracks) for (const clip of track.clips) clips.add(clip.id);
    for (const subtitle of project.subtitles?.items ?? []) clips.add(subtitle.id);
    const selection = state.selection.every((id) => clips.has(id)) ? state.selection : state.selection.filter((id) => clips.has(id));
    const { assetId } = state.clipMonitor;
    // The playhead stays at the same time when the frame rate changes.
    const ratio = fpsValue(project.settings.fps) / fpsValue(state.project.settings.fps);
    publish({
      ...state,
      project,
      selection,
      playhead: ratio === 1 ? state.playhead : Math.round(state.playhead * ratio),
      clipMonitor: assetId === null || Object.hasOwn(project.assets, assetId) ? state.clipMonitor : closedMonitor(),
      canUndo: past.length > 0,
      canRedo: future.length > 0,
      undoLabel: past.at(-1)?.label ?? null,
      redoLabel: future.at(-1)?.label ?? null,
    });
  };

  const travel = (from: Step[], to: Step[]): void => {
    openKey = null;
    const step = from.pop();
    if (!step) return;
    to.push({ label: step.label, project: state.project });
    show(step.project);
  };

  return {
    getState: () => state,
    subscribe(fn) {
      // Wrapped, so that a function that subscribes twice is called twice and leaves once at a time.
      const listener = () => fn();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    edit(label, fn, coalesceKey) {
      const before = state.project;
      const project = fn(before);
      if (project === before) return;
      const step = past.at(-1);
      if (coalesceKey !== undefined && coalesceKey === openKey && step) {
        if (step.project === project) {
          // Back where the step began: nothing is left to undo.
          past.pop();
          openKey = null;
        } else {
          step.label = label;
        }
      } else {
        past.push({ label, project: before });
        if (past.length > UNDO_LIMIT) past.shift();
        openKey = coalesceKey ?? null;
      }
      future = [];
      show(project);
    },
    endCoalesce() {
      openKey = null;
    },
    undo: () => travel(past, future),
    redo: () => travel(future, past),
    set(patch) {
      const next = cleanView(patch, state);
      const changed = (Object.keys(next) as (keyof ViewPatch)[]).some((key) => next[key] !== undefined && !sameValue(next[key], state[key]));
      if (!changed) return;
      const known = Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined));
      publish({ ...state, ...known });
    },
    load(project) {
      past = [];
      future = [];
      openKey = null;
      publish({
        ...state,
        project,
        selection: [],
        playhead: 0,
        clipMonitor: closedMonitor(),
        canUndo: false,
        canRedo: false,
        undoLabel: null,
        redoLabel: null,
      });
    },
  };
}

export const store: EditorStore = createStore();
