import { AacEncoder } from './encoder';
import type { Reply, Request } from './messages';

let encoder: AacEncoder | null = null;

function answer(reply: Reply): void {
  self.postMessage(reply, { transfer: 'data' in reply ? [reply.data] : [] });
}

function collect(id: number, work: (encoder: AacEncoder, emit: (packet: Uint8Array) => void) => void): void {
  const packets: Uint8Array[] = [];
  try {
    if (!encoder) throw new Error('The encoder was not started.');
    work(encoder, (packet) => packets.push(packet));
  } catch (error) {
    answer({ id, error: error instanceof Error ? error.message : String(error) });
    return;
  }
  const sizes = packets.map((packet) => packet.length);
  const data = new Uint8Array(sizes.reduce((a, b) => a + b, 0));
  let at = 0;
  for (const packet of packets) {
    data.set(packet, at);
    at += packet.length;
  }
  answer({ id, data: data.buffer, sizes });
}

self.onmessage = ({ data: request }: MessageEvent<Request>) => {
  if (request.type === 'start') encoder = new AacEncoder(request.config);
  else if (request.type === 'encode') collect(request.id, (e, emit) => e.encode(request.planes, emit));
  else collect(request.id, (e, emit) => e.flush(emit));
};
