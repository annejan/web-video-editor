import { store } from '../../core/store';
import type { Id, Project } from '../../core/types';
import { withPartners } from '../components/clips';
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

/** With their partners. Subtitles have none. */
export function withLinks(project: Project, ids: readonly Id[]): Id[] {
  const clips = withPartners(project, ids).map((m) => m.clip.id);
  if (!project.subtitles) return clips;
  const wanted = new Set(ids);
  return [...clips, ...project.subtitles.items.filter((s) => wanted.has(s.id)).map((s) => s.id)];
}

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
  const rowEnd = view.row?.getBoundingClientRect().bottom ?? -Infinity;
  /** Tracks that have scrolled away behind the subtitles do not take part. */
  const visible = (y: number) => Math.max(y, view.body?.scrollTop ?? 0);
  const origin = { frame: view.frameAt(ev.clientX), y: visible(view.yAt(ev.clientY)), inRow: ev.clientY < rowEnd };

  beginDrag(ev, {
    autoScroll: 'both',
    move(p) {
      const from = Math.max(0, Math.min(origin.frame, p.frame));
      const to = Math.max(origin.frame, p.frame);
      const y = visible(p.y);
      const top = Math.min(origin.y, y);
      const bottom = Math.max(origin.y, y);
      const inRow = p.clientY < rowEnd;
      const subtitles = origin.inRow || inRow;
      setLive({ gesture: 'band', band: { from, to, top, bottom, subtitles } });
      const layout = layoutTracks(project.tracks, trackHeights.get());
      const hit: Id[] = [];
      project.tracks.forEach((track, i) => {
        if (track.locked || (origin.inRow && inRow) || layout.tops[i]! > bottom || layout.tops[i]! + layout.heights[i]! < top) return;
        for (const clip of track.clips) if (clip.start < to && clip.start + clip.duration > from) hit.push(clip.id);
      });
      if (subtitles && !project.subtitles?.locked) {
        for (const s of project.subtitles?.items ?? []) if (s.start < to && s.start + s.duration > from) hit.push(s.id);
      }
      select([...new Set([...base, ...withLinks(project, hit)])]);
    },
    end: () => {},
    click: onClick,
    cancel: () => {
      if (live.get().gesture === 'band') select(withLinks(store.getState().project, selection));
    },
  });
}
