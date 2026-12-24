import type { VideoSample } from 'mediabunny';
import type { DecodedFrame } from '../core/contracts';

export function toDecodedFrame(sample: VideoSample, timestamp: number): DecodedFrame {
  const width = sample.displayWidth;
  const height = sample.displayHeight;
  if (!sample.flip) {
    // Shares the decoder's memory; nothing is copied.
    return { image: sample.toVideoFrame(), width, height, rotation: sample.rotation, timestamp };
  }
  // Mirrored pictures are rare (some front cameras) and DecodedFrame cannot express them, so they are drawn upright.
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas is available to turn the picture upright.');
  sample.draw(context, 0, 0, canvas.width, canvas.height);
  return { image: canvas, width, height, rotation: 0, timestamp };
}
