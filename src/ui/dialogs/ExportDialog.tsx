import { useEffect, useMemo, useRef, useState } from 'react';
import type { ExportCapabilities, ExportJob, ExportOptions, ExportProgress } from '../../core/contracts';
import { projectDuration } from '../../core/evaluate';
import { store } from '../../core/store';
import { formatTimecode, framesToSeconds, fpsValue } from '../../core/time';
import { exportCapabilities, exportName, startExport } from '../../export';
import { Dialog } from '../components/Dialog';
import { formatBytes, formatDuration } from '../components/format';
import { closeDialog, isAbort, toastError, useUi } from '../components/ui-state';
import { Icon } from '../icons';
import { download } from '../components/download';
import { player } from '../services';
import { useEditor } from '../useEditor';
import { allowed, audioBitrate, type ExportForm, fromPreset, inShape, mimeOf, type Preset, PRESETS, toOptions, videoBitrate } from './export-presets';
import { describeResult, ExportLoudness, useMixLoudness } from './ExportLoudness';
import { ExportProgressView, type Finished } from './ExportProgress';
import { ExportSettings } from './ExportSettings';
import { ExportSubtitles, useSubtitleChoice } from './ExportSubtitles';

interface PickerWindow {
  showSaveFilePicker?: (o: { suggestedName: string; id: string; startIn: 'videos'; types: { description: string; accept: Record<string, `.${string}`[]> }[] }) => Promise<FileSystemFileHandle>;
}

type Stage =
  | { at: 'form' }
  | { at: 'running'; progress: ExportProgress | null; started: number }
  | { at: 'done'; result: Finished }
  | { at: 'failed'; message: string };

