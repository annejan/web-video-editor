/** Read-only questions about subtitles. */
import { fpsValue } from './time';
import type { ProjectSettings, Rational, Subtitle, SubtitleStyle, SubtitleTrack } from './types';

/** Stands for the subtitle track where an operation asks for the id of a track. */
export const SUBTITLES = 'subtitles';

/** Longer texts are cut off. Nobody reads this much at once, and it keeps the drawing of any project quick. */
export const MAX_SUBTITLE_TEXT = 2000;

/** Seconds that a new subtitle lasts when there is room. */
export const DEFAULT_SUBTITLE_SECONDS = 3;

/** Signs per second that most people can follow. Subtitles for television and streaming stay at or under it. */
export const MAX_READING_SPEED = 20;

/** First frame after the subtitle. */
export const subtitleEnd = (s: Omit<Subtitle, 'id'>): number => s.start + s.duration;

/** Index of the first one that ends after `frame`; they are sorted and do not overlap. */
export function subtitleIndex(items: readonly Subtitle[], frame: number): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (subtitleEnd(items[middle]!) > frame) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** The subtitle at `frame`, or null. */
export function subtitleAt(items: readonly Subtitle[], frame: number): Subtitle | null {
  const found = items[subtitleIndex(items, frame)];
  return found && found.start <= frame ? found : null;
}

const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Signs of text, for the reading speed. A Chinese, Japanese or Korean one says about as much as two letters. */
function signs(text: string): number {
  let count = 0;
  for (const sign of text.replace(/\s+/g, ' ').trim()) if (!/\p{M}/u.test(sign)) count += WIDE.test(sign) ? 2 : 1;
  return count;
}

/** Signs per second that somebody has to read. */
export const readingSpeed = (s: Omit<Subtitle, 'id'>, fps: Rational): number => (signs(s.text) * fpsValue(fps)) / s.duration;

/** Compared as it is shown, in whole signs per second. */
export const isTooFast = (s: Omit<Subtitle, 'id'>, fps: Rational): boolean => Math.round(readingSpeed(s, fps)) > MAX_READING_SPEED;

/** Project pixels; a project file with a larger size or margin is refused. */
const MAX_LENGTH = 1e5;

type FrameSize = Pick<ProjectSettings, 'width' | 'height'>;

/** White letters with a dark edge, readable on any picture, for a frame of this size. */
export function defaultSubtitleStyle({ width, height }: FrameSize): SubtitleStyle {
  const part = (share: number) => Math.max(1, Math.round((Math.min(width, height) * share) / 1080));
  return {
    fontFamily: 'system-ui, sans-serif',
    fontSize: part(54),
    bold: false,
    italic: false,
    align: 'center',
    color: '#ffffff',
    lineHeight: 1.2,
    outlineColor: '#000000',
    outlineWidth: part(4),
    shadow: false,
    boxColor: null,
    boxOpacity: 0.6,
    position: 'bottom',
    margin: part(60),
    sideMargin: Math.round(width * 0.08),
  };
}

/**
 * The same look in a frame of another size: letters that fit in one would fill or get lost in the other. What still has
 * its standard value gets the standard value for the new size, so that going back and forth does not round it away.
 */
export function resizeSubtitleStyle(style: SubtitleStyle, from: FrameSize, to: FrameSize): SubtitleStyle {
  const old = defaultSubtitleStyle(from);
  const next = defaultSubtitleStyle(to);
  const ratio = Math.min(to.width, to.height) / Math.min(from.width, from.height);
  const scale = (key: 'fontSize' | 'outlineWidth' | 'margin' | 'sideMargin', by: number) =>
    (style[key] === old[key] ? next[key] : Math.min(MAX_LENGTH, Math.round(style[key] * by * 100) / 100));
  return {
    ...style, fontSize: scale('fontSize', ratio), outlineWidth: scale('outlineWidth', ratio), margin: scale('margin', ratio),
    sideMargin: scale('sideMargin', to.width / from.width),
  };
}

export const createSubtitleTrack = (settings: ProjectSettings): SubtitleTrack => ({
  hidden: false, locked: false, style: defaultSubtitleStyle(settings), items: [],
});
