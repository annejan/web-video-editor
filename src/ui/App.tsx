import { useSyncExternalStore } from 'react';
import { store } from '../core/store';
import { Bin } from './bin/Bin';
import { useWindowDrop } from './bin/DropZone';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Splitter } from './components/Splitter';
import { useStored } from './components/stored';
import { Toasts } from './components/Toasts';
import { useUi } from './components/ui-state';
import { Dialogs } from './dialogs/Dialogs';
import { Inspector } from './inspector/Inspector';
import { MenuBar } from './menu/MenuBar';
import { ClipMonitor } from './monitor/ClipMonitor';
import { ProjectMonitor } from './monitor/ProjectMonitor';
import { Scopes } from './scopes/Scopes';
import { SubtitleList } from './subtitles/SubtitleList';
import { Timeline } from './timeline/Timeline';
import { useEditor } from './useEditor';
import { RecordingTitle } from './voice/RecordingSign';
import { useRecording } from './voice/useRecorder';
import { VoicePane } from './voice/VoicePane';

/** Pixels, or a share of the space for sizes that should follow the window. */
interface Layout {
  bin: number;
  inspector: number;
  /** The clip monitor's share of the room for both monitors. */
  clip: number;
  /** The upper half's share of the height. */
  upper: number;
}

const DEFAULTS: Layout = { bin: 280, inspector: 300, clip: 0.46, upper: 0.54 };
const BAR = 5;
const MENU = 36;
const MIN = { bin: 190, inspector: 250, monitor: 300, upper: 230, timeline: 150, timelineWidth: 540, scopes: 230 };
const SCOPES_WIDTH = 340;

const isLayout = (v: unknown): boolean =>
  typeof v === 'object' && v !== null && Object.keys(DEFAULTS).every((k) => Number.isFinite((v as Record<string, unknown>)[k]));

const subscribeResize = (fn: () => void) => {
  window.addEventListener('resize', fn);
  return () => window.removeEventListener('resize', fn);
};
const useWindowWidth = () => useSyncExternalStore(subscribeResize, () => window.innerWidth);
const useWindowHeight = () => useSyncExternalStore(subscribeResize, () => window.innerHeight);

const between = (v: number, min: number, max: number) => Math.max(min, Math.min(Math.max(min, max), v));

