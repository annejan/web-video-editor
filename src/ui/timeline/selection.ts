import { store } from '../../core/store';
import type { Id, Project } from '../../core/types';
import { clipIndex, withPartners } from '../components/clips';
import { layoutTracks, trackHeights } from './layout';
import { live, setLive } from './live';
import { beginDrag } from './pointer';
import { view } from './view';

const sameSet = (a: readonly Id[], b: readonly Id[]): boolean => {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
};

export function select(ids: readonly Id[]): void {
  const { selection } = store.getState();
  if (!sameSet(selection, ids)) store.set({ selection: [...ids] });
}

export const withLinks = (project: Project, ids: readonly Id[]): Id[] => withPartners(project, ids).map((m) => m.clip.id);

export interface Modifiers {
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/**
 * Selects for a press on a clip and tells what a release without movement should still do. A press on a clip
 * that is already selected must leave the group alone, because it may be the start of a drag of that group.
 */
export function pressClip(id: Id, mods: Modifiers): () => void {
  const { project, selection } = store.getState();
  const selected = selection.includes(id);
  if (mods.ctrlKey || mods.metaKey) {
    if (selected) return () => select(selection.filter((s) => s !== id));
    select([...selection, id]);
    return () => {};
  }
  if (mods.altKey) {
    select([id]);
    return () => {};
  }
  const group = withLinks(project, [id]);
  if (mods.shiftKey) {
    if (selected) return () => select(selection.filter((s) => !group.includes(s)));
    select([...new Set([...selection, ...group])]);
    return () => {};
  }
  if (!selected) {
    select(group);
    return () => {};
  }
  return () => select(group);
}

/** Selects what the band touches. `onClick` runs when it was only a click. */
export function bandGesture(ev: PointerEvent, onClick: () => void): void {
  const { project, selection } = store.getState();
  const add = ev.shiftKey || ev.ctrlKey || ev.metaKey;
  const base = add ? selection : [];
  const origin = { frame: view.frameAt(ev.clientX), y: view.yAt(ev.clientY) };

  beginDrag(ev, {
    autoScroll: 'both',
    move(p) {
      const from = Math.max(0, Math.min(origin.frame, p.frame));
      const to = Math.max(origin.frame, p.frame);
      const top = Math.min(origin.y, p.y);
      const bottom = Math.max(origin.y, p.y);
      setLive({ gesture: 'band', band: { from, to, top, bottom } });
      const layout = layoutTracks(project.tracks, trackHeights.get());
      const hit: Id[] = [];
      project.tracks.forEach((track, i) => {
        if (track.locked || layout.tops[i]! > bottom || layout.tops[i]! + layout.heights[i]! < top) return;
        for (const clip of track.clips) if (clip.start < to && clip.start + clip.duration > from) hit.push(clip.id);
      });
      select([...new Set([...base, ...withLinks(project, hit)])]);
    },
    end: () => {},
    click: onClick,
    cancel: () => {
      if (live.get().gesture === 'band') select(selection.filter((id) => clipIndex(store.getState().project).has(id)));
    },
  });
}
