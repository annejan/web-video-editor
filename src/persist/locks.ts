/** Which tab has which project open. A project is written by one tab only, else tabs would undo each other's work. */
import type { Id } from '../core/types';

const PREFIX = 'vidr-project:';

interface Claim {
  granted: Promise<boolean>;
  /** Set while this tab holds the project. */
  release?: () => void;
  /** Settles when the browser has taken the lock back, or did not give it. */
  ended?: Promise<unknown>;
}

const claims = new Map<Id, Claim>();
/** Projects that this tab is letting go of. */
const ending = new Set<Promise<unknown>>();

/**
 * Takes a project for this tab until `releaseProject`; the browser does that when the tab closes. False when another
 * tab has it and does not let go within `patience` milliseconds. True where the browser has no locks.
 */
export function claimProject(id: Id, patience = 0): Promise<boolean> {
  const known = claims.get(id);
  if (known) return known.granted;
  if (!navigator.locks) return Promise.resolve(true);
  const claim: Claim = { granted: Promise.resolve(false) };
  claim.granted = new Promise<boolean>((answer) => {
    const options: LockOptions = patience > 0 ? { signal: AbortSignal.timeout(patience) } : { ifAvailable: true };
    claim.ended = navigator.locks.request(PREFIX + id, options, (lock) => {
      answer(lock !== null);
      return lock && new Promise<void>((resolve) => { claim.release = resolve; });
    // Either it took too long, or this page may not use locks. Then there is nothing to go by.
    }).catch((error: unknown) => answer(!(error instanceof DOMException && error.name === 'TimeoutError')));
  }).then((granted) => {
    if (!granted && claims.get(id) === claim) claims.delete(id);
    return granted;
  });
  claims.set(id, claim);
  return claim.granted;
}

export function releaseProject(id: Id): void {
  const claim = claims.get(id);
  claims.delete(id);
  if (!claim) return;
  const end = claim.granted.then(() => claim.release?.()).then(() => claim.ended);
  ending.add(end);
  void end.finally(() => ending.delete(end));
}

/** The projects that other tabs have open. */
export async function openElsewhere(): Promise<Set<Id>> {
  // Otherwise a project that this tab has just let go would count.
  await Promise.all(ending);
  const held = (await navigator.locks?.query().catch(() => null))?.held ?? [];
  const ids = held.flatMap(({ name }) => (name?.startsWith(PREFIX) ? name.slice(PREFIX.length) : []));
  return new Set(ids.filter((id) => !claims.has(id)));
}
