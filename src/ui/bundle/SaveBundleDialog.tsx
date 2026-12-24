import { useEffect, useMemo, useRef, useState } from 'react';
import { bundleName, type CheckedFile, checkFiles, saveBundle, type SaveProgress, usedAssets, withoutUnused } from '../../bundle';
import { store } from '../../core/store';
import { media } from '../../media';
import { Dialog } from '../components/Dialog';
import { download } from '../components/download';
import { formatBytes, formatDuration } from '../components/format';
import { closeDialog, isAbort } from '../components/ui-state';
import { useWorking } from '../components/working';
import { Icon } from '../icons';
import { player } from '../services';
import { useEditor } from '../useEditor';
import { markSaved } from '../voice/save';
import { ByteProgress } from './ByteProgress';
import { FileProblems } from './FileProblems';
import { pickPlace, reasonOf } from './place';

/** Milliseconds between two steps of the progress bar. */
const STEP = 100;

type Stage =
  | { at: 'form' }
  | { at: 'running'; progress: SaveProgress | null }
  | { at: 'done'; file: File | null; name: string; bytes: number; seconds: number }
  | { at: 'failed'; message: string };

const plural = (n: number): string => `${n} ${n === 1 ? 'file' : 'files'}`;

/** What can be done with the files, looked up again whenever something about them changes. */
function useCheckedFiles(): CheckedFile[] | null {
  const project = useEditor((s) => s.project);
  const [checked, setChecked] = useState<CheckedFile[] | null>(null);
  useEffect(() => {
    let turn = 0;
    const check = () => {
      const own = ++turn;
      void checkFiles(project).then((files) => { if (own === turn) setChecked(files); });
    };
    check();
    const stop = media.subscribe(check);
    return () => {
      turn = -1;
      stop();
    };
  }, [project]);
  return checked;
}

export function SaveBundleDialog() {
  const project = useEditor((s) => s.project);
  const checked = useCheckedFiles();
  const [onlyUsed, setOnlyUsed] = useState(false);
  const [stage, setStage] = useState<Stage>({ at: 'form' });
  const work = useRef<AbortController | null>(null);
  const running = stage.at === 'running';
  useWorking(running);
  useEffect(() => () => work.current?.abort(), []);

  const groups = useMemo(() => {
    if (!checked) return null;
    const used = usedAssets(project);
    return { all: checked, used: checked.filter((f) => used.has(f.asset.id)) };
  }, [checked, project]);
  const files = groups && (onlyUsed ? groups.used : groups.all);
  const lost = files?.filter((f) => f.state === 'missing' || f.state === 'waiting') ?? [];
  const bytes = sizeOf(files ?? []);

  const start = async () => {
    // As it is at this moment: another tab or a message can still change it.
    const { project: now } = store.getState();
    const saved = onlyUsed ? withoutUnused(now) : now;
    const name = bundleName(saved);
    const chosen = await pickPlace(name);
    if (chosen === 'cancelled') return;
    player.pause();
    const started = performance.now();
    const controller = new AbortController();
    work.current = controller;
    setStage({ at: 'running', progress: null });
    let shown = 0;
    try {
      const result = await saveBundle({
        project: saved, without: new Set(lost.map((f) => f.asset.id)), chosen, inUse: Object.keys(now.assets), signal: controller.signal,
        onProgress(progress) {
          const now = performance.now();
          if (now - shown < STEP) return;
          shown = now;
          setStage((s) => (s.at === 'running' ? { ...s, progress } : s));
        },
      });
      setStage({ at: 'done', ...result, name: chosen?.name ?? name, seconds: (performance.now() - started) / 1000 });
      if (!result.file) remember();
    } catch (error) {
      if (isAbort(error)) {
        setStage({ at: 'form' });
        return;
      }
      console.warn('The project was not saved with its files.', error);
      setStage({ at: 'failed', message: reasonOf(error, chosen !== null) });
    } finally {
      work.current = null;
    }
  };

  const remember = () => markSaved((files ?? []).filter((f) => f.asset.recorded && !lost.includes(f)).map((f) => f.asset));

  const footer = stage.at === 'running' ? (
    <button type="button" className="button" autoFocus onClick={() => work.current?.abort()}>Cancel</button>
  ) : stage.at === 'done' ? (
    <>
      {stage.file && (
        <button type="button" className="button button-primary" autoFocus onClick={() => {
          if (stage.file) download(stage.file);
          remember();
        }}
        >
          <Icon name="import" /> Download
        </button>
      )}
      <button type="button" className={`button${stage.file ? '' : ' button-primary'}`} autoFocus={!stage.file} onClick={closeDialog}>Close</button>
    </>
  ) : stage.at === 'failed' ? (
    <button type="button" className="button" autoFocus onClick={() => setStage({ at: 'form' })}>Back</button>
  ) : (
    <>
      <span className="export-sum">{files ? `${plural(files.length - lost.length)}, ${formatBytes(bytes)}` : 'Looking at the files…'}</span>
      <span className="foot-gap" />
      <button type="button" className="button" onClick={closeDialog}>Cancel</button>
      <button type="button" className="button button-primary" disabled={!files} onClick={() => void start()}>
        {lost.length > 0 ? `Save without ${lost.length === 1 ? 'it' : 'them'}…` : 'Save…'}
      </button>
    </>
  );

  return (
    <Dialog title="Save with all files" onClose={closeDialog} locked={running} footer={footer}>
      {stage.at === 'form' && (
        <>
          <p>One file with the project and the files that it uses, to keep or to open on another computer.</p>
          <p className="hint">It is a ZIP file, so any computer can get your files out of it again, unchanged.</p>
          <fieldset className="bundle-choice">
            <legend>Files</legend>
            <label className="check">
              <input type="radio" name="bundle-files" checked={!onlyUsed} onChange={() => setOnlyUsed(false)} />
              <span>All files in the bin{groups && ` (${plural(groups.all.length)}, ${formatBytes(sizeOf(groups.all))})`}</span>
            </label>
            <label className="check">
              <input type="radio" name="bundle-files" checked={onlyUsed} onChange={() => setOnlyUsed(true)} />
              <span>Only files on the timeline{groups && ` (${plural(groups.used.length)}, ${formatBytes(sizeOf(groups.used))})`}</span>
            </label>
            {onlyUsed && groups && groups.used.length < groups.all.length && <p className="hint">The other files are not in the bin of the saved project either.</p>}
          </fieldset>
          {files && <FileProblems files={files} />}
        </>
      )}
      {stage.at === 'running' && <ByteProgress label="Saving the project with its files" progress={stage.progress} />}
      {stage.at === 'done' && (
        <div className="export-done" role="status">
          <p><strong>{stage.file ? 'The file is ready.' : `Saved as ${stage.name}.`}</strong></p>
          <p>{formatBytes(stage.bytes)}, made in {formatDuration(stage.seconds)}. Open it with Open from file in the Project menu, here or on another computer.</p>
        </div>
      )}
      {stage.at === 'failed' && <div className="export-done" role="alert"><p><strong>The project was not saved.</strong></p><p className="selectable">{stage.message}</p></div>}
    </Dialog>
  );
}

const sizeOf = (files: readonly CheckedFile[]): number => files.reduce((sum, f) => sum + f.size, 0);
