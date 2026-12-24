/** Reads colour look-up tables in the .cube format of Adobe and DaVinci Resolve. */
import { lutPoints, MAX_LUT_SIZE, MAX_LUT_VALUE, packLut } from './lut';
import type { Lut } from './types';

type Triple = [number, number, number];

const fail = (problem: string): never => {
  throw new Error(problem);
};

/** `place` is the line's number, for the message. */
function numbers(words: readonly string[], place: number, count: 2 | 3): number[] {
  if (words.length !== count) fail(`Line ${place} must have ${count === 3 ? 'three' : 'two'} numbers, not ${words.length}.`);
  const values = words.map(Number);
  const wrong = values.findIndex((v) => !Number.isFinite(v));
  if (wrong >= 0) fail(`“${words[wrong]!.slice(0, 20)}” on line ${place} is not a number.`);
  if (values.some((v) => Math.abs(v) > MAX_LUT_VALUE)) fail(`The numbers on line ${place} are too large for a colour.`);
  return values;
}

const triple = (words: readonly string[], place: number): Triple => numbers(words, place, 3) as Triple;

interface Header {
  title: string;
  dimensions: 1 | 3;
  size: number;
  domainMin: Triple;
  domainMax: Triple;
}

function readSize(text: string | undefined, dimensions: 1 | 3, header: Partial<Header>): void {
  if (header.dimensions === dimensions) fail('The file gives its size twice.');
  if (header.dimensions) fail('The file has a one-dimensional and a three-dimensional table in one. Only files with a single table can be used.');
  const size = Number(text);
  const most = MAX_LUT_SIZE[dimensions];
  if (!Number.isInteger(size) || size < 2) fail(`The size of the table, “${(text ?? '').slice(0, 20)}”, must be a whole number of at least 2.`);
  if (size > most) fail(`The table has ${size} points${dimensions === 3 ? ' along each side' : ''}. The most that can be used is ${most}.`);
  Object.assign(header, { dimensions, size });
}

/** Takes in a line that begins with a name. Unknown ones do not matter: programs add their own. */
function readKeyword(line: string, place: number, header: Partial<Header>): void {
  const [name, ...words] = line.split(/\s+/);
  switch (name) {
    case 'TITLE':
      header.title = line.slice(5).trim().replace(/^"(.*)"$/, '$1').trim().slice(0, 200);
      break;
    case 'LUT_1D_SIZE': return readSize(words[0], 1, header);
    case 'LUT_3D_SIZE': return readSize(words[0], 3, header);
    case 'DOMAIN_MIN': header.domainMin = triple(words, place); break;
    case 'DOMAIN_MAX': header.domainMax = triple(words, place); break;
    // The way of DaVinci Resolve: one range for all channels.
    case 'LUT_1D_INPUT_RANGE':
    case 'LUT_3D_INPUT_RANGE': {
      const [low, high] = numbers(words, place, 2) as [number, number];
      header.domainMin = [low, low, low];
      header.domainMax = [high, high, high];
      break;
    }
    default:
  }
}

const count = (n: number): string => n.toLocaleString('en-GB');

/** `fileName` gives the table its name. Throws an error that can be shown to the user. */
export function parseCube(text: string, fileName: string): Lut {
  const header: Partial<Header> = {};
  let values: Float64Array | null = null;
  let filled = 0;
  let place = 0;
  const lines = text.replace(/^\ufeff/, '').trimEnd().split(/\r\n|\n|\r/);
  for (const raw of lines) {
    place++;
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (/^[A-Za-z]/.test(line) && filled === 0) {
      readKeyword(line, place, header);
      continue;
    }
    if (!header.dimensions) {
      return fail(/^[-+.\d]/.test(line) ? 'The size of the table is missing: there is no LUT_3D_SIZE or LUT_1D_SIZE before its values.'
        : 'This is not a colour look-up table in the .cube format.');
    }
    const points = lutPoints(header as Header);
    values ??= new Float64Array(points * 3);
    // The last line of a file that was cut off is often half a line. That it is too short is what counts then.
    const cutOff = place === lines.length && filled + 3 < values.length;
    const colour = cutOff ? [] : triple(line.split(/\s+/), place);
    if (filled < values.length) values.set(colour, filled);
    filled += 3;
  }
  if (!header.dimensions) return fail('This is not a colour look-up table in the .cube format.');
  const expected = lutPoints(header as Header);
  if (!values || filled / 3 !== expected) {
    return fail(`The table should have ${count(expected)} lines of values, but the file has ${count(filled / 3)}.${filled / 3 < expected ? ' It may have been cut off.' : ''}`);
  }
  const { title = '', dimensions, size, domainMin = [0, 0, 0], domainMax = [1, 1, 1] } = header as Header;
  if (domainMin.some((v, i) => v >= domainMax[i]!)) fail('DOMAIN_MIN must be lower than DOMAIN_MAX.');
  const name = fileName.replace(/\.cube$/i, '').trim().slice(0, 200) || title || 'Table';
  return packLut({ name, title, dimensions, size, domainMin, domainMax }, values);
}
