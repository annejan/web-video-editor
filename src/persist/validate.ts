/** Turns untrusted JSON into a project. Everything is copied field by field, so unknown fields do not get in. */
import { EFFECT_DEFS, effectDef } from '../core/effect-defs';
import { anim } from '../core/animated';
import { MAX_CURVE_POINTS, straightCurve } from '../core/curves';
import { hasPicture, hasSound } from '../core/factory';
import { lutPoints, lutTextLength, MAX_LUT_POINTS, MAX_LUT_SIZE, MAX_LUT_VALUE, pruneLuts } from '../core/lut';
import { cleanText } from '../core/ops/subtitles';
import { MAX_FRAME } from '../core/time';
import type {
  Animated, Asset, Clip, CurvePoint, EffectInstance, Id, Keyframe, Lut, Marker, Project, ProjectSettings, SubtitleTrack,
  TitleStyle, Track,
  Transition,
} from '../core/types';

type Json = Record<string, unknown>;

const MAX_NUMBER = 1e12;
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

const EASINGS = ['linear', 'hold', 'ease-in', 'ease-out', 'ease-in-out'] as const;
const BLENDS = ['normal', 'multiply', 'screen', 'overlay', 'add', 'darken', 'lighten', 'difference'] as const;
const FITS = ['contain', 'cover', 'stretch', 'none'] as const;
const TRANSITIONS = [
  'crossfade', 'dip-to-black', 'wipe-left', 'wipe-right', 'wipe-up', 'wipe-down', 'slide-left', 'slide-right', 'circle', 'zoom',
] as const;

export class ProjectFormatError extends Error {
  override name = 'ProjectFormatError';
}

const fail = (path: string, problem: string): never => {
  throw new ProjectFormatError(`This is not a valid project file: ${path} ${problem}.`);
};

const describe = (value: unknown): string => {
  if (value === undefined) return 'nothing';
  if (Array.isArray(value)) return 'a list';
  if (typeof value === 'object' && value !== null) return 'an object';
  const text = String(JSON.stringify(value));
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
};

function object(value: unknown, path: string): Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail(path, `must be an object, not ${describe(value)}`);
  for (const key of Object.keys(value)) if (FORBIDDEN.has(key)) fail(path, `has a forbidden name, "${key}"`);
  return value as Json;
}

function list<T>(value: unknown, path: string, read: (item: unknown, path: string) => T): T[] {
  if (!Array.isArray(value)) return fail(path, `must be a list, not ${describe(value)}`);
  return Array.from(value, (item, i) => read(item, `${path}[${i}]`));
}

function text(value: unknown, path: string): string {
  return typeof value === 'string' ? value : fail(path, `must be text, not ${describe(value)}`);
}

function id(value: unknown, path: string): Id {
  const result = text(value, path);
  if (result === '' || result.length > 200 || FORBIDDEN.has(result)) fail(path, 'is not a usable id');
  return result;
}

function flag(value: unknown, path: string): boolean {
  return typeof value === 'boolean' ? value : fail(path, `must be true or false, not ${describe(value)}`);
}

function number(value: unknown, path: string, low = -MAX_NUMBER, high = MAX_NUMBER): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fail(path, `must be a number, not ${describe(value)}`);
  if (value < low || value > high) return fail(path, `must be between ${low} and ${high}, not ${value}`);
  return value + 0;
}

function integer(value: unknown, path: string, low = -MAX_FRAME, high = MAX_FRAME): number {
  const result = number(value, path, low, high);
  return Number.isInteger(result) ? result : fail(path, `must be a whole number, not ${result}`);
}

function oneOf<T extends string>(value: unknown, path: string, options: readonly T[]): T {
  return options.includes(value as T) ? (value as T) : fail(path, `has an unknown value, ${describe(value)}`);
}

function color(value: unknown, path: string): string {
  const result = text(value, path);
  return /^#[0-9a-f]{6}$/i.test(result) ? result : fail(path, `must be a colour like #1a2b3c, not ${describe(value)}`);
}

const nullable = <T>(value: unknown, path: string, read: (value: unknown, path: string) => T): T | null =>
  (value === null ? null : read(value, path));

function animated(value: unknown, path: string): Animated {
  const o = object(value, path);
  const keyframes = list(o.keyframes, `${path}.keyframes`, (item, at): Keyframe => {
    const k = object(item, at);
    return {
      frame: integer(k.frame, `${at}.frame`),
      value: number(k.value, `${at}.value`),
      easing: oneOf(k.easing, `${at}.easing`, EASINGS),
    };
  });
  keyframes.forEach((k, i) => {
    if (i > 0 && k.frame <= keyframes[i - 1]!.frame) fail(`${path}.keyframes[${i}]`, 'is out of order');
  });
  return { value: number(o.value, `${path}.value`), keyframes };
}

