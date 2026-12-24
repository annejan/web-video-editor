import { useEffect } from 'react';
import { claimPriority } from '../../core/priority';
import { toast } from './ui-state';

let jobs = 0;

/** While something long is going on the browser asks before it closes the page, and no proxies are made. */
export function useWorking(working: boolean): void {
  useEffect(() => {
    if (!working) return;
    jobs++;
    const endPriority = claimPriority();
    const guard = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', guard);
    return () => {
      jobs--;
      endPriority();
      window.removeEventListener('beforeunload', guard);
    };
  }, [working]);
}

/** Says so when a window is busy with something that opening another project would stop. */
export function isWorking(): boolean {
  if (jobs === 0) return false;
  toast('A project is being saved, opened or exported. Wait until that is done, or cancel it.', 'error');
  return true;
}
