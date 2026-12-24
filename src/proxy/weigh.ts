import { VideoSampleSink } from 'mediabunny';
import { openFile } from '../media/open-file';
import type { Weight } from './protocol';

/** The first pictures come in a heap, from decoders that work on several at a time. */
const WARM_UP = 16;
/** Enough to tell, in pictures and in milliseconds. */
const MOST_PICTURES = 160;
const MOST_TIME = 500;

/** Null when the file has no picture that can be decoded. */
export async function weigh(file: File): Promise<Weight | null> {
  const { input, video } = await openFile(file);
  try {
    if (!video?.decodable) return null;
    const { averageFrameRate } = await video.track.computeFrameRateMetrics({ targetPacketCount: 100 });
    const fps = Number.isFinite(averageFrameRate) && averageFrameRate > 0 ? averageFrameRate : 30;
    const first = await video.packets.getFirstPacket({ metadataOnly: true });
    const second = first && await video.packets.getNextKeyPacket(first, { metadataOnly: true });
    const seconds = second ? second.timestamp - first.timestamp : await video.track.computeDuration();

    let count = 0;
    let start = performance.now();
    let elapsed = 0;
    for await (const sample of new VideoSampleSink(video.track).samples()) {
      sample.close();
      if (++count === WARM_UP) start = performance.now();
      elapsed = performance.now() - start;
      if (count > WARM_UP && (elapsed > MOST_TIME || count >= MOST_PICTURES)) break;
    }
    const measured = count > WARM_UP ? count - WARM_UP : count;
    return { speed: measured / (Math.max(1, elapsed) / 1000), keyDistance: Math.max(1, Math.round(seconds * fps)), fps };
  } finally {
    input.dispose();
  }
}
