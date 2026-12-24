import { endWorker, keepWorker } from '../../core/keep-worker';
import { type AudioCodec, type AudioSample, CustomAudioEncoder, EncodedPacket, registerEncoder } from 'mediabunny';
import { ExportError } from '../errors';
import type { Reply, Request } from './messages';
import { audioSpecificConfig, FRAME, SAMPLE_RATES } from './tables';

const CODEC = 'mp4a.40.2';

const keyOf = (c: { numberOfChannels: number; sampleRate: number; bitrate?: number | undefined }): string =>
  `${c.numberOfChannels} ${c.sampleRate} ${c.bitrate}`;

const answers = new Map<string, Promise<boolean>>();
/** Settings that the browser's own encoder takes, as far as `askBrowser` has asked. */
const native = new Set<string>();

/**
 * Finds out whether the browser can encode AAC with these settings itself; it is then left to do so. Chrome on Linux
 * and Firefox cannot, and other browsers only at some bitrates. Call this before mediabunny chooses an encoder.
 */
export function askBrowser(numberOfChannels: number, sampleRate: number, bitrate: number): Promise<boolean> {
  const config = { codec: CODEC, numberOfChannels, sampleRate, bitrate };
  const key = keyOf(config);
  let answer = answers.get(key);
  if (!answer) {
    answer = (async () => {
      if (typeof AudioEncoder === 'undefined') return false;
      const { supported } = await AudioEncoder.isConfigSupported(config).catch(() => ({ supported: false }));
      if (supported) native.add(key);
      return supported === true;
    })();
    answers.set(key, answer);
  }
  return answer;
}

type Packets = Extract<Reply, { data: ArrayBuffer }>;
interface Waiting {
  resolve: (packets: Packets) => void;
  reject: (error: Error) => void;
}

/** Our own encoder for mediabunny, at work in a thread of its own so that the page and the pictures go on. */
class AacWorkerEncoder extends CustomAudioEncoder {
  private worker: Worker | null = null;
  private readonly waiting = new Map<number, Waiting>();
  private failure: Error | null = null;
  private requests = 0;
  private packets = 0;
  /** Samples per channel that went in. */
  private samples = 0;
  private start = 0;

  static override supports(codec: AudioCodec, config: AudioEncoderConfig): boolean {
    return codec === 'aac' && config.codec === CODEC && (config.aac?.format ?? 'aac') === 'aac' && typeof Worker !== 'undefined'
      && (config.numberOfChannels === 1 || config.numberOfChannels === 2) && SAMPLE_RATES.includes(config.sampleRate)
      && !native.has(keyOf(config));
  }

  init(): void {
    const { sampleRate, numberOfChannels, bitrate = 64_000 * numberOfChannels } = this.config;
    const worker = keepWorker(new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      const waiting = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if ('error' in data) waiting?.reject(new ExportError(`The AAC encoder failed. Choose another sound codec. (${data.error})`));
      else waiting?.resolve(data);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      this.fail(new ExportError('The AAC encoder could not be started. Load the page again, or choose another sound codec.', { cause: event.message }));
    };
    this.worker = worker;
    this.send({ type: 'start', config: { sampleRate, channels: numberOfChannels, bitrate } });
  }

  /** Resolves when the sample is encoded, which is what mediabunny waits for when too many are on their way. */
  async encode(sample: AudioSample): Promise<void> {
    if (this.samples === 0) this.start = sample.timestamp;
    this.samples += sample.numberOfFrames;
    const planes = Array.from({ length: sample.numberOfChannels }, (_, planeIndex) => {
      const plane = new Float32Array(sample.numberOfFrames);
      sample.copyTo(plane, { planeIndex, format: 'f32-planar' });
      return plane;
    });
    this.hand(await this.ask((id) => ({ type: 'encode', id, planes }), planes.map((plane) => plane.buffer)));
  }

  async flush(): Promise<void> {
    if (this.samples > 0) this.hand(await this.ask((id) => ({ type: 'flush', id })));
  }

  close(): void {
    this.fail(new DOMException('The encoder was closed.', 'AbortError'));
  }

  private fail(error: Error): void {
    this.failure ??= error;
    if (this.worker) endWorker(this.worker);
    this.worker = null;
    for (const { reject } of this.waiting.values()) reject(this.failure);
    this.waiting.clear();
  }

  private send(request: Request, transfer: Transferable[] = []): void {
    this.worker?.postMessage(request, transfer);
  }

  private ask(request: (id: number) => Request, transfer?: Transferable[]): Promise<Packets> {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.requests++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.send(request(id), transfer);
    });
  }

  /** Gives the packets their times and passes them on. */
  private hand({ data, sizes }: Packets): void {
    const { sampleRate, numberOfChannels } = this.config;
    let at = 0;
    for (const size of sizes) {
      // The first packet decodes to what comes before the sound. A time before zero makes mediabunny write that down in
      // the file, and the short duration of the last packet says where the silence after the sound begins.
      const from = (this.packets - 1) * FRAME;
      const duration = Math.min(FRAME, this.samples - from);
      const packet = new EncodedPacket(new Uint8Array(data, at, size), 'key', this.start + from / sampleRate, duration / sampleRate);
      const description = audioSpecificConfig(sampleRate, numberOfChannels);
      this.onPacket(packet, this.packets === 0 ? { decoderConfig: { codec: CODEC, sampleRate, numberOfChannels, description } } : undefined);
      this.packets++;
      at += size;
    }
  }
}

registerEncoder(AacWorkerEncoder);
