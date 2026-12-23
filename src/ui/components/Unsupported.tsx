import { versionText } from '../../version';
import { Logo } from '../icons';

export function Unsupported({ missing }: { missing: string[] }) {
  return (
    <main className="unsupported">
      <Logo size={48} />
      <h1>The editor cannot run in this browser</h1>
      <p>This browser does not have:</p>
      <ul>{missing.map((m) => <li key={m}>{m}</li>)}</ul>
      <p>
        Use a current version of Chrome, Edge or Firefox on a computer. If you do, check that hardware acceleration
        is switched on in the browser’s settings.
      </p>
      <p className="hint">vidr editor {versionText}</p>
    </main>
  );
}

export function StartFailed({ error }: { error: unknown }) {
  return (
    <main className="unsupported" role="alert">
      <Logo size={48} />
      <h1>The editor could not start</h1>
      <p>Reload the page. If that does not help, this is what went wrong:</p>
      <p className="selectable"><code>{error instanceof Error ? error.message : String(error)}</code></p>
      <p>Your projects and files are still where they were.</p>
      <p className="hint selectable">vidr editor {versionText}</p>
    </main>
  );
}
