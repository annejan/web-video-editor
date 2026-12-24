import type { ReactNode } from 'react';
import type { CheckedFile } from '../../bundle';
import { reconnect } from '../bin/import';
import { Icon } from '../icons';

/** Tells which files will not be in the bundle, or not as they were imported. */
export function FileProblems({ files }: { files: readonly CheckedFile[] }) {
  const of = (state: CheckedFile['state']) => files.filter((f) => f.state === state);
  const [waiting, missing, changed] = [of('waiting'), of('missing'), of('changed')];
  return (
    <div role="status">
      {waiting.length > 0 && (
        <Note files={waiting} text={waiting.length === 1 ? 'One file waits for your permission. Without it, it is left out:' : `${waiting.length} files wait for your permission. Without it, they are left out:`}>
          <button type="button" className="button" onClick={reconnect}>Reconnect files</button>
        </Note>
      )}
      {missing.length > 0 && (
        <Note files={missing} text={missing.length === 1 ? 'One file is missing or cannot be read. It will not be in it:' : `${missing.length} files are missing or cannot be read. They will not be in it:`} />
      )}
      {changed.length > 0 && (
        <Note files={changed} text={changed.length === 1 ? 'One file was changed on the disk after the import. It goes in as it is now:' : `${changed.length} files were changed on the disk after the import. They go in as they are now:`} />
      )}
    </div>
  );
}

function Note({ files, text, children }: { files: readonly CheckedFile[]; text: string; children?: ReactNode }) {
  return (
    <div className="bundle-note">
      <p><Icon name="warning" /> {text}</p>
      <ul>{files.map(({ asset }) => <li key={asset.id} title={asset.name}>{asset.name}</li>)}</ul>
      {children}
    </div>
  );
}
