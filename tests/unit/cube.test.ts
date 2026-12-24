import { describe, expect, it } from 'vitest';
import { parseCube } from '../../src/core/cube';
import { lutPoints, lutTextLength, lutValues } from '../../src/core/lut';

/** The corners of a cube of two points a side, red fastest, that change nothing. */
const CORNERS = ['0 0 0', '1 0 0', '0 1 0', '1 1 0', '0 0 1', '1 0 1', '0 1 1', '1 1 1'];
const cube = (...head: string[]): string => [...head, 'LUT_3D_SIZE 2', ...CORNERS].join('\n');

describe('reading .cube files', () => {
  it('reads a cube with everything that the format allows', () => {
    const text = ['\ufeff# Made by hand', 'TITLE "Warm evening"', '', '\tLUT_3D_SIZE  2', 'DOMAIN_MIN 0 -0.5 0', 'DOMAIN_MAX 1 2.0 1e0',
      '#a comment', ...CORNERS.map((l) => `  ${l.replaceAll(' ', '\t ')}  `), '', '# the end', ''].join('\r\n');
    const lut = parseCube(text, 'Evening.CUBE');
    expect(lut).toMatchObject({ name: 'Evening', title: 'Warm evening', dimensions: 3, size: 2, domainMin: [0, -0.5, 0], domainMax: [1, 2, 1], low: 0, high: 1 });
    expect(lut.data).toHaveLength(lutTextLength(lut));
    expect([...lutValues(lut)]).toEqual(CORNERS.flatMap((l) => l.split(' ').map(Number)));
  });

  it('reads a curve per channel', () => {
    const lut = parseCube('LUT_1D_SIZE 3\n0 0.25 0\n.5 0.5 +0.25\n1 0.75 1', 'gamma.cube');
    expect(lut).toMatchObject({ dimensions: 1, size: 3, title: '' });
    [0, 0.25, 0, 0.5, 0.5, 0.25, 1, 0.75, 1].forEach((v, i) => expect(lutValues(lut)[i]).toBeCloseTo(v, 4));
  });

  it('takes the range and the unknown lines of other programs', () => {
    expect(parseCube(cube('LUT_3D_INPUT_RANGE 0.1 0.9', 'LUT_IN_VIDEO_RANGE', 'SOMETHING 1 2 3'), 'x.cube'))
      .toMatchObject({ domainMin: [0.1, 0.1, 0.1], domainMax: [0.9, 0.9, 0.9] });
    expect(parseCube(cube().replaceAll('\n', '\r'), 'x.cube').size).toBe(2);
  });

  it('keeps values outside black and white, and 0 and 1 exactly', () => {
    const values = lutValues(parseCube(cube().replace('1 1 1', '1.5 -0.25 1'), 'x.cube'));
    expect(values[21]).toBeCloseTo(1.5, 6);
    expect(values[22]).toBeCloseTo(-0.25, 6);
    expect(values[23]).toBeCloseTo(1, 4);
    const plain = lutValues(parseCube(cube(), 'x.cube'));
    expect([plain[0], plain[21]]).toEqual([0, 1]);
  });

  it('reads the largest cube, with an error below a tenth of a step of 8 bits', () => {
    const size = 65;
    const lines = Array.from({ length: size ** 3 }, (_, i) =>
      [i % size, Math.floor(i / size) % size, Math.floor(i / size / size)].map((v) => ((v / 64) ** 1.3).toFixed(6)).join(' '));
    const lut = parseCube(`LUT_3D_SIZE ${size}\n${lines.join('\n')}\n`, 'large.cube');
    expect(lutPoints(lut)).toBe(274_625);
    const values = lutValues(lut);
    let worst = 0;
    lines.forEach((line, i) => line.split(' ').forEach((v, c) => { worst = Math.max(worst, Math.abs(values[i * 3 + c]! - Number(v))); }));
    expect(worst * 255).toBeLessThan(0.01);
  });

  it.each([
    ['', 'not a colour look-up table'],
    ['\u0000\u0001PNG', 'not a colour look-up table'],
    ['{"a": 1}', 'not a colour look-up table'],
    ['0 0 0\n1 1 1', 'size of the table is missing'],
    ['LUT_3D_SIZE 2\n0 0 0', 'should have 8 lines of values, but the file has 1. It may have been cut off.'],
    ['LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 0.', 'should have 8 lines of values, but the file has 3. It may have been cut off.'],
    [`${cube()}\n1 1 1`, 'should have 8 lines of values, but the file has 9.'],
    ['LUT_3D_SIZE 2', 'has 0'],
    ['LUT_3D_SIZE 129\n0 0 0', 'has 129 points along each side. The most that can be used is 65.'],
    ['LUT_1D_SIZE 70000\n0 0 0', 'has 70000 points. The most that can be used is 65536.'],
    ['LUT_3D_SIZE 1\n0 0 0', 'at least 2'],
    ['LUT_3D_SIZE 2.5\n0 0 0', 'whole number'],
    ['LUT_3D_SIZE\n0 0 0', 'whole number'],
    ['LUT_3D_SIZE 1e9\n0 0 0', 'The most that can be used'],
    ['LUT_1D_SIZE 2\nLUT_3D_SIZE 2\n0 0 0', 'one-dimensional and a three-dimensional'],
    ['LUT_3D_SIZE 2\nLUT_3D_SIZE 3\n0 0 0', 'its size twice'],
    [cube().replace('0 1 1', '0 x 1'), '“x” on line 8 is not a number'],
    [cube().replace('0 1 1', '0 NaN 1'), '“NaN” on line 8 is not a number'],
    [cube().replace('0 1 1', '0 1e999 1'), 'line 8 is not a number'],
    [cube().replace('0 1 1', '0 5000 1'), 'line 8 are too large'],
    [cube().replace('0 1 1', '0 1'), 'Line 8 must have three numbers, not 2'],
    [cube().replace('0 1 1', '0,5 1 1 1'), 'Line 8 must have three numbers, not 4'],
    [cube('DOMAIN_MIN 0 1 0'), 'DOMAIN_MIN must be lower than DOMAIN_MAX'],
    [cube('DOMAIN_MAX 1 1'), 'Line 1 must have three numbers'],
    [cube('LUT_3D_INPUT_RANGE 1'), 'Line 1 must have two numbers'],
  ])('refuses %j', (text, message) => {
    expect(() => parseCube(text, 'x.cube')).toThrow(message);
  });
});
