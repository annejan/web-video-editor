import { useEffect, useState } from 'react';
import { formatBytes, formatDuration } from '../components/format';
import './bundle.css';

interface ByteProgressProps {
  label: string;
  /** Null while the amount of work is not known. */
  progress: { name: string; done: number; total: number } | null;
}

/** Measured for a moment before anything is said about the time that is left. */
const SETTLE = 2000;

export function ByteProgress({ label, progress }: ByteProgressProps) {
  const [started] = useState(() => performance.now());
  const { name = '', done = 0, total = 0 } = progress ?? {};
  const share = total > 0 ? Math.min(1, done / total) : 0;
  const elapsed = performance.now() - started;
  const left = elapsed > SETTLE && share > 0.01 ? (elapsed * (1 - share)) / share / 1000 : null;
  return (
    <div className="export-progress bundle-progress">
      <p className="export-percent">{total > 0 ? `${Math.floor(share * 100)} %` : '…'}</p>
      <progress max={1} value={total > 0 ? share : undefined} aria-label={label} />
      <p>{label}</p>
      <dl>
        <div><dt>File</dt><dd title={name}>{name || '…'}</dd></div>
        <div><dt>Done</dt><dd>{total > 0 ? `${formatBytes(done)} of ${formatBytes(total)}` : '…'}</dd></div>
        <div><dt>Remaining</dt><dd>{left === null ? '…' : `about ${formatDuration(Math.ceil(left))}`}</dd></div>
      </dl>
      <p className="hint">Keep this tab open.</p>
    </div>
  );
}

/** While something long is going on the browser asks before it closes the page. */
export function useWorking(working: boolean): void {
  useEffect(() => {
    if (!working) return;
    const guard = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [working]);
}
