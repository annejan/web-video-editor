import { useEditor, shallowEqual } from '../useEditor';
import type { EditorState } from '../../core/contracts';
import type { Clip, Id, Project, Track } from '../../core/types';

export interface PlacedClip {
  clip: Clip;
  track: Track;
}

const indexes = new WeakMap<Project, Map<Id, PlacedClip>>();

/** Clips by id. Kept per project version: selectors ask for it 60 times a second during playback. */
export function clipIndex(project: Project): Map<Id, PlacedClip> {
  let index = indexes.get(project);
  if (!index) {
    index = new Map();
    for (const track of project.tracks) for (const clip of track.clips) index.set(clip.id, { clip, track });
    indexes.set(project, index);
  }
  return index;
}

export const findClip = (project: Project, id: Id): PlacedClip | undefined => clipIndex(project).get(id);

/** The given clips and everything linked to them, in timeline order. */
export function withPartners(project: Project, ids: readonly Id[]): PlacedClip[] {
  const index = clipIndex(project);
  const links = new Set(ids.map((id) => index.get(id)?.clip.linkId).filter((l): l is Id => !!l));
  const wanted = new Set(ids);
  return [...index.values()].filter(({ clip }) => wanted.has(clip.id) || (clip.linkId !== null && links.has(clip.linkId)));
}

/** The playhead relative to a clip, kept inside it. */
export const localFrame = (state: EditorState, clip: Clip): number =>
  Math.min(clip.duration - 1, Math.max(0, state.playhead - clip.start));

export interface SelectedGroup {
  video: PlacedClip | null;
  audio: PlacedClip | null;
}

/**
 * What the inspector edits: one clip, or one linked picture and sound. Null for no selection and for
 * several clips, or subtitles too, that do not belong together.
 */
export function selectedGroup({ project, selection }: EditorState): SelectedGroup | null {
  if (last?.project === project && last.selection === selection) return last.group;
  last = { project, selection, group: findGroup(project, selection) };
  return last.group;
}

let last: { project: Project; selection: Id[]; group: SelectedGroup | null } | null = null;

function findGroup(project: Project, selection: Id[]): SelectedGroup | null {
  if (selection.length === 0) return null;
  const members = withPartners(project, selection);
  // Whatever is selected and not a clip is a subtitle, and that belongs to no clip.
  const clips = new Set(members.map((m) => m.clip.id));
  if (selection.some((id) => !clips.has(id))) return null;
  const video = members.filter((m) => m.track.kind === 'video');
  const audio = members.filter((m) => m.track.kind === 'audio');
  if (members.length === 0 || video.length > 1 || audio.length > 1) return null;
  if (video[0] && audio[0] && video[0].clip.linkId !== audio[0].clip.linkId) return null;
  return { video: video[0] ?? null, audio: audio[0] ?? null };
}

const sameGroup = (a: SelectedGroup | null, b: SelectedGroup | null): boolean =>
  a === b || (!!a && !!b && a.video?.clip === b.video?.clip && a.audio?.clip === b.audio?.clip
    && a.video?.track === b.video?.track && a.audio?.track === b.audio?.track);

export const useSelectedGroup = (): SelectedGroup | null => useEditor(selectedGroup, sameGroup);

export const useProjectSettings = () => useEditor((s) => s.project.settings, shallowEqual);
