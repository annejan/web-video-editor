import { useSyncExternalStore } from 'react';
import type { Id } from '../../core/types';
import { readStored, writeStored } from './stored';

/** State of the interface itself. Not part of the project, not undoable, and gone after a reload unless it says otherwise. */

export type DialogName = 'export' | 'projects' | 'settings' | 'shortcuts' | 'about' | 'duck' | 'bundle';

export interface Toast {
  id: number;
  kind: 'info' | 'error';
  text: string;
  detail?: string;
  action?: { label: string; run: () => void };
}

/** A question that has to be answered before something goes on. There is always a Cancel button too. */
export interface Question {
  title: string;
  text: string;
  answers: { label: string; run: () => void }[];
}

/** A project with all its files that is being opened. */
export interface Opening {
  name: string;
  /** Null until the first file is read. */
  progress: { phase: 'comparing' | 'copying'; name: string; done: number; total: number } | null;
  cancel: () => void;
}

export interface UiState {
  dialog: DialogName | null;
  question: Question | null;
  toasts: Toast[];
  /** Marked part of the timeline: the first and the last frame. */
  range: { in: number | null; out: number | null };
  /** Assets selected in the bin. */
  binSelection: Id[];
  /** Files being read, for the progress line in the bin. */
  importing: { done: number; total: number } | null;
  /** The title whose text gets the keyboard as soon as it is on the screen. */
  titleToEdit: Id | null;
  /** The subtitle track is on the timeline, also while it is empty. */
  subtitleRow: boolean;
  /** The list of subtitles is open, in the place of the bin. */
  subtitleList: boolean;
  /** The subtitle whose text is open on the timeline. */
  subtitleToEdit: Id | null;
  /** The look of the subtitles was asked for: the properties unfold it. */
  subtitleStyle: boolean;
  /** The panel with the scopes is open. Remembered. */
  scopes: boolean;
  /** The preview uses proxies where there are any. Remembered. */
  proxies: boolean;
  /** The voice-over recorder is shown, in the place of the properties. */
  voiceOver: boolean;
  /** Share of the loudness measurement that is done, 0..1. Null when none is going on. */
  measuring: number | null;
  opening: Opening | null;
}

let state: UiState = {
  dialog: null, question: null, toasts: [], range: { in: null, out: null }, binSelection: [], importing: null, titleToEdit: null,
  subtitleRow: false, subtitleList: false, subtitleToEdit: null, subtitleStyle: false,
  scopes: readStored('scopes.open', false, (v) => typeof v === 'boolean'),
  proxies: readStored('proxies', true, (v) => typeof v === 'boolean'),
  voiceOver: false, measuring: null, opening: null,
};
const listeners = new Set<() => void>();

export const ui = {
  getState: (): UiState => state,
  set(patch: Partial<UiState>): void {
    state = { ...state, ...patch };
    for (const fn of listeners) fn();
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export const useUi = <T,>(selector: (s: UiState) => T): T =>
  useSyncExternalStore(ui.subscribe, () => selector(state));

export const openDialog = (dialog: DialogName): void => ui.set({ dialog });
export function showScopes(open: boolean): void {
  writeStored('scopes.open', open);
  ui.set({ scopes: open });
}
export const closeDialog = (): void => ui.set({ dialog: null });

let nextToast = 1;

/** Messages go after a while, but an error that offers a way out stays until it is dismissed. */
export function toast(text: string, kind: Toast['kind'] = 'info', detail?: string, action?: Toast['action']): void {
  const id = nextToast++;
  // The same message twice in a row is one toast with a fresh timer.
  const others = state.toasts.filter((t) => t.text !== text || t.detail !== detail);
  ui.set({ toasts: [...others.slice(-4), { id, kind, text, ...(detail ? { detail } : {}), ...(action ? { action } : {}) }] });
  if (kind === 'error' && action) return;
  setTimeout(() => dismissToast(id), kind === 'error' || action ? 15_000 : 5_000);
}

export function dismissToast(id: number): void {
  if (state.toasts.some((t) => t.id === id)) ui.set({ toasts: state.toasts.filter((t) => t.id !== id) });
}

export const isAbort = (error: unknown): boolean => error instanceof DOMException && error.name === 'AbortError';

/** Shows a failure in words. A cancelled picker is not a failure. */
export function toastError(what: string, error: unknown, action?: Toast['action']): void {
  if (isAbort(error)) return;
  console.error(what, error);
  toast(what, 'error', error instanceof Error ? error.message : String(error), action);
}

/** Runs something asynchronous from an event handler and reports its failure. */
export function attempt(what: string, fn: () => Promise<unknown>): void {
  fn().catch((error: unknown) => toastError(what, error));
}
