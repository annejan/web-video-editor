import type { Compositor, EditorStore, Player } from '../core/contracts';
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
  const follow = () => {
    const { project, playhead } = store.getState();
    transport.setProject(project);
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
    getState: () => transport.getState(),
    subscribe: (fn) => transport.subscribe(fn),
    levels: () => transport.levels(),
    setVolume: (volume) => transport.setVolume(volume),
    dispose() {
      unsubscribe();
      transport.dispose();
    },
  };
}
