import { store } from '../../core/store';
import type { Id, Project } from '../../core/types';
import type { ShortcutId } from '../keys';
import { clipPlayer } from '../services';
import { ui } from '../components/ui-state';
import { openVoiceOver, readOptions, recorder } from './recorder';

let trackId: Id | null = null;

/** Not kept with the settings: the next project has other tracks. */
export const setTrack = (id: Id | null): void => { trackId = id; };

/** The chosen track if it can still be used, else null for the first one with room. */
export const chosenTrack = (project: Project): Id | null =>
  (project.tracks.some((t) => t.id === trackId && t.kind === 'audio' && !t.locked) ? trackId : null);

export function startRecording(): void {
  clipPlayer.pause();
  store.set({ activeMonitor: 'project' });
  void recorder.record({ ...readOptions(), trackId: chosenTrack(store.getState().project) });
}

/** Opens the recorder; when it is open, starts or stops. */
export function voiceOverKey(): void {
  if (recorder.busy) void recorder.stop();
  else if (ui.getState().voiceOver) startRecording();
  else openVoiceOver();
}

const STOPS: ReadonlySet<ShortcutId> = new Set<ShortcutId>(['play', 'stop', 'voice-over']);

/** While recording, the usual keys for play and pause stop it and all others do nothing. True when the key was used. */
export function recordingTakesKey(id: ShortcutId): boolean {
  if (!recorder.busy) return false;
  if (STOPS.has(id)) void recorder.stop();
  return true;
}

export function installRecordingKeys(): void {
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !recorder.busy) return;
    e.preventDefault();
    void recorder.stop();
  }, true);
}
