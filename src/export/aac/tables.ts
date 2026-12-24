/** Constants of AAC-LC from ISO/IEC 14496-3. */

/** Samples per channel in a packet, and lines in its spectrum. */
export const FRAME = 1024;
/** A packet with short blocks holds eight spectra of this many lines. */
export const SHORT = 128;
export const SHORT_COUNT = FRAME / SHORT;

/** Bits per channel that a packet may have: the size of a decoder's input buffer. */
export const MAX_CHANNEL_BITS = 6144;
export const MAX_QUANTISED = 8191;
/** The scale factor at which the steps of the quantiser are 1 for a signal scaled to 16 bits. */
export const SCALE_FACTOR_OFFSET = 100;
export const MAX_SCALE_FACTOR_STEP = 60;

/** The position in this list is the sampling frequency index of the stream. */
export const SAMPLE_RATES: readonly number[] = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000];

const LONG_96 = [
  0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 64, 72, 80, 88, 96, 108, 120, 132, 144, 156, 172, 188, 212, 240,
  276, 320, 384, 448, 512, 576, 640, 704, 768, 832, 896, 960, 1024,
];
const LONG_64 = [
  0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 64, 72, 80, 88, 100, 112, 124, 140, 156, 172, 192, 216, 240, 268,
  304, 344, 384, 424, 464, 504, 544, 584, 624, 664, 704, 744, 784, 824, 864, 904, 944, 984, 1024,
];
const LONG_48_START = [
  0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 80, 88, 96, 108, 120, 132, 144, 160, 176, 196, 216, 240, 264, 292,
  320, 352, 384, 416, 448, 480, 512, 544, 576, 608, 640, 672, 704, 736, 768, 800, 832, 864, 896, 928,
];
const LONG_48 = [...LONG_48_START, 1024];
const LONG_32 = [...LONG_48_START, 960, 992, 1024];
const LONG_24 = [
  0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 52, 60, 68, 76, 84, 92, 100, 108, 116, 124, 136, 148, 160, 172, 188, 204, 220,
  240, 260, 284, 308, 336, 364, 396, 432, 468, 508, 552, 600, 652, 704, 768, 832, 896, 960, 1024,
];
const LONG_16 = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 72, 80, 88, 100, 112, 124, 136, 148, 160, 172, 184, 196, 212, 228, 244, 260, 280, 300,
  320, 344, 368, 396, 424, 456, 492, 532, 572, 616, 664, 716, 772, 832, 896, 960, 1024,
];
const LONG_8 = [
  0, 12, 24, 36, 48, 60, 72, 84, 96, 108, 120, 132, 144, 156, 172, 188, 204, 220, 236, 252, 268, 288, 308, 328, 348, 372,
  396, 420, 448, 476, 508, 544, 580, 620, 664, 712, 764, 820, 880, 944, 1024,
];

const SHORT_96 = [0, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64, 92, 128];
const SHORT_48 = [0, 4, 8, 12, 16, 20, 28, 36, 44, 56, 68, 80, 96, 112, 128];
const SHORT_24 = [0, 4, 8, 12, 16, 20, 24, 28, 36, 44, 52, 64, 76, 92, 108, 128];
const SHORT_16 = [0, 4, 8, 12, 16, 20, 24, 28, 32, 40, 48, 60, 72, 88, 108, 128];
const SHORT_8 = [0, 4, 8, 12, 16, 20, 24, 28, 36, 44, 52, 60, 72, 88, 108, 128];

const LONG_BANDS = [
  LONG_96, LONG_96, LONG_64, LONG_48, LONG_48, LONG_32, LONG_24, LONG_24, LONG_16, LONG_16, LONG_16, LONG_8,
];
const SHORT_BANDS = [
  SHORT_96, SHORT_96, SHORT_96, SHORT_48, SHORT_48, SHORT_48, SHORT_24, SHORT_24, SHORT_16, SHORT_16, SHORT_16, SHORT_8,
];

/** The lines at which the scale factor bands begin, and the end of the last one. */
export interface Bands {
  readonly long: readonly number[];
  readonly short: readonly number[];
}

export function bandsOf(sampleRate: number): Bands {
  const index = SAMPLE_RATES.indexOf(sampleRate);
  if (index < 0) throw new Error(`AAC has no sample rate of ${sampleRate} Hz.`);
  return { long: LONG_BANDS[index]!, short: SHORT_BANDS[index]! };
}

/** AudioSpecificConfig: the two bytes that tell a decoder what is in the stream. */
export function audioSpecificConfig(sampleRate: number, channels: number): Uint8Array {
  const lowComplexity = 2;
  const word = (lowComplexity << 11) | (SAMPLE_RATES.indexOf(sampleRate) << 7) | (channels << 3);
  return Uint8Array.of(word >> 8, word & 0xff);
}
