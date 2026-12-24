import { isStill, ops } from '../../core/ops';
import { store } from '../../core/store';
import { SUBTITLES } from '../../core/subtitles';
import { formatTimecode } from '../../core/time';
import type { Clip, Id, Project, Track } from '../../core/types';
import { withPartners } from '../components/clips';
import type { PlacedClip } from '../components/clips';
import { layoutTracks, nearestTrackIndex, trackHeights } from './layout';
import { setLive } from './live';
import { beginDrag, commit } from './pointer';
import type { DragPoint } from './pointer';
import { createSnapper, signedTimecode } from './snapping';
import { view } from './view';

const hintAt = (p: DragPoint, text: string) => ({ x: p.clientX, y: p.clientY, text });
const ids = (placed: PlacedClip[]): Id[] => placed.map((m) => m.clip.id);
const clipOf = (project: Project, id: Id): Clip | undefined => {
  for (const track of project.tracks) for (const clip of track.clips) if (clip.id === id) return clip;
  return undefined;
};

/** Position of a track among those of its kind. */
const rankOf = (project: Project, track: Track): number =>
  project.tracks.filter((t) => t.kind === track.kind).findIndex((t) => t.id === track.id);

const isHeld = (m: PlacedClip): boolean => m.track.locked && m.clip.linkId !== null;

/** Says why linked clips stay where they are: one of them is on a locked track. Null when nothing holds them. */
function whyHeld(group: readonly PlacedClip[]): string | null {
  const holder = group.find(isHeld);
  return holder ? `Linked ${holder.track.kind === 'audio' ? 'sound' : 'picture'} on ${holder.track.name} is locked` : null;
}

const showHeld = (p: DragPoint, why: string): void => setLive({ gesture: 'blocked', hint: hintAt(p, why) });

/** Moves the selection, or the one clip that is not in it. */
export function moveGesture(ev: PointerEvent, anchor: PlacedClip, moving: Id[], onClick: () => void): void {
  const { project } = store.getState();
  const fps = project.settings.fps;
  const group = withPartners(project, moving);
  // The same clips as `ops.moveClips` takes: a locked track holds its clips and everything linked to them.
  const heldLinks = new Set(group.filter(isHeld).map((m) => m.clip.linkId));
  const members = group.filter((m) => !m.track.locked && !heldLinks.has(m.clip.linkId));
  const held = whyHeld(group);
  const chosen = new Set(moving);
  // Subtitles have no links and no other track: they only add their times.
  const subtitles = project.subtitles && !project.subtitles.locked ? project.subtitles.items.filter((s) => chosen.has(s.id)) : [];
  const moved = [...ids(members), ...subtitles.map((s) => s.id)];
  const ghosts = new Set(moved);
  const spans = [...members.map((m) => m.clip), ...subtitles];
  const edges = spans.flatMap((s) => [s.start, s.start + s.duration]);
  const snap = createSnapper(project, moved);
  const layout = layoutTracks(project.tracks, trackHeights.get());
  const sameKind = project.tracks.filter((t) => t.kind === anchor.track.kind);
  const anchorRank = rankOf(project, anchor.track);
  const ranks = members.filter((m) => m.track.kind === anchor.track.kind).map((m) => rankOf(project, m.track));
  const lowest = -Math.min(...ranks);
  const highest = sameKind.length - 1 - Math.max(...ranks);
  const earliest = Math.min(...spans.map((s) => s.start));
  let trackDelta = 0;
  let result = project;

  const wantedTrackDelta = (y: number): number => {
    if (ranks.length === 0) return 0;
    const target = project.tracks[nearestTrackIndex(layout, y)];
    if (!target) return trackDelta;
    // Above the audio tracks is video: a sound dragged there stays on the first audio track, and the reverse.
    const rank = target.kind === anchor.track.kind ? rankOf(project, target) : anchor.track.kind === 'video' ? sameKind.length - 1 : 0;
    const wanted = Math.min(highest, Math.max(lowest, rank - anchorRank));
    const blocked = members.some((m) => m.track.kind === anchor.track.kind && sameKind[rankOf(project, m.track) + wanted]?.locked);
    return blocked ? trackDelta : wanted;
  };

  beginDrag(ev, {
    autoScroll: 'both',
    click: onClick,
    move(p) {
      if (held && members.length === 0) return showHeld(p, held);
      trackDelta = wantedTrackDelta(p.y);
      const snapped = snap(edges, Math.max(p.delta, -earliest));
      const deltaFrames = Math.max(Math.round(snapped.delta), -earliest);
      result = ops.moveClips(project, { ids: moved, anchorId: anchor.clip.id, deltaFrames, trackDelta });
      const start = clipOf(result, anchor.clip.id)?.start ?? anchor.clip.start;
      setLive({
        gesture: 'move', preview: result, ghosts, snap: snapped.snappedTo,
        hint: hintAt(p, `${formatTimecode(start, fps)}  ${signedTimecode(start - anchor.clip.start, fps)}${held ? `\n${held}` : ''}`),
      });
    },
    end: () => commit(moved.length > 1 ? 'Move clips' : 'Move clip', project, result),
  });
}

