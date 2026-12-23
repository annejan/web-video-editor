import { useSyncExternalStore } from 'react';
import { projectDuration } from '../../core/evaluate';
import { store } from '../../core/store';
import { fpsValue } from '../../core/time';
import type { Asset, Project } from '../../core/types';
import { ui } from '../components/ui-state';
import { clipPlayer, player } from '../services';

/** What the transport keys and buttons can do, the same for both monitors. */
export interface Transport {
  playing(): boolean;
  rate(): number;
  play(rate?: number): void;
  pause(): void;
  toggle(): void;
  frames(delta: number): void;
  seconds(delta: number): void;
  start(): void;
  end(): void;
  cut(direction: -1 | 1): void;
  markIn(): void;
  markOut(): void;
  clearMarks(): void;
}

const editor = () => store.getState();

/* ---------- project ---------- */

export function seekFrame(frame: number): void {
  store.set({ playhead: Math.max(0, Math.round(frame)) });
}

/** Places where something begins or ends, and markers. Ascending. */
function cutsOf(project: Project): number[] {
  const cuts = new Set<number>([0]);
  for (const track of project.tracks) {
    for (const clip of track.clips) cuts.add(clip.start).add(clip.start + clip.duration);
  }
  for (const marker of project.markers) cuts.add(marker.frame);
  return [...cuts].sort((a, b) => a - b);
}

export const projectTransport: Transport = {
  playing: () => player.getState().playing,
  rate: () => (player.getState().playing ? player.getState().rate : 0),
  play: (rate) => void player.play(rate),
  pause: () => player.pause(),
  toggle: () => player.toggle(),
  frames(delta) {
    player.pause();
    seekFrame(editor().playhead + delta);
  },
  seconds: (delta) => seekFrame(editor().playhead + Math.round(delta * fpsValue(editor().project.settings.fps))),
  start: () => seekFrame(0),
  end: () => seekFrame(projectDuration(editor().project)),
  cut(direction) {
    const { playhead, project } = editor();
    const cuts = cutsOf(project);
    const next = direction > 0 ? cuts.find((f) => f > playhead) : cuts.findLast((f) => f < playhead);
    if (next !== undefined) seekFrame(next);
  },
  markIn() {
    const { range } = ui.getState();
    const { playhead } = editor();
    ui.set({ range: { in: playhead, out: range.out !== null && range.out >= playhead ? range.out : null } });
  },
  markOut() {
    const { range } = ui.getState();
    const { playhead } = editor();
    ui.set({ range: { in: range.in !== null && range.in <= playhead ? range.in : null, out: playhead } });
  },
  clearMarks: () => ui.set({ range: { in: null, out: null } }),
};

/* ---------- clip monitor ---------- */

export function monitorAsset(): Asset | null {
  const { clipMonitor, project } = editor();
  return clipMonitor.assetId ? project.assets[clipMonitor.assetId] ?? null : null;
}

/** Seconds per step: a picture of the file itself, or a project frame for sound. */
export function assetStep(asset: Asset | null): number {
  const fps = asset?.video?.fps || fpsValue(editor().project.settings.fps);
  return 1 / fps;
}

function seekClip(seconds: number): void {
  const { duration } = clipPlayer.getState();
  clipPlayer.seek(Math.min(Math.max(0, duration - assetStep(monitorAsset()) / 2), Math.max(0, seconds)));
}

/** A still picture has no parts to mark. */
const hasLength = (asset: Asset | null): asset is Asset => asset !== null && asset.duration > 0;

function setMarks(patch: { in?: number | null; out?: number | null }): void {
  store.set({ clipMonitor: { ...editor().clipMonitor, ...patch } });
}

export const clipTransport: Transport = {
  playing: () => clipPlayer.getState().playing,
  rate: () => (clipPlayer.getState().playing ? clipPlayer.getState().rate : 0),
  play: (rate) => void clipPlayer.play(rate),
  pause: () => clipPlayer.pause(),
  toggle: () => clipPlayer.toggle(),
  frames(delta) {
    clipPlayer.pause();
    seekClip(clipPlayer.getState().time + delta * assetStep(monitorAsset()));
  },
  seconds: (delta) => seekClip(clipPlayer.getState().time + delta),
  start: () => seekClip(0),
  end: () => seekClip(Infinity),
  cut(direction) {
    const { clipMonitor } = editor();
    const { time, duration } = clipPlayer.getState();
    const step = assetStep(monitorAsset());
    const stops = [0, clipMonitor.in ?? 0, (clipMonitor.out ?? duration) - step, duration - step];
    const near = step / 4;
    const next = direction > 0
      ? Math.min(...stops.filter((t) => t > time + near))
      : Math.max(...stops.filter((t) => t < time - near));
    if (Number.isFinite(next)) seekClip(next);
  },
  markIn() {
    if (!hasLength(monitorAsset())) return;
    const { time } = clipPlayer.getState();
    const { out } = editor().clipMonitor;
    setMarks({ in: time, out: out !== null && out > time ? out : null });
  },
  // The picture on the screen is the last one that takes part, so the mark goes after it.
  markOut() {
    const asset = monitorAsset();
    if (!hasLength(asset)) return;
    const { time, duration } = clipPlayer.getState();
    const { in: from } = editor().clipMonitor;
    setMarks({ in: from !== null && from <= time ? from : null, out: Math.min(duration, time + assetStep(asset)) });
  },
  clearMarks: () => setMarks({ in: null, out: null }),
};

export const activeTransport = (): Transport =>
  (editor().activeMonitor === 'clip' && monitorAsset() ? clipTransport : projectTransport);

/** J and L: each press doubles the speed up to four times, the other direction starts again at one. */
export function shuttle(t: Transport, direction: -1 | 1): void {
  const rate = t.rate();
  t.play(Math.sign(rate) === direction ? Math.min(4, Math.abs(rate) * 2) * direction : direction);
}

/* ---------- hooks ---------- */

export const usePlaying = (): boolean => useSyncExternalStore(player.subscribe, () => player.getState().playing);
export const useRate = (): number => useSyncExternalStore(player.subscribe, projectTransport.rate);
export const useClipPlaying = (): boolean => useSyncExternalStore(clipPlayer.subscribe, () => clipPlayer.getState().playing);
export const useClipTime = (): number => useSyncExternalStore(clipPlayer.subscribe, () => clipPlayer.getState().time);
export const useClipDuration = (): number => useSyncExternalStore(clipPlayer.subscribe, () => clipPlayer.getState().duration);
export const useClipRate = (): number => useSyncExternalStore(clipPlayer.subscribe, clipTransport.rate);
