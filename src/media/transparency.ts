import { VideoSample } from 'mediabunny';

/**
 * Firefox takes the colours in a frame with transparency for premultiplied. That is true of a frame made from a canvas,
 * but not of a decoded one: what should be half transparent then covers all below it, or gets wild colours.
 */
const EXPECTS_PREMULTIPLIED = /Firefox\//.test(navigator.userAgent);

/** The picture as this browser draws it rightly: the sample itself, or a copy that the caller closes as well. */
export async function drawable(sample: VideoSample): Promise<VideoSample> {
  if (!EXPECTS_PREMULTIPLIED || !sample.hasAlpha) return sample;
  const { timestamp, duration, rotation, flip } = sample;
  // Keeps the picture while it is being copied, whatever becomes of the sample.
  const frame = sample.toVideoFrame();
  try {
    const { width, height } = frame.visibleRect!;
    const data = new Uint8ClampedArray(frame.allocationSize({ format: 'RGBA' }));
    await frame.copyTo(data, { format: 'RGBA' });
    // An ImageBitmap would keep the colours as they are.
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No canvas is available for a picture with transparency.');
    context.putImageData(new ImageData(data, width, height), 0, 0);
    const { displayWidth, displayHeight } = frame;
    const copy = new VideoFrame(canvas, { timestamp: frame.timestamp, displayWidth, displayHeight });
    return new VideoSample(copy, { timestamp, duration, rotation, flip });
  } finally {
    frame.close();
  }
}