export function App() {
  useWindowDrop();
  const [layout, setLayout] = useStored<Layout>('layout', DEFAULTS, isLayout);
  const voiceOver = useUi((s) => s.voiceOver);
  // Anything that changed the project or the playhead now would spoil the recording.
  const recording = useRecording();
  const width = useWindowWidth();
  const height = useWindowHeight() - MENU;
  const listed = useUi((s) => s.subtitleList);
  const change = (patch: Partial<Layout>) => setLayout({ ...layout, ...patch });

  const binMax = width - MIN.inspector - MIN.monitor - 3 * BAR;
  const bin = between(layout.bin, MIN.bin, binMax);
  const inspectorMax = width - bin - MIN.monitor - 3 * BAR;
  const inspector = between(layout.inspector, MIN.inspector, inspectorMax);
  const room = width - bin - inspector - 3 * BAR;
  // No room for two monitors side by side: they share one place, with tabs.
  const tabs = room < 2 * MIN.monitor;
  const clip = between(room * layout.clip, MIN.monitor, room - MIN.monitor);
  const upperMax = height - MIN.timeline - BAR;
  const upper = between(height * layout.upper, MIN.upper, upperMax);
  const showsScopes = useUi((s) => s.scopes);
  const [scopesWidth, setScopesWidth] = useStored<number>('scopes.width', SCOPES_WIDTH, (v) => Number.isFinite(v));
  const scopesMax = width - MIN.timelineWidth - BAR;
  const scopes = between(scopesWidth, MIN.scopes, scopesMax);

  return (
    <div className={`app${recording ? ' is-recording' : ''}`}>
      <RecordingTitle />
      <div inert={recording}><MenuBar /></div>
      <main className="work">
        <div className="upper" style={{ height: upper }}>
          <div className="slot" style={{ width: bin }} inert={recording}><ErrorBoundary name="The bin">{listed ? <SubtitleList /> : <Bin />}</ErrorBoundary></div>
          <Splitter label="Width of the bin" orientation="vertical" value={bin} min={MIN.bin} max={binMax}
            onChange={(v) => change({ bin: v })} onReset={() => change({ bin: DEFAULTS.bin })} />
          <div className="slot" style={{ width: inspector }}>
            {voiceOver ? <ErrorBoundary name="The recorder"><VoicePane /></ErrorBoundary> : <ErrorBoundary name="The properties"><Inspector /></ErrorBoundary>}
          </div>
          <Splitter label="Width of the properties" orientation="vertical" value={inspector} min={MIN.inspector} max={inspectorMax}
            onChange={(v) => change({ inspector: v })} onReset={() => change({ inspector: DEFAULTS.inspector })} />
          <Monitors tabs={tabs} still={recording} clip={clip} max={room - MIN.monitor}
            onChange={(v) => change({ clip: v / room })} onReset={() => change({ clip: DEFAULTS.clip })} />
        </div>
        <Splitter label="Height of the timeline" orientation="horizontal" value={upper} min={MIN.upper} max={upperMax}
          onChange={(v) => change({ upper: v / height })} onReset={() => change({ upper: DEFAULTS.upper })} />
        <div className="lower" inert={recording} onPointerDownCapture={() => store.set({ activeMonitor: 'project' })}>
          <div className="slot slot-grow"><ErrorBoundary name="The timeline"><Timeline /></ErrorBoundary></div>
          {showsScopes && (
            <>
              <Splitter label="Width of the scopes" orientation="vertical" reversed value={scopes} min={MIN.scopes} max={scopesMax}
                onChange={setScopesWidth} onReset={() => setScopesWidth(SCOPES_WIDTH)} />
              <div className="slot" style={{ width: scopes }}><ErrorBoundary name="The scopes"><Scopes /></ErrorBoundary></div>
            </>
          )}
        </div>
      </main>
      <Dialogs />
      <Toasts />
    </div>
  );
}

interface MonitorsProps {
  tabs: boolean;
  /** They can be seen but not used. */
  still: boolean;
  clip: number;
  max: number;
  onChange: (width: number) => void;
  onReset: () => void;
}

/** Both monitors stay mounted in either form, so that a resize does not close and reopen the decoders. */
function Monitors({ tabs, still, clip, max, onChange, onReset }: MonitorsProps) {
  const active = useEditor((s) => s.activeMonitor);
  return (
    <div className={`monitors${tabs ? ' has-tabs' : ''}`} inert={still}>
      {tabs && (
        <div className="monitor-tabs" role="group" aria-label="Monitor">
          <button type="button" aria-pressed={active === 'clip'} onClick={() => store.set({ activeMonitor: 'clip' })}>Clip</button>
          <button type="button" aria-pressed={active === 'project'} onClick={() => store.set({ activeMonitor: 'project' })}>Project</button>
        </div>
      )}
      <div key="clip" className={`slot${tabs && active !== 'clip' ? ' is-hidden' : ''}`} style={tabs ? { flex: 1 } : { width: clip }}>
        <ErrorBoundary name="The clip monitor"><ClipMonitor /></ErrorBoundary>
      </div>
      {!tabs && <Splitter key="bar" label="Width of the clip monitor" orientation="vertical" value={clip} min={MIN.monitor} max={max} onChange={onChange} onReset={onReset} />}
      <div key="project" className={`slot slot-grow${tabs && active !== 'project' ? ' is-hidden' : ''}`}>
        <ErrorBoundary name="The project monitor"><ProjectMonitor /></ErrorBoundary>
      </div>
    </div>
  );
}
