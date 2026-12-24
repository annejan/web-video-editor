import { useEffect, useRef, useSyncExternalStore } from 'react';
import { projectDuration } from '../../core/evaluate';
import { store } from '../../core/store';
import { formatTimecode } from '../../core/time';
import type { Project } from '../../core/types';
import { IconButton } from '../components/Button';
import { useProjectSettings } from '../components/clips';
import { Select } from '../components/fields';
import { Slider } from '../components/Slider';
import { useStored } from '../components/stored';
import { TimecodeField } from '../components/TimecodeField';
import { showScopes, toast, useUi } from '../components/ui-state';
import { tip } from '../keys';
import { player } from '../services';
import { useEditor } from '../useEditor';
import { openVoiceOver } from '../voice/recorder';
import { RecordingSign } from '../voice/RecordingSign';
import { Meters } from './Meters';
import './monitor.css';
import { ScrubBar } from './ScrubBar';
import { TransformOverlay } from './TransformOverlay';
import { TransportButtons } from './TransportButtons';
import { projectTransport, seekFrame, usePlaying, useRate } from './transport';

const QUALITIES = [
  { value: 1, label: 'Full quality' }, { value: 0.5, label: 'Half quality' }, { value: 0.25, label: 'Quarter quality' },
] as const;

export function ProjectMonitor() {
  const pane = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { width, height } = useProjectSettings();
  const active = useEditor((s) => s.activeMonitor === 'project');
  const playing = usePlaying();
  const rate = useRate();
  const scopes = useUi((s) => s.scopes);
  const [quality, setQuality] = useStored<number>('monitor.quality', 0.5, (v) => QUALITIES.some((q) => q.value === v));

  useEffect(() => {
    player.attach(canvas.current);
    return () => player.attach(null);
  }, []);
  useEffect(() => player.setQuality(quality), [quality]);

  const fullscreen = () => {
    const change = document.fullscreenElement ? document.exitFullscreen() : pane.current?.requestFullscreen();
    change?.catch(() => toast('The browser did not allow full screen.', 'error'));
  };

  return (
    <section
      ref={pane} className={`pane monitor${active ? ' is-active' : ''}`} aria-label="Project monitor"
      onPointerDownCapture={() => store.set({ activeMonitor: 'project' })} onFocusCapture={() => store.set({ activeMonitor: 'project' })}
    >
      <header className="pane-head">
        <h2>Project</h2>
        <Skipped />
        <Volume />
        <Select label="Preview quality" title="Preview quality. Lower plays more smoothly; the export is always full quality."
          value={quality} options={QUALITIES} onChange={setQuality} />
        <IconButton icon="scopes" label="Scopes" tip="Scopes: measure the light and colours of the picture" pressed={scopes} onClick={() => showScopes(!scopes)} />
        <IconButton icon="fullscreen" label="Full screen" onClick={fullscreen} />
      </header>
      <div className="stage-row">
        <div className="stage">
          <div className="picture" ref={(el) => el?.style.setProperty('--ratio', String(width / height))}>
            <canvas ref={canvas} aria-label="Picture at the playhead" role="img" />
            <TransformOverlay />
            <RecordingSign />
          </div>
        </div>
        <Meters />
      </div>
      <ProjectScrub />
      <div className="monitor-foot">
        <Position />
        <TransportButtons transport={projectTransport} playing={playing} rate={rate} />
        <div className="marks">
          <IconButton icon="microphone" label="Voice-over" tip={tip('voice-over', 'Record a voice-over')} onClick={openVoiceOver} />
          <div className="marks" role="group" aria-label="Marked part of the timeline">
            <IconButton icon="mark-in" label="Mark in" tip={tip('mark-in', 'Mark the start of a part to export')} onClick={projectTransport.markIn} />
            <IconButton icon="mark-out" label="Mark out" tip={tip('mark-out', 'Mark the end of a part to export')} onClick={projectTransport.markOut} />
            <ClearRange />
          </div>
        </div>
      </div>
    </section>
  );
}

function Position() {
  const frame = useEditor((s) => s.playhead);
  const fps = useEditor((s) => s.project.settings.fps);
  return <TimecodeField className="timecode-large" label="Position" frame={frame} fps={fps} onCommit={seekFrame} />;
}

let ticksFor: { markers: Project['markers']; ticks: { key: string; at: number; color: string }[] } = { markers: [], ticks: [] };
const markerTicks = (markers: Project['markers']) => {
  if (ticksFor.markers !== markers) ticksFor = { markers, ticks: markers.map((m) => ({ key: m.id, at: m.frame, color: m.color })) };
  return ticksFor.ticks;
};

function ProjectScrub() {
  const frame = useEditor((s) => s.playhead);
  const fps = useEditor((s) => s.project.settings.fps);
  const duration = useEditor((s) => projectDuration(s.project));
  const markers = useEditor((s) => s.project.markers);
  const range = useUi((s) => s.range);
  return (
    <ScrubBar label="Position in the project" value={frame} max={duration} from={range.in} to={range.out === null ? null : range.out + 1}
      valueText={formatTimecode(frame, fps)} onSeek={seekFrame} ticks={markerTicks(markers)} />
  );
}

function ClearRange() {
  const range = useUi((s) => s.range);
  if (range.in === null && range.out === null) return null;
  return <IconButton icon="close" label="Clear marks" onClick={projectTransport.clearMarks} />;
}

/** Tells when the computer cannot keep up, and what to do about it. */
function Skipped() {
  const dropped = useSyncExternalStore(player.subscribe, () => {
    const s = player.getState();
    return s.playing && s.dropped >= 10;
  });
  return dropped ? <span className="skipped" title="This computer cannot show every picture in time. A lower preview quality helps when there are many layers or effects, and a proxy when a file is heavy: see its menu in the bin.">Skipping frames</span> : null;
}

function Volume() {
  const [volume, setVolume] = useStored<number>('monitor.volume', 1, (v) => typeof v === 'number' && v >= 0 && v <= 1);
  const [muted, setMuted] = useStored<boolean>('monitor.muted', false, (v) => typeof v === 'boolean');
  useEffect(() => player.setVolume(muted ? 0 : volume), [volume, muted]);
  return (
    <span className="monitor-volume">
      <IconButton icon={muted || volume === 0 ? 'muted' : 'volume'} label="Mute" tip="Mute the monitor (not the export)" pressed={muted} onClick={() => setMuted(!muted)} />
      <Slider label="Monitor volume" value={muted ? 0 : volume} min={0} max={1} step={0.01} valueText={`${Math.round(volume * 100)} %`}
        onChange={(v) => { setVolume(v); if (muted) setMuted(false); }} />
    </span>
  );
}
