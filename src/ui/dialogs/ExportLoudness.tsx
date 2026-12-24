import { useEffect, useMemo, useRef, useState } from 'react';
import type { ExportResult, MixLoudness } from '../../core/contracts';
import type { Project } from '../../core/types';
import { afterNormalise, measureExport } from '../../export';
import { Row, Select } from '../components/fields';
import { formatLoudness, formatPeak } from '../components/format';
import { isAbort, toastError } from '../components/ui-state';
import { TARGETS } from '../normalise';
import { type ExportForm, toOptions } from './export-presets';

interface MixMeasurement {
  /** Of the part that is chosen now. */
  measured: MixLoudness | null;
  /** 0..1 while measuring. */
  progress: number | null;
  measure: () => void;
  cancel: () => void;
}

/** Measures the mix when asked. The result counts as long as the same part is to be exported. */
export function useMixLoudness(project: Project, form: ExportForm | null, range: { from: number; to: number } | null): MixMeasurement {
  const part = range ? `${range.from}-${range.to}` : 'all';
  const [result, setResult] = useState<{ part: string; project: Project; loudness: MixLoudness } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), [part]);

  const measure = async () => {
    if (!form || running.current) return;
    const controller = new AbortController();
    running.current = controller;
    setProgress(0);
    try {
      const loudness = await measureExport(project, toOptions(form, project, range), setProgress, controller.signal);
      setResult({ part, project, loudness });
    } catch (error) {
      if (!isAbort(error)) toastError('The loudness could not be measured.', error);
    } finally {
      running.current = null;
      setProgress(null);
    }
  };
  return {
    measured: result?.part === part && result.project === project ? result.loudness : null,
    progress, measure: () => void measure(), cancel: () => running.current?.abort(),
  };
}

const CHOICES = [
  { value: 'as-is', label: 'As it is' },
  ...TARGETS.filter((t) => t.value !== 'peak').map((t) => ({ value: String(t.value), label: `To ${t.label}` })),
];

interface ExportLoudnessProps {
  target: number | null;
  onTarget: (target: number | null) => void;
  mix: MixMeasurement;
}

export function ExportLoudness({ target, onTarget, mix: { measured, progress, measure, cancel } }: ExportLoudnessProps) {
  const text = useMemo(() => (measured ? describe(measured, target) : null), [measured, target]);
  return (
    <>
      <Row label="Loudness">
        {(id) => (
          <>
            <Select id={id} label="Loudness" value={target === null ? 'as-is' : String(target)} options={CHOICES}
              onChange={(v) => onTarget(v === 'as-is' ? null : Number(v))} />
            {progress === null
              ? <button type="button" className="button button-small" disabled={measured !== null} onClick={measure}>Measure</button>
              : <button type="button" className="button button-small" onClick={cancel}>Cancel, {Math.floor(progress * 100)} %</button>}
          </>
        )}
      </Row>
      <p className={text ? 'hint export-note' : 'visually-hidden'} role="status">{text}</p>
    </>
  );
}

const levels = ({ integrated, truePeak }: MixLoudness): string => `${formatLoudness(integrated)} with peaks at ${formatPeak(truePeak)}`;

function describe(measured: MixLoudness, target: number | null): string {
  if (measured.integrated === -Infinity) return 'The mix is silent, or nearly.';
  const now = `The mix has ${levels(measured)}.`;
  if (target === null) return now;
  const { after, limitedByPeak } = afterNormalise(measured, target);
  return limitedByPeak
    ? `${now} It can only become ${levels(after)}: louder, the peaks would go over −1 dB. A compressor on the loudest clips makes room.`
    : `${now} It becomes ${levels(after)}.`;
}

export const describeResult = ({ before, after }: NonNullable<ExportResult['loudness']>): string =>
  (before.integrated === -Infinity ? 'The sound is silent, or nearly.' : `The sound has ${levels(after)}. Before, it had ${formatLoudness(before.integrated)}.`);
