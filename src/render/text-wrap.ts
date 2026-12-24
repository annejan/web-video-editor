/** Divides text into lines that fit a width, in any script. Free of the canvas: the caller measures. */
import { lineDirection } from './titles';

const segmenters: Partial<Record<'word' | 'grapheme', Intl.Segmenter>> = {};

const segments = (text: string, granularity: 'word' | 'grapheme'): string[] =>
  Array.from((segmenters[granularity] ??= new Intl.Segmenter(undefined, { granularity })).segment(text), (s) => s.segment);

/** Scripts without spaces between words: a line may end between any two of their words. */
const SPACELESS = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}`
  + String.raw`ー\u3000-\u303f\uff00-\uffef`;
const SPACELESS_START = new RegExp(`^[${SPACELESS}]`, 'u');
const SPACELESS_END = new RegExp(`[${SPACELESS}]$`, 'u');
/** Closing marks do not begin a line and opening ones do not end it. */
const NOT_FIRST = /^[\p{Pe}\p{Pf}\p{M}、。，．・：；？！ー々〜ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ,.:;?!%…‰℃]/u;
const NOT_LAST = /[\p{Ps}\p{Pi}]$/u;
const SPACE_END = /[^\S\u00a0\u202f]$/u;

const mayBreak = (before: string, after: string): boolean => {
  if (NOT_FIRST.test(after) || NOT_LAST.test(before)) return false;
  return SPACE_END.test(before) || /[-\u00ad\u200b\u2010\u2013\u2014]$/u.test(before)
    || SPACELESS_START.test(after) || SPACELESS_END.test(before);
};

/** The shortest pieces that stay together; a space belongs to the piece before it. */
function pieces(text: string): string[] {
  const found: string[] = [];
  for (const segment of segments(text, 'word')) {
    const before = found.at(-1);
    if (before !== undefined && (/^\s/u.test(segment) || !mayBreak(before, segment))) found[found.length - 1] = before + segment;
    else found.push(segment);
  }
  return found;
}

function fill(parts: readonly string[], limit: number, width: (text: string) => number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const part of parts) {
    if (line === '' || width((line + part).trimEnd()) <= limit) {
      line += part;
    } else {
      lines.push(line);
      line = part;
    }
  }
  lines.push(line);
  return lines.map((l) => l.trim());
}

/** Lines of about the same length read more easily than a full one with a single word under it. */
const BALANCED_LINES = 4;

function wrapLine(text: string, limit: number, width: (text: string) => number): string[] {
  if (width(text) <= limit) return [text];
  const parts = pieces(text).flatMap((part) => (width(part.trimEnd()) <= limit ? [part] : segments(part, 'grapheme')));
  let lines = fill(parts, limit, width);
  if (lines.length <= BALANCED_LINES) {
    let [low, high] = [limit / lines.length, limit];
    for (let i = 0; i < 6; i++) {
      const middle = (low + high) / 2;
      const narrower = fill(parts, middle, width);
      if (narrower.length > lines.length || narrower.some((line) => width(line) > middle)) {
        low = middle;
      } else {
        lines = narrower;
        high = middle;
      }
    }
  }
  // A line that is the rest of another keeps its direction, whatever it begins with.
  const direction = lineDirection(text);
  return lines.map((line) => (lineDirection(line) === direction ? line : (direction === 'rtl' ? '\u200f' : '\u200e') + line));
}

export const wrapText = (text: string, limit: number, width: (text: string) => number): string[] =>
  text.split('\n').flatMap((line) => wrapLine(line, limit, width));
