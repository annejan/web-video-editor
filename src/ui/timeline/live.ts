import type { Id, Project } from '../../core/types';
import { Value } from './value';

/** What a gesture in progress shows on top of the project. Nothing of it is in the document until the gesture ends. */
export interface Live {
  /** Sets the cursor and stops hover effects. 'blocked' = the clips cannot do that; the hint says why. */
  gesture: 'blocked' | 'move' | 'trim' | 'fade' | 'slip' | 'spacer' | 'band' | 'scrub' | 'drop' | 'marker' | 'height' | 'track' | null;
  /** The project as it will be when the pointer is released. */
  preview: Project | null;
  /** Clips being moved or placed. */
  ghosts: ReadonlySet<Id>;
  /** Frame that an edge has snapped to. */
  snap: number | null;
  /** Rubber band: frames across, pixels of the track area down, and whether it covers the subtitle track. */
  band: { from: number; to: number; top: number; bottom: number; subtitles: boolean } | null;
  /** Beside the pointer, client coordinates. */
  hint: { x: number; y: number; text: string } | null;
  /** Where the razor would cut; trackId null = all tracks. */
  razor: { frame: number; trackId: Id | null } | null;
  /** Where dropped files would start; their length is not known before they are read. */
  dropMark: { frame: number; trackId: Id | null } | null;
  /** While a track header is dragged: the track, and the index it would get. */
  trackMove: { id: Id; to: number } | null;
}

const NONE: ReadonlySet<Id> = new Set();

const REST: Live = {
  gesture: null, preview: null, ghosts: NONE, snap: null, band: null, hint: null, razor: null, dropMark: null, trackMove: null,
};

export const live = new Value<Live>(REST);

export const setLive = (patch: Partial<Live>): void => live.set({ ...live.get(), ...patch });
export const clearLive = (): void => live.set(REST);