export function ExportDialog() {
  const project = useEditor((s) => s.project);
  const marks = useUi((s) => s.range);
  const duration = projectDuration(project);
  const [caps, setCaps] = useState<ExportCapabilities | null>(null);
  const [failed, setFailed] = useState(false);
  const [presetId, setPresetId] = useState<string>('web-1080');
  const [form, setForm] = useState<ExportForm | null>(null);
  const [onlyMarked, setOnlyMarked] = useState(marks.in !== null || marks.out !== null);
  const [stage, setStage] = useState<Stage>({ at: 'form' });
  const [loudness, setLoudness] = useState<number | null>(null);
  const job = useRef<ExportJob | null>(null);
  const subtitles = useSubtitleChoice(form, caps);

  const marked = useMemo(() => {
    if (marks.in === null && marks.out === null) return null;
    const from = Math.min(marks.in ?? 0, duration);
    const to = Math.min(marks.out === null ? duration : marks.out + 1, duration);
    return to > from ? { from, to } : null;
  }, [marks, duration]);
  const range = onlyMarked ? marked : null;
  const frames = range ? range.to - range.from : duration;
  const mix = useMixLoudness(project, form, range);

  // What can be encoded depends on the size: hardware encoders and codec levels have limits.
  const width = form?.width ?? project.settings.width;
  const height = form?.height ?? project.settings.height;
  useEffect(() => {
    let live = true;
    exportCapabilities(width, height).then((c) => { if (live) setCaps(c); }).catch((error: unknown) => {
      if (!live) return;
      setFailed(true);
      toastError('This browser did not say what it can export.', error);
    });
    return () => { live = false; };
  }, [width, height]);

  useEffect(() => {
    if (!caps) return;
    setForm((f) => {
      if (f) return allowed(f, caps, f.video !== null) ?? f;
      return fromPreset(PRESETS[0]!, store.getState().project.settings, caps);
    });
  }, [caps]);

  const running = stage.at === 'running';
  useEffect(() => {
    if (!running) return;
    const title = document.title;
    const guard = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', guard);
    return () => {
      document.title = title;
      window.removeEventListener('beforeunload', guard);
    };
  }, [running]);
  useEffect(() => () => job.current?.cancel(), []);

  const choose = (preset: Preset) => {
    setPresetId(preset.id);
    if (caps) setForm((f) => fromPreset(preset, project.settings, caps) ?? f);
  };
  const edit = (patch: Partial<ExportForm>) => {
    setPresetId('custom');
    setForm((f) => f && ((caps && allowed({ ...f, ...patch }, caps, 'video' in patch ? patch.video !== null : f.video !== null)) ?? { ...f, ...patch }));
  };

  const start = async () => {
    if (!form) return;
    const suggestedName = exportName(project, form.container);
    const options: ExportOptions = { ...toOptions(form, project, range), ...(form.video ? subtitles.options : {}) };
    if (options.audio && loudness !== null) options.normalise = { target: loudness, ...(mix.measured ? { measured: mix.measured } : {}) };
    mix.cancel();
    let sink: FileSystemFileHandle | null = null;
    const picker = (window as PickerWindow).showSaveFilePicker;
    if (picker) {
      try {
        sink = await picker.call(window, {
          suggestedName,
          // A folder of its own, not the one the project's files were opened from.
          id: 'export',
          startIn: 'videos',
          types: [{ description: form.video ? 'Video' : 'Sound', accept: { [mimeOf(form)]: [`.${form.container}`] } }],
        });
      } catch (error) {
        if (isAbort(error)) return;
        // Not allowed here, e.g. inside a frame. The browser's own download still works.
        console.warn('No save window, the file is offered as a download', error);
      }
    }
    player.pause();
    const started = performance.now();
    setStage({ at: 'running', progress: null, started });
    const current = startExport(inShape(project, form), options, sink, (progress) => {
      if (job.current !== current && job.current !== null) return;
      if (progress.totalFrames) document.title = `${Math.floor((progress.frame / progress.totalFrames) * 100)} % – ${project.name}`;
      setStage((s) => (s.at === 'running' ? { ...s, progress } : s));
    });
    job.current = current;
    try {
      const { file, bytes, loudness: levels } = await current.done;
      const name = file?.name ?? sink?.name ?? suggestedName;
      setStage({
        at: 'done',
        result: {
          file, bytes, name, seconds: (performance.now() - started) / 1000, loudness: levels,
          subtitles: subtitles.makeFile(name, range ?? { from: 0, to: duration }),
        },
      });
    } catch (error) {
      if (isAbort(error)) setStage({ at: 'form' });
      else {
        console.error('Export failed', error);
        setStage({ at: 'failed', message: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      job.current = null;
    }
  };

  const seconds = framesToSeconds(frames, project.settings.fps);
  const size = form && ((form.video ? videoBitrate(form, fpsValue(project.settings.fps)) : 0) + (form.audio ? audioBitrate(form, project.settings.sampleRate) : 0)) * seconds / 8;

  const footer = stage.at === 'running' ? (
    <button type="button" className="button" autoFocus onClick={() => job.current?.cancel()}>Cancel export</button>
  ) : stage.at === 'done' ? (
    <>
      <button type="button" className="button" onClick={() => setStage({ at: 'form' })}>Export again</button>
      <span className="foot-gap" />
      {stage.result.file && (
        <button type="button" className="button button-primary" autoFocus onClick={() => { if (stage.result.file) download(stage.result.file); }}>
          <Icon name="import" /> Download
        </button>
      )}
      <SaveSubtitles file={stage.result.subtitles} />
      <button type="button" className={`button${stage.result.file ? '' : ' button-primary'}`} onClick={closeDialog}>Close</button>
    </>
  ) : stage.at === 'failed' ? (
    <button type="button" className="button" onClick={() => setStage({ at: 'form' })}>Back</button>
  ) : (
    <>
      <span className="export-sum">
        {formatTimecode(frames, project.settings.fps)}{size ? `, about ${formatBytes(size)}` : ''}
      </span>
      <span className="foot-gap" />
      <button type="button" className="button" onClick={closeDialog}>Cancel</button>
      <button type="button" className="button button-primary" disabled={!form || duration === 0 || frames <= 0} onClick={() => void start()}>Export</button>
    </>
  );

  return (
    <Dialog title="Export" className="dialog-export" onClose={closeDialog} locked={running} footer={footer}>
      {stage.at === 'form' && (
        <div className="export-form">
          <div className="preset-list" role="radiogroup" aria-label="Presets">
            {PRESETS.map((p) => (
              <button key={p.id} type="button" role="radio" aria-checked={presetId === p.id} className="preset" disabled={!caps} onClick={() => choose(p)}>
                <span>{p.label}</span><small>{p.hint}</small>
              </button>
            ))}
            <button type="button" role="radio" aria-checked={presetId === 'custom'} className="preset" disabled={!form} onClick={() => setPresetId('custom')}>
              <span>Custom</span><small>Your own settings</small>
            </button>
          </div>
          <div className="export-settings">
            {form && caps && (
              <ExportSettings form={form} caps={caps} settings={project.settings} onChange={edit}
                marked={marked} onlyMarked={onlyMarked} onOnlyMarked={setOnlyMarked}
                sound={<ExportLoudness target={loudness} onTarget={setLoudness} mix={mix} />}>
                <ExportSubtitles state={subtitles} withPicture={form.video !== null} />
              </ExportSettings>
            )}
            {!form && !failed && !caps && <p className="hint">Asking the browser what it can make…</p>}
            {(failed || (caps && !form)) && <p className="export-problem">This browser cannot encode video or sound. Use a current Chrome, Edge or Firefox.</p>}
            {duration === 0 && <p className="export-problem">The timeline is empty: there is nothing to export yet.</p>}
          </div>
        </div>
      )}
      {stage.at === 'running' && <ExportProgressView progress={stage.progress} started={stage.started} />}
      {stage.at === 'done' && (
        <div className="export-done" role="status">
          <p><strong>{stage.result.file ? 'The video is ready.' : `Saved as ${stage.result.name}.`}</strong></p>
          <p>{formatBytes(stage.result.bytes)}, made in {formatDuration(stage.result.seconds)}.</p>
          {stage.result.loudness && <p>{describeResult(stage.result.loudness)}</p>}
        </div>
      )}
      {stage.at === 'failed' && <div className="export-done" role="alert"><p><strong>The export did not succeed.</strong></p><p className="selectable">{stage.message}</p></div>}
    </Dialog>
  );
}

function SaveSubtitles({ file }: { file: File | null }) {
  if (!file) return null;
  return <button type="button" className="button" title={file.name} onClick={() => download(file)}><Icon name="title" /> Download subtitles</button>;
}
