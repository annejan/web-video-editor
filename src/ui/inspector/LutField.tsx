import { parseCube } from '../../core/cube';
import { hasRoomForLut } from '../../core/lut';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import type { EffectInstance, Id, Lut } from '../../core/types';
import { findClip } from '../components/clips';
import { Row, Select } from '../components/fields';
import { toastError } from '../components/ui-state';
import { useEditor } from '../useEditor';

/** The largest table that can be used has at most half of this, however many digits its numbers have. */
const MAX_BYTES = 32 * 1024 * 1024;

const describe = ({ dimensions, size, title, name }: Lut): string =>
  `${dimensions === 3 ? `${size} × ${size} × ${size}` : size} points${title && title !== name ? `, “${title}”` : ''}`;

async function read(file: File, clipId: Id, effectId: Id): Promise<void> {
  if (file.size > MAX_BYTES) throw new Error('The file is too large to be a look-up table.');
  const lut = parseCube(await file.text(), file.name);
  const { project } = store.getState();
  const old = findClip(project, clipId)?.clip.effects.find((e) => e.id === effectId)?.lut;
  if (!hasRoomForLut(project, lut, old)) {
    throw new Error('The look-up tables of this project take too much room together. Use fewer of them, or smaller ones.');
  }
  store.edit('Load look-up table', (p) => ops.setLut(p, clipId, effectId, lut));
}

/** Chooses the table of a LUT effect: one from a file, or one that the project has already. */
export function LutField({ clipId, effect }: { clipId: Id; effect: EffectInstance }) {
  const luts = useEditor((s) => s.project.luts);
  const lut = effect.lut === undefined ? undefined : luts?.[effect.lut];
  const options = [{ value: '', label: 'None' }, ...Object.values(luts ?? {}).map((l) => ({ value: l.id, label: l.name }))];
  const load = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.cube';
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file) read(file, clipId, effect.id).catch((error: unknown) => toastError(`${file.name} could not be used.`, error));
    });
    input.click();
  };
  return (
    <Row label="Table" hint={lut ? describe(lut) : 'Load a .cube file, for example a film look or the conversion of a camera.'}>
      {options.length > 1 && (
        <Select label="Look-up table" value={lut?.id ?? ''} options={options}
          onChange={(id) => store.edit(id ? 'Choose look-up table' : 'Remove look-up table', (p) => ops.setLut(p, clipId, effect.id, luts?.[id] ?? null))} />
      )}
      <button type="button" className="button button-small" onClick={load}>Load file…</button>
    </Row>
  );
}
