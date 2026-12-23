import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { addKeyframe, moveKeyframe, removeKeyframe } from '../../core/animated';
import { store } from '../../core/store';
import { formatTimecode } from '../../core/time';
import type { Animated, Clip, Easing, Keyframe } from '../../core/types';
import { IconButton } from '../components/Button';
import { findClip, localFrame } from '../components/clips';
import { Select } from '../components/fields';
import { seekFrame } from '../monitor/transport';
import { useEditor } from '../useEditor';

const EASINGS = [
  { value: 'linear', label: 'Linear' }, { value: 'hold', label: 'Hold' }, { value: 'ease-in', label: 'Ease in' },
  { value: 'ease-out', label: 'Ease out' }, { value: 'ease-in-out', label: 'Ease in and out' },
] as const satisfies readonly { value: Easing; label: string }[];

interface KeyframeStripProps {
  label: string;
  clip: Clip;
  animated: Animated;
  change: (what: string, fn: (a: Animated, frame: number) => Animated, coalesce?: boolean) => void;
}

/** The keyframes of one parameter over the length of the clip. */
export function KeyframeStrip({ label, clip, animated, change }: KeyframeStripProps) {
  const strip = useRef<HTMLDivElement>(null);
  const drag = useRef<{ from: number; original: Animated; moved: boolean } | null>(null);
  const fps = useEditor((s) => s.project.settings.fps);
  const last = clip.duration - 1;
  const share = (frame: number) => `${last > 0 ? (frame / last) * 100 : 0}%`;
  // A trim leaves keyframes outside the clip. They count for the curve but cannot be reached here.
  const inside = animated.keyframes.map((k, index) => ({ k, index })).filter(({ k }) => k.frame >= 0 && k.frame <= last);

  const frameAt = (e: PointerEvent) => {
    const box = strip.current!.getBoundingClientRect();
    return Math.min(last, Math.max(0, Math.round(((e.clientX - box.left) / box.width) * last)));
  };
  const jump = (direction: -1 | 1) => {
    const now = findClip(store.getState().project, clip.id)?.clip;
    if (!now) return;
    const at = localFrame(store.getState(), now);
    const next = direction > 0 ? inside.find(({ k }) => k.frame > at) : inside.findLast(({ k }) => k.frame < at);
    if (next) seekFrame(now.start + next.k.frame);
  };
  const move = (from: number, to: number, original: Animated) => {
    change('Move keyframe', () => moveKeyframe(original, from, Math.min(last, Math.max(0, to))), true);
  };

  const onKeyDown = (e: KeyboardEvent, k: Keyframe) => {
    const step = (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0) * (e.shiftKey ? 10 : 1);
    if (step) {
      move(k.frame, k.frame + step, animated);
      store.endCoalesce();
    } else if (e.key === 'Delete' || e.key === 'Backspace') change('Remove keyframe', (a) => removeKeyframe(a, k.frame));
    else return;
    e.preventDefault();
  };

  return (
    <div className="keyframes" role="group" aria-label={`Keyframes of ${label}`}>
      <IconButton icon="left" size={12} label="Previous keyframe" onClick={() => jump(-1)} />
      <div ref={strip} className="key-strip" onPointerDown={(e) => { if (e.button === 0) seekFrame(clip.start + frameAt(e)); }}>
        <StripHead clipId={clip.id} />
        {inside.map(({ k, index }) => (
          <button
            key={index} type="button" className="key-dot" style={{ left: share(k.frame) }}
            aria-label={`Keyframe at ${formatTimecode(k.frame, fps)}`} title={`${formatTimecode(k.frame, fps)} from the start of the clip. Drag to move, Delete to remove`}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              store.endCoalesce();
              drag.current = { from: k.frame, original: animated, moved: false };
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d) return;
              const to = frameAt(e);
              if (!d.moved && to === d.from) return;
              d.moved = true;
              // Always from the animation as it was, so that passing over another keyframe does not remove it.
              move(d.from, to, d.original);
            }}
            onPointerUp={() => {
              const d = drag.current;
              drag.current = null;
              store.endCoalesce();
              if (d && !d.moved) seekFrame(clip.start + d.from);
            }}
            onPointerCancel={() => { drag.current = null; store.endCoalesce(); }}
            onKeyDown={(e) => onKeyDown(e, k)}
          />
        ))}
      </div>
      <IconButton icon="right" size={12} label="Next keyframe" onClick={() => jump(1)} />
      <EasingSelect clipId={clip.id} animated={animated} change={change} />
    </div>
  );
}

function StripHead({ clipId }: { clipId: string }) {
  const at = useEditor((s) => {
    const clip = findClip(s.project, clipId)?.clip;
    return clip && clip.duration > 1 ? localFrame(s, clip) / (clip.duration - 1) : 0;
  });
  return <span className="scrub-head" style={{ left: `${at * 100}%` }} />;
}

function EasingSelect({ clipId, animated, change }: { clipId: string; animated: Animated; change: KeyframeStripProps['change'] }) {
  const index = useEditor((s) => {
    const clip = findClip(s.project, clipId)?.clip;
    return clip ? Math.max(0, animated.keyframes.findLastIndex((k) => k.frame <= localFrame(s, clip))) : 0;
  });
  const key = animated.keyframes[index];
  if (!key) return null;
  return (
    <Select label="Easing" title="How the value goes from this keyframe to the next one" value={key.easing} options={EASINGS}
      disabled={index === animated.keyframes.length - 1}
      onChange={(easing) => change('Keyframe easing', (a) => addKeyframe(a, key.frame, key.value, easing))} />
  );
}
