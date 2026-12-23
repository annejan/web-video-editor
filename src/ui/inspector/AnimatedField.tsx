import { useMemo, useRef } from 'react';
import { addKeyframe, evalAnimated, removeKeyframe, setAnimated } from '../../core/animated';
import { store } from '../../core/store';
import type { Animated, Clip } from '../../core/types';
import { IconButton } from '../components/Button';
import { findClip, localFrame } from '../components/clips';
import { NumberField } from '../components/NumberField';
import { Slider } from '../components/Slider';
import { useEditor } from '../useEditor';
import { KeyframeStrip } from './KeyframeStrip';
import type { ParamTarget } from './targets';

export interface AnimatedFieldProps {
  label: string;
  clip: Clip;
  target: ParamTarget;
  /** Range of the slider, in shown units. */
  min: number;
  max: number;
  /** Range of the number field when that is wider. */
  hardMin?: number;
  hardMax?: number;
  step: number;
  unit?: string | undefined;
  defaultValue: number;
  /** Between the stored value and the shown one, e.g. gain and decibels. */
  toShown?: (value: number) => number;
  fromShown?: (shown: number) => number;
  format?: (shown: number) => string | null;
}

const same = (n: number): number => n;

export function AnimatedField({
  label, clip, target, min, max, hardMin = min, hardMax = max, step, unit, defaultValue, toShown = same, fromShown = same, format,
}: AnimatedFieldProps) {
  const clipId = clip.id;
  const animated = target.read(clip);
  const key = target.key;
  // The value at the playhead. Renders again only when the number changes.
  const value = useEditor((s) => {
    const now = findClip(s.project, clipId)?.clip;
    const a = now && target.read(now);
    return a ? evalAnimated(a, localFrame(s, now)) : defaultValue;
  });
  const onKeyframe = useEditor((s) => {
    const now = findClip(s.project, clipId)?.clip;
    return !!now && !!target.read(now)?.keyframes.some((k) => k.frame === localFrame(s, now));
  });

  const change = useMemo(() => (what: string, fn: (a: Animated, frame: number) => Animated, coalesce = false) => {
    const now = findClip(store.getState().project, clipId)?.clip;
    if (!now) return;
    const frame = localFrame(store.getState(), now);
    store.edit(what, (p) => target.write(p, clipId, (a) => fn(a, frame)), coalesce ? `param:${clipId}:${key}` : undefined);
  // The target is made anew on every render, its key says which one it is.
  }, [clipId, key]);

  const keyButton = useRef<HTMLButtonElement>(null);
  if (!animated) return null;
  const set = (shown: number) => change(label, (a, frame) => setAnimated(a, frame, fromShown(shown)), true);
  const done = () => store.endCoalesce();
  const hasKeys = animated.keyframes.length > 0;
  const shown = toShown(value);

  return (
    <div className={`param${hasKeys ? ' is-animated' : ''}`}>
      <span className="param-label" title={label}>{label}</span>
      <Slider label={label} value={Math.min(max, Math.max(min, shown))} min={min} max={max} step={step} defaultValue={toShown(defaultValue)}
        valueText={`${format?.(shown) ?? Number(shown.toFixed(3))}${unit ? ` ${unit}` : ''}`} onChange={set} onDone={done} />
      <NumberField label={`${label}, value`} value={shown} min={hardMin} max={hardMax} step={step} unit={unit} onChange={set} onDone={done}
        {...(format ? { format } : {})} />
      <IconButton
        ref={keyButton} className="param-key" icon={onKeyframe ? 'keyframe-on' : 'keyframe'} size={14} pressed={onKeyframe}
        label={hasKeys ? (onKeyframe ? `Remove the keyframe for ${label}` : `Add a keyframe for ${label}`) : `Animate ${label}`}
        tip={hasKeys ? (onKeyframe ? 'Remove the keyframe at the playhead' : 'Add a keyframe at the playhead') : 'Animate: add a keyframe at the playhead'}
        onClick={() => (onKeyframe
          ? change('Remove keyframe', (a, frame) => removeKeyframe(a, frame))
          : change('Add keyframe', (a, frame) => addKeyframe(a, frame)))}
        onKeyDown={(e) => {
          // On this button it is about the keyframe, not about the clip.
          if (e.key !== 'Delete' && e.key !== 'Backspace') return;
          e.preventDefault();
          if (onKeyframe) change('Remove keyframe', (a, frame) => removeKeyframe(a, frame));
        }}
      />
      {hasKeys && <KeyframeStrip label={label} clip={clip} animated={animated} change={change} onFocusLost={() => keyButton.current?.focus()} />}
    </div>
  );
}
