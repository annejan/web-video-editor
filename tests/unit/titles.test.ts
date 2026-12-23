import { expect, it } from 'vitest';
import { lineDirection } from '../../src/render/titles';

it('the first letter decides the direction of a line', () => {
  for (const text of ['שלום עולם!', 'مرحبا بالعالم!', '123. שלום (world)', '— «سلام» hello', '\u200fHello', 'ދިވެހި', 'ߒߞߏ']) {
    expect(lineDirection(text), text).toBe('rtl');
  }
  for (const text of ['Hello (world) 123.', 'world שלום', '', '  123!', 'Привет', '日本語', '\u200eשלום', '😀 ok']) {
    expect(lineDirection(text), text).toBe('ltr');
  }
});
