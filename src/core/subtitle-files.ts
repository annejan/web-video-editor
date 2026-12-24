/** SubRip (.srt) and WebVTT (.vtt): bytes to text, text to subtitles, and back. */
import { framesToSeconds, secondsToFrames } from './time';
import type { Rational, Subtitle } from './types';

export type SubtitleFormat = 'srt' | 'vtt';

/** A subtitle outside a project, in seconds. */
export interface Cue {
  start: number;
  end: number;
  text: string;
}

const MARKS = [
  { bytes: [0xef, 0xbb, 0xbf], encoding: 'utf-8' },
  { bytes: [0xff, 0xfe], encoding: 'utf-16le' },
  { bytes: [0xfe, 0xff], encoding: 'utf-16be' },
];

/** UTF-16 without a mark: digits, spaces and line ends, of which each subtitle has many, have a zero for one byte. */
function guessUtf16(bytes: Uint8Array): string | null {
  const zeros = [0, 0];
  const length = Math.min(bytes.length, 4096) & ~1;
  for (let i = 0; i < length; i++) if (bytes[i] === 0) zeros[i % 2]!++;
  const many = length / 2 / 5;
  if (zeros[1]! > many && zeros[0]! < many / 4) return 'utf-16le';
  if (zeros[0]! > many && zeros[1]! < many / 4) return 'utf-16be';
  return null;
}

/** The text of a file. What is not Unicode is taken for Windows-1252, the usual one of old subtitles in the west. */
export function decodeText(bytes: Uint8Array): string {
  const marked = MARKS.find((m) => m.bytes.every((byte, i) => bytes[i] === byte))?.encoding ?? guessUtf16(bytes);
  if (marked) return new TextDecoder(marked).decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

const TIME = String.raw`(?:(\d{1,4}):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,9}))?`;
const TIMING = new RegExp(String.raw`^\s*${TIME}\s*--?>\s*${TIME}(?:\s|$)`);

const seconds = (hours: string | undefined, minutes: string, whole: string, fraction = '0'): number =>
  Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(whole) + Number(`0.${fraction}`);

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', nbsp: '\u00a0', lrm: '\u200e', rlm: '\u200f', quot: '"', apos: "'",
};

function character(entity: string, code: string): string {
  const value = /^#x/i.test(code) ? Number.parseInt(code.slice(2), 16) : code.startsWith('#') ? Number(code.slice(1)) : NaN;
  if (value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff)) return String.fromCodePoint(value);
  return ENTITIES[code.toLowerCase()] ?? entity;
}

/** All subtitles share one style, so tags are taken out. In .srt files a "<" may also be just that. */
const plainSrt = (text: string): string =>
  text.replace(/<\/?(?:i|b|u|s|em|strong|font)(?:\s[^<>]*)?>/gi, '').replace(/\{\\[^{}]*\}/g, '');

const plainVtt = (text: string): string =>
  text.replace(/<rt[^<>]*>[^<]*(?:<\/rt>)?/gi, '').replace(/<[^<>]*>/g, '').replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, character);

const isBlank = (line: string | undefined): boolean => line === undefined || line.trim() === '';

/** Reads either format. Forgiving: whatever has a line with two times counts, in the order of time. */
export function parseSubtitles(file: string): Cue[] {
  const lines = file.replace(/^\ufeff/, '').split(/\r\n?|\n/);
  const isVtt = /^\s*WEBVTT(?:\s|$)/.test(lines[0] ?? '');
  const timings = lines.flatMap((line, at) => {
    const match = line.includes('>') ? TIMING.exec(line) : null;
    if (!match) return [];
    const [, h1, m1, s1, f1, h2, m2, s2, f2] = match;
    return [{ at, start: seconds(h1, m1!, s1!, f1), end: seconds(h2, m2!, s2!, f2) }];
  });
  const cues = timings.flatMap(({ at, start, end }, i) => {
    const next = timings[i + 1]?.at;
    let body = lines.slice(at + 1, next);
    // The number of the next one, where there is one.
    if (next !== undefined && body.length > 0 && /^\s*\d+\s*$/.test(body.at(-1)!) && (body.length === 1 || isBlank(body.at(-2)) || isNumberAfter(lines[at - 1], body.at(-1)!))) {
      body = body.slice(0, -1);
    }
    if (isVtt) {
      const blank = body.findIndex(isBlank);
      if (blank >= 0) body = body.slice(0, blank);
    }
    const text = (isVtt ? plainVtt : plainSrt)(body.join('\n')).split('\n').map((l) => l.trim()).filter((l) => l !== '').join('\n');
    return text === '' ? [] : [{ start, end: Math.max(start, end), text }];
  });
  return cues.sort((a, b) => a.start - b.start);
}

const isNumberAfter = (own: string | undefined, next: string): boolean => /^\s*\d+\s*$/.test(own ?? '') && Number(next) === Number(own) + 1;

function clock(time: number, point: ',' | '.'): string {
  const total = Math.round(time * 1000);
  const pad = (n: number, length = 2) => String(n).padStart(length, '0');
  return `${pad(Math.floor(total / 3_600_000))}:${pad(Math.floor(total / 60_000) % 60)}:${pad(Math.floor(total / 1000) % 60)}${point}${pad(total % 1000, 3)}`;
}

/** A blank line would end the subtitle. */
const solid = (text: string): string => text.split('\n').filter((line) => line.trim() !== '').join('\n');

export function formatSubtitles(cues: readonly Cue[], format: SubtitleFormat): string {
  const full = cues.map((c) => ({ ...c, text: solid(c.text) })).filter((c) => c.text !== '');
  if (format === 'srt') {
    return full.map((c, i) => `${i + 1}\n${clock(c.start, ',')} --> ${clock(c.end, ',')}\n${c.text}\n\n`).join('').replaceAll('\n', '\r\n');
  }
  const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `WEBVTT\n\n${full.map((c) => `${clock(c.start, '.')} --> ${clock(c.end, '.')}\n${escape(c.text)}\n\n`).join('')}`;
}

/** What is shown between two frames, counted from the first of them. */
export function cuesOf(items: readonly Subtitle[], fps: Rational, range = { from: 0, to: Infinity }): Cue[] {
  return items.flatMap(({ start, duration, text }) => {
    const from = Math.max(start, range.from);
    const to = Math.min(start + duration, range.to);
    if (to <= from || text.trim() === '') return [];
    return [{ start: framesToSeconds(from - range.from, fps), end: framesToSeconds(to - range.from, fps), text }];
  });
}

export const fromCues = (cues: readonly Cue[], fps: Rational): Omit<Subtitle, 'id'>[] => cues.map(({ start, end, text }) => {
  const first = secondsToFrames(start, fps);
  return { start: first, duration: Math.max(1, secondsToFrames(end, fps) - first), text };
});
