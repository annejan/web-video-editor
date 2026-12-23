import { evalAnimated } from '../../core/animated';
import type { Clip, Id, Project } from '../../core/types';
import { measureTitle } from '../../render';
import { fitBox, type Size } from '../../render/geometry';

/** Where a clip's picture lies in the frame, in project pixels. */
export interface PictureBox {
  /** Centre. */
  cx: number;
  cy: number;
  width: number;
  height: number;
  /** Degrees, clockwise. */
  rotation: number;
}

/** Size at scale 1. */
function baseSize(project: Project, clip: Clip): Size {
  const { width, height } = project.settings;
  if (clip.kind === 'title') return measureTitle(clip.title);
  const natural = clip.kind === 'media' ? project.assets[clip.assetId]?.video : null;
  return fitBox(natural?.width && natural.height ? natural : { width, height }, clip.fit, { width, height });
}

export function pictureBox(project: Project, clip: Clip, localFrame: number): PictureBox {
  const { x, y, scale, rotation } = clip.transform;
  const size = baseSize(project, clip);
  const s = evalAnimated(scale, localFrame);
  return {
    cx: project.settings.width / 2 + evalAnimated(x, localFrame),
    cy: project.settings.height / 2 + evalAnimated(y, localFrame),
    width: size.width * s,
    height: size.height * s,
    rotation: evalAnimated(rotation, localFrame),
  };
}

function contains(box: PictureBox, px: number, py: number): boolean {
  const angle = (-box.rotation * Math.PI) / 180;
  const dx = px - box.cx;
  const dy = py - box.cy;
  return Math.abs(dx * Math.cos(angle) - dy * Math.sin(angle)) <= box.width / 2
    && Math.abs(dx * Math.sin(angle) + dy * Math.cos(angle)) <= box.height / 2;
}

/** The topmost clip under a point of the picture. */
export function clipAtPoint(project: Project, playhead: number, x: number, y: number): Id | null {
  for (const track of project.tracks) {
    if (track.kind !== 'video' || track.hidden || track.locked) continue;
    const clip = track.clips.find((c) => c.start <= playhead && playhead < c.start + c.duration);
    if (clip && contains(pictureBox(project, clip, playhead - clip.start), x, y)) return clip.id;
  }
  return null;
}
