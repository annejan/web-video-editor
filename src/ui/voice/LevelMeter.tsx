import { useEffect, useRef, useState } from 'react';
import { recorder } from './recorder';

const FLOOR = -60;
/** Decibels per second that the bar falls. */
const FALL = 40;
/** From here on the converter of the microphone has run out of numbers, or nearly. */
const TOO_LOUD = -1;
/** A working microphone hears at least the room. */
const NOTHING = -75;
/** Milliseconds that a warning stays, and that it has to be quiet for the other one. */
const HOLD = 3000;

type Verdict = 'good' | 'loud' | 'nothing';

const toDb = (peak: number): number => (peak > 0 ? 20 * Math.log10(peak) : -Infinity);

/** Level of the microphone, while it is on. The bar paints itself; React only hears about warnings. */
export function LevelMeter({ on }: { on: boolean }) {
  const meter = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLSpanElement>(null);
  const [verdict, setVerdict] = useState<Verdict>('good');

  useEffect(() => {
    if (!on) return;
    let shown = FLOOR;
    let last = performance.now();
    let loud = -Infinity;
    let heard = last;
    let told = 0;
    let request = 0;
    const draw = () => {
      const now = performance.now();
      const db = toDb(recorder.level());
      shown = Math.max(FLOOR, Math.min(0, db), shown - ((now - last) / 1000) * FALL);
      last = now;
      if (db >= TOO_LOUD) loud = now;
      if (db > NOTHING) heard = now;
      setVerdict(now - loud < HOLD ? 'loud' : now - heard > HOLD ? 'nothing' : 'good');
      bar.current?.style.setProperty('--level', `${(1 - shown / FLOOR) * 100}%`);
      if (now - told > 250) {
        told = now;
        meter.current?.setAttribute('aria-valuenow', String(Math.round(shown)));
        meter.current?.setAttribute('aria-valuetext', shown <= FLOOR ? 'silent' : `${Math.round(shown)} dB`);
      }
      request = requestAnimationFrame(draw);
    };
    request = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(request);
  }, [on]);

  return (
    <div className="voice-level">
      <div ref={meter} className="level-meter" role="meter" aria-label="Level of the microphone" aria-valuemin={FLOOR} aria-valuemax={0} aria-valuenow={FLOOR}>
        <span ref={bar} className={on ? 'level-bar' : 'level-bar is-off'} />
      </div>
      <p className={`hint${on && verdict !== 'good' ? ' voice-warning' : ''}`} role="status">
        {!on ? 'The microphone is off.'
          : verdict === 'loud' ? 'Too loud. Turn the microphone down or move away from it.'
            : verdict === 'nothing' ? 'No sound. Is the microphone switched off or muted?'
              : 'Speak as you will: the bar should stay in the yellow.'}
      </p>
    </div>
  );
}