function settings(value: unknown, path: string): ProjectSettings {
  const o = object(value, path);
  const fps = object(o.fps, `${path}.fps`);
  const rate = { num: integer(fps.num, `${path}.fps.num`, 1), den: integer(fps.den, `${path}.fps.den`, 1) };
  number(rate.num / rate.den, `${path}.fps`, 1, 1000);
  return {
    width: integer(o.width, `${path}.width`, 1, 16384),
    height: integer(o.height, `${path}.height`, 1, 16384),
    fps: rate,
    sampleRate: integer(o.sampleRate, `${path}.sampleRate`, 8000, 192000),
    background: color(o.background, `${path}.background`),
  };
}

function asset(value: unknown, path: string): Asset {
  const o = object(value, path);
  const result: Asset = {
    id: id(o.id, `${path}.id`),
    kind: oneOf(o.kind, `${path}.kind`, ['video', 'audio', 'image']),
    name: text(o.name, `${path}.name`),
    size: number(o.size, `${path}.size`, 0, Number.MAX_SAFE_INTEGER),
    lastModified: number(o.lastModified, `${path}.lastModified`, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
    mime: text(o.mime, `${path}.mime`),
    // Older projects do not have it.
    ...(o.recorded === undefined ? {} : { recorded: flag(o.recorded, `${path}.recorded`) }),
    duration: number(o.duration, `${path}.duration`, 0, MAX_FRAME),
  };
  if (o.video !== undefined) {
    const v = object(o.video, `${path}.video`);
    result.video = {
      width: number(v.width, `${path}.video.width`, 0),
      height: number(v.height, `${path}.video.height`, 0),
      fps: number(v.fps, `${path}.video.fps`, 0),
      codec: nullable(v.codec, `${path}.video.codec`, text),
      decodable: flag(v.decodable, `${path}.video.decodable`),
    };
  }
  if (o.audio !== undefined) {
    const a = object(o.audio, `${path}.audio`);
    result.audio = {
      channels: integer(a.channels, `${path}.audio.channels`, 0),
      sampleRate: number(a.sampleRate, `${path}.audio.sampleRate`, 0),
      codec: nullable(a.codec, `${path}.audio.codec`, text),
      decodable: flag(a.decodable, `${path}.audio.decodable`),
    };
  }
  return result;
}

function curve(value: unknown, path: string): CurvePoint[] {
  const points = list(value, path, (item, at): CurvePoint => {
    const o = object(item, at);
    return { x: number(o.x, `${at}.x`, 0, 1), y: number(o.y, `${at}.y`, 0, 1) };
  });
  if (points.length < 2 || points.length > MAX_CURVE_POINTS) fail(path, `must have 2 to ${MAX_CURVE_POINTS} points, not ${points.length}`);
  points.forEach((p, i) => {
    if (i > 0 && p.x - points[i - 1]!.x < 1e-3) fail(`${path}[${i}]`, 'is out of order or too close to the point before it');
  });
  return points;
}

function triple(value: unknown, path: string): [number, number, number] {
  const items = list(value, path, (item, at) => number(item, at, -MAX_LUT_VALUE, MAX_LUT_VALUE));
  return items.length === 3 ? (items as [number, number, number]) : fail(path, `must have 3 numbers, not ${items.length}`);
}

function lut(value: unknown, path: string): Lut {
  const o = object(value, path);
  if (o.dimensions !== 1 && o.dimensions !== 3) return fail(`${path}.dimensions`, `must be 1 or 3, not ${describe(o.dimensions)}`);
  const result: Lut = {
    id: id(o.id, `${path}.id`),
    name: text(o.name, `${path}.name`),
    title: text(o.title, `${path}.title`),
    dimensions: o.dimensions,
    size: integer(o.size, `${path}.size`, 2, MAX_LUT_SIZE[o.dimensions]),
    domainMin: triple(o.domainMin, `${path}.domainMin`),
    domainMax: triple(o.domainMax, `${path}.domainMax`),
    low: number(o.low, `${path}.low`, -MAX_LUT_VALUE, 0),
    high: number(o.high, `${path}.high`, 1, MAX_LUT_VALUE),
    data: text(o.data, `${path}.data`),
  };
  if (result.domainMin.some((v, i) => v >= result.domainMax[i]!)) fail(`${path}.domainMin`, 'must be lower than domainMax');
  // Any 16 bits are a possible value, so with the right length and characters the content is right too.
  const length = lutTextLength(result);
  if (result.data.length !== length || !/^[A-Za-z0-9+/]*$/.test(result.data)) fail(`${path}.data`, `must be ${length} characters of base64`);
  return result;
}

/** Undefined when there are none, as in projects from before there were any. */
function lutList(value: unknown, path: string): Record<Id, Lut> | undefined {
  if (value === undefined) return undefined;
  const luts = Object.fromEntries(Object.entries(object(value, path)).map(([key, item]) => {
    const at = `${path}[${describe(key)}]`;
    const result = lut(item, at);
    return result.id === key ? [key, result] : fail(`${at}.id`, 'does not match its name in the list');
  }));
  const points = Object.values(luts).reduce((sum, l) => sum + lutPoints(l), 0);
  if (points > MAX_LUT_POINTS) fail(path, 'hold more data than a project can have');
  return luts;
}

interface Sources {
  assets: Record<Id, Asset>;
  luts: Record<Id, Lut> | undefined;
}

function effect(value: unknown, path: string, kind: Track['kind'], { luts }: Sources): EffectInstance {
  const o = object(value, path);
  const type = oneOf(o.type, `${path}.type`, EFFECT_DEFS.map((d) => d.type));
  const def = effectDef(type)!;
  if (def.target !== kind) fail(path, `is an effect for ${def.target}, but the track is ${kind}`);
  const params = object(o.params, `${path}.params`);
  const colors = object(o.colors, `${path}.colors`);
  const curves = def.curves && object(o.curves ?? {}, `${path}.curves`);
  const lutId = def.lut && o.lut !== undefined ? id(o.lut, `${path}.lut`) : undefined;
  if (lutId !== undefined && !(luts && Object.hasOwn(luts, lutId))) fail(`${path}.lut`, 'refers to a look-up table that is not in the project');
  return {
    id: id(o.id, `${path}.id`),
    type,
    enabled: flag(o.enabled, `${path}.enabled`),
    // A parameter that is missing was added to the effect after the file was saved.
    params: Object.fromEntries(def.params.map((p) =>
      [p.key, params[p.key] === undefined ? anim(p.default) : animated(params[p.key], `${path}.params.${p.key}`)])),
    colors: Object.fromEntries(def.colors.map((c) =>
      [c.key, colors[c.key] === undefined ? c.default : color(colors[c.key], `${path}.colors.${c.key}`)])),
    ...(curves && {
      curves: Object.fromEntries(def.curves!.map((c) =>
        [c.key, curves[c.key] === undefined ? straightCurve() : curve(curves[c.key], `${path}.curves.${c.key}`)])),
    }),
    ...(lutId !== undefined && { lut: lutId }),
  };
}

function title(value: unknown, path: string): TitleStyle {
  const o = object(value, path);
  return { text: text(o.text, `${path}.text`), ...lettering(o, path) };
}

function lettering(o: Json, path: string): Omit<TitleStyle, 'text'> {
  return {
    fontFamily: text(o.fontFamily, `${path}.fontFamily`),
    fontSize: number(o.fontSize, `${path}.fontSize`, 0, 1e5),
    bold: flag(o.bold, `${path}.bold`),
    italic: flag(o.italic, `${path}.italic`),
    align: oneOf(o.align, `${path}.align`, ['left', 'center', 'right']),
    color: color(o.color, `${path}.color`),
    lineHeight: number(o.lineHeight, `${path}.lineHeight`, 0, 100),
    outlineColor: color(o.outlineColor, `${path}.outlineColor`),
    outlineWidth: number(o.outlineWidth, `${path}.outlineWidth`, 0, 1e5),
    shadow: flag(o.shadow, `${path}.shadow`),
    boxColor: nullable(o.boxColor, `${path}.boxColor`, color),
    boxOpacity: number(o.boxOpacity, `${path}.boxOpacity`, 0, 1),
  };
}

function subtitles(value: unknown, path: string): SubtitleTrack {
  const o = object(value, path);
  const style = object(o.style, `${path}.style`);
  const items = list(o.items, `${path}.items`, (item, at) => {
    const s = object(item, at);
    return {
      id: id(s.id, `${at}.id`),
      start: integer(s.start, `${at}.start`, 0),
      duration: integer(s.duration, `${at}.duration`, 1),
      text: cleanText(text(s.text, `${at}.text`)),
    };
  });
  inOrder(items, `${path}.items`, 'subtitle');
  return {
    hidden: flag(o.hidden, `${path}.hidden`),
    locked: flag(o.locked, `${path}.locked`),
    style: {
      ...lettering(style, `${path}.style`),
      position: oneOf(style.position, `${path}.style.position`, ['top', 'middle', 'bottom']),
      margin: number(style.margin, `${path}.style.margin`, 0, 1e5),
      sideMargin: number(style.sideMargin, `${path}.style.sideMargin`, 0, 1e5),
    },
    items,
  };
}

function transition(value: unknown, path: string, clipDuration: number): Transition {
  const o = object(value, path);
  return {
    type: oneOf(o.type, `${path}.type`, TRANSITIONS),
    duration: integer(o.duration, `${path}.duration`, 1, clipDuration),
  };
}

/** Whether a clip plays backwards or stands still: both only where they mean something, and never both at once. */
function direction(o: Json, path: string, kind: Track['kind'], source: Asset): { reversed?: true; frozen?: true } {
  const reversed = o.reversed !== undefined && flag(o.reversed, `${path}.reversed`);
  const frozen = o.frozen !== undefined && flag(o.frozen, `${path}.frozen`);
  if (frozen && kind === 'audio') fail(path, 'is a freeze frame on an audio track');
  if (source.kind === 'image') return {};
  return frozen ? { frozen: true } : reversed ? { reversed: true } : {};
}

function clip(value: unknown, path: string, kind: Track['kind'], sources: Sources): Clip {
  const { assets } = sources;
  const o = object(value, path);
  const t = object(o.transform, `${path}.transform`);
  const duration = integer(o.duration, `${path}.duration`, 1);
  const fadeIn = integer(o.fadeIn, `${path}.fadeIn`, 0, duration);
  const base = {
    id: id(o.id, `${path}.id`),
    name: text(o.name, `${path}.name`),
    start: integer(o.start, `${path}.start`, 0),
    duration,
    linkId: nullable(o.linkId, `${path}.linkId`, id),
    effects: list(o.effects, `${path}.effects`, (item, at) => effect(item, at, kind, sources)),
    transitionIn: nullable(o.transitionIn, `${path}.transitionIn`, (v, at) => transition(v, at, duration)),
    fadeIn,
    fadeOut: integer(o.fadeOut, `${path}.fadeOut`, 0, duration - fadeIn),
    transform: {
      x: animated(t.x, `${path}.transform.x`),
      y: animated(t.y, `${path}.transform.y`),
      scale: animated(t.scale, `${path}.transform.scale`),
      rotation: animated(t.rotation, `${path}.transform.rotation`),
      opacity: animated(t.opacity, `${path}.transform.opacity`),
    },
    fit: oneOf(o.fit, `${path}.fit`, FITS),
    blend: oneOf(o.blend, `${path}.blend`, BLENDS),
  };
  unique(base.effects.map((e) => e.id), `${path}.effects`);
  const type = oneOf(o.kind, `${path}.kind`, ['media', 'title', 'color']);
  if (type !== 'media' && kind === 'audio') fail(path, 'is a picture on an audio track');
  if (type === 'title') return { ...base, kind: type, title: title(o.title, `${path}.title`) };
  if (type === 'color') return { ...base, kind: type, color: color(o.color, `${path}.color`) };

  const assetId = id(o.assetId, `${path}.assetId`);
  const source = Object.hasOwn(assets, assetId) ? assets[assetId]! : fail(`${path}.assetId`, 'refers to media that is not in the project');
  if (kind === 'video' && !hasPicture(source)) fail(path, 'has no picture but is on a video track');
  if (kind === 'audio' && !hasSound(source)) fail(path, 'has no sound but is on an audio track');
  const speed = number(o.speed, `${path}.speed`, 0, 1e4);
  if (speed === 0) fail(`${path}.speed`, 'must be more than 0');
  return {
    ...base,
    kind: type,
    assetId,
    sourceIn: number(o.sourceIn, `${path}.sourceIn`, 0, MAX_FRAME),
    speed,
    // Older projects do not have it.
    ...(o.keepPitch === undefined ? {} : { keepPitch: flag(o.keepPitch, `${path}.keepPitch`) }),
    ...direction(o, path, kind, source),
    volume: animated(o.volume, `${path}.volume`),
    pan: animated(o.pan, `${path}.pan`),
  };
}

function track(value: unknown, path: string, sources: Sources): Track {
  const o = object(value, path);
  const kind = oneOf(o.kind, `${path}.kind`, ['video', 'audio']);
  const clips = list(o.clips, `${path}.clips`, (item, at) => clip(item, at, kind, sources));
  inOrder(clips, `${path}.clips`, 'clip');
  return {
    id: id(o.id, `${path}.id`),
    kind,
    name: text(o.name, `${path}.name`),
    muted: flag(o.muted, `${path}.muted`),
    solo: flag(o.solo, `${path}.solo`),
    volume: number(o.volume, `${path}.volume`, 0),
    hidden: flag(o.hidden, `${path}.hidden`),
    locked: flag(o.locked, `${path}.locked`),
    clips,
  };
}

function inOrder(spans: readonly { start: number; duration: number }[], path: string, name: string): void {
  spans.forEach((s, i) => {
    const before = spans[i - 1];
    if (before && s.start < before.start) fail(`${path}[${i}]`, 'is out of order');
    if (before && s.start < before.start + before.duration) fail(`${path}[${i}]`, `overlaps the ${name} before it`);
  });
}

function marker(value: unknown, path: string): Marker {
  const o = object(value, path);
  return {
    id: id(o.id, `${path}.id`),
    frame: integer(o.frame, `${path}.frame`, 0),
    name: text(o.name, `${path}.name`),
    color: color(o.color, `${path}.color`),
  };
}

function unique(ids: Id[], path: string): void {
  const seen = new Set<Id>();
  for (const one of ids) {
    if (seen.has(one)) fail(path, `uses the id ${describe(one)} twice`);
    seen.add(one);
  }
}

/** Where a file is in the archive that holds the project, and how large it was when it was put there. */
export interface BundledFile {
  path: string;
  size: number;
}

/** The files that were saved together with a project, by asset. It has no such list when it was saved on its own. */
export function bundledFiles(value: unknown): Map<Id, BundledFile> {
  const files = object(value, 'the project').files;
  if (files === undefined) return new Map();
  return new Map(Object.entries(object(files, 'files')).map(([key, item]) => {
    const path = `files[${describe(key)}]`;
    const o = object(item, path);
    return [id(key, path), { path: text(o.path, `${path}.path`), size: number(o.size, `${path}.size`, 0, Number.MAX_SAFE_INTEGER) }];
  }));
}

/** Throws a ProjectFormatError that says what is wrong and where. */
export function validateProject(value: unknown): Project {
  const o = object(value, 'the project');
  if (o.version !== 1) {
    if (typeof o.version === 'number' && o.version > 1) {
      const by = typeof o.savedWith === 'string' ? ` (${o.savedWith.slice(0, 40)})` : '';
      throw new ProjectFormatError(`This project was made with a newer version of the editor${by}. Reload the page to get the latest one.`);
    }
    fail('version', `must be 1, not ${describe(o.version)}`);
  }
  const assets = Object.fromEntries(Object.entries(object(o.assets, 'assets')).map(([key, item]) => {
    const path = `assets[${describe(key)}]`;
    const result = asset(item, path);
    return result.id === key ? [key, result] : fail(`${path}.id`, 'does not match its name in the list');
  }));
  const luts = lutList(o.luts, 'luts');
  const tracks = list(o.tracks, 'tracks', (item, at) => track(item, at, { assets, luts }));
  const firstAudio = tracks.findIndex((t) => t.kind === 'audio');
  if (firstAudio >= 0 && tracks.slice(firstAudio).some((t) => t.kind === 'video')) fail('tracks', 'must have all video tracks before the audio tracks');
  const markers = list(o.markers, 'markers', marker);
  unique(tracks.map((t) => t.id), 'tracks');
  const captions = o.subtitles === undefined ? undefined : subtitles(o.subtitles, 'subtitles');
  // One selection holds both, so their ids have to differ as well.
  unique([...tracks.flatMap((t) => t.clips), ...(captions?.items ?? [])].map((c) => c.id), 'tracks');
  unique(markers.map((m) => m.id), 'markers');
  return pruneLuts({
    version: 1,
    id: id(o.id, 'id'),
    name: text(o.name, 'name'),
    settings: settings(o.settings, 'settings'),
    assets,
    ...(luts && { luts }),
    tracks,
    markers: markers.sort((a, b) => a.frame - b.frame),
    // Older projects do not have them.
    ...(captions && { subtitles: captions }),
  });
}
