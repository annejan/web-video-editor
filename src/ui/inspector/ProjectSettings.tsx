import { ops } from '../../core/ops';
import { store } from '../../core/store';
import { fpsValue } from '../../core/time';
import type { ProjectSettings as Settings } from '../../core/types';
import { ColourField, Row, Select } from '../components/fields';
import { NumberField } from '../components/NumberField';
import { RATES, SIZES } from '../components/rates';
import { useEditor } from '../useEditor';

const change = (patch: Partial<Settings>, coalesceKey?: string): void =>
  store.edit('Project settings', (p) => ops.setSettings(p, patch), coalesceKey);

/** Video encoders take even sizes only. */
const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2);

export function ProjectSettings() {
  const settings = useEditor((s) => s.project.settings);
  const name = useEditor((s) => s.project.name);
  const { width, height, fps, background, sampleRate } = settings;
  const size = SIZES.findIndex((s) => s.width === width && s.height === height);
  const rate = RATES.findIndex((r) => Math.abs(fpsValue(r.fps) - fpsValue(fps)) < 0.0005);

  return (
    <>
      <Row label="Name">
        {(id) => (
          <input id={id} key={name} type="text" className="text-input" defaultValue={name} spellCheck={false}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
            onBlur={(e) => {
              const next = e.currentTarget.value.trim();
              if (next) store.edit('Rename project', (p) => ops.rename(p, next));
              else e.currentTarget.value = name;
            }}
          />
        )}
      </Row>
      <Row label="Size">
        {(id) => (
          <Select id={id} label="Size" value={size} onChange={(i) => { const s = SIZES[i]; if (s) change({ width: s.width, height: s.height }); }}
            options={[...(size < 0 ? [{ value: -1, label: `Other, ${width} × ${height}` }] : []), ...SIZES.map((s, i) => ({ value: i, label: s.label }))]} />
        )}
      </Row>
      <Row label="Width × height">
        <NumberField className="number-short" label="Width" value={width} min={16} max={8192} step={2} onChange={(w) => change({ width: even(w) })} />
        <NumberField className="number-short" label="Height" value={height} min={16} max={8192} step={2} onChange={(h) => change({ height: even(h) })} />
        <button type="button" className="button button-small" title="Swap width and height" onClick={() => change({ width: height, height: width })}>Swap</button>
      </Row>
      <Row label="Frames per second">
        {(id) => (
          <Select id={id} label="Frames per second" value={rate} onChange={(i) => { const r = RATES[i]; if (r) change({ fps: r.fps }); }}
            options={[...(rate < 0 ? [{ value: -1, label: `Other, ${Number(fpsValue(fps).toFixed(3))}` }] : []), ...RATES.map((r, i) => ({ value: i, label: r.label }))]} />
        )}
      </Row>
      <Row label="Sound">
        {(id) => (
          <Select id={id} label="Sample rate" value={sampleRate} onChange={(v) => change({ sampleRate: v })}
            options={[...new Set([44100, 48000, sampleRate])].map((v) => ({ value: v, label: `${v / 1000} kHz` }))} />
        )}
      </Row>
      <Row label="Background">
        <ColourField label="Background colour" value={background} onChange={(v) => change({ background: v }, 'settings:background')} onDone={() => store.endCoalesce()} />
      </Row>
    </>
  );
}
