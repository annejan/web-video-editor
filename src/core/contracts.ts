/** Interfaces between modules. Each module implements its part; nobody reaches past these. */
import type {
  Animated, Asset, BlendMode, Clip, CurvePoint, Easing, EffectInstance, FitMode, Id, Lut, Marker, Project,
  ProjectSettings, Subtitle, SubtitleStyle, TitleStyle, Track, TrackKind, Transition, TransitionType,
} from './types';

/* ---------- core/ops.ts: `export const ops: Ops` ----------
 * Pure functions. Return the SAME project object when nothing changes. They never produce overlapping or
 * unsorted clips, non-integer positions, negative starts, durations below 1 or anything beyond MAX_FRAME, and never
 * touch locked tracks.
 */
export interface Ops {
  createProject(settings?: Partial<ProjectSettings>, name?: string): Project;
  /**
   * Changing fps rescales every frame-based value so that clips stay at the same time. Another size of the frame
   * gives the subtitles letters and margins to match.
   */
  setSettings(p: Project, patch: Partial<ProjectSettings>): Project;
  rename(p: Project, name: string): Project;

  addAssets(p: Project, assets: Asset[]): Project;
  /** Also removes the clips that use it. */
  removeAsset(p: Project, assetId: Id): Project;

  addTrack(p: Project, kind: TrackKind, index?: number): Project;
  removeTrack(p: Project, trackId: Id): Project;
  updateTrack(p: Project, trackId: Id, patch: Partial<Omit<Track, 'id' | 'kind' | 'clips'>>): Project;
  moveTrack(p: Project, trackId: Id, toIndex: number): Project;

  /**
   * Places an asset. Video with sound makes a linked pair on `trackId` and a matching track of the other
   * kind (created if none is free). 'overwrite' trims, splits or removes what is underneath;
   * 'insert' splits at `start` and pushes later clips on all unlocked tracks, and the subtitles, to the right.
   */
  placeAsset(p: Project, a: {
    assetId: Id; trackId: Id | null; start: number; mode: 'overwrite' | 'insert';
    /** Seconds in the source; default the whole asset. Images default to 5 s. */
    sourceIn?: number; sourceOut?: number;
    streams?: 'both' | 'video' | 'audio';
  }): { project: Project; clipIds: Id[] };
  placeTitle(p: Project, a: { trackId: Id | null; start: number; duration?: number; title?: Partial<TitleStyle> }): { project: Project; clipIds: Id[] };
  placeColor(p: Project, a: { trackId: Id | null; start: number; duration?: number; color?: string }): { project: Project; clipIds: Id[] };

