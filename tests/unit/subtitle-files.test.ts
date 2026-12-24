import { describe, expect, it } from 'vitest';
import { ops } from '../../src/core/ops';
import { cuesOf, decodeText, formatSubtitles, fromCues, parseSubtitles } from '../../src/core/subtitle-files';
import type { Rational } from '../../src/core/types';

const read = (text: string) => parseSubtitles(text).map((c) => `${c.start}-${c.end} ${c.text}`);
const utf8 = (text: string) => new TextEncoder().encode(text);
const utf16 = (text: string, big: boolean, mark: boolean) => {
  const units = mark ? `\ufeff${text}` : text;
  const bytes = new Uint8Array(units.length * 2);
  const data = new DataView(bytes.buffer);
  for (let i = 0; i < units.length; i++) data.setUint16(2 * i, units.charCodeAt(i), !big);
  return bytes;
};

describe('encodings', () => {
  const text = '1\r\n00:00:01,000 --> 00:00:02,000\r\nÇa va, été – 字幕 مرحبا\r\n';
  it.each([
    ['UTF-8', utf8(text)],
    ['UTF-8 with a mark', utf8(`\ufeff${text}`)],
    ['UTF-16 little-endian', utf16(text, false, true)],
    ['UTF-16 big-endian', utf16(text, true, true)],
    ['UTF-16 little-endian without a mark', utf16(text, false, false)],
    ['UTF-16 big-endian without a mark', utf16(text, true, false)],
  ])('%s', (_, bytes) => {
    expect(decodeText(bytes)).toBe(text);
  });

  it('Windows-1252 when it is not Unicode', () => {
    const bytes = Uint8Array.from([...'1\n00:00:01,000 --> 00:00:02,000\nCaf', 0xe9, ' ', 0x80, 0x93, 'x', 0x94].flatMap((c) => (typeof c === 'number' ? [c] : [c.charCodeAt(0)])));
    expect(read(decodeText(bytes))).toEqual(['1-2 Café €“x”']);
  });

  it('an empty file and binary rubbish have no subtitles', () => {
    expect(parseSubtitles(decodeText(new Uint8Array()))).toEqual([]);
    expect(parseSubtitles(decodeText(Uint8Array.from({ length: 5000 }, (_, i) => (i * 7919) % 256)))).toEqual([]);
  });
});

describe('SubRip', () => {
  it('reads a common file', () => {
    expect(read('1\r\n00:00:01,500 --> 00:00:03,250\r\nOne\r\ntwo\r\n\r\n2\r\n01:02:03,004 --> 01:02:04,000 X1:10 X2:20\r\n42\r\n'))
      .toEqual(['1.5-3.25 One\ntwo', '3723.004-3724 42']);
  });

  it('reads files with things missing', () => {
    expect(read('00:00:01,000 --> 00:00:02,000\nNo number\n\n0:0:3.5-->0:0:4\n1984\n\n\n\n05:06,7 --> 05:08,000\nNo hours'))
      .toEqual(['1-2 No number', '3.5-4 1984', '306.7-308 No hours']);
    expect(read('1\n00:00:01,000 --> 00:00:02,000\nNo empty line\n2\n00:00:03,000 --> 00:00:04,000\nafter it\n3\n00:00:05,000 --> 00:00:06,000\n4\n00:00:07,000 --> 00:00:08,000\nx'))
      .toEqual(['1-2 No empty line', '3-4 after it', '7-8 x']);
    expect(read('1\n00:00:01,000 --> 00:00:02,000\nAn empty line\n\nin the text\n\n2\n00:00:03,000 --> 00:00:04,000\nb')).toEqual(['1-2 An empty line\nin the text', '3-4 b']);
  });

  it('takes tags out and leaves other signs', () => {
    expect(read('1\n00:00:01,000 --> 00:00:02,000\n{\\an8}<i>One</i> <B>two</B> <font color="#fff">three</font> <u>4</u>\na < b > c <3 &amp;'))
      .toEqual(['1-2 One two three 4\na < b > c <3 &amp;']);
  });

  it('puts them in the order of time, and the project keeps them apart', () => {
    const cues = parseSubtitles('1\n00:00:04,000 --> 00:00:05,000\nlast\n\n2\n00:00:01,000 --> 00:00:03,000\nfirst\n\n3\n00:00:02,000 --> 00:00:01,000\nwrong end\n');
    expect(cues.map((c) => c.text)).toEqual(['first', 'wrong end', 'last']);
    const { project, count } = ops.addSubtitles(ops.createProject(), { items: fromCues(cues, { num: 25, den: 1 }), replace: true });
    expect(count).toBe(3);
    expect(project.subtitles!.items.map((s) => [s.start, s.duration])).toEqual([[25, 25], [50, 1], [100, 25]]);
  });
});

describe('WebVTT', () => {
  it('reads settings, names, notes and styles', () => {
    const file = `WEBVTT - a title
Kind: captions

STYLE
::cue { color: red }

NOTE
a remark --> not a time

intro
00:01.000 --> 00:02.500 line:0 align:start
<v Anna>Hello</v> <c.loud>you</c> &amp; &lt;me&gt;&nbsp;&#233;&#x4e00;

2
00:00:03.000 --> 00:00:04.000
<00:00:03.500><i>late</i> <ruby>漢<rt>kan</rt></ruby>

NOTE the end`;
    expect(read(file)).toEqual(['1-2.5 Hello you & <me>\u00a0é一', '3-4 late 漢']);
  });
});

describe('round trips', () => {
  const texts = ['One', 'Two\nlines', 'שלום\nعربي', '字幕です。', 'a & b < c --> d "e"', '1984', '-- dash'];
  const rates: Rational[] = [{ num: 24, den: 1 }, { num: 25, den: 1 }, { num: 30000, den: 1001 }, { num: 60, den: 1 }];

  it.each(['srt', 'vtt'] as const)('%s keeps every frame and text', (format) => {
    for (const fps of rates) {
      const items = Array.from({ length: 2000 }, (_, i) => ({ id: `s${i}`, start: i * 47 + (i % 5), duration: 1 + ((i * 13) % 42), text: texts[i % texts.length]! }));
      const file = formatSubtitles(cuesOf(items, fps), format);
      const back = fromCues(parseSubtitles(decodeText(utf8(file))), fps);
      expect(back).toEqual(items.map(({ id: _, ...rest }) => rest));
      expect(formatSubtitles(cuesOf(back.map((s) => ({ ...s, id: '' })), fps), format)).toBe(file);
    }
  });

  it('writes the usual form', () => {
    const cues = [{ start: 3661.5, end: 3662, text: 'a\n\nb & c' }, { start: 1, end: 2, text: ' ' }];
    expect(formatSubtitles(cues, 'srt')).toBe('1\r\n01:01:01,500 --> 01:01:02,000\r\na\r\nb & c\r\n\r\n');
    expect(formatSubtitles(cues, 'vtt')).toBe('WEBVTT\n\n01:01:01.500 --> 01:01:02.000\na\nb &amp; c\n\n');
  });

  it('a part of the film starts at zero', () => {
    const items = [{ id: 'a', start: 0, duration: 50, text: 'a' }, { id: 'b', start: 60, duration: 10, text: 'b' }, { id: 'c', start: 90, duration: 50, text: 'c' }];
    expect(cuesOf(items, { num: 25, den: 1 }, { from: 25, to: 100 })).toEqual([
      { start: 0, end: 1, text: 'a' }, { start: 1.4, end: 1.8, text: 'b' }, { start: 2.6, end: 3, text: 'c' },
    ]);
  });
});
