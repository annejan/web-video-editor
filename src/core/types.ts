/**
 * The project document. Plain JSON-serialisable data, treated as immutable.
 *
 * Units: timeline positions and durations are integer FRAMES at the project frame rate.
 * Positions inside a source file are SECONDS (floating point).
 */

export type Id = string;

export interface Rational {
  num: number;
  den: number;
}

export type Easing = 'linear' | 'hold' | 'ease-in' | 'ease-out' | 'ease-in-out';

export interface Keyframe {
  /** Relative to the clip's start. May lie outside the clip after a trim; it is kept so that an un-trim restores it. */
  frame: number;
  value: number;
  /** Shape of the segment from this keyframe to the next one. */
  easing: Easing;
}

/** A number that may change over time. With no keyframes, `value` applies. */
export interface Animated {
  value: number;
  /** Sorted by frame, unique frames. */
  keyframes: Keyframe[];
}

export interface ProjectSettings {
  width: number;
  height: number;
  fps: Rational;
  sampleRate: number;
  /** CSS hex colour, #rrggbb. */
  background: string;
}

export type AssetKind = 'video' | 'audio' | 'image';

export interface Asset {
  id: Id;
  kind: AssetKind;
  name: string;
  /** Used with name to recognise a file when relinking. */
  size: number;
  lastModified: number;
  mime: string;
  /** Made with the editor's own recorder: until the user saves it, there is no other copy than the one in the browser. */
  recorded?: boolean;
  /** Seconds. 0 for images. */
  duration: number;
  video?: {
    /** Display size, after rotation and pixel aspect ratio. */
    width: number;
    height: number;
    /** Average frame rate; 0 for images or when unknown. */
    fps: number;
    codec: string | null;
    decodable: boolean;
  };
  audio?: {
    channels: number;
    sampleRate: number;
    codec: string | null;
    decodable: boolean;
  };
}

export type BlendMode =
  | 'normal' | 'multiply' | 'screen' | 'overlay' | 'add' | 'darken' | 'lighten' | 'difference';

export type FitMode = 'contain' | 'cover' | 'stretch' | 'none';

export interface Transform {
  /** Offset of the picture's centre from the frame's centre, in project pixels. +y is down. */
  x: Animated;
  y: Animated;
  /** 1 = the size that `fit` gives. */
  scale: Animated;
  /** Degrees, clockwise. */
  rotation: Animated;
  /** 0..1 */
  opacity: Animated;
}

/** A point of a tone curve. Both are 0..1, from black to full. */
export interface CurvePoint {
  x: number;
  y: number;
}

/** A colour look-up table, as read from a .cube file. Never changed, so equal objects are equal tables. */
export interface Lut {
  id: Id;
  /** Of the file it came from, without the extension. */
  name: string;
  /** What the file calls itself; may be empty. */
  title: string;
  /** 1: a curve per channel. 3: a cube of colours. */
  dimensions: 1 | 3;
  /** Points along each side. */
  size: number;
  /** The colours of the first and the last point, per channel. */
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  /** What 0 and 65535 in `data` stand for. */
  low: number;
  high: number;
  /** Red, green and blue for every point, red changing fastest, as 16-bit little-endian numbers in base64. */
  data: string;
}

export interface EffectInstance {
  id: Id;
  /** Key in EFFECT_DEFS. */
  type: string;
  enabled: boolean;
  /** Numeric parameters, by EffectParamDef.key. */
  params: Record<string, Animated>;
  /** Colour parameters, #rrggbb. */
  colors: Record<string, string>;
  /** Tone curves, by EffectCurveDef.key; two or more points, sorted by x. Only in effects that have curves. */
  curves?: Record<string, CurvePoint[]>;
  /** The look-up table in Project.luts. Absent as long as none is chosen. */
  lut?: Id;
}

export type TransitionType =
  | 'crossfade' | 'dip-to-black' | 'wipe-left' | 'wipe-right' | 'wipe-up' | 'wipe-down'
  | 'slide-left' | 'slide-right' | 'circle' | 'zoom';

/**
 * Lives on the INCOMING clip and spans [clip.start, clip.start + duration).
 * If the previous clip on the track ends exactly at clip.start, that clip keeps playing past its
 * end during the transition (its last available source frame is held if the source runs out).
 * Otherwise the transition starts from transparent / silence.
 */
