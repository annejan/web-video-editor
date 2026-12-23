import type { Rational } from './types';

/** The last frame that anything can be at. No real project comes near, and sums of such positions stay exact. */
export const MAX_FRAME = 1e9;

export const fpsValue = (fps: Rational): number => fps.num / fps.den;

export const framesToSeconds = (frames: number, fps: Rational): number => (frames * fps.den) / fps.num;

export const secondsToFrames = (seconds: number, fps: Rational): number => Math.round((seconds * fps.num) / fps.den);

/** Frames that one second counts in a timecode: 30 for 29.97 (non-drop). */
export const timecodeBase = (fps: Rational): number => Math.max(1, Math.round(fpsValue(fps)));

const pad = (n: number): string => String(n).padStart(2, '0');

/** HH:MM:SS:FF, non-drop. */
export function formatTimecode(frame: number, fps: Rational): string {
  const base = timecodeBase(fps);
  const whole = Number.isFinite(frame) ? Math.round(frame) : 0;
  const total = Math.abs(whole);
  const seconds = Math.floor(total / base);
  return `${whole < 0 ? '-' : ''}${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}:${pad(total % base)}`;
}

/**
 * Reads what a user types in a time field; null when it is not a time.
 * - `HH:MM:SS:FF` (`;` or `.` before the frames too), `HH:MM:SS`, `MM:SS`, the last two with optional decimals
 * - `12.5` or `12,5` or `12s`: seconds
 * - `250`: frames
 * - `+10` and `-10`: that signed number of frames; the caller decides that it is relative by looking at the sign
 * Seconds are counted in the timecode's frame base, so that the answer reads back as it was typed.
 */
export function parseTimecode(text: string, fps: Rational): number | null {
  const base = timecodeBase(fps);
  const input = text.trim();
  if (/^[+-]?\d{1,12}$/.test(input)) return Number(input) + 0;
  const plain = /^(\d{1,9}(?:[.,]\d+)?|[.,]\d+)\s*s?$/i.exec(input);
  if (plain) return Math.round(Number(plain[1]!.replace(',', '.')) * base);

  const full = /^(\d{1,4}):(\d{1,2}):(\d{1,2})[:;.](\d{1,3})$/.exec(input);
  const short = full ? null : /^(?:(\d{1,4}):)?(\d{1,4}):(\d{1,2}(?:[.,]\d+)?)$/.exec(input);
  if (full) {
    const [h, m, s, f] = full.slice(1).map(Number) as [number, number, number, number];
    // 01:02:03.5 is half a second, 01:02:03.05 is ambiguous; a full stop with one digit means decimals.
    if (/\.\d$/.test(input)) return m < 60 && s < 60 ? Math.round((h * 3600 + m * 60 + s + f / 10) * base) : null;
    return m < 60 && s < 60 && f < base ? (h * 3600 + m * 60 + s) * base + f : null;
  }
  if (!short) return null;
  const hours = short[1] === undefined ? null : Number(short[1]);
  const minutes = Number(short[2]);
  const seconds = Number(short[3]!.replace(',', '.'));
  if (seconds >= 60 || (hours !== null && minutes >= 60)) return null;
  return Math.round(((hours ?? 0) * 3600 + minutes * 60 + seconds) * base);
}