  /**
   * Moves clips (and linked partners) by deltaFrames; `trackDelta` applies to clips of the same track kind as
   * `anchorId`, counted in tracks of that kind. Overwrites what is underneath. Clamps so nothing starts before 0.
   * `ids` may include subtitles. Those never overwrite each other: everything then moves to the nearest free place.
   */
  moveClips(p: Project, a: { ids: Id[]; anchorId: Id; deltaFrames: number; trackDelta: number }): Project;
  /** Moves one edge by `delta` frames, clamped to source limits and neighbours. ripple shifts later clips on the same tracks. */
  trimClip(p: Project, a: { id: Id; edge: 'start' | 'end'; delta: number; ripple?: boolean }): Project;
  /** Slips the source under a clip without moving it. A positive delta brings in what comes later in the clip. */
  slipClip(p: Project, a: { id: Id; delta: number }): Project;
  /** Splits every given clip or subtitle (default: every clip on unlocked tracks) crossing `frame`, linked partners too. */
  splitAt(p: Project, a: { frame: number; ids?: Id[] }): Project;
  /** Clips and subtitles. ripple closes the gaps that clips leave behind on the tracks concerned. */
  deleteClips(p: Project, a: { ids: Id[]; ripple?: boolean }): Project;
  /** Removes the empty space at `frame` on one track. */
  closeGap(p: Project, a: { trackId: Id; frame: number }): Project;
  /**
   * Spacer tool: shifts all clips and subtitles starting at or after `frame` on unlocked tracks; negative clamps at the
   * tightest gap. `trackId` limits it to one track; SUBTITLES stands for the subtitle track.
   */
  insertSpace(p: Project, a: { frame: number; delta: number; trackId?: Id }): Project;
  /**
   * Copies of clips and subtitles with new ids; paste keeps relative tracks and times with the earliest at `frame`.
   * `clipIds` then has the subtitles too. Subtitles without clips go to the first free place from there on.
   */
  copyClips(p: Project, ids: Id[]): ClipboardData;
  pasteClips(p: Project, a: { data: ClipboardData; frame: number }): { project: Project; clipIds: Id[] };
  /** Removes the link between clips; `link` gives them one common linkId. */
  unlinkClips(p: Project, ids: Id[]): Project;
  linkClips(p: Project, ids: Id[]): Project;
  /** Keeps the source range, so duration changes; linked partners follow. Does nothing when there is no room for that before the next clip. */
  setSpeed(p: Project, a: { id: Id; speed: number; /** Default: as it was. */ keepPitch?: boolean }): Project;
  /** Whether the sound keeps its pitch at another speed; linked partners follow. */
  setKeepPitch(p: Project, a: { id: Id; keepPitch: boolean }): Project;
  /**
   * Plays the same part of the source in the other direction; linked partners follow. The parts of a group swap places,
   * so that picture and sound stay together. Does nothing when another clip is in the way of that.
   */
  setReversed(p: Project, a: { id: Id; reversed: boolean }): Project;
  /**
   * Puts in a still of a clip's picture at `frame`, with the look that the clip has there, and pushes everything later
   * on all unlocked tracks to the right, as 'insert' does. `frame` can also be the clip's end, to hold its last picture.
   */
  freezeFrame(p: Project, a: { id: Id; frame: number; /** Frames; default 2 s. */ duration?: number }): { project: Project; clipIds: Id[] };
  updateClip(p: Project, id: Id, fn: (clip: Clip) => Clip): Project;

  setTransition(p: Project, id: Id, t: Transition | null): Project;
  addEffect(p: Project, clipId: Id, type: string): Project;
  removeEffect(p: Project, clipId: Id, effectId: Id): Project;
  updateEffect(p: Project, clipId: Id, effectId: Id, fn: (e: EffectInstance) => EffectInstance): Project;
  moveEffect(p: Project, clipId: Id, effectId: Id, toIndex: number): Project;
  /**
   * Gives an effect a look-up table, or none. A table that the project has already is not stored again, and one that no
   * clip uses any more leaves the project with the operation that made it so. Does nothing when there is no room, see hasRoomForLut().
   */
  setLut(p: Project, clipId: Id, effectId: Id, lut: Lut | null): Project;

  addMarker(p: Project, frame: number, name?: string): Project;
  removeMarker(p: Project, id: Id): Project;
  updateMarker(p: Project, id: Id, patch: Partial<Omit<Marker, 'id'>>): Project;

  /** Up to the next subtitle at most; 3 s by default. `id` is null where there is one already, or on a locked track. */
  addSubtitle(p: Project, a: { start: number; duration?: number; text?: string }): { project: Project; id: Id | null };
  /**
   * Many at once, e.g. from a file; what overlaps is shortened. With `replace` they take the place of all that are there,
   * else they get the room that is free. `count` tells how many found a place.
   */
  addSubtitles(p: Project, a: { items: Omit<Subtitle, 'id'>[]; replace: boolean }): { project: Project; count: number };
  setSubtitleText(p: Project, id: Id, text: string): Project;
  /** Moves one edge by `delta` frames, up to the neighbour. */
  trimSubtitle(p: Project, a: { id: Id; edge: 'start' | 'end'; delta: number }): Project;
  /** Makes one of a subtitle and the next. */
  joinSubtitles(p: Project, id: Id): Project;
  setSubtitleStyle(p: Project, patch: Partial<SubtitleStyle>): Project;
  setSubtitleTrack(p: Project, patch: { hidden?: boolean; locked?: boolean }): Project;
}

