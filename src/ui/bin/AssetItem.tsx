import { memo } from 'react';
import type { Asset, Id } from '../../core/types';
import { formatBytes, formatDuration } from '../components/format';
import { useUi } from '../components/ui-state';
import { Icon } from '../icons';
import { endAssetDrag, startAssetDrag, usableStreams } from './drag';
import { codecName, decodeProblem, useAssetProblem, useAssetStatus } from './media-state';
import { useProxyJob, useProxySize } from './proxies';
import { Thumb } from './Thumb';

interface AssetItemProps {
  asset: Asset;
  view: 'list' | 'grid';
  selected: boolean;
  /** The one item that Tab reaches. */
  current: boolean;
  onSelect: (id: Id, how: 'one' | 'toggle' | 'range') => void;
  onOpen: (id: Id) => void;
  onMenu: (id: Id, at: { x: number; y: number }) => void;
}

const RECORDING_MISSING = 'This voice-over is in the browser that it was recorded with. Choose “Save with all files” in the Project menu there, and open that file here.';

function facts(asset: Asset): string[] {
  const list: string[] = [];
  if (asset.kind !== 'image') list.push(formatDuration(asset.duration));
  if (asset.video) {
    list.push(`${asset.video.width}×${asset.video.height}`);
    if (asset.video.fps) list.push(`${Number(asset.video.fps.toFixed(2))} fps`);
  }
  if (asset.kind !== 'image') list.push([asset.video?.codec, asset.audio?.codec].filter((c) => c !== undefined && c !== null).map(codecName).join(' + '));
  list.push(formatBytes(asset.size));
  return list.filter(Boolean);
}

export const AssetItem = memo(function AssetItem({ asset, view, selected, current, onSelect, onOpen, onMenu }: AssetItemProps) {
  const status = useAssetStatus(asset.id);
  const reported = useAssetProblem(asset.id);
  const streams = usableStreams(asset);
  const problem = status === 'missing' ? (asset.recorded ? RECORDING_MISSING : 'The file was not found on this computer.')
    : status === 'needs-permission' ? 'The browser needs your permission to open this file again.'
      : status === 'error' ? reported ?? 'The file could not be read.'
        : decodeProblem(asset) ?? reported;
  const details = facts(asset);

  return (
    <div
      id={`asset-${asset.id}`} role="option" aria-selected={selected} tabIndex={current ? 0 : -1} draggable={streams !== null}
      className={`asset asset-${view} status-${status}`} title={[asset.name, details.join(' · '), problem].filter(Boolean).join('\n')}
      onClick={(e) => onSelect(asset.id, e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'one')}
      onDoubleClick={() => onOpen(asset.id)}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(asset.id, { x: e.clientX, y: e.clientY });
      }}
      onDragStart={(e) => { if (streams) startAssetDrag(e, { assetId: asset.id, streams }); }}
      onDragEnd={endAssetDrag}
    >
      <span className="asset-picture">
        <Thumb asset={asset} height={view === 'grid' ? 72 : 34} />
        {view === 'grid' && asset.kind !== 'image' && <span className="asset-length">{formatDuration(asset.duration)}</span>}
        {status === 'loading' && <span className="spinner" role="img" aria-label="Loading" />}
      </span>
      <span className="asset-text">
        <span className="asset-name">{asset.name}</span>
        <span className="asset-facts"><ProxyMark id={asset.id} />{view === 'grid' ? details.slice(1, 2) : details.join(' · ')}</span>
        {problem && view === 'list' && <span className="asset-problem"><Icon name="warning" size={12} />{problem}</span>}
      </span>
      {problem && view === 'grid' && <span className="asset-badge"><Icon name="warning" size={14} /><span className="visually-hidden">{problem}</span></span>}
    </div>
  );
});

/** Tells that there is a small copy for the preview, or how far it is. */
function ProxyMark({ id }: { id: Id }) {
  const bytes = useProxySize(id);
  const job = useProxyJob(id);
  const used = useUi((s) => s.proxies);
  if (job) {
    const isOn = job.state === 'making' || job.state === 'paused';
    return <span className="proxy-mark">{isOn ? `Proxy ${Math.floor(job.share * 100)} %` : 'Proxy waits'}</span>;
  }
  if (bytes === null) return null;
  const size = `The proxy, a small copy for the preview, takes ${formatBytes(bytes)}.`;
  return <span className={`proxy-mark${used ? ' is-used' : ''}`} title={used ? size : `${size} It is not used now: see the View menu.`}>Proxy</span>;
}
