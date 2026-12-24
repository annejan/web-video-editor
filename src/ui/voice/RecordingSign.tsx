import { useEffect } from 'react';
import { clock, useElapsed, useRecorder, useRecording } from './useRecorder';
import './voice.css';

/** Over the picture: the count-in in large figures, and a red frame while recording. The recorder itself says it aloud. */
export function RecordingSign() {
  const phase = useRecorder((s) => s.phase);
  const count = useRecorder((s) => s.count);
  const elapsed = useElapsed();
  if (phase === 'counting') return <div className="count-in" aria-hidden="true"><span key={count}>{count || ''}</span></div>;
  if (phase !== 'recording') return null;
  return <div className="recording-frame" aria-hidden="true"><span className="recording-badge">Recording {clock(elapsed)}</span></div>;
}

/** In the menu bar, and in the title of the tab for when another one is in front. */
export function RecordingTitle() {
  const recording = useRecording();
  useEffect(() => {
    if (!recording) return;
    const { title } = document;
    document.title = `● Recording – ${title}`;
    return () => { document.title = title; };
  }, [recording]);
  return null;
}
