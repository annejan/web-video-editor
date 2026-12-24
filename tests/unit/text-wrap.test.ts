import { describe, expect, it } from 'vitest';
import { wrapText } from '../../src/render/text-wrap';

/** Ten wide for a letter, twenty for a Chinese or Japanese one. */
const width = (text: string) => [...text].reduce((sum, c) => sum + (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}、。「」]/u.test(c) ? 20 : /[\u200e\u200f]/.test(c) ? 0 : 10), 0);
const wrap = (text: string, limit: number) => wrapText(text, limit, width);

describe('dividing text into lines', () => {
  it('leaves what fits as it is', () => {
    expect(wrap('one\ntwo  three\n', 200)).toEqual(['one', 'two  three', '']);
  });

  it('makes lines of about the same length', () => {
    expect(wrap('the quick brown fox jumps over it', 300)).toEqual(['the quick brown', 'fox jumps over it']);
  });

  it('keeps marks with their word and breaks after a hyphen', () => {
    expect(wrap('well-known (words), really', 120)).toEqual(['well-known', '(words),', 'really']);
    expect(wrap('10\u00a0000 euros', 70)).toEqual(['10\u00a0000', 'euros']);
  });

  it('divides a word that is too long', () => {
    const lines = wrap(`a ${'x'.repeat(25)} b`, 100);
    expect(lines.join('').replaceAll(' ', '')).toBe(`a${'x'.repeat(25)}b`);
    for (const line of lines) expect(width(line)).toBeLessThanOrEqual(100);
  });

  it('Japanese breaks between words, not before a full stop or after an opening bracket', () => {
    const text = '今日はとても良い天気ですね。「散歩に行きましょう」と彼女は言いました。';
    const lines = wrap(text, 200);
    expect(lines.join('')).toBe(text);
    expect(lines.length).toBeGreaterThan(3);
    for (const line of lines) {
      expect(width(line)).toBeLessThanOrEqual(200);
      expect(line).not.toMatch(/^[。」]|「$/);
    }
  });

  it('the rest of a line keeps the direction of the whole', () => {
    const lines = wrap('שלום לכל העולם Windows עכשיו', 150);
    expect(lines.join(' ').replaceAll('\u200f', '')).toBe('שלום לכל העולם Windows עכשיו');
    for (const line of lines) expect(line.startsWith('\u200f') || /^[א-ת]/.test(line)).toBe(true);
  });
});
