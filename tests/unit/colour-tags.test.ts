import { describe, expect, it } from 'vitest';
import { tagAvcDescription, tagAvcPacket, tagVp9KeyFrame, VP9_BT601, VP9_BT709 } from '../../src/media/colour-tags';

const bytes = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));
const hex = (data: Uint8Array): string => [...data].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/** Parameter sets made by x264, and what ffmpeg's filter h264_metadata makes of them with the same colours. */
const SETS = {
  'without usability information': ['6742c01ed900a02fee74', '6742c01ed900a02fee79a808083010'],
  'without a word on colours': [
    '6764001eacd940a02fee7c0440000003004000000f03c58b6580', '6764001eacd940a02fee7c05a8080832000003000200000300781e2c5b2c',
  ],
} as const;
const PPS = '68ebe3cb22c0';

describe('the colour space in H.264 parameters', () => {
  for (const [name, [plain, tagged]] of Object.entries(SETS)) {
    it(`is added to parameters ${name}`, () => {
      const size = (set: string): string => (set.length / 2).toString(16).padStart(4, '0');
      const rest = `010006${PPS}fdf8f800`;
      expect(hex(tagAvcDescription(bytes(`0164001effe1${size(plain)}${plain}${rest}`)))).toBe(`0164001effe1${size(tagged)}${tagged}${rest}`);
      const slice = '0000016588840000030001';
      expect(hex(tagAvcPacket(bytes(`00000109f000000001${plain}00000001${PPS}${slice}`)))).toBe(`00000109f000000001${tagged}00000001${PPS}${slice}`);
    });
  }

  it('is filled in where it is marked as unknown, and primaries that are named stay', () => {
    const unknown = '000000016764001eacd940a02fee7c05a8101012000003000200000300781e2c5b2c';
    expect(hex(tagAvcPacket(bytes(unknown)))).toBe(unknown.replace('a8101012', 'a8101032'));
  });

  it('stays as it is when there is one', () => {
    const tagged = `00000001${SETS['without a word on colours'][1]}`.replace('a8080832', 'a808080a');
    expect(hex(tagAvcPacket(bytes(tagged)))).toBe(tagged);
  });

  it('is an error where the parameters break off', () => {
    expect(() => tagAvcDescription(bytes('0164001effe1000a6742c01e'))).toThrow(RangeError);
    expect(() => tagAvcPacket(bytes('0000016742c0'))).toThrow(RangeError);
  });
});

describe('the colour space in VP9 key frames', () => {
  const tag = (data: string, colorSpace: number): string => {
    const copy = bytes(data);
    tagVp9KeyFrame(copy, colorSpace);
    return hex(copy);
  };

  it('is filled in where it is unknown', () => {
    expect(tag('8249834200', VP9_BT601)).toBe('8249834220');
    expect(tag('8249834200', VP9_BT709)).toBe('8249834240');
    expect(tag('8249834240', VP9_BT601)).toBe('8249834240');
  });

  it('is left alone in other frames', () => {
    expect(tag('8649834200', VP9_BT601)).toBe('8649834200');
  });
});
