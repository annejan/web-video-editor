import { useEffect, useRef } from 'react';
import { store } from '../../core/store';
import { formatTimecode } from '../../core/time';
import type { Asset, Rational } from '../../core/types';
import { media } from '../../media';
import { decodeProblem, useAssetStatus } from '../bin/media-state';
import { type AssetDrag, endAssetDrag, startAssetDrag, usableStreams } from '../bin/drag';
import { IconButton } from '../components/Button';
import { exactRate } from '../components/rates';
import { TimecodeField } from '../components/TimecodeField';
import { useSize } from '../components/useSize';
import { paintWave } from '../components/wave';
import { Icon } from '../icons';
import { tip } from '../keys';
import { SHORTCUT_ACTIONS } from '../menu/actions';
import { clipPlayer } from '../services';
import { shallowEqual, useEditor } from '../useEditor';
import './monitor.css';
import { ScrubBar } from './ScrubBar';
import { TransportButtons } from './TransportButtons';
import { clipTransport, useClipDuration, useClipPlaying, useClipRate, useClipTime } from './transport';

export function ClipMonitor() {
  const asset = useEditor((s) => (s.clipMonitor.assetId ? s.project.assets[s.clipMonitor.assetId] ?? null : null));
  const marks = useEditor((s) => s.clipMonitor, shallowEqual);
  const active = useEditor((s) => s.activeMonitor === 'clip');
  const fps = useEditor((s) => s.project.settings.fps);
  const status = useAssetStatus(asset?.id ?? '');
  const playing = useClipPlaying();
  const rate = useClipRate();
  const ready = asset !== null && status === 'ready';
  const timed = ready && asset.kind !== 'image';

  useEffect(() => clipPlayer.open(ready ? asset : null), [asset, ready]);

  const streams = asset ? usableStreams(asset) : null;
  const drag = (e: React.DragEvent, only?: AssetDrag['streams']) => {
    if (!asset || !streams) return;
    startAssetDrag(e, {
      assetId: asset.id, streams: only ?? streams,
      ...(marks.in !== null ? { sourceIn: marks.in } : {}), ...(marks.out !== null ? { sourceOut: marks.out } : {}),
    });
  };
  const rateOfClip = asset?.video?.fps ? exactRate(asset.video.fps) : fps;
  const picture = !!asset && (asset.kind === 'image' || !!asset.video?.decodable);

  return (
    <section
      className={`pane monitor${active ? ' is-active' : ''}`} aria-label="Clip monitor"
      onPointerDownCapture={() => store.set({ activeMonitor: 'clip' })} onFocusCapture={() => store.set({ activeMonitor: 'clip' })}
    >
      <header className="pane-head">
        <h2>Clip</h2>
        <span className="pane-title" title={asset?.name}>{asset?.name}</span>
        {streams === 'both' && (
          <span className="stream-grips">
            <span className="grip-icon" draggable title="Drag to the timeline: picture only" onDragStart={(e) => drag(e, 'video')} onDragEnd={endAssetDrag}><Icon name="film" /></span>
            <span className="grip-icon" draggable title="Drag to the timeline: sound only" onDragStart={(e) => drag(e, 'audio')} onDragEnd={endAssetDrag}><Icon name="sound" /></span>
          </span>
        )}
      </header>
      <div className="stage-row">
        <div className={`stage${streams ? ' is-draggable' : ''}`} draggable={streams !== null} onDragStart={(e) => drag(e)} onDragEnd={endAssetDrag}
          title={streams ? 'Drag to the timeline' : undefined}>
          {picture && ready && <Picture asset={asset} />}
          {asset && ready && !picture && streams && <Wave asset={asset} />}
          {!asset && <p className="stage-text">Double-click a file in the bin to see it here, mark a part and place it on the timeline.</p>}
          {asset && !ready && <p className="stage-text">{status === 'loading' ? 'Opening…' : 'This file is not connected. See the bin.'}</p>}
          {asset && ready && !streams && <p className="stage-text">{decodeProblem(asset) ?? 'This file cannot be shown.'}</p>}
        </div>
      </div>
      <ClipScrub marks={marks} fps={rateOfClip} />
      <div className="monitor-foot">
        <ClipPosition fps={rateOfClip} disabled={!timed} />
        <TransportButtons transport={clipTransport} playing={playing} rate={rate} disabled={!timed} />
        <div className="marks" role="group" aria-label="Marks and placing">
          <IconButton icon="mark-in" label="Mark in" tip={tip('mark-in')} disabled={!timed} onClick={clipTransport.markIn} />
          <IconButton icon="mark-out" label="Mark out" tip={tip('mark-out')} disabled={!timed} onClick={clipTransport.markOut} />
          {(marks.in !== null || marks.out !== null) && <IconButton icon="close" label="Clear marks" onClick={clipTransport.clearMarks} />}
          <span className="foot-gap" />
          <IconButton icon="insert" label="Insert" tip={tip('insert', 'Insert at the playhead, later clips move along')} disabled={!streams} onClick={SHORTCUT_ACTIONS.insert} />
          <IconButton icon="overwrite" label="Overwrite" tip={tip('overwrite', 'Overwrite at the playhead')} disabled={!streams} onClick={SHORTCUT_ACTIONS.overwrite} />
        </div>
      </div>
    </section>
  );
}

function Picture({ asset }: { asset: Asset }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const ratio = asset.video ? asset.video.width / asset.video.height : 16 / 9;
  useEffect(() => {
    clipPlayer.attach(canvas.current);
    return () => clipPlayer.attach(null);
  }, []);
  return (
    <div className="picture" ref={(el) => el?.style.setProperty('--ratio', String(ratio))}>
      <canvas ref={canvas} role="img" aria-label={`Picture from ${asset.name}`} />
    </div>
  );
}

const frameOf = (seconds: number, fps: Rational): number => Math.floor((seconds * fps.num) / fps.den + 0.01);

function ClipScrub({ marks, fps }: { marks: { in: number | null; out: number | null }; fps: Rational }) {
  const time = useClipTime();
  const duration = useClipDuration();
  return (
    <ScrubBar label="Position in the clip" value={time} max={duration} from={marks.in} to={marks.out}
      valueText={formatTimecode(frameOf(time, fps), fps)} onSeek={(t) => clipPlayer.seek(t)} />
  );
}

function ClipPosition({ fps, disabled }: { fps: Rational; disabled: boolean }) {
  const frame = frameOf(useClipTime(), fps);
  return <TimecodeField className="timecode-large" label="Position in the clip" frame={frame} fps={fps} disabled={disabled}
    onCommit={(f) => clipPlayer.seek((f * fps.den) / fps.num)} />;
}

/** The wave of a sound file, with the playing position in it. */
function Wave({ asset }: { asset: Asset }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(canvas);
  useEffect(() => {
    const draw = () => {
      const c = canvas.current;
      const wave = media.waveform(asset.id);
      if (!c || !wave || !size.width) return;
      const scale = window.devicePixelRatio || 1;
      c.width = Math.round(size.width * scale);
      c.height = Math.round(size.height * scale);
      paintWave(c, wave, 1, 0.8);
    };
    draw();
    return media.subscribe(draw);
  }, [asset, size]);
  return (
    <div className="stage-wave">
      <canvas ref={canvas} role="img" aria-label={`Wave of ${asset.name}`} />
      <WaveHead />
    </div>
  );
}

function WaveHead() {
  const time = useClipTime();
  const duration = useClipDuration();
  return <span className="scrub-head" style={{ left: `${duration ? (time / duration) * 100 : 0}%` }} />;
}
