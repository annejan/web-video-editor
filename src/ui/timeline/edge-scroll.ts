/** Width of the strips along the edges of the view that scroll it during a drag. */
const EDGE = 36;
/** A press inside such a strip scrolls only after the pointer has gone this much further towards the edge. */
const PURPOSE = 10;
const MAX_SPEED = 28;

/**
 * Scroll speed for a pointer position on one axis, in pixels per picture. Nobody who grabs something close to an edge asks
 * for scrolling yet: until the pointer has left the strip it was pressed in, only going on towards the edge counts.
 */
export function edgeScroller(press: number): (at: number, lo: number, hi: number) => number {
  let low: number | null = null;
  let high: number | null = null;
  const strip = (room: number) => (room >= EDGE ? EDGE : room - PURPOSE);
  return (at, lo, hi) => {
    low = at - lo >= EDGE ? EDGE : low ?? strip(press - lo);
    high = hi - at >= EDGE ? EDGE : high ?? strip(hi - press);
    const over = Math.min(0, at - (lo + low)) + Math.max(0, at - (hi - high));
    return Math.sign(over) * Math.min(MAX_SPEED, Math.ceil((Math.abs(over) / EDGE) * 12));
  };
}
