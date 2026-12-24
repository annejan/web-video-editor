import { CustomVideoDecoder, type EncodedPacket, registerDecoder, type VideoCodec, VideoSample } from 'mediabunny';
import { tagAvcPacket, tagVp9KeyFrame, VP9_BT601 } from './colour-tags';

/** Packets given to the browser's decoder at a time, besides those that it works on. */
const MAX_QUEUED = 2;

const marked = new WeakSet<VideoColorSpaceInit>();

/** Chooses the decoder below for a configuration with this colour space. */
export function tagPackets(colorSpace: VideoColorSpaceInit): void {
  marked.add(colorSpace);
}

/** The browser's decoder, given key frames that name the BT.601 matrix. For formats where only the packets can. */
class TaggingDecoder extends CustomVideoDecoder {
  private decoder: VideoDecoder | null = null;

  static override supports(_codec: VideoCodec, { colorSpace }: VideoDecoderConfig): boolean {
    return colorSpace !== undefined && marked.has(colorSpace);
  }

  init(): void {
    const decoder = new VideoDecoder({
      output: (frame) => void this.onSample(new VideoSample(frame)),
      error: (error) => {
        this.onError(error);
        // For whoever waits in decode().
        decoder.dispatchEvent(new Event('dequeue'));
      },
    });
    this.decoder = decoder;
    decoder.configure(this.config);
  }

  async decode(packet: EncodedPacket): Promise<void> {
    const { decoder } = this;
    if (!decoder) return;
    decoder.decode((packet.type === 'key' ? packet.clone({ data: this.tag(packet.data) }) : packet).toEncodedVideoChunk());
    while (decoder.state === 'configured' && decoder.decodeQueueSize > MAX_QUEUED) {
      await new Promise((resolve) => decoder.addEventListener('dequeue', resolve, { once: true }));
    }
  }

  async flush(): Promise<void> {
    await this.decoder?.flush();
  }

  close(): void {
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.decoder = null;
  }

  private tag(data: Uint8Array): Uint8Array {
    if (this.codec === 'avc') {
      try {
        return tagAvcPacket(data);
      } catch {
        // Damaged. What can be made of it is for the decoder to say.
        return data;
      }
    }
    // The original stays in the reader's cache.
    const copy = data.slice();
    tagVp9KeyFrame(copy, VP9_BT601);
    return copy;
  }
}

registerDecoder(TaggingDecoder);
