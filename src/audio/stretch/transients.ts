/** Positions are looked at on a fixed grid in the source, so that the answer does not depend on where reading began. */
const GRID = 64;
/** Seconds after and before a position whose energy is compared. */
const ATTACK = 0.005;
const BEFORE = 0.025;
/** Rise of the energy, as a ratio, that counts as an attack. The pulses of a low voice stay well under it. */
const RISE = 10;
/** An attack has lost at least this share soon after. What goes on as loud, such as a vowel or an "s", needs no protection. */
const FALL = 0.5;
/** Mean square of the sample-to-sample difference that counts as silence, about -70 dB. */
const FLOOR = 1e-7;

/** Source samples on both sides that decide whether a position is a transient, `spacing` included. */
export const transientMargin = (rate: number, spacing: number): number =>
  Math.ceil(spacing + (2 * BEFORE + 7 * ATTACK) * rate) + 2 * GRID;

/**
 * Attacks (clicks, drums, hard consonants) in source samples [from, to), at most one in `spacing` samples: the loudest.
 * `data` starts at source sample `origin`; what it does not cover counts as silence.
 */
export function findTransients(
  channels: readonly Float32Array[], origin: number, from: number, to: number, rate: number, spacing: number,
): number[] {
  const length = channels[0]!.length;
  // Differences weigh high frequencies more, where attacks stand out from held notes.
  const total = new Float64Array(length + 1);
  for (const data of channels) {
    for (let i = 1; i < length; i++) total[i + 1] = total[i + 1]! + (data[i]! - data[i - 1]!) ** 2;
  }
  for (let i = 0; i < length; i++) total[i + 1] = total[i + 1]! + total[i]!;
  const energy = (a: number, b: number): number => {
    const lo = Math.min(length, Math.max(0, a - origin));
    const hi = Math.min(length, Math.max(0, b - origin));
    return Math.max(0, total[hi]! - total[lo]!) / (b - a);
  };

  const attack = Math.round(ATTACK * rate);
  const before = Math.round(BEFORE * rate);
  const reach = Math.ceil(attack / GRID);
  const first = Math.floor((from - spacing) / GRID) - reach;
  const last = Math.ceil((to + spacing) / GRID) + reach;
  const rise = new Float64Array(last - first + 1);
  for (let g = first; g <= last; g++) {
    const at = g * GRID;
    rise[g - first] = energy(at, at + attack) / (energy(at - before, at) + FLOOR);
  }

  const found: { at: number; loudness: number }[] = [];
  for (let i = reach; i < rise.length - reach; i++) {
    const here = rise[i]!;
    if (here < RISE) continue;
    let best = true;
    // While a click moves through the window the rise stays the same: the last position is the closest to it.
    for (let r = 1; r <= reach && best; r++) best = here * 1.0001 >= rise[i - r]! && here > rise[i + r]! * 1.0001;
    const at = (first + i) * GRID;
    if (!best) continue;
    const loudness = energy(at, at + attack);
    if (energy(at + 3 * attack, at + 7 * attack) <= FALL * loudness) found.push({ at, loudness });
  }
  return found
    .filter((a) => a.at >= from && a.at < to && !found.some((b) =>
      Math.abs(b.at - a.at) < spacing && (b.loudness > a.loudness || (b.loudness === a.loudness && b.at < a.at))))
    .map((a) => a.at);
}
