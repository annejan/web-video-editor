import { useEffect, useRef, useState } from 'react';
import { IconButton } from '../components/Button';
import { Check, Row, Select } from '../components/fields';
import { NumberField } from '../components/NumberField';
import { Icon } from '../icons';
import { tip } from '../keys';
import { useEditor } from '../useEditor';
import { chosenTrack, setTrack, startRecording } from './actions';
import { LevelMeter } from './LevelMeter';
import { closeVoiceOver, MAX_OFFSET, readOptions, recorder, type VoiceOptions, writeOptions } from './recorder';
import { clock, useElapsed, useRecorder, useRecording } from './useRecorder';
import './voice.css';

/** The voice-over recorder. It takes the place of the properties, so that the picture stays in sight. */
export function VoicePane() {
  const [options, setOptions] = useState(readOptions);
  const phase = useRecorder((s) => s.phase);
  const problem = useRecorder((s) => s.problem);
  const busy = useRecording();
  const button = useRef<HTMLButtonElement>(null);
  const change = (patch: Partial<VoiceOptions>) => {
    const next = { ...options, ...patch };
    setOptions(next);
    writeOptions(next);
    // A microphone that is on changes over at once.
    if (recorder.getState().phase === 'listening' && ('deviceId' in patch || 'processing' in patch)) void recorder.listen(next);
  };

  useEffect(() => {
    void recorder.refreshMicrophones();
    const update = () => void recorder.refreshMicrophones();
    navigator.mediaDevices?.addEventListener?.('devicechange', update);
    button.current?.focus({ preventScroll: true });
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', update);
      recorder.close();
    };
  }, []);

  const on = phase === 'listening' || busy;
  return (
    <section className={`pane voice${busy ? ' is-recording' : ''}`} aria-label="Voice-over">
      <header className="pane-head">
        <h2>Voice-over</h2>
        <span className="pane-title" />
        <IconButton icon="close" label="Close the recorder" disabled={busy} onClick={closeVoiceOver} />
      </header>
      <div className="voice-body">
        <button
          ref={button} type="button" className="button button-primary voice-button"
          // Not `disabled`, which would take the keyboard away from it just before it becomes the button to stop with.
          aria-disabled={phase === 'opening' || phase === 'saving'}
          title={tip('voice-over', busy ? 'Stop recording' : 'Record at the playhead')}
          onClick={() => { if (busy) void recorder.stop(); else startRecording(); }}
        >
          <Icon name={busy ? 'stop' : 'record'} /> {busy ? (phase === 'counting' ? 'Cancel' : 'Stop') : 'Record'}
        </button>
        <Status />
        {problem && <p className="voice-problem" role="alert"><Icon name="warning" size={14} /> {problem}</p>}
        <LevelMeter on={on} />
        {!busy && (
          <button type="button" className="button button-small" aria-disabled={phase === 'opening'}
            onClick={() => { if (on) recorder.close(); else if (phase !== 'opening') void recorder.listen(options); }}
          >
            {on ? 'Turn the microphone off' : 'Check the microphone'}
          </button>
        )}
        <fieldset disabled={busy}>
          <MicrophoneRow options={options} change={change} />
          <TrackRow />
          <Check label="Count down three seconds first" checked={options.countIn} onChange={(countIn) => change({ countIn })} />
          <Check label="Mute the project while recording" checked={options.mute} onChange={(mute) => change({ mute })} />
          {!options.mute && <p className="hint voice-warning">Use headphones, or the microphone records the project’s sound as well.</p>}
          <Check label="Echo cancellation, noise suppression and automatic level" checked={options.processing} onChange={(processing) => change({ processing })} />
          <Row label="Timing" hint="The recorder corrects the delay that the browser knows about. If your voice is still too late, enter a negative number.">
            <NumberField label="Move recordings by" value={options.offset} min={-MAX_OFFSET} max={MAX_OFFSET} step={5} digits={0} unit="ms" onChange={(offset) => change({ offset })} />
          </Row>
        </fieldset>
      </div>
    </section>
  );
}

function MicrophoneRow({ options, change }: { options: VoiceOptions; change: (patch: Partial<VoiceOptions>) => void }) {
  const microphones = useRecorder((s) => s.microphones);
  const { deviceId } = options;
  const known = microphones.some((m) => m.id === deviceId);
  return (
    <Row label="Microphone" {...(microphones.length ? {} : { hint: 'The browser tells the names after you have allowed the microphone.' })}>
      {(id) => (
        <Select id={id} label="Microphone" value={deviceId ?? ''} onChange={(v) => change({ deviceId: v || null })}
          options={[
            { value: '', label: 'System default' }, ...microphones.map((m) => ({ value: m.id, label: m.name })),
            ...(deviceId === null || known ? [] : [{ value: deviceId, label: 'Not connected' }]),
          ]} />
      )}
    </Row>
  );
}

function TrackRow() {
  const project = useEditor((s) => s.project);
  const [, render] = useState({});
  return (
    <Row label="Track">
      {(id) => (
        <Select id={id} label="Track" title="Where the recording goes. On a track that you choose it replaces what is there." value={chosenTrack(project) ?? ''}
          onChange={(v) => { setTrack(v || null); render({}); }}
          options={[
            { value: '', label: 'First one with room' },
            ...project.tracks.filter((t) => t.kind === 'audio').map((t) => ({ value: t.id, label: t.locked ? `${t.name} (locked)` : t.name, disabled: t.locked })),
          ]} />
      )}
    </Row>
  );
}

/** Says out loud what goes on, also for those who do not see the picture. */
function Status() {
  const phase = useRecorder((s) => s.phase);
  const count = useRecorder((s) => s.count);
  const elapsed = useElapsed();
  return (
    <>
      <p className="voice-status" role="status">
        {phase === 'opening' ? 'Waiting for the microphone. The browser may ask for your permission.'
          : phase === 'counting' ? (count > 0 ? `Recording starts in ${count}` : 'Recording starts')
            : phase === 'recording' ? 'Recording'
              : phase === 'saving' ? 'Saving the recording' : 'Records at the playhead while the project plays.'}
      </p>
      {phase === 'recording' && <p className="voice-elapsed" role="timer" aria-label="Recorded">{clock(elapsed)}</p>}
    </>
  );
}
