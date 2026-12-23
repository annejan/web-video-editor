import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { addKeyframe, freeFrame, moveKeyframe, removeAllKeyframes, removeKeyframe } from '../../core/animated';
import { store } from '../../core/store';
import { formatTimecode } from '../../core/time';
import type { Animated, Clip, Easing } from '../../core/types';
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
  /** The strip goes away while it has the focus: it is removed with the last keyframe. */
  onFocusLost: () => void;
}

/**
 * The keyframes of one parameter over the length of the clip. The strip handles the mouse and the keys for its dots:
 * a dot may go away or change places at any moment.
 */
export function KeyframeStrip({ label, clip, animated, change, onFocusLost }: KeyframeStripProps) {
  const box = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const drag = useRef<{ from: number; at: number; original: Animated } | null>(null);
  /** Gets the focus after the next change: a keyframe, or the strip when there is none. */
  const focus = useRef<number | 'strip' | null>(null);
  const fps = useEditor((s) => s.project.settings.fps);
  const last = clip.duration - 1;
  const share = (frame: number) => `${last > 0 ? (frame / last) * 100 : 0}%`;
  // A trim leaves keyframes outside the clip. They count for the curve but cannot be reached here.
  const inside = animated.keyframes.filter((k) => k.frame >= 0 && k.frame <= last);
  const outside = animated.keyframes.length - inside.length;

  useLayoutEffect(() => {
    const wanted = focus.current;
    focus.current = null;
    if (wanted === null) return;
    const dot = wanted === 'strip' ? null : strip.current?.querySelector<HTMLElement>(`[data-frame="${wanted}"]`);
    (dot ?? strip.current)?.focus({ preventScroll: true });
  }, [animated]);

  // With the focus on nothing, the next Delete would remove the clip.
  const lost = useRef(onFocusLost);
  useLayoutEffect(() => {
    const element = box.current;
    return () => { if (element?.contains(document.activeElement)) lost.current(); };
  }, []);

  const frameAt = (e: PointerEvent) => {
    const { left, width } = strip.current!.getBoundingClientRect();
    return Math.min(last, Math.max(0, Math.round(((e.clientX - left) / width) * last)));
  };
  const jump = (direction: -1 | 1) => {
    const now = findClip(store.getState().project, clip.id)?.clip;
    if (!now) return;
    const at = localFrame(store.getState(), now);
    const next = direction > 0 ? inside.find((k) => k.frame > at) : inside.findLast((k) => k.frame < at);
    if (next) seekFrame(now.start + next.frame);
  };
  const changeAndFocus = (next: number | 'strip', ...args: Parameters<typeof change>) => {
    const { project } = store.getState();
    change(...args);
    if (store.getState().project !== project) focus.current = next;
  };
  const move = (from: number, to: number, original: Animated) =>
    changeAndFocus(to, 'Move keyframe', () => moveKeyframe(original, from, to), true);

  const onKeyDown = (e: KeyboardEvent) => {
    const from = Number((e.target as HTMLElement).dataset['frame'] ?? NaN);
    const direction = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      // Also with no keyframe under the focus: the clip is not what is meant here.
      e.preventDefault();
      if (Number.isNaN(from)) return;
      const next = inside.find((k) => k.frame > from) ?? inside.findLast((k) => k.frame < from);
      changeAndFocus(next?.frame ?? 'strip', 'Remove keyframe', (a) => removeKeyframe(a, from));
    } else if (direction && !Number.isNaN(from)) {
      e.preventDefault();
      const goal = Math.min(last, Math.max(0, from + direction * (e.shiftKey ? 10 : 1)));
      const beyond = freeFrame(animated, from, goal, direction);
      const to = beyond >= 0 && beyond <= last ? beyond : freeFrame(animated, from, goal, -direction);
      if (to !== from) move(from, to, animated);
      store.endCoalesce();
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const frame = (e.target as HTMLElement).dataset['frame'];
    if (frame === undefined) {
      seekFrame(clip.start + frameAt(e));
      return;
    }
    (e.target as HTMLElement).focus({ preventScroll: true });
    strip.current!.setPointerCapture(e.pointerId);
    store.endCoalesce();
    drag.current = { from: Number(frame), at: Number(frame), original: animated };
  };
  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (!(e.buttons & 1)) {
      endDrag();
      return;
    }
    // Always from the animation as it was, so that the others stay where they are.
    const goal = frameAt(e);
    const to = freeFrame(d.original, d.from, goal, Math.sign(d.from - goal));
    if (to === d.at) return;
    d.at = to;
    move(d.from, to, d.original);
  };
  const endDrag = () => {
    if (!drag.current) return;
    drag.current = null;
    store.endCoalesce();
  };
  const onPointerUp = () => {
    const d = drag.current;
    endDrag();
    if (d && d.at === d.from) seekFrame(clip.start + d.from);
  };

  return (
    <div ref={box} className="keyframes" role="group" aria-label={`Keyframes of ${label}`}>
      <IconButton icon="left" size={12} label="Previous keyframe" onClick={() => jump(-1)} />
      <div
        ref={strip} className="key-strip" tabIndex={-1} onKeyDown={onKeyDown}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onLostPointerCapture={endDrag}
      >
        <StripHead clipId={clip.id} />
        {inside.map((k) => (
          <button
            key={k.frame} type="button" className="key-dot" style={{ left: share(k.frame) }} data-frame={k.frame}
            aria-label={`Keyframe at ${formatTimecode(k.frame, fps)}`} title={`${formatTimecode(k.frame, fps)} from the start of the clip. Drag to move, Delete to remove`}
          />
        ))}
      </div>
      <IconButton icon="right" size={12} label="Next keyframe" onClick={() => jump(1)} />
      <EasingSelect clipId={clip.id} animated={animated} change={change} />
      <IconButton icon="close" size={12} label={`Remove all keyframes of ${label}`} tip="Remove all keyframes. The value at the playhead stays"
        onClick={() => change('Remove all keyframes', removeAllKeyframes)} />
      {outside > 0 && (
        <p className="hint">{outside === 1 ? 'One keyframe' : `${outside} keyframes`} outside the clip, from before it was trimmed or split</p>
      )}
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
