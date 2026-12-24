import { Dialog } from '../components/Dialog';
import type { Opening } from '../components/ui-state';
import { useWorking } from '../components/working';
import { ByteProgress } from './ByteProgress';

const PHASES = { comparing: 'Comparing with the files in this browser', copying: 'Copying into this browser' } as const;

/** Shown while the files of a project go into the browser's storage. The project that is open stays until they are there. */
export function OpenBundleDialog({ opening }: { opening: Opening }) {
  useWorking(true);
  const { progress } = opening;
  return (
    <Dialog title={`Opening ${opening.name}`} onClose={opening.cancel} locked footer={(
      <button type="button" className="button" autoFocus onClick={opening.cancel}>Cancel</button>
    )}
    >
      <ByteProgress key={progress?.phase} label={progress ? PHASES[progress.phase] : 'Looking what is in it…'} progress={progress} />
    </Dialog>
  );
}
