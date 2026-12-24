import { useCallback, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { Asset, AssetKind, Id } from '../../core/types';
import { media } from '../../media';
import { IconButton } from '../components/Button';
import { Menu, type MenuEntry } from '../components/Menu';
import { useStored } from '../components/stored';
import { ui, useUi } from '../components/ui-state';
import { Icon } from '../icons';
import { placeAssetAtPlayhead } from '../menu/actions';
import { useEditor } from '../useEditor';
import { saveRecordings } from '../voice/save';
import { AssetItem } from './AssetItem';
import './bin.css';
import { useFileDrag } from './DropZone';
import { usableStreams } from './drag';
import { openInMonitor, pickAndImport, pickAndRelink, reconnect, removeAssets } from './import';
import { useStatusCount } from './media-state';
import { proxyMenu } from './proxies';
import { ProxyProgress } from './ProxyProgress';

type Filter = 'all' | AssetKind;
type Sort = 'added' | 'name' | 'duration' | 'size' | 'kind';

const FILTERS = [
  { value: 'all', label: 'All files' }, { value: 'video', label: 'Video' }, { value: 'audio', label: 'Sound' }, { value: 'image', label: 'Pictures' },
] as const satisfies readonly { value: Filter; label: string }[];

const SORTS = [
  { value: 'added', label: 'Order added' }, { value: 'name', label: 'Name' }, { value: 'duration', label: 'Duration' },
  { value: 'size', label: 'Size' }, { value: 'kind', label: 'Kind' },
] as const satisfies readonly { value: Sort; label: string }[];

const byName = (a: Asset, b: Asset) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

const ORDER: Record<Exclude<Sort, 'added'>, (a: Asset, b: Asset) => number> = {
  name: byName,
  duration: (a, b) => b.duration - a.duration || byName(a, b),
  size: (a, b) => b.size - a.size || byName(a, b),
  kind: (a, b) => b.kind.localeCompare(a.kind) || byName(a, b),
};

export function Bin() {
  const assets = useEditor((s) => s.project.assets);
  const selection = useUi((s) => s.binSelection);
  const importing = useUi((s) => s.importing);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useStored<Sort>('bin.sort', 'added', (v) => SORTS.some((s) => s.value === v));
  const [view, setView] = useStored<'list' | 'grid'>('bin.view', 'list', (v) => v === 'list' || v === 'grid');
  const [menu, setMenu] = useState<{ id: Id; at: { x: number; y: number } } | null>(null);
  const [options, setOptions] = useState<{ x: number; y: number } | null>(null);
  const anchor = useRef<Id | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const dropping = useFileDrag();

  const all = useMemo(() => Object.values(assets), [assets]);
  const shown = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    const found = all.filter((a) => (filter === 'all' || a.kind === filter) && words.every((w) => a.name.toLowerCase().includes(w)));
    return sort === 'added' ? found : found.sort(ORDER[sort]);
  }, [all, search, filter, sort]);
  const locked = useStatusCount(all, 'needs-permission');
  const missing = useStatusCount(all, 'missing');

  const shownIds = useRef<Id[]>([]);
  shownIds.current = shown.map((a) => a.id);

  const select = useCallback((id: Id, how: 'one' | 'toggle' | 'range') => {
    const { binSelection } = ui.getState();
    const ids = shownIds.current;
    if (how === 'range' && anchor.current && ids.includes(anchor.current)) {
      const [a, b] = [ids.indexOf(anchor.current), ids.indexOf(id)].sort((x, y) => x - y);
      ui.set({ binSelection: ids.slice(a, b! + 1) });
      return;
    }
    anchor.current = id;
    if (how === 'toggle') ui.set({ binSelection: binSelection.includes(id) ? binSelection.filter((i) => i !== id) : [...binSelection, id] });
    else ui.set({ binSelection: [id] });
  }, []);

  const openMenu = useCallback((id: Id, at: { x: number; y: number }) => {
    if (!ui.getState().binSelection.includes(id)) select(id, 'one');
    setMenu({ id, at });
  }, [select]);

  const current = shown.find((a) => a.id === selection.at(-1))?.id ?? shown[0]?.id;

  const onKeyDown = (e: KeyboardEvent) => {
    const ids = shownIds.current;
    const focused = ids.findIndex((id) => `asset-${id}` === document.activeElement?.id);
    const go = (index: number) => {
      const id = ids[Math.min(ids.length - 1, Math.max(0, index))];
      if (!id) return;
      select(id, e.shiftKey ? 'range' : 'one');
      document.getElementById(`asset-${id}`)?.focus();
    };
    const columns = view === 'grid' ? columnsOf(list.current) : 1;
    const id = ids[focused];
    if (e.key === 'ArrowDown') go(focused + columns);
    else if (e.key === 'ArrowUp') go(focused - columns);
    else if (e.key === 'ArrowRight' && view === 'grid') go(focused + 1);
    else if (e.key === 'ArrowLeft' && view === 'grid') go(focused - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(ids.length - 1);
    else if (e.key === 'Enter' && id) openInMonitor(id);
    else if ((e.key === 'Delete' || e.key === 'Backspace') && id) removeAssets(selection.length ? selection : [id]);
    else if ((e.key === 'a' || e.key === 'A') && (e.ctrlKey || e.metaKey)) ui.set({ binSelection: ids });
    else if ((e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) && id) {
      const box = document.activeElement!.getBoundingClientRect();
      openMenu(id, { x: box.left + 20, y: box.top + 20 });
    } else return;
    e.preventDefault();
  };

  return (
    <section className={`pane bin${dropping ? ' is-dropping' : ''}`} aria-label="Project bin">
      <header className="pane-head">
        <h2>Bin</h2>
        <span className="pane-count">{all.length || ''}</span>
        <button type="button" className="button" onClick={pickAndImport} title="Add video, sound and pictures from this computer">
          <Icon name="import" /> Import
        </button>
      </header>
      {all.length > 0 && (
        <div className="bin-tools">
          <label className="search">
            <Icon name="search" size={14} />
            <input type="search" value={search} placeholder="Search" aria-label="Search in the bin" onChange={(e) => setSearch(e.currentTarget.value)} />
          </label>
          <button type="button" className={`icon-button${filter === 'all' ? '' : ' is-on'}`} aria-label="Filter and sort" title="Filter and sort"
            aria-haspopup="menu" aria-expanded={options !== null}
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              setOptions(options ? null : { x: box.left, y: box.bottom + 2 });
            }}
          >
            <Icon name="filter" />
          </button>
          <IconButton icon={view === 'list' ? 'grid' : 'list'} label={view === 'list' ? 'Show as thumbnails' : 'Show as list'}
            onClick={() => setView(view === 'list' ? 'grid' : 'list')} />
        </div>
      )}
      {locked > 0 && (
        <div className="banner" role="status">
          <span><Icon name="lock" /> {locked === 1 ? 'One file waits' : `${locked} files wait`} for your permission.</span>
          <button type="button" className="button button-primary" onClick={reconnect}>Reconnect files</button>
        </div>
      )}
      {missing > 0 && (
        <div className="banner banner-warning" role="status">
          <span><Icon name="warning" /> {missing === 1 ? 'One file is' : `${missing} files are`} missing.</span>
          <button type="button" className="button" onClick={() => pickAndRelink(all.filter((a) => media.status(a.id) === 'missing'))}>Find files…</button>
        </div>
      )}
      {importing && (
        <div className="bin-progress" role="status">
          <progress max={importing.total} value={importing.done} aria-label="Reading files" />
          <span>Reading {Math.min(importing.done + 1, importing.total)} of {importing.total}</span>
        </div>
      )}
      <ProxyProgress />
      {all.length === 0 ? (
        <div className="empty">
          <p><strong>Drop video, sound or pictures here</strong></p>
          <p>or anywhere in the window. The files stay on this computer.</p>
          <button type="button" className="button button-primary" onClick={pickAndImport}><Icon name="import" /> Choose files…</button>
        </div>
      ) : (
        <div ref={list} className={`asset-list assets-${view}`} role="listbox" aria-label="Files" aria-multiselectable="true" onKeyDown={onKeyDown}
          onClick={(e) => { if (e.target === e.currentTarget) ui.set({ binSelection: [] }); }}>
          {shown.map((a) => (
            <AssetItem key={a.id} asset={a} view={view} selected={selection.includes(a.id)} current={a.id === current}
              onSelect={select} onOpen={openInMonitor} onMenu={openMenu} />
          ))}
          {shown.length === 0 && <p className="empty-line">{search.trim() ? 'Nothing matches the search.' : 'No files of this kind.'}</p>}
        </div>
      )}
      {options && (
        <Menu label="Filter and sort" at={options} onClose={() => setOptions(null)} entries={[
          { heading: 'Show' },
          ...FILTERS.map((f) => ({ label: f.label, checked: filter === f.value, run: () => setFilter(f.value) })),
          { heading: 'Sort by' },
          ...SORTS.map((o) => ({ label: o.label, checked: sort === o.value, run: () => setSort(o.value) })),
        ]}
        />
      )}
      {menu && assets[menu.id] && (
        <Menu label="File" at={menu.at} onClose={() => setMenu(null)} entries={assetMenu(assets[menu.id]!, selection.flatMap((id) => assets[id] ?? []))} />
      )}
    </section>
  );
}

