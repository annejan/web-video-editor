import type { Ops } from './contracts';
import * as arrange from './ops/arrange';
import * as place from './ops/place';
import * as project from './ops/project';
import * as properties from './ops/properties';
import * as subtitles from './ops/subtitles';
import * as time from './ops/time';

export { MAX_SPEED, MIN_SPEED } from './ops/arrange';
export { canKeepPitch, clipEnd, findClip, isStill, linkedClips, maxClipDuration, sourceRange } from './ops/query';
export { freezableAt } from './ops/time';
export type { ClipLocation } from './ops/query';

/**
 * How clips behave together:
 * - Linked clips move, slip, reverse and change speed by one common amount, the most that all of them allow. If one is on a
 *   locked track, none of them does. Trimming takes along the partners whose edge is at the same frame.
 * - Shifting whole tracks (ripple, insert, spacer) leaves locked tracks where they are.
 * - Subtitles go along with what is shifted, see `ops/subtitle-time.ts`. They give way to each other, never overwrite.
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

  setReversed: time.setReversed,
  freezeFrame: time.freezeFrame,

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

  addSubtitle: subtitles.addSubtitle,
  addSubtitles: subtitles.addSubtitles,
  setSubtitleText: subtitles.setSubtitleText,
  trimSubtitle: subtitles.trimSubtitle,
  joinSubtitles: subtitles.joinSubtitles,
  setSubtitleStyle: subtitles.setSubtitleStyle,
  setSubtitleTrack: subtitles.setSubtitleTrack,
};
