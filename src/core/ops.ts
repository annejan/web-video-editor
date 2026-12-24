import type { Ops } from './contracts';
import * as arrange from './ops/arrange';
import * as place from './ops/place';
import * as project from './ops/project';
import * as properties from './ops/properties';

export { MAX_SPEED, MIN_SPEED } from './ops/arrange';
export { canKeepPitch, clipEnd, findClip, linkedClips, maxClipDuration } from './ops/query';
export type { ClipLocation } from './ops/query';

/**
 * How clips behave together:
 * - Linked clips move, slip and change speed by one common amount, the most that all of them allow. If one is on a
 *   locked track, none of them does. Trimming takes along the partners whose edge is at the same frame.
 * - Shifting whole tracks (ripple, insert, spacer) leaves locked tracks where they are.
 * - Only a new frame rate changes clips on locked tracks: all positions are counted in frames.
 */
export const ops: Ops = {
  createProject: project.createProject,
  setSettings: project.setSettings,
  rename: project.rename,
  addAssets: project.addAssets,
  removeAsset: project.removeAsset,
  addTrack: project.addTrack,
  removeTrack: project.removeTrack,
  updateTrack: project.updateTrack,
  moveTrack: project.moveTrack,
  addMarker: project.addMarker,
  removeMarker: project.removeMarker,
  updateMarker: project.updateMarker,

  placeAsset: place.placeAsset,
  placeTitle: place.placeTitle,
  placeColor: place.placeColor,
  copyClips: place.copyClips,
  pasteClips: place.pasteClips,

  moveClips: arrange.moveClips,
  trimClip: arrange.trimClip,
  slipClip: arrange.slipClip,
  splitAt: arrange.splitAt,
  deleteClips: arrange.deleteClips,
  closeGap: arrange.closeGap,
  insertSpace: arrange.insertSpace,
  setSpeed: arrange.setSpeed,

  setKeepPitch: properties.setKeepPitch,
  updateClip: properties.updateClip,
  setTransition: properties.setTransition,
  addEffect: properties.addEffect,
  removeEffect: properties.removeEffect,
  updateEffect: properties.updateEffect,
  moveEffect: properties.moveEffect,
  setLut: properties.setLut,
  unlinkClips: properties.unlinkClips,
  linkClips: properties.linkClips,
};
