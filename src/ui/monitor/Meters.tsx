import { useEffect, useRef } from 'react';
import { player } from '../services';
import { usePlaying } from './transport';

const FLOOR = -60;
/** Decibels per second that a bar falls. */
const FALL = 36;
const ZONES = [
  { from: FLOOR, to: -18, color: '#3f9c78' },
  { from: -18, to: -6, color: '#d0a63c' },
  { from: -6, to: 0, color: '#ff4f6d' },
] as const;

const toDb = (peak: number): number => (peak > 0 ? Math.max(FLOOR, 20 * Math.log10(peak)) : FLOOR);

/** Output level of both channels. Paints itself; React has no part in it while it runs. */
export function Meters() {
  const ref = useRef<HTMLCanvasElement>(null);
  const playing = usePlaying();

  useEffect(() => {
    const canvas = ref.current;
    const g = canvas?.getContext('2d');
    if (!canvas || !g) return;
    const shown = [FLOOR, FLOOR];
    let last = performance.now();
    let request = 0;

    const draw = (now: number) => {
      // The time of a picture may lie before the moment that asked for it.
      const fall = (Math.max(0, now - last) / 1000) * FALL;
      last = now;
      const scale = window.devicePixelRatio || 1;
      const width = Math.round(canvas.clientWidth * scale);
      const height = Math.round(canvas.clientHeight * scale);
      if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
      const y = (db: number) => height * (1 - (db - FLOOR) / -FLOOR);
      const levels = playing ? player.levels() : [0, 0];
      g.clearRect(0, 0, width, height);
      const gap = Math.max(1, Math.round(scale));
      const bar = Math.floor((width - gap) / 2);
      shown.forEach((before, i) => {
        const db = Math.min(0, Math.max(toDb(levels[i] ?? 0), before - fall));
        shown[i] = db;
        for (const zone of ZONES) {
          const top = y(zone.to);
          const bottom = y(zone.from);
          g.globalAlpha = 0.18;
          g.fillStyle = zone.color;
          g.fillRect(i * (bar + gap), top, bar, bottom - top);
          if (db <= zone.from) continue;
          g.globalAlpha = 1;
          const lit = Math.max(top, y(db));
          g.fillRect(i * (bar + gap), lit, bar, bottom - lit);
        }
      });
      g.globalAlpha = 1;
      if (playing || shown.some((db) => db > FLOOR)) request = requestAnimationFrame(draw);
    };
    request = requestAnimationFrame(draw);
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(request);
      last = performance.now();
      request = requestAnimationFrame(draw);
    });
    observer.observe(canvas);
    return () => {
      cancelAnimationFrame(request);
      observer.disconnect();
    };
  }, [playing]);

  return <canvas ref={ref} className="meters" role="img" aria-label="Sound level" title="Sound level: yellow from −18 dB, red from −6 dB" />;
}
