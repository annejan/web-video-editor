import type { Compositor, EditorStore, Player } from '../core/contracts';
import type { Project } from '../core/types';
import { Transport, type TransportMedia } from './transport';

export interface PlayerDeps {
  store: EditorStore;
  media: TransportMedia;
  createCompositor(canvas: HTMLCanvasElement): Compositor;
}

/** The project monitor. Its position and the store's playhead are one and the same. */
export function createPlayer({ store, media, createCompositor }: PlayerDeps): Player {
  const transport = new Transport(media, createCompositor, store.getState().project, (frame) => {
    if (store.getState().playhead !== frame) store.set({ playhead: frame });
  });
  let change: ((p: Project) => Project) | null = null;
  // The changed copy is kept, because another object would count as another edit.
  let changed: { from: Project; to: Project } | null = null;
  const shown = (project: Project): Project => {
    if (!change) return project;
    if (changed?.from !== project) changed = { from: project, to: change(project) };
    return changed.to;
  };
  const follow = () => {
    const { project, playhead } = store.getState();
    transport.setProject(shown(project));
    // Our own writes arrive here too, but then the transport is already there.
    if (playhead !== transport.getState().frame) transport.seek(playhead);
  };
  const unsubscribe = store.subscribe(follow);
  follow();
  return {
    attach: (canvas) => transport.attach(canvas),
    setQuality: (scale) => transport.setQuality(scale),
    play: (rate) => transport.play(rate),
    pause: () => transport.pause(),
    toggle: () => transport.toggle(),
    seek: (frame) => transport.seek(frame),
    refresh: () => transport.refresh(),
    preview(next) {
      change = next;
      changed = null;
      follow();
      return transport.redraw();
    },
    watch: (listener) => transport.watch(listener),
    getState: () => transport.getState(),
    position: () => transport.position(),
    setRecording: (mode) => transport.setRecording(mode),
    subscribe: (fn) => transport.subscribe(fn),
    levels: () => transport.levels(),
    setVolume: (volume) => transport.setVolume(volume),
    dispose() {
      unsubscribe();
      transport.dispose();
    },
  };
}
