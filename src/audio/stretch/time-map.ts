/** Output positions [from, to] that play the source at its own speed: source = output + offset. */
export interface Zone {
  from: number;
  to: number;
  offset: number;
  /** The attack that the zone protects, in source samples; null at a block's edge. */
  transient: number | null;
}

/**
 * Which source position belongs in the middle of an output frame. On average that is output × speed, but around an
 * attack the source plays at its own speed, so that a drum or a click is copied once instead of being smeared or
 * repeated. The difference is made up just before and after.
 */
export class TimeMap {
  constructor(private readonly zones: readonly Zone[], private readonly speed: number, private readonly recovery: number) {}

  zoneAt(output: number): Zone | null {
    return this.zones.find((z) => output >= z.from && output <= z.to) ?? null;
  }

  /** In source samples. */
  at(output: number): number {
    const { zones, speed, recovery } = this;
    const next = zones.findIndex((z) => z.to >= output);
    const after = next < 0 ? undefined : zones[next];
    if (after && output >= after.from) return output + after.offset;
    const before = next < 0 ? zones.at(-1) : zones[next - 1];
    const length = Math.min(recovery, before && after ? after.from - before.to : Infinity);
    const deviation = (zone: Zone, edge: number) => edge + zone.offset - edge * speed;
    let position = output * speed;
    if (before) position += deviation(before, before.to) * Math.max(0, 1 - (output - before.to) / length);
    if (after) position += deviation(after, after.from) * Math.max(0, 1 - (after.from - output) / length);
    return position;
  }
}

/** Output samples over which the map returns to the average speed after a zone of this half length. */
export const recoveryLength = (half: number, speed: number): number => Math.ceil((2 * half * Math.abs(1 - speed)) / speed);

/**
 * Zones of `half` samples on both sides of the transients, in source samples, and of `anchorHalf` on both sides of the
 * anchors, in output samples. A frame reaches `half` samples to both sides of its middle.
 */
export function layZones(
  transients: readonly number[], anchors: readonly number[], speed: number, half: number, anchorHalf: number,
): Zone[] {
  const zones: Zone[] = transients.map((at) => {
    const output = Math.round(at / speed);
    return { from: output - half, to: output + half, offset: at - output, transient: at };
  });
  for (const anchor of anchors) {
    const from = anchor - anchorHalf;
    const to = anchor + anchorHalf;
    const touching = zones.find((z) => z.from <= to && z.to >= from);
    if (touching) {
      touching.from = Math.min(touching.from, from);
      touching.to = Math.max(touching.to, to);
      continue;
    }
    // At a low speed an attack that is some way off in the output is close by in the source: it must not sound twice.
    let source = Math.round(anchor * speed);
    for (const at of transients) {
      const distance = half + anchorHalf;
      if (Math.abs(source - at) >= distance) continue;
      source = at / speed < anchor ? at + distance : at - distance;
    }
    zones.push({ from, to, offset: source - anchor, transient: null });
  }
  return zones.sort((a, b) => a.from - b.from);
}
