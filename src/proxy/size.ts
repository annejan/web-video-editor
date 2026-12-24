/** Pixels on the long side of a proxy: as many as the monitor has at half quality of a project in 1080p. */
const LONG_SIDE = 960;
/** What is asked of the encoder. All pictures being key frames, it needs about three times as much. */
const BITS_PER_PIXEL = 0.2;
const REAL_BITS_PER_PIXEL = 0.7;
/** Pictures per second that count for the bitrate: those of slow motion hardly differ from each other. */
const MOST_RATE = 60;

export interface Size {
  width: number;
  height: number;
}

/** Even numbers, because encoders take no others. A small original keeps its size. */
export function proxySize({ width, height }: Size): Size {
  const scale = Math.min(1, LONG_SIDE / Math.max(width, height));
  const even = (length: number): number => Math.max(2, Math.round((length * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

const pixelRate = ({ width, height }: Size, fps: number): number => width * height * (fps || 30);

export const proxyBitrate = (size: Size, fps: number): number =>
  Math.max(100_000, Math.round(pixelRate(size, Math.min(MOST_RATE, fps)) * BITS_PER_PIXEL));

/** Bytes that the proxy of a film will take, about. Encoders give each picture as much, however many there are in a second. */
export const expectedBytes = (original: Size, fps: number, seconds: number): number =>
  Math.round((pixelRate(proxySize(original), fps) * REAL_BITS_PER_PIXEL * seconds) / 8);