export interface ClipboardData {
  items: { clip: Clip; trackKind: TrackKind; trackOffset: number }[];
  subtitles?: Omit<Subtitle, 'id'>[];
  /** The look-up tables of these clips: the project may have lost them by the time of the paste. */
  luts?: Record<Id, Lut>;
}

/* ---------- core/evaluate.ts ---------- */

/** `evalAnimated(a, frame)`, `setAnimated(a, frame, value)`: adds or changes the keyframe at `frame` if a has keyframes, else sets value. */
export type EvalAnimated = (a: Animated, frame: number) => number;
export type EaseFn = (e: Easing, t: number) => number;

/** One clip's picture at one moment, all animation resolved to numbers. */
export interface SceneLayer {
  clipId: Id;
  /** Unique per layer in a scene; the key of the frames map given to the compositor, and the decoder's stream key. */
  key: string;
  content:
    | {
      kind: 'media'; assetId: Id; sourceTime: number; still: boolean;
      /** Seconds from this picture to that of the next frame; negative when it plays backwards, 0 for a freeze frame. */
      step?: number;
    }
    | { kind: 'title'; title: TitleStyle }
    /** The compositor divides the lines and works out the place, because that takes the font. */
    | { kind: 'subtitle'; text: string; style: SubtitleStyle }
    | { kind: 'color'; color: string };
  x: number;
  y: number;
  scale: number;
  rotation: number;
  /** Includes fades. */
  opacity: number;
  fit: FitMode;
  blend: BlendMode;
  /** Enabled video effects only, in order. */
  effects: {
    type: string; params: Record<string, number>; colors: Record<string, string>;
    /** The same objects as in the project, so that they can serve as keys. */
    curves?: Record<string, CurvePoint[]>; lut?: Lut;
  }[];
}

export type SceneNode =
  | { kind: 'layer'; layer: SceneLayer }
  | { kind: 'transition'; type: TransitionType; /** 0..1 */ progress: number; from: SceneLayer | null; to: SceneLayer };

export interface Scene {
  frame: number;
  width: number;
  height: number;
  background: string;
  /** Bottom to top. */
  nodes: SceneNode[];
}
// export function evaluateScene(project: Project, frame: number): Scene
//   sourceTime is sampled a quarter of a project frame after the frame's start in the source: container time stamps are
//   rounded. So a reversed clip shows exactly the pictures that it shows forwards.
// export function projectDuration(project: Project): number   // frames, end of the last clip; subtitles do not count
// export function contentEnd(project: Project): number        // frames, end of the last clip or subtitle

export interface GainPoint {
  /** Timeline seconds. */
  time: number;
  gain: number;
}

/** One stretch of source audio on the timeline. Transitions become overlapping segments with equal-power ramps. */
export interface AudioSegment {
  key: string;
  clipId: Id;
  trackId: Id;
  assetId: Id;
  /** Timeline seconds. */
  start: number;
  end: number;
  /** Source seconds at `start`. A reversed segment goes back from there. */
  sourceIn: number;
  speed: number;
  reversed?: boolean;
  /** The pitch stays the same although the speed is not 1. */
  keepPitch: boolean;
  /** Volume keyframes × fades × crossfade, sampled densely enough for linear ramps. Track volume not included. */
  gain: GainPoint[];
  pan: GainPoint[];
  /** Enabled audio effects; params keep their animation, frames relative to clipStartFrame. */
  effects: EffectInstance[];
  clipStartFrame: number;
}
// export function evaluateAudio(project: Project): AudioSegment[]   // muted and non-solo tracks left out

/* ---------- core/store.ts: `createStore(): EditorStore`, `export const store`, `useEditor(selector)` in ui/useEditor.ts ---------- */

export type Tool = 'select' | 'razor' | 'spacer' | 'slip';

