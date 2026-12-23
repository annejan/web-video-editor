import type { Rational } from '../../core/types';

export const RATES: readonly { label: string; fps: Rational }[] = [
  { label: '23.976', fps: { num: 24000, den: 1001 } },
  { label: '24', fps: { num: 24, den: 1 } },
  { label: '25', fps: { num: 25, den: 1 } },
  { label: '29.97', fps: { num: 30000, den: 1001 } },
  { label: '30', fps: { num: 30, den: 1 } },
  { label: '48', fps: { num: 48, den: 1 } },
  { label: '50', fps: { num: 50, den: 1 } },
  { label: '59.94', fps: { num: 60000, den: 1001 } },
  { label: '60', fps: { num: 60, den: 1 } },
];

/** The standard rate closest to a measured one. Telephones record at 29.8 or 30.2 and mean 30. */
export function nearestRate(fps: number): Rational {
  const distance = (r: Rational) => Math.abs(r.num / r.den - fps);
  return RATES.reduce((best, r) => (distance(r.fps) < distance(best) ? r.fps : best), RATES[0]!.fps);
}

/** The rate of a file as a fraction, without rounding it to a standard one. */
export function exactRate(fps: number): Rational {
  const standard = RATES.find((r) => Math.abs(r.fps.num / r.fps.den - fps) < 0.005);
  return standard?.fps ?? { num: Math.max(1000, Math.round(fps * 1000)), den: 1000 };
}

export const SIZES: readonly { label: string; width: number; height: number }[] = [
  { label: '4K UHD, 3840 × 2160', width: 3840, height: 2160 },
  { label: 'QHD, 2560 × 1440', width: 2560, height: 1440 },
  { label: 'Full HD, 1920 × 1080', width: 1920, height: 1080 },
  { label: 'HD, 1280 × 720', width: 1280, height: 720 },
  { label: 'SD PAL, 1024 × 576', width: 1024, height: 576 },
  { label: 'Vertical Full HD, 1080 × 1920', width: 1080, height: 1920 },
  { label: 'Vertical HD, 720 × 1280', width: 720, height: 1280 },
  { label: 'Square, 1080 × 1080', width: 1080, height: 1080 },
  { label: 'Portrait 4:5, 1080 × 1350', width: 1080, height: 1350 },
  { label: 'Cinema 2K, 2048 × 1080', width: 2048, height: 1080 },
];
