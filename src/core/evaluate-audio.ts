import { evalAnimated } from './animated';
import type { AudioSegment, GainPoint } from './contracts';
import { effectDef } from './effect-defs';
import { hasSound } from './factory';
import { canKeepPitch, clipEnd } from './ops/query';
import { framesToSeconds } from './time';
import type { Animated, Clip, MediaClip, Project, Track } from './types';

/** Straight lines that stand in for one curved stretch; the error stays far below what can be heard. */
const CURVE_STEPS = 32;
/** Seconds; no closer together than this. */
const MIN_STEP = 0.002;
/** Seconds before a jump of a "hold" keyframe at which the old value still counts. Short enough to be a jump, no click. */
const JUMP = 0.001;

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** One factor of the gain over clip-relative frames: what it is, where it bends and where it is not straight. */
interface Factor {
  at(offset: number): number;
  bends: number[];
  shape(from: number, to: number): 'constant' | 'linear' | 'curved';
}

function keyframeFactor(a: Animated, low: number, high: number): Factor {
  const keys = a.keyframes;
  return {
    at: (offset) => clamp(evalAnimated(a, offset), low, high),
    bends: keys.map((k) => k.frame),
    shape(from, to) {
      const middle = (from + to) / 2;
      const index = keys.findLastIndex((k) => k.frame <= middle);
      const key = keys[index];
      const next = keys[index + 1];
      if (!key || !next || key.easing === 'hold' || key.value === next.value) return 'constant';
      const clipped = Math.min(key.value, next.value) < low || Math.max(key.value, next.value) > high;
      return key.easing === 'linear' && !clipped ? 'linear' : 'curved';
    },
  };
}

/** A ramp from 0 to 1 (or back, when `from` > `to`) over [from, to]. */
function rampFactor(from: number, to: number, equalPower: boolean): Factor {
  const low = Math.min(from, to);
  const high = Math.max(from, to);
  return {
    at(offset) {
      const t = clamp((offset - from) / (to - from), 0, 1);
      return equalPower ? Math.sin((t * Math.PI) / 2) : t;
    },
    bends: [low, high],
    shape: (a, b) => (b <= low || a >= high ? 'constant' : equalPower ? 'curved' : 'linear'),
  };
}

/** Points for the product of the factors over [0, length] frames; times strictly ascending. */
function sample(factors: Factor[], length: number, clipStart: number, frame: number): GainPoint[] {
  const bends = [...new Set([0, length, ...factors.flatMap((f) => f.bends)])]
    .filter((b) => b >= 0 && b <= length)
    .sort((a, b) => a - b);
  const value = (offset: number) => factors.reduce((product, f) => product * f.at(offset), 1);
  const points: GainPoint[] = [];
  const add = (offset: number) => {
    const time = (clipStart + offset) * frame;
    // The end of the source can fall a rounding error away from a bend.
    if (points.length === 0 || time > points.at(-1)!.time) points.push({ time, gain: value(offset) });
  };
  add(0);
  for (let i = 1; i < bends.length; i++) {
    const from = bends[i - 1]!;
    const to = bends[i]!;
    const shapes = factors.map((f) => f.shape(from, to)).filter((s) => s !== 'constant');
    if (shapes.length > 1 || shapes[0] === 'curved') {
      const steps = clamp(Math.floor(((to - from) * frame) / MIN_STEP), 1, CURVE_STEPS);
      for (let step = 1; step < steps; step++) add(from + ((to - from) * step) / steps);
    }
    const before = value(to - 1e-6);
    if (Math.abs(before - value(to)) > 1e-4) {
      const time = (clipStart + to) * frame - JUMP;
      if (time > points.at(-1)!.time) points.push({ time, gain: before });
    }
    add(to);
  }
  return points;
}

/** Frames that the clip sounds on after its end, while the next one fades in. */
function tailOf(clip: Clip, next: Clip | undefined): number {
  return next?.transitionIn && next.start === clipEnd(clip) ? next.transitionIn.duration : 0;
}

function segment(project: Project, track: Track, clip: MediaClip, next: Clip | undefined): AudioSegment | null {
  const { fps } = project.settings;
  const asset = project.assets[clip.assetId];
  if (!asset || !hasSound(asset) || clip.frozen) return null;
  const frame = framesToSeconds(1, fps);
  const tail = tailOf(clip, next);
  const available = (clip.reversed ? clip.sourceIn : asset.duration - clip.sourceIn) / (frame * clip.speed);
  const length = Math.min(clip.duration + tail, available);
  if (!(length > 0)) return null;

  const factors = [keyframeFactor(clip.volume, 0, Infinity)];
  if (clip.fadeIn > 0) factors.push(rampFactor(0, clip.fadeIn, false));
  if (clip.fadeOut > 0) factors.push(rampFactor(clip.duration, clip.duration - clip.fadeOut, false));
  if (clip.transitionIn) factors.push(rampFactor(0, clip.transitionIn.duration, true));
  if (tail > 0) factors.push(rampFactor(clip.duration + tail, clip.duration, true));
  return {
    key: clip.id,
    clipId: clip.id,
    trackId: track.id,
    assetId: asset.id,
    start: clip.start * frame,
    end: (clip.start + length) * frame,
    sourceIn: clip.sourceIn,
    speed: clip.speed,
    ...(clip.reversed && { reversed: true }),
    keepPitch: clip.keepPitch === true && clip.speed !== 1 && canKeepPitch(clip.speed),
    gain: sample(factors, length, clip.start, frame),
    pan: sample([keyframeFactor(clip.pan, -1, 1)], length, clip.start, frame),
    effects: clip.effects.filter((e) => e.enabled && effectDef(e.type)?.target === 'audio'),
    clipStartFrame: clip.start,
  };
}

/** One segment per clip that can be heard, by track. Muted tracks are left out; with a solo track also all others. */
export function evaluateAudio(project: Project): AudioSegment[] {
  const tracks = project.tracks.filter((t) => t.kind === 'audio');
  const solo = tracks.some((t) => t.solo);
  return tracks
    .filter((t) => !t.muted && (t.solo || !solo))
    .flatMap((track) => track.clips.flatMap((clip, i) =>
      (clip.kind === 'media' ? (segment(project, track, clip, track.clips[i + 1]) ?? []) : [])));
}
