import type { NormaliseTarget } from '../../audio';
import type { Id } from '../../core/types';
import { Row, Select } from '../components/fields';
import { useStored } from '../components/stored';
import { openDialog, useUi } from '../components/ui-state';
import { cancelNormalise, normaliseClips, TARGETS } from '../normalise';

/** Sets the volume of clips after their measured loudness. */
export function Normalise({ ids }: { ids: readonly Id[] }) {
  const [target, setTarget] = useStored<NormaliseTarget>('normalise', -16, (v) => TARGETS.some((t) => t.value === v));
  const measuring = useUi((s) => s.measuring);
  return (
    <>
      <Row label="Loudness">
        <Select label="Loudness to aim for" value={target} options={TARGETS} onChange={setTarget} disabled={measuring !== null} />
        {measuring === null ? (
          <button type="button" className="button button-small" title="Measures the clip and sets its volume. Peaks stay below −1 dB."
            onClick={() => void normaliseClips(ids, target)}>Normalise</button>
        ) : (
          <button type="button" className="button button-small" onClick={cancelNormalise}>Cancel, {Math.floor(measuring * 100)} %</button>
        )}
      </Row>
      <Row label="Speech">
        <button type="button" className="button button-small" title="Lowers the sound where somebody speaks on another track"
          onClick={() => openDialog('duck')}>Auto duck…</button>
      </Row>
    </>
  );
}
