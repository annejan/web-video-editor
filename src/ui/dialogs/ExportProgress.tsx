import { useEffect, useState } from 'react';
import type { ExportProgress, ExportResult } from '../../core/contracts';
import { formatDuration } from '../components/format';

export interface Finished {
  file: File | null;
  bytes: number;
  name: string;
  seconds: number;
  /** The .srt file that was asked for with it. */
  subtitles: File | null;
  loudness: ExportResult['loudness'];
}

const PHASES: Record<ExportProgress['phase'], string> = {
  preparing: 'Preparing…', measuring: 'Measuring the loudness', rendering: 'Rendering', finalising: 'Finishing the file…',
};

export function ExportProgressView({ progress, started }: { progress: ExportProgress | null; started: number }) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(performance.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const { phase = 'preparing', frame = 0, totalFrames = 0, speed = 0 } = progress ?? {};
  const share = totalFrames ? Math.min(1, frame / totalFrames) : 0;
  const left = phase === 'rendering' && speed > 0 ? (totalFrames - frame) / speed : null;
  return (
    <div className="export-progress">
      <p className="export-percent">{phase === 'rendering' ? `${Math.floor(share * 100)} %` : PHASES[phase]}</p>
      <progress max={1} value={phase === 'preparing' ? undefined : share} aria-label="Export progress" />
      <dl>
        <div><dt>Frames</dt><dd>{frame} of {totalFrames || '…'}</dd></div>
        <div><dt>Speed</dt><dd>{speed > 0 ? `${speed < 10 ? speed.toFixed(1) : Math.round(speed)} per second` : '…'}</dd></div>
        <div><dt>Elapsed</dt><dd>{formatDuration(Math.max(0, Math.floor((now - started) / 1000)))}</dd></div>
        <div><dt>Remaining</dt><dd>{left === null ? '…' : `about ${formatDuration(Math.ceil(left))}`}</dd></div>
      </dl>
      <p className="hint">Keep this tab open. It may go slower while the tab is in the background.</p>
    </div>
  );
}
