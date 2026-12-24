import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { type Measurement, Measurer, type Range, type ScopeKind, SCOPES, type ScopeSizes } from '../../scopes';
import { IconButton } from '../components/Button';
import { useStored } from '../components/stored';
import { showScopes } from '../components/ui-state';
import { useSize } from '../components/useSize';
import { player } from '../services';
import { drawScope, traceRoom } from './draw';
import './scopes.css';

const NAMES: Record<ScopeKind, string> = {
  waveform: 'Waveform', parade: 'RGB parade', vectorscope: 'Vectorscope', histogram: 'Histogram',
};

const TIPS: Record<ScopeKind, string> = {
  waveform: 'Waveform: how light the picture is, from left to right',
  parade: 'RGB parade: the levels of red, green and blue side by side',
  vectorscope: 'Vectorscope: hue and saturation. Faces of every colour lie along the yellow line',
  histogram: 'Histogram: how much of the picture has each level',
};

const isChoice = (v: unknown): boolean => Array.isArray(v) && v.every((kind) => SCOPES.includes(kind as ScopeKind));

const span = ({ min, max }: Range): string => (min === max ? String(min) : `${min}–${max}`);
const signed = (n: number): string => String(Math.round(n) + 0).replace('-', '−');

/** The scope in numbers. */
const SUMMARIES: Record<ScopeKind, (m: Measurement) => string> = {
  waveform: ({ ranges }) => `Luma ${span(ranges.luma)}, mean ${Math.round(ranges.luma.mean)}`,
  parade: ({ ranges }) => `R ${span(ranges.red)}, G ${span(ranges.green)}, B ${span(ranges.blue)}`,
  vectorscope: ({ chroma }) => `Mean Cb ${signed(chroma.cb)}, Cr ${signed(chroma.cr)}`,
  histogram: ({ ranges }) => `Mean R ${Math.round(ranges.red.mean)}, G ${Math.round(ranges.green.mean)}, B ${Math.round(ranges.blue.mean)}`,
};

/** Measures what the project monitor shows. Costs nothing while it is closed. */
export function Scopes() {
  const [shown, setShown] = useStored<ScopeKind[]>('scopes.shown', ['waveform', 'vectorscope'], isChoice);
  const [result, setResult] = useState<Measurement | null>(null);
  const measurer = useRef<Measurer | null>(null);
  const kinds = SCOPES.filter((kind) => shown.includes(kind));
  const sizes = useRef<ScopeSizes>({});

  useEffect(() => {
    const own = new Measurer(setResult);
    measurer.current = own;
    own.show(sizes.current);
    player.watch((sample) => own.measure(sample));
    return () => {
      player.watch(null);
      own.dispose();
    };
  }, []);
  const resize = useCallback((kind: ScopeKind, width: number, height: number) => {
    const { [kind]: _, ...others } = sizes.current;
    sizes.current = width > 0 && height > 0 ? { ...others, [kind]: traceRoom(kind, width, height) } : others;
    measurer.current?.show(sizes.current);
  }, []);

  return (
    <section className="pane scopes" aria-label="Scopes">
      <header className="pane-head">
        <h2>Scopes</h2>
        <div className="button-group" role="group" aria-label="Scopes to show">
          {SCOPES.map((kind) => (
            <IconButton key={kind} icon={`scope-${kind}`} label={NAMES[kind]} tip={TIPS[kind]} pressed={shown.includes(kind)}
              onClick={() => setShown(shown.includes(kind) ? shown.filter((k) => k !== kind) : [...shown, kind])} />
          ))}
        </div>
        <IconButton icon="close" label="Close the scopes" onClick={() => showScopes(false)} />
      </header>
      <div className="scopes-body">
        {kinds.map((kind) => <Scope key={kind} kind={kind} result={result} onResize={resize} />)}
        {kinds.length === 0 && <p className="hint">Choose a scope with the buttons above.</p>}
      </div>
    </section>
  );
}

interface ScopeProps {
  kind: ScopeKind;
  result: Measurement | null;
  /** 0 by 0 when it goes away. */
  onResize: (kind: ScopeKind, width: number, height: number) => void;
}

function Scope({ kind, result, onResize }: ScopeProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { width, height } = useSize(canvas);
  const summary = useId();
  useEffect(() => onResize(kind, width, height), [kind, width, height, onResize]);
  useEffect(() => () => onResize(kind, 0, 0), [kind, onResize]);
  useLayoutEffect(() => {
    if (canvas.current) drawScope(canvas.current, kind, result, width, height);
  }, [kind, result, width, height]);
  return (
    <figure className="scope">
      <figcaption>
        <span>{NAMES[kind]}</span>
        <span id={summary} className="scope-summary">{result && SUMMARIES[kind](result)}</span>
      </figcaption>
      <canvas ref={canvas} role="img" aria-label={NAMES[kind]} aria-describedby={summary} />
    </figure>
  );
}