export interface EditorState {
  project: Project;
  /** Ids of clips and subtitles. */
  selection: Id[];
  /** Frame. */
  playhead: number;
  tool: Tool;
  snapping: boolean;
  /** Timeline zoom in CSS pixels per frame. */
  zoom: number;
  /** Which monitor has the keyboard. */
  activeMonitor: 'clip' | 'project';
  /** Asset open in the clip monitor, and its marks in source seconds. */
  clipMonitor: { assetId: Id | null; in: number | null; out: number | null };
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
}

export interface EditorStore {
  getState(): EditorState;
  subscribe(fn: () => void): () => void;
  /**
   * Changes the project as one undo step. Calls in a row with the same coalesceKey become one step, until
   * `endCoalesce()` or another edit. No step if fn returns the same object.
   */
  edit(label: string, fn: (p: Project) => Project, coalesceKey?: string): void;
  endCoalesce(): void;
  undo(): void;
  redo(): void;
  /** Non-undoable view state. */
  set(patch: Partial<Pick<EditorState, 'selection' | 'playhead' | 'tool' | 'snapping' | 'zoom' | 'activeMonitor' | 'clipMonitor'>>): void;
  /** Replaces the project and clears history. */
  load(project: Project): void;
}

/* ---------- media/index.ts: `export const media: MediaService` ---------- */

export type AssetStatus = 'ready' | 'loading' | 'needs-permission' | 'missing' | 'error';

/** A stretch of a file, in source seconds, that cannot be decoded although the rest can. */
export interface Damage {
  stream: 'picture' | 'sound';
  from: number;
  /** Infinity: to the end. */
  to: number;
}

export interface ImportItem {
  file: File;
  /** Chromium: kept in IndexedDB so the file is reopened after a reload without copying it. Without it the file is copied to OPFS. */
  handle?: FileSystemFileHandle;
}

export interface Waveform {
  /** Peaks per second of source. */
  rate: number;
  /** Absolute peak 0..1 over all channels, one per bucket. Fills progressively; `done` tells when it is complete. */
  peaks: Float32Array;
  filled: number;
  done: boolean;
}

export interface MediaService {
  /** Never rejects for one bad file: it is reported in `errors`. */
  importFiles(items: ImportItem[], onProgress?: (done: number, total: number) => void): Promise<{ assets: Asset[]; errors: { name: string; message: string }[] }>;
  /**
   * Takes over a recording that the editor made. `stored` is its file in the browser's own file system, which is moved
   * rather than copied. Rejects when it cannot be read. When there is no room for it, the asset has a problem() and
   * goes on using `file`, which must then stay where it is.
   *
   * `enter` puts the asset into the project, and tells whether that project is stored now. The file is touched only
   * after that: one that no stored project knows about counts as left over, and is deleted when the page starts again.
   */
  addRecording(file: File, stored: FileSystemFileHandle | null, enter: (asset: Asset) => Promise<boolean>): Promise<Asset>;
  /** Gives a recorded asset its file back, and copies it. As with addRecording(), there is a problem() without room for it. */
  keepRecording(asset: Asset, file: File): Promise<void>;
  /** The file behind an asset, to save a copy of it. Null if it is not there. */
  file(assetId: Id): Promise<File | null>;
  /** Opens the native picker where available, else an <input type=file>. Empty if cancelled. */
  pickFiles(): Promise<ImportItem[]>;
  /** From a drop event. Call synchronously in the handler. */
  itemsFromDrop(dt: DataTransfer): Promise<ImportItem[]>;
  /** After loading a project: finds the files again. */
  restore(assets: Asset[]): Promise<void>;
  /** Needs a user gesture. Asks again for access to files with status 'needs-permission'. */
  requestPermissions(): Promise<void>;
  /** Matches by name and size first, then by name. Returns the ids that were relinked. */
  relink(assets: Asset[], items: ImportItem[]): Promise<Id[]>;
  /** Forgets the file, its handle and its OPFS copy. */
  forget(assetId: Id): Promise<void>;
  status(assetId: Id): AssetStatus;
  /**
   * What is wrong with this asset, as a sentence for the user; null if nothing is. Also set while the status is 'ready',
   * e.g. when there was no room to keep a copy, so the file must be chosen again after a reload.
   */
  problem(assetId: Id): string | null;
  /** What was found to be damaged so far. The status stays 'ready', because the rest of the file can be used. */
  damage(assetId: Id): readonly Damage[];
  /** Called on any status, thumbnail or waveform change. */
  subscribe(fn: () => void): () => void;
  /** Cached, low-priority. Do not close the bitmap. */
  thumbnail(assetId: Id, sourceTime: number, height: number): Promise<ImageBitmap | null>;
  /** Starts the analysis on first call; null while nothing is there yet or without audio. Cached in IndexedDB. */
  waveform(assetId: Id): Waveform | null;
  createFrameSource(): FrameSource;
  openAudio(assetId: Id): Promise<AudioReader | null>;
  /** The small copy of a video for the preview; null if it has none that is complete. proxy/index.ts makes them. */
  proxy(assetId: Id): ProxyFacts | null;
  removeProxy(assetId: Id): Promise<void>;
  /** The general switch: whether previews use proxies at all. On to begin with. */
  useProxies(on: boolean): void;
  /** Whether requests with `preview` get this asset's pictures from its proxy. */
  usesProxy(assetId: Id): boolean;
}

