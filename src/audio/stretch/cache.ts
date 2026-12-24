import { Stretcher } from './stretcher';

/** Clips with different speeds that sound at the same time take turns. Each stretcher holds about 15 MB. */
const KEEP = 3;

const stretchers = new Map<string, Stretcher>();

export function stretcherFor(rate: number, speed: number): Stretcher {
  const key = `${rate} ${speed}`;
  const stretcher = stretchers.get(key) ?? new Stretcher(rate, speed);
  // The one used last goes to the end.
  stretchers.delete(key);
  stretchers.set(key, stretcher);
  if (stretchers.size > KEEP) stretchers.delete(stretchers.keys().next().value!);
  return stretcher;
}
