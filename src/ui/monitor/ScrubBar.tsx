import { useRef, type PointerEvent } from 'react';

interface ScrubBarProps {
  label: string;
  value: number;
  max: number;
  /** Marked part. */
  from: number | null;
  to: number | null;
  valueText: string;
  onSeek: (value: number) => void;
  /** Positions of small ticks, e.g. markers. */
  ticks?: { key: string; at: number; color: string }[];
}

/** The bar under a monitor. The keys that move it are the editor's own: arrows, Home and End. */
export function ScrubBar({ label, value, max, from, to, valueText, onSeek, ticks }: ScrubBarProps) {
  const dragging = useRef(false);
  const share = (v: number) => `${max > 0 ? Math.min(100, Math.max(0, (v / max) * 100)) : 0}%`;
  const seek = (e: PointerEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    onSeek(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * max);
  };
  const marked = from !== null || to !== null;
  return (
    <div
      className="scrub" role="slider" tabIndex={0} aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}
      aria-valuetext={valueText} aria-disabled={max <= 0}
      onPointerDown={(e) => {
        if (e.button !== 0 || max <= 0) return;
        dragging.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        seek(e);
      }}
      onPointerMove={(e) => { if (dragging.current) seek(e); }}
      onPointerUp={() => { dragging.current = false; }}
      onPointerCancel={() => { dragging.current = false; }}
    >
      <span className="scrub-track">
        {marked && <span className="scrub-zone" style={{ left: share(from ?? 0), right: `calc(100% - ${share(to ?? max)})` }} />}
        {ticks?.map((t) => <span key={t.key} className="scrub-tick" style={{ left: share(t.at), background: t.color }} />)}
      </span>
      <span className="scrub-head" style={{ left: share(value) }} />
    </div>
  );
}