export interface ProxyFacts {
  bytes: number;
}

export interface DecodedFrame {
  /** Upright picture: rotation already applied, or reported in `rotation` for the compositor to apply. */
  image: VideoFrame | ImageBitmap | OffscreenCanvas;
  /** Display size after rotation. */
  width: number;
  height: number;
  rotation: 0 | 90 | 180 | 270;
  /** Source seconds. Same value and same stream = same picture: no new texture upload needed. */
  timestamp: number;
  /** Not the picture that was asked for, but one close by: decoding cannot keep up with `Pace.live`. */
  standIn?: boolean;
  /** The right picture, but from the proxy. `width` and `height` are those of the original all the same. */
  proxy?: boolean;
}

/** What the requests on a stream will be like, so that the right pictures are decoded ahead. */
export interface Pace {
  /** Source seconds from one request to the next; negative when going backwards. */
  step: number;
  /**
   * Source seconds per second of real time, for playback: a picture from close by is then better than a late one.
   * 0 while playback is only expected. Without it, as in an export, or at 0 every picture is the right one.
   */
  live?: number;
}

/** Decodes pictures for one consumer (project monitor, clip monitor, exporter). */
export interface FrameSource {
  /**
   * The picture shown at `time`. Going forward in small steps on one streamKey is a sequential decode and fast;
   * jumps reseek. Before the first picture gives the first, past the end gives the last. The frame belongs to the source and
   * stays valid until a later get() on the same streamKey has given its frame, release() or dispose(). Never close it.
   * Overlapping get() calls on one streamKey run in order; with `latestOnly`, waiting ones that were overtaken give null.
   * Aborting `hurry` ends a long wait: the source then gives the nearest picture it has come across so far.
   *
   * With `preview` the picture may come from the asset's proxy. Without it, it is always that of the original. The two do
   * not wait for each other: a picture of the original that is under way when a preview is asked for is given up.
   */
  get(req: {
    assetId: Id; streamKey: string; time: number; latestOnly?: boolean; hurry?: AbortSignal; pace?: Pace; preview?: boolean;
  }): Promise<DecodedFrame | null>;
  /** Opens a stream ahead of a cut so that its first get() is immediate. */
  prepare(req: { assetId: Id; streamKey: string; time: number; pace?: Pace; preview?: boolean }): void;
  /** Closes every stream whose key is not listed. */
  retain(streamKeys: ReadonlySet<string>): void;
  dispose(): void;
}

export interface AudioReader {
  /** Decoded audio covering [start, end) in source seconds, in order. Buffers may begin before start or stop after end. */
  read(start: number, end: number, signal?: AbortSignal): AsyncIterable<{ buffer: AudioBuffer; timestamp: number }>;
  dispose(): void;
}

/* ---------- render/index.ts: `createCompositor(canvas): Compositor` ---------- */