export interface Transition {
  type: TransitionType;
  duration: number;
}

export interface TitleStyle {
  text: string;
  /** CSS font-family list; local system fonts only. */
  fontFamily: string;
  /** Project pixels. */
  fontSize: number;
  bold: boolean;
  italic: boolean;
  align: 'left' | 'center' | 'right';
  color: string;
  lineHeight: number;
  outlineColor: string;
  /** Project pixels; 0 = none. */
  outlineWidth: number;
  shadow: boolean;
  /** Box behind the text; null = none. */
  boxColor: string | null;
  boxOpacity: number;
}

interface ClipBase {
  id: Id;
  name: string;
  /** Timeline position, integer frame. */
  start: number;
  /** Integer frames, >= 1. */
  duration: number;
  /** Clips with the same non-null linkId (video + its audio) select, move, trim and split together. */
  linkId: Id | null;
  effects: EffectInstance[];
  transitionIn: Transition | null;
  /** Frames. Video: opacity ramp. Audio: gain ramp. */
  fadeIn: number;
  fadeOut: number;
}

interface VisualProps {
  transform: Transform;
  fit: FitMode;
  blend: BlendMode;
}

/** A piece of a video, image or audio file. On an audio track only the audio is used, on a video track only the picture. */
export interface MediaClip extends ClipBase, VisualProps {
  kind: 'media';
  assetId: Id;
  /** Seconds into the source where the clip's first frame begins. A reversed clip goes back from there. */
  sourceIn: number;
  /** > 0. 2 = twice as fast. */
  speed: number;
  /** Sound at another speed keeps its pitch, as far as canKeepPitch() allows. Absent in older projects: false. */
  keepPitch?: boolean;
  /** Plays backwards, picture and sound. Effects, fades and keyframes stay as they are on the timeline. Absent: false. */
  reversed?: boolean;
  /** A freeze frame: the picture at `sourceIn`, all the time and without sound. Only on video tracks. Absent: false. */
  frozen?: boolean;
  /** Linear gain, 1 = unchanged. Used on audio tracks. */
  volume: Animated;
  /** -1..1. Used on audio tracks. */
  pan: Animated;
}

export interface TitleClip extends ClipBase, VisualProps {
  kind: 'title';
  title: TitleStyle;
}

export interface ColorClip extends ClipBase, VisualProps {
  kind: 'color';
  color: string;
}

export type Clip = MediaClip | TitleClip | ColorClip;

export type TrackKind = 'video' | 'audio';

export interface Track {
  id: Id;
  kind: TrackKind;
  name: string;
  /** Audio tracks. */
  muted: boolean;
  solo: boolean;
  /** Linear gain; audio tracks. */
  volume: number;
  /** Video tracks. */
  hidden: boolean;
  locked: boolean;
  /** Sorted by start; never overlapping. */
  clips: Clip[];
}

export interface Marker {
  id: Id;
  frame: number;
  name: string;
  color: string;
}

/** One text on the subtitle track. */
export interface Subtitle {
  id: Id;
  /** Timeline position, integer frame. */
  start: number;
  /** Integer frames, >= 1. */
  duration: number;
  /** Plain text of one or more lines, divided by \n. */
  text: string;
}

/** The look of all subtitles. The lines are also divided where they would not fit between the side margins. */
export interface SubtitleStyle extends Omit<TitleStyle, 'text'> {
  position: 'top' | 'middle' | 'bottom';
  /** Project pixels between the text and the top or bottom edge. */
  margin: number;
  /** Project pixels at the left and right that stay free. */
  sideMargin: number;
}

export interface SubtitleTrack {
  hidden: boolean;
  locked: boolean;
  style: SubtitleStyle;
  /** Sorted by start; never overlapping. */
  items: Subtitle[];
}

export interface Project {
  version: 1;
  id: Id;
  name: string;
  settings: ProjectSettings;
  assets: Record<Id, Asset>;
  /** The look-up tables that effects use, each once. Absent when there are none. */
  luts?: Record<Id, Lut>;
  /** Top to bottom as shown: all video tracks first (index 0 is drawn on top of the rest), then audio tracks. */
  tracks: Track[];
  markers: Marker[];
  /** Absent in older projects and until the first subtitle is made. Drawn on top of everything. */
  subtitles?: SubtitleTrack;
}
