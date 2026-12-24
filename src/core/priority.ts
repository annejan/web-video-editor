/**
 * Work that the user is watching or waiting for: playback, a recording, an export. What goes on in the background, in this
 * tab or in another one, holds back meanwhile.
 */
const LOCK = 'vidr-priority';

let claims = 0;
let unlock: (() => void) | null = null;

/** Until the function that it returns is called. Other tabs hear of it by a lock, which also ends when this tab crashes. */
export function claimPriority(): () => void {
  let claimed = true;
  if (claims++ === 0) lock();
  return () => {
    if (!claimed) return;
    claimed = false;
    if (--claims > 0) return;
    unlock?.();
    unlock = null;
  };
}

export async function isPriorityClaimed(): Promise<boolean> {
  if (claims > 0) return true;
  const held = (await navigator.locks?.query().catch(() => null))?.held ?? [];
  return held.some(({ name }) => name === LOCK);
}

function lock(): void {
  if (typeof navigator === 'undefined' || !navigator.locks) return;
  const held = new Promise<void>((resolve) => { unlock = resolve; });
  navigator.locks.request(LOCK, { mode: 'shared' }, () => held).catch(() => undefined);
}
