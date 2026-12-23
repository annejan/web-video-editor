import { ops } from '../../core/ops';
import type { Animated, Clip, Id, Project, Transform } from '../../core/types';

/** One animated number somewhere in a clip: how to read it and how to change it. */
export interface ParamTarget {
  /** Unique within the clip. */
  key: string;
  read(clip: Clip): Animated | undefined;
  write(project: Project, clipId: Id, change: (a: Animated) => Animated): Project;
}

export const transformTarget = (key: keyof Transform): ParamTarget => ({
  key,
  read: (clip) => clip.transform[key],
  write: (p, id, change) => ops.updateClip(p, id, (clip) => {
    const next = change(clip.transform[key]);
    return next === clip.transform[key] ? clip : { ...clip, transform: { ...clip.transform, [key]: next } };
  }),
});

export const soundTarget = (key: 'volume' | 'pan'): ParamTarget => ({
  key,
  read: (clip) => (clip.kind === 'media' ? clip[key] : undefined),
  write: (p, id, change) => ops.updateClip(p, id, (clip) => {
    if (clip.kind !== 'media') return clip;
    const next = change(clip[key]);
    return next === clip[key] ? clip : { ...clip, [key]: next };
  }),
});

export const effectTarget = (effectId: Id, key: string, fallback: number): ParamTarget => ({
  key: `${effectId}.${key}`,
  // A project from an older version may lack a parameter that was added since.
  read: (clip) => clip.effects.find((e) => e.id === effectId)?.params[key] ?? { value: fallback, keyframes: [] },
  write: (p, id, change) => ops.updateEffect(p, id, effectId, (effect) => {
    const old = effect.params[key] ?? { value: fallback, keyframes: [] };
    const next = change(old);
    return next === old ? effect : { ...effect, params: { ...effect.params, [key]: next } };
  }),
});
