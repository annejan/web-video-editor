import { useEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '../../core/types';
import { Dialog } from '../components/Dialog';
import { Row, Select } from '../components/fields';
import { useStored } from '../components/stored';
import { closeDialog, isAbort, toastError } from '../components/ui-state';
import { autoDuck, duckedClips, speechTracks } from '../duck';
import { useEditor } from '../useEditor';

const DEPTHS = [6, 9, 12, 15, 18, 24].map((value) => ({ value, label: `${value} dB` }));
const FADES = [0.2, 0.3, 0.5, 0.8, 1.2].map((value) => ({ value, label: `${value} seconds` }));

export function DuckDialog() {
  const project = useEditor((s) => s.project);
  const selection = useEditor((s) => s.selection);
  const tracks = useMemo(() => speechTracks(project, selection), [project, selection]);
  const [chosen, setChosen] = useState<Id | null>(null);
  const [depth, setDepth] = useStored('duck.depth', 12, (v) => DEPTHS.some((d) => d.value === v));
  const [fade, setFade] = useStored('duck.fade', 0.5, (v) => FADES.some((f) => f.value === v));
  const [progress, setProgress] = useState<number | null>(null);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  // The voice is more often on a track without any of the clips.
  const apart = tracks.find((t) => duckedClips(project, selection, t.id).length === duckedClips(project, selection, '').length);
  const speech = tracks.find((t) => t.id === chosen) ?? apart ?? tracks[0];
  const count = speech ? duckedClips(project, selection, speech.id).length : 0;

  const start = async () => {
    if (!speech || running.current) return;
    const controller = new AbortController();
    running.current = controller;
    setProgress(0);
    try {
      await autoDuck(selection, { speech: speech.id, depth, fade }, setProgress, controller.signal);
      closeDialog();
    } catch (error) {
      if (!isAbort(error)) toastError('The speech could not be measured.', error);
    } finally {
      running.current = null;
      setProgress(null);
    }
  };

  const busy = progress !== null;
  return (
    <Dialog title="Auto duck" onClose={closeDialog} footer={(
      <>
        <span className="foot-gap" />
        <button type="button" className="button" onClick={busy ? () => running.current?.abort() : closeDialog}>Cancel</button>
        <button type="button" className="button button-primary" disabled={busy || count === 0} onClick={() => void start()}>
          {busy ? `Listening, ${Math.floor(progress * 100)} %` : 'Lower'}
        </button>
      </>
    )}
    >
      <p className="hint">
        {count === 0 ? 'Select the music on an audio track first, and have the speech on another one.'
          : `Lowers ${count === 1 ? 'the selected clip' : `${count} selected clips`} wherever somebody speaks on the other track. It writes keyframes for the volume, which you can change afterwards.`}
      </p>
      <Row label="Speech on">
        {(id) => (
          <Select id={id} label="Track with the speech" value={speech?.id ?? ''} disabled={busy || tracks.length === 0} onChange={setChosen}
            options={tracks.length ? tracks.map((t) => ({ value: t.id, label: t.name })) : [{ value: '', label: 'No other track' }]} />
        )}
      </Row>
      <Row label="Lower by">{(id) => <Select id={id} label="Lower by" value={depth} options={DEPTHS} onChange={setDepth} disabled={busy} />}</Row>
      <Row label="Fade">{(id) => <Select id={id} label="Fade" value={fade} options={FADES} onChange={setFade} disabled={busy} />}</Row>
    </Dialog>
  );
}
