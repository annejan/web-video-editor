import { useEffect, useState, useSyncExternalStore } from 'react';
import type { RecorderState } from '../../record/recorder';
import { recorder } from './recorder';

export const useRecorder = <T,>(selector: (s: RecorderState) => T): T =>
  useSyncExternalStore(recorder.subscribe, () => selector(recorder.getState()));

/** From the count-in until the recording is on the timeline. */
export const useRecording = (): boolean => useSyncExternalStore(recorder.subscribe, () => recorder.busy);

/** Whole seconds of the recording under way. */
export function useElapsed(): number {
  const [elapsed, setElapsed] = useState(0);
  const phase = useRecorder((s) => s.phase);
  useEffect(() => {
    if (phase !== 'recording') return;
    const show = () => setElapsed(Math.floor(recorder.elapsed()));
    show();
    const timer = setInterval(show, 200);
    return () => clearInterval(timer);
  }, [phase]);
  return elapsed;
}

export const clock = (seconds: number): string => {
  const pad = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(seconds / 3600);
  return `${h ? `${h}:${pad(Math.floor(seconds / 60) % 60)}` : Math.floor(seconds / 60)}:${pad(seconds % 60)}`;
};