/** Moves one edge; Shift makes the later clips on the track follow. */
export function trimGesture(ev: PointerEvent, { clip }: PlacedClip, edge: 'start' | 'end'): void {
  const { project } = store.getState();
  const fps = project.settings.fps;
  const edgeOf = (c: Clip) => (edge === 'start' ? c.start : c.start + c.duration);
  const at = edgeOf(clip);
  const group = withPartners(project, [clip.id]);
  const members = ids(group);
  const ghosts = new Set(members);
  // Partners that begin or end elsewhere are not trimmed along.
  const held = whyHeld(group.filter((m) => edgeOf(m.clip) === at));
  const snap = createSnapper(project, members);
  let result = project;
  let ripple = false;

  beginDrag(ev, {
    autoScroll: 'x',
    threshold: 2,
    move(p) {
      if (held) return showHeld(p, held);
      ripple = p.shift;
      const snapped = snap([at], p.delta);
      const delta = Math.round(snapped.delta);
      result = ops.trimClip(project, { id: clip.id, edge, delta, ripple });
      const after = clipOf(result, clip.id) ?? clip;
      const edgeNow = edgeOf(after);
      setLive({
        gesture: 'trim', preview: result, ghosts,
        // The clip may have stopped short of the snap point, at the end of its source.
        snap: snapped.snappedTo !== null && edgeNow === snapped.snappedTo ? snapped.snappedTo : null,
        hint: hintAt(p, `${formatTimecode(after.duration, fps)}  ${signedTimecode(after.duration - clip.duration, fps)}${ripple ? '  ripple' : ''}`),
      });
    },
    end: () => commit(ripple ? 'Ripple trim' : 'Trim clip', project, result),
  });
}

export function fadeGesture(ev: PointerEvent, { clip }: PlacedClip, side: 'in' | 'out'): void {
  const { project } = store.getState();
  const fps = project.settings.fps;
  const original = side === 'in' ? clip.fadeIn : clip.fadeOut;
  const ghosts = new Set([clip.id]);
  const room = clip.duration - (side === 'in' ? clip.fadeOut : clip.fadeIn);
  let result = project;

  beginDrag(ev, {
    autoScroll: 'x',
    threshold: 2,
    move(p) {
      const frames = Math.max(0, Math.min(room, original + (side === 'in' ? p.delta : -p.delta)));
      result = frames === original ? project
        : ops.updateClip(project, clip.id, (c) => (side === 'in' ? { ...c, fadeIn: frames } : { ...c, fadeOut: frames }));
      setLive({
        gesture: 'fade', preview: result, ghosts,
        hint: hintAt(p, `Fade ${side} ${formatTimecode(frames, fps)}`),
      });
    },
    end: () => commit(`Change fade ${side}`, project, result),
  });
}

export function transitionGesture(ev: PointerEvent, { clip }: PlacedClip): void {
  const { transitionIn } = clip;
  if (!transitionIn) return;
  const { project } = store.getState();
  const ghosts = new Set([clip.id]);
  let result = project;

  beginDrag(ev, {
    autoScroll: 'x',
    threshold: 2,
    move(p) {
      const duration = Math.max(1, Math.min(clip.duration, transitionIn.duration + p.delta));
      result = duration === transitionIn.duration ? project : ops.setTransition(project, clip.id, { ...transitionIn, duration });
      setLive({
        gesture: 'trim', preview: result, ghosts,
        hint: hintAt(p, `Transition ${formatTimecode(duration, project.settings.fps)}`),
      });
    },
    end: () => commit('Change transition length', project, result),
  });
}