/** A finished picture on a reduced grid. Every pixel has the exact colour of a pixel of the original. */
export interface PictureSample {
  width: number;
  height: number;
  /** RGBA, the top row first. Belongs to the listener. */
  pixels: Uint8Array<ArrayBuffer>;
}
export type PictureListener = (sample: PictureSample) => void;

export interface Compositor {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  /** Output pixels; may be smaller than the project for preview. Scene coordinates scale along. */
  setSize(width: number, height: number): void;
  /**
   * Draws synchronously. A media layer without a frame is skipped. `upcoming` are still images that later renders will
   * need, by asset id and the most urgent first: a large photo goes to the graphics card bit by bit, not at the cut.
   */
  render(scene: Scene, frames: ReadonlyMap<string, DecodedFrame>, upcoming?: ReadonlyMap<Id, DecodedFrame>): void;
  /**
   * True while the browser has taken the graphics context away: render() then draws nothing. The compositor recovers
   * by itself and redraws its last scene; the exporter must not encode while this is true.
   */
  readonly contextLost: boolean;
  /**
   * From now on hands over every finished picture, made smaller, until it is called with null. When pictures come faster
   * than they can be read back from the graphics card some are left out, but never the last one.
   */
  watch(listener: PictureListener | null): void;
  dispose(): void;
}

/* ---------- playback/index.ts: `createPlayer(deps): Player` ---------- */

export interface PlayerState {
  playing: boolean;
  /** 1, 2, 4, or negative; sound only at 1. */
  rate: number;
  frame: number;
  /** Frames skipped since play(). */
  dropped: number;
}

export interface Player {
  attach(canvas: HTMLCanvasElement | null): void;
  /** The preview's scale of project resolution: 1, 0.5, 0.25. */
  setQuality(scale: number): void;
  play(rate?: number): Promise<void>;
  pause(): void;
  toggle(): void;
  seek(frame: number): void;
  /** Redraws the current frame, e.g. after an edit. Coalesced. */
  refresh(): void;
  /**
   * Shows the project with a change that is not an edit, e.g. without an effect, until it is called with null.
   * Resolves when that has been drawn.
   */
  preview(change: ((p: Project) => Project) | null): Promise<void>;
  /** Hands over what the monitor shows, see Compositor.watch(). Draws the current frame again to begin with. */
  watch(listener: PictureListener | null): void;
  getState(): PlayerState;
  /**
   * Timeline seconds that are `heard` and seen at this moment, finer than the frame, and those `sent` to the sound output
   * so far. The first has the output's delay in it, which browsers guess anew all the time; the second is even, and
   * tells how fast the output runs. Null while nothing plays.
   */
  position(): { heard: number; sent: number } | null;
  /**
   * For recording along with the project: until it is called with null, playback goes on past the last clip, also of an
   * empty timeline, and gives no sound if `silent`.
   */
  setRecording(mode: { silent: boolean } | null): void;
  subscribe(fn: () => void): () => void;
  /** Current output peaks 0..1, for the meters. */
  levels(): [number, number];
  setVolume(v: number): void;
  dispose(): void;
}
// The project player is driven by the store: it follows `playhead` when the user scrubs and writes it while playing.
// playback/clip-player.ts: `createClipPlayer(deps): ClipPlayer`, the same transport for one asset, positions in source seconds.
export interface ClipPlayer {
  attach(canvas: HTMLCanvasElement | null): void;
  open(asset: Asset | null): void;
  play(rate?: number): Promise<void>;
  pause(): void;
  toggle(): void;
  seek(seconds: number): void;
  getState(): { playing: boolean; rate: number; time: number; duration: number };
  subscribe(fn: () => void): () => void;
  dispose(): void;
}

/* ---------- export/index.ts ---------- */

export type ExportContainer = 'mp4' | 'webm' | 'mov' | 'mkv' | 'wav' | 'mp3' | 'ogg';

