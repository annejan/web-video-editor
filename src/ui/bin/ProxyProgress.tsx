import { proxies, type ProxyJob } from '../../proxy';
import { useProxyJobs } from './proxies';

function describe({ asset, state, share }: ProxyJob): string {
  if (state === 'making') return `Making the proxy of ${asset.name}: ${Math.floor(share * 100)} %`;
  if (state === 'paused') return `The proxy of ${asset.name} waits while the editor is in use: ${Math.floor(share * 100)} %`;
  return `The proxy of ${asset.name} waits its turn`;
}

/** The proxy that is being made, and a way to stop. */
export function ProxyProgress() {
  const jobs = useProxyJobs();
  const [current, ...others] = jobs;
  if (!current) return null;
  return (
    <div className="bin-progress proxy-progress" role="group" aria-label="Proxies">
      <progress max={1} value={current.share} aria-label={`Proxy of ${current.asset.name}`} />
      <span>{describe(current)}{others.length > 0 && `, and ${others.length} more after it`}</span>
      <button type="button" className="button" onClick={() => proxies.cancel()} aria-label={jobs.length === 1 ? 'Stop making the proxy' : 'Stop making proxies'}>
        Stop
      </button>
    </div>
  );
}