/** The source follows the pointer: dragging to the right shows earlier material. */
export function slipGesture(ev: PointerEvent, { clip }: PlacedClip, onClick: () => void): void {
  const { project } = store.getState();
  const group = withPartners(project, [clip.id]);
  const ghosts = new Set(ids(group));
  // A still has nothing to slip, so it holds nothing either.
  const held = whyHeld(group.filter((m) => !isStill(project, m.clip)));
  let result = project;

  beginDrag(ev, {
    threshold: 2,
    click: onClick,
    move(p) {
      if (clip.kind !== 'media') return;
      if (held) return showHeld(p, held);
      result = ops.slipClip(project, { id: clip.id, delta: -p.delta });
      const after = clipOf(result, clip.id);
      // Later in the clip's own direction is a plus.
      const moved = after?.kind === 'media' ? (after.sourceIn - clip.sourceIn) * (clip.reversed ? -1 : 1) : 0;
      const frames = Math.round((moved * project.settings.fps.num) / project.settings.fps.den);
      setLive({
        gesture: 'slip', preview: result, ghosts,
        hint: hintAt(p, `Slip ${signedTimecode(frames, project.settings.fps)}`),
      });
    },
    end: () => commit('Slip clip', project, result),
  });
}

/** What the spacer shifts, by track. */
function spacerRows(project: Project): { id: Id; spans: readonly { id: Id; start: number; duration: number }[] }[] {
  const { subtitles } = project;
  return [
    ...(subtitles && !subtitles.locked ? [{ id: SUBTITLES, spans: subtitles.items }] : []),
    ...project.tracks.filter((t) => !t.locked).map((t) => ({ id: t.id, spans: t.clips })),
  ];
}

/** Moves everything after the pointer; Ctrl limits it to the track that was pressed. */
export function spacerGesture(ev: PointerEvent, trackId: Id | null): void {
  const { project } = store.getState();
  const pressed = Math.max(0, Math.floor(view.frameAt(ev.clientX)));
  // Pressing on a clip takes that clip along.
  const rows = spacerRows(project);
  const pressedRow = trackId === SUBTITLES ? project.subtitles?.items : project.tracks.find((t) => t.id === trackId)?.clips;
  const under = pressedRow?.find((c) => pressed >= c.start && pressed < c.start + c.duration);
  const frame = under ? under.start : pressed;
  let result = project;

  const setup = (single: boolean) => {
    const later = rows.filter((r) => !single || r.id === trackId).flatMap((r) => r.spans.filter((c) => c.start >= frame));
    return {
      ids: new Set(later.map((c) => c.id)),
      first: later.reduce((min, c) => Math.min(min, c.start), Infinity),
      snap: createSnapper(project, later.map((c) => c.id)),
    };
  };
  const both = { all: setup(false), one: trackId ? setup(true) : null };

  beginDrag(ev, {
    autoScroll: 'x',
    threshold: 2,
    move(p) {
      const single = p.ctrl && both.one !== null;
      const group = single && both.one ? both.one : both.all;
      if (group.ids.size === 0) return;
      const snapped = group.snap([group.first], p.delta);
      const delta = Math.round(snapped.delta);
      result = ops.insertSpace(project, { frame, delta, ...(single && trackId ? { trackId } : {}) });
      const sample = [...group.ids][0]!;
      const startIn = (p: Project) => spacerRows(p).flatMap((r) => r.spans).find((s) => s.id === sample)?.start ?? 0;
      const actual = startIn(result) - startIn(project);
      setLive({
        gesture: 'spacer', preview: result, ghosts: group.ids, snap: actual === delta ? snapped.snappedTo : null,
        hint: hintAt(p, `Space ${signedTimecode(actual, project.settings.fps)}`),
      });
    },
    end: () => commit('Insert or remove space', project, result),
  });
}
