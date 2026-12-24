/** WAV files with one channel of 24 bits: more than any microphone delivers, so nothing of a recording is lost. */

export const HEADER_BYTES = 44;
export const SAMPLE_BYTES = 3;
/** The sizes in the header have 32 bits. At 48 kHz this is more than eight hours. */
export const MAX_SAMPLES = Math.floor((2 ** 32 - 1 - HEADER_BYTES) / SAMPLE_BYTES);

const FULL_SCALE = 2 ** 23;

/** `samples` null: the length is not known yet. Players then read on to the end of the file. */
export function wavHeader(sampleRate: number, samples: number | null): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(HEADER_BYTES);
  const view = new DataView(bytes.buffer);
  const word = (at: number, text: string) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  const size = samples === null ? null : samples * SAMPLE_BYTES;
  word(0, 'RIFF');
  view.setUint32(4, size === null ? 0xffffffff : HEADER_BYTES - 8 + size + (size % 2), true);
  word(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * SAMPLE_BYTES, true);
  view.setUint16(32, SAMPLE_BYTES, true);
  view.setUint16(34, SAMPLE_BYTES * 8, true);
  word(36, 'data');
  view.setUint32(40, size ?? 0xffffffff, true);
  return bytes;
}

/** Whole samples in a file of this size. */
export const samplesIn = (fileBytes: number): number => Math.max(0, Math.floor((fileBytes - HEADER_BYTES) / SAMPLE_BYTES));

export function encodeSamples(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(samples.length * SAMPLE_BYTES);
  for (let i = 0, at = 0; i < samples.length; i++) {
    const value = Math.max(-FULL_SCALE, Math.min(FULL_SCALE - 1, Math.round(samples[i]! * FULL_SCALE)));
    bytes[at++] = value;
    bytes[at++] = value >> 8;
    bytes[at++] = value >> 16;
  }
  return bytes;
}

export function decodeSamples(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const samples = new Float32Array(Math.floor(bytes.length / SAMPLE_BYTES));
  for (let i = 0, at = 0; i < samples.length; i++, at += SAMPLE_BYTES) {
    // Through the top byte, for the sign.
    samples[i] = ((bytes[at]! << 8) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 24)) / 2 ** 31;
  }
  return samples;
}