export interface ExportOptions {
  container: ExportContainer;
  /** null = no picture. */
  video: { codec: 'avc' | 'hevc' | 'vp9' | 'av1' | 'vp8'; width: number; height: number; bitrate: number } | null;
  audio: { codec: 'aac' | 'opus' | 'mp3' | 'pcm-s16'; bitrate: number } | null;
  /** Frames; default the whole timeline. */
  range?: { from: number; to: number };
  /** In the picture (default), as a track that players can switch on, or left out. */
  subtitles?: 'picture' | 'track' | 'none';
  /**
   * Brings the whole mix to a loudness, in LUFS, with one and the same volume for all of it: less than wanted where
   * its peaks would go over −1 dBTP. `measured` saves measuring the same part again.
   */
  normalise?: { target: number; measured?: MixLoudness };
}

/** Integrated loudness in LUFS and true peak in dBTP; −Infinity for silence. */
export interface MixLoudness {
  integrated: number;
  truePeak: number;
}

export interface ExportProgress {
  phase: 'preparing' | 'measuring' | 'rendering' | 'finalising';
  frame: number;
  totalFrames: number;
  /** Encoded frames per second. */
  speed: number;
}

export interface ExportResult {
  file: File | null;
  bytes: number;
  /** Only with `normalise`: what the mix was, and what it is in the file. */
  loudness?: { before: MixLoudness; after: MixLoudness };
}

export interface ExportJob {
  /** Rejects with an AbortError after cancel(). `file` is null when it was written straight to the user's chosen file. */
  done: Promise<ExportResult>;
  cancel(): void;
}

export interface ExportCapabilities {
  /** Codecs this browser can encode, per container, at the given size; `subtitles`: it can hold a track of them. */
  containers: {
    container: ExportContainer;
    video: NonNullable<ExportOptions['video']>['codec'][];
    audio: NonNullable<ExportOptions['audio']>['codec'][];
    subtitles: boolean;
  }[];
}
// export function exportCapabilities(width: number, height: number): Promise<ExportCapabilities>
// export function startExport(project: Project, options: ExportOptions, sink: FileSystemFileHandle | null, onProgress: (p: ExportProgress) => void): ExportJob
// export function measureExport(project, options, onProgress: (share: number) => void, signal): Promise<MixLoudness>
//   sink null: writes to a temporary OPFS file (falls back to memory) and returns it as `file`.

/* ---------- persist/index.ts ---------- */
// export function autosave(store, onError?): () => void              // debounced to IndexedDB, flushes on pagehide/visibilitychange
// export const unsavedProjects: { get(): readonly Project[]; subscribe(fn) }   // what the browser refused to store; kept and tried again
// export function claimProject(id: Id): Promise<boolean>             // false: open in another tab. autosave() claims what is opened
// export function releaseProject(id: Id): void                       // autosave() does it once a closed project is stored
// export function openElsewhere(): Promise<Set<Id>>                  // projects that other tabs have open
// export function loadLast(): Promise<Project | null>                // claims it; ProjectBusyError, DamagedProjectError
// export function listProjects(): Promise<{ id: Id; name: string; modified: number; busy: boolean }[]>
// export function openProject(id: Id): Promise<Project | null>       // DamagedProjectError when it cannot be read
// export function storedFile(id: Id): Promise<File | null>           // what is stored, also when it is damaged
// export function deleteProject(id: Id): Promise<void>               // ProjectBusyError when another tab has it open
// export function sameProject(a: Project, b: Project): boolean
// export function toFile(project: Project, files?): File             // <name>.vidr.json; `files` tells where its media are in a bundle
// export function fromFile(file: File): Promise<Project>             // validates everything; throws with a readable message
// export function readProject(file: Blob): Promise<{ project, files }>  // the same, with where its media are in a bundle

/* ---------- bundle/index.ts: a project and its media in one ZIP file ---------- */
// export function checkFiles(project: Project): Promise<CheckedFile[]>  // which files can be read now, and which were changed
// export function saveBundle(request: SaveRequest): Promise<{ file: File | null; bytes: number }>   // rejects with an AbortError after request.signal
// export function readBundle(archive: Blob): Promise<Bundle>         // checks everything but the content of the media; ZipError
// export function unpackBundle(bundle: Bundle, options): Promise<Unpacked>   // the media go into the browser's storage: all of them or none
