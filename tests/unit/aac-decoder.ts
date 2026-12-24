import { kbdSlope } from '../../src/export/aac/mdct';
import { type Bands, bandsOf } from '../../src/export/aac/tables';
import { readPacket, type ReadPacket } from './aac-reader';

/** A plain, slow decoder for what our encoder writes. Returns all samples, the 1024 before the sound included. */
export function decode(packets: Uint8Array[], sampleRate: number): Float64Array[] {
  const bands = bandsOf(sampleRate);
  const read = packets.map((packet) => readPacket(packet, bands));
  const count = read[0]!.channels.length;
  const out = Array.from({ length: count }, () => new Float64Array((packets.length + 1) * 1024));
  read.forEach((packet, k) => {
    spectra(packet, bands).forEach((spectrum, c) => {
      const block = packet.windowSequence === 2 ? shortBlocks(spectrum) : longBlock(spectrum, packet.windowSequence);
      for (let i = 0; i < 2048; i++) out[c]![k * 1024 + i]! += block[i]! / 32768;
    });
  });
  return out.map((samples) => samples.subarray(0, packets.length * 1024));
}

/** The spectra of the channels, block after block. */
function spectra(packet: ReadPacket, bands: Bands): Float64Array[] {
  const { groups, maxBand, midSide } = packet;
  const offsets = groups.length === 1 && packet.windowSequence !== 2 ? bands.long : bands.short;
  const result = packet.channels.map(() => new Float64Array(1024));
  let line = 0;
  let first = 0;
  groups.forEach((blocks, g) => {
    for (let b = 0; b < maxBand; b++) {
      for (let block = first; block < first + blocks; block++) {
        for (let k = offsets[b]!; k < offsets[b + 1]!; k++, line++) {
          const lines = packet.channels.map(({ values, scaleFactors }) => {
            const q = values[line]!;
            return q === 0 ? 0 : Math.sign(q) * Math.abs(q) ** (4 / 3) * 2 ** ((scaleFactors[g * maxBand + b]! - 100) / 4);
          });
          if (midSide[g * maxBand + b]) [lines[0], lines[1]] = [lines[0]! + lines[1]!, lines[0]! - lines[1]!];
          lines.forEach((x, c) => { result[c]![block * 128 + k] = x; });
        }
      }
    }
    first += blocks;
  });
  return result;
}

const slopes = { long: kbdSlope(1024, 4), short: kbdSlope(128, 6) };

/** The inverse transform, straight from its definition in the standard but for the shared cosines. */
export function inverse(spectrum: Float64Array): Float64Array {
  const size = spectrum.length;
  const cosines = (tables[size] ??= Float64Array.from({ length: 8 * size }, (_, i) => Math.cos((Math.PI * i) / (4 * size))));
  return Float64Array.from({ length: 2 * size }, (_, n) => {
    let sum = 0;
    for (let k = 0; k < size; k++) {
      if (spectrum[k] !== 0) sum += spectrum[k]! * cosines[((2 * n + 1 + size) * (2 * k + 1)) % (8 * size)]!;
    }
    return sum / size;
  });
}
const tables: Record<number, Float64Array> = {};

function longBlock(spectrum: Float64Array, sequence: number): Float64Array {
  const samples = inverse(spectrum);
  const slope = (i: number, short: boolean) => (!short ? slopes.long[i]! : i < 448 ? 0 : i < 576 ? slopes.short[i - 448]! : 1);
  for (let i = 0; i < 1024; i++) {
    samples[i]! *= slope(i, sequence === 3);
    samples[2047 - i]! *= slope(i, sequence === 1);
  }
  return samples;
}

function shortBlocks(spectrum: Float64Array): Float64Array {
  const out = new Float64Array(2048);
  for (let block = 0; block < 8; block++) {
    const samples = inverse(spectrum.subarray(block * 128, (block + 1) * 128));
    for (let i = 0; i < 128; i++) {
      out[448 + block * 128 + i]! += samples[i]! * slopes.short[i]!;
      out[448 + block * 128 + 255 - i]! += samples[255 - i]! * slopes.short[i]!;
    }
  }
  return out;
}
