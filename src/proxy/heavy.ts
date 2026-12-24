import type { Asset } from '../core/types';
import type { Weight } from './protocol';

/** Pixels below which files are not tried: a proxy would hardly be smaller. */
const SMALL = 1280 * 720;
/** The part of the decoder's time that playing the film takes. With more, three of them on top of each other do not fit. */
const MOST_LOAD = 0.3;
/**
 * Seconds that it takes on average to decode from the last key frame to the picture that is wanted, which is the wait
 * after each jump. Measured: 0.1 for the film of a telephone in 1080p, 0.5 for one of 8 Mbit/s with a key frame every
 * 250 pictures, and 0.9 for the same in 4K.
 */
const MOST_WAIT = 0.4;

export const mayBeHeavy = ({ video }: Asset): boolean => video !== undefined && video.width * video.height >= SMALL;

export const isHeavy = ({ speed, keyDistance, fps }: Weight): boolean =>
  speed > 0 && (fps / speed > MOST_LOAD || keyDistance / 2 / speed > MOST_WAIT);
