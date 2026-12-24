import { anim } from './animated';
import { straightCurve } from './curves';
import { effectDef } from './effect-defs';
import type {
  Asset, ColorClip, EffectInstance, Id, MediaClip, ProjectSettings, TitleClip, TitleStyle, Track, TrackKind, Transform,
} from './types';

export const newId = (): Id => crypto.randomUUID();

export const DEFAULT_SETTINGS: Readonly<ProjectSettings> = Object.freeze({
  width: 1920,
  height: 1080,
  fps: Object.freeze({ num: 25, den: 1 }),
  sampleRate: 48000,
  background: '#000000',
});

export const DEFAULT_TITLE_STYLE: Readonly<TitleStyle> = Object.freeze({
  text: 'Title',
  fontFamily: 'system-ui, sans-serif',
  fontSize: 96,
  bold: true,
  italic: false,
  align: 'center',
  color: '#ffffff',
  lineHeight: 1.2,
  outlineColor: '#000000',
  outlineWidth: 0,
  shadow: true,
  boxColor: null,
  boxOpacity: 0.6,
});

export const DEFAULT_CLIP_COLOR = '#1e6fd9';
export const DEFAULT_MARKER_COLOR = '#f0b429';
/** Seconds that images, titles and colour clips last when nothing else is asked. */
export const DEFAULT_STILL_SECONDS = 5;

/** Whether an asset can go on a video track or an audio track. */
export const hasPicture = (asset: Asset): boolean => asset.kind !== 'audio';
export const hasSound = (asset: Asset): boolean => asset.kind === 'audio' || asset.audio !== undefined;

export const defaultTransform = (): Transform => ({
  x: anim(0), y: anim(0), scale: anim(1), rotation: anim(0), opacity: anim(1),
});

export const createTrack = (kind: TrackKind, name: string): Track => ({
  id: newId(), kind, name, muted: false, solo: false, volume: 1, hidden: false, locked: false, clips: [],
});

interface Span {
  start: number;
  duration: number;
}

const base = (name: string, span: Span) => ({
  id: newId(),
  name,
  start: span.start,
  duration: span.duration,
  linkId: null,
  effects: [],
  transitionIn: null,
  fadeIn: 0,
  fadeOut: 0,
  transform: defaultTransform(),
  fit: 'contain' as const,
  blend: 'normal' as const,
});

export const createMediaClip = (asset: Asset, span: Span & { sourceIn?: number; linkId?: Id | null }): MediaClip => ({
  ...base(asset.name, span),
  kind: 'media',
  linkId: span.linkId ?? null,
  assetId: asset.id,
  sourceIn: span.sourceIn ?? 0,
  speed: 1,
  volume: anim(1),
  pan: anim(0),
});

export const createTitleClip = (span: Span & { title?: Partial<TitleStyle> }): TitleClip => ({
  ...base('Title', span), kind: 'title', title: { ...DEFAULT_TITLE_STYLE, ...span.title },
});

export const createColorClip = (span: Span & { color?: string }): ColorClip => ({
  ...base('Colour', span), kind: 'color', color: span.color ?? DEFAULT_CLIP_COLOR,
});

/** An effect with its default parameters. Throws on a type that is not in EFFECT_DEFS. */
export function createEffect(type: string): EffectInstance {
  const def = effectDef(type);
  if (!def) throw new Error(`Unknown effect: ${type}`);
  return {
    id: newId(),
    type,
    enabled: true,
    params: Object.fromEntries(def.params.map((p) => [p.key, anim(p.default)])),
    colors: Object.fromEntries(def.colors.map((c) => [c.key, c.default])),
    ...(def.curves && { curves: Object.fromEntries(def.curves.map((c) => [c.key, straightCurve()])) }),
  };
}
