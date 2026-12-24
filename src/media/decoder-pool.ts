/** Streams that nobody asked for lately lose their decoder above this number… */
const SOFT_LIMIT = 8;
/** …and above this one the least recently used stream loses it in any case. Each holds several uncompressed pictures. */
const HARD_LIMIT = 16;
const IDLE_AFTER = 1500;
/** Bytes of decoded pictures that one stream may hold, and all of them together. */
const STREAM_BYTES = 96 * 1024 * 1024;
const TOTAL_BYTES = 320 * 1024 * 1024;
/** Playing backwards needs more: with less, the same pictures are decoded more often. */
const BACKWARD_BYTES = 256 * 1024 * 1024;

export interface DecoderOwner {
  /** A request is being answered at the moment: never take the decoder away. */
  busy: boolean;
  /** Opened ahead of a cut and not used yet, so being idle is no sign that it is not wanted. */
  reserved: boolean;
  lastUsed: number;
  /** Plays backwards, and holds many pictures for that. */
  readonly backwards: boolean;
  /** Closes the decoder but keeps the picture that was handed out. */
  suspend(): void;
}

const open = new Set<DecoderOwner>();
let lastRequest = -Infinity;

/** Call before opening a decoder. Makes room across all frame sources. */
export function admitDecoder(owner: DecoderOwner): void {
  open.add(owner);
  if (open.size <= SOFT_LIMIT) return;
  const now = performance.now();
  const candidates = [...open].filter((o) => o !== owner && !o.busy).sort((a, b) => a.lastUsed - b.lastUsed);
  for (const candidate of candidates) {
    if (open.size <= SOFT_LIMIT) return;
    if (open.size <= HARD_LIMIT && (candidate.reserved || now - candidate.lastUsed < IDLE_AFTER)) continue;
    open.delete(candidate);
    candidate.suspend();
  }
}

export const releaseDecoder = (owner: DecoderOwner): void => void open.delete(owner);

export const openDecoderCount = (): number => open.size;

/** Bytes of decoded pictures that each stream may hold at the moment. */
export const pictureAllowance = (): number => Math.min(STREAM_BYTES, TOTAL_BYTES / Math.max(1, open.size));

/**
 * The same for a stream that plays backwards. Idle streams do not count, such as those of the preview during an export;
 * if they play backwards too, they have to give up their pictures.
 */
export function claimBackwards(owner: DecoderOwner): number {
  const now = performance.now();
  let sharing = 1;
  for (const other of [...open]) {
    if (other === owner) continue;
    if (other.busy || other.reserved || now - other.lastUsed < IDLE_AFTER) sharing++;
    else if (other.backwards) other.suspend();
  }
  return Math.min(BACKWARD_BYTES, TOTAL_BYTES / sharing);
}

export const noteFrameRequest = (): void => { lastRequest = performance.now(); };

/** Whether pictures are being shown right now, so that background work should hold back. */
export const isDecodingBusy = (): boolean => performance.now() - lastRequest < 250;
