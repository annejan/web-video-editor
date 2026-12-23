import type { ClipPlayer, Compositor } from '../core/contracts';
import { framesToSeconds } from '../core/time';
import type { Animated, Asset, MediaClip, Project, Rational, Track } from '../core/types';
import { Transport, type TransportMedia } from './transport';

export interface ClipPlayerDeps {
  media: TransportMedia;
  createCompositor(canvas: HTMLCanvasElement): Compositor;
}

/** The monitor shows larger files at this size; it is only a preview. */
const MAX_SIZE = 1280;
const DEFAULT_FPS: Rational = { num: 30, den: 1 };

const constant = (value: number): Animated => ({ value, keyframes: [] });

/** Files report an average such as 29.97; the exact rate keeps long files in step. */
function rationalFps(fps: number): Rational {
  if (!(fps >= 1 && fps <= 1000)) return DEFAULT_FPS;
  const whole = Math.round(fps);
  if (Math.abs(fps - whole) < 0.005) return { num: whole, den: 1 };
  const ntsc = (whole * 1000) / 1001;
  if (Math.abs(fps - ntsc) < 0.005) return { num: whole * 1000, den: 1001 };
  return { num: Math.round(fps * 1000), den: 1000 };
}

/** One file as a project of its own, so that it plays through the same evaluation, mixer and renderer. */
function projectOf(asset: Asset | null): Project {
  const fps = rationalFps(asset?.video?.fps ?? 0);
  const { width = 16, height = 9 } = asset?.video ?? {};
  const scale = Math.min(1, MAX_SIZE / Math.max(width, height));
  const project: Project = {
    version: 1,
    id: `clip-monitor:${asset?.id ?? ''}`,
    name: asset?.name ?? '',
    settings: {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      fps,
      sampleRate: asset?.audio?.sampleRate ?? 48000,
      background: '#000000',
    },
    assets: asset ? { [asset.id]: asset } : {},
    tracks: [],
    markers: [],
  };
  if (!asset) return project;
  const duration = Math.max(1, Math.ceil((asset.duration * fps.num) / fps.den - 1e-3));
  const track = (kind: Track['kind']): Track => {
    const clip: MediaClip = {
      kind: 'media',
      id: `clip-monitor:${kind}:${asset.id}`,
      name: asset.name,
      assetId: asset.id,
      start: 0,
      duration,
      linkId: null,
      effects: [],
      transitionIn: null,
      fadeIn: 0,
      fadeOut: 0,
      transform: { x: constant(0), y: constant(0), scale: constant(1), rotation: constant(0), opacity: constant(1) },
      fit: 'contain',
      blend: 'normal',
      sourceIn: 0,
      speed: 1,
      volume: constant(1),
      pan: constant(0),
    };
    return { id: `clip-monitor:${kind}`, kind, name: '', muted: false, solo: false, volume: 1, hidden: false, locked: false, clips: [clip] };
  };
  if (asset.video) project.tracks.push(track('video'));
  if (asset.audio) project.tracks.push(track('audio'));
  return project;
}

export function createClipPlayer({ media, createCompositor }: ClipPlayerDeps): ClipPlayer {
  let asset: Asset | null = null;
  let project = projectOf(null);
  const transport = new Transport(media, createCompositor, project);
  type State = ReturnType<ClipPlayer['getState']>;
  let source: unknown = null;
  let state: State = { playing: false, rate: 1, time: 0, duration: 0 };
  return {
    attach: (canvas) => transport.attach(canvas),
    open(next) {
      if (next === asset) return;
      const same = next?.id === asset?.id;
      asset = next;
      project = projectOf(next);
      source = null;
      if (!same) {
        transport.pause();
        transport.seek(0);
      }
      transport.setProject(project);
    },
    play: (rate) => transport.play(rate),
    pause: () => transport.pause(),
    toggle: () => transport.toggle(),
    seek(seconds) {
      const { fps } = project.settings;
      const last = asset ? Math.ceil((asset.duration * fps.num) / fps.den - 1e-3) - 1 : 0;
      transport.seek(Math.min(Math.max(0, last), Math.floor((seconds * fps.num) / fps.den + 1e-3)));
    },
    getState() {
      const current = transport.getState();
      if (current !== source) {
        source = current;
        const time = framesToSeconds(current.frame, project.settings.fps);
        state = { playing: current.playing, rate: current.rate, time, duration: asset?.duration ?? 0 };
      }
      return state;
    },
    subscribe: (fn) => transport.subscribe(fn),
    dispose: () => transport.dispose(),
  };
}
