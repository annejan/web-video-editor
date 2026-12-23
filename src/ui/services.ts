import { store } from '../core/store';
import { media } from '../media';
import { createPlayer } from '../playback';
import { createClipPlayer } from '../playback/clip-player';
import { createCompositor } from '../render';

/** One of each for the whole page. */
export const player = createPlayer({ store, media, createCompositor });
export const clipPlayer = createClipPlayer({ media, createCompositor });