function assetMenu(asset: Asset, selection: Asset[]): MenuEntry[] {
  const unusable = usableStreams(asset) === null;
  const many = selection.length > 1;
  const status = media.status(asset.id);
  return [
    { label: 'Open in clip monitor', keys: 'Enter', run: () => openInMonitor(asset.id) },
    { label: 'Insert at playhead', disabled: unusable, run: () => placeAssetAtPlayhead(asset.id, 'insert') },
    { label: 'Overwrite at playhead', disabled: unusable, run: () => placeAssetAtPlayhead(asset.id, 'overwrite') },
    'separator',
    ...proxyMenu(many ? selection : [asset]),
    { label: 'Find this file…', disabled: status !== 'missing' && status !== 'error', run: () => pickAndRelink([asset]) },
    ...(asset.recorded ? [{ label: 'Save recording…', disabled: status !== 'ready', run: () => saveRecordings([asset]) }] : []),
    { label: many ? `Remove ${selection.length} files` : 'Remove', keys: 'Del', danger: true, run: () => removeAssets(many ? selection.map(({ id }) => id) : [asset.id]) },
  ];
}

const columnsOf = (list: HTMLElement | null): number =>
  (list ? Math.max(1, getComputedStyle(list).gridTemplateColumns.split(' ').length) : 1);
