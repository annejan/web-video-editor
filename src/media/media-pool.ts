import type { Id } from '../core/types';
import type { OpenMedia } from './open-file';

/** Parsed files that nobody is using but that are kept open, because each holds an index and some megabytes of cache. */
const MAX_IDLE = 8;

export interface MediaLease {
  readonly media: OpenMedia;
  release(): void;
}

interface PoolEntry {
  opening: Promise<OpenMedia | null>;
  media: OpenMedia | null;
  users: number;
}

/** Shares one open input per asset. */
export class MediaPool {
  /** Oldest use first. */
  private readonly entries = new Map<Id, PoolEntry>();

  /** `open` calls `goOn` when it has replaced the file itself, which dropped the entry, and continues with the new one. */
  constructor(private readonly open: (assetId: Id, goOn: () => void) => Promise<OpenMedia | null>) {}

  /** Null if there is nothing to open. */
  async acquire(assetId: Id): Promise<MediaLease | null> {
    const own = this.entries.get(assetId) ?? this.start(assetId);
    this.entries.delete(assetId);
    this.entries.set(assetId, own);
    own.users++;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      own.users--;
      this.trimIdle();
    };
    const media = await own.opening;
    if (media && !media.input.disposed) return { media, release };
    release();
    // A failure caused by a missing file must not stick; a file that cannot be parsed fails again quickly.
    if (this.entries.get(assetId) === own && own.users === 0) this.entries.delete(assetId);
    return null;
  }

  /** Whoever still reads from it gets an InputDisposedError and opens the new file. */
  drop(assetId: Id): void {
    const entry = this.entries.get(assetId);
    if (!entry) return;
    this.entries.delete(assetId);
    entry.media?.input.dispose();
  }

  private start(assetId: Id): PoolEntry {
    const entry: PoolEntry = { opening: Promise.resolve(null), media: null, users: 0 };
    entry.opening = this.open(assetId, () => {
      if (!this.entries.has(assetId)) this.entries.set(assetId, entry);
    }).then((media) => {
      if (!media) return null;
      if (this.entries.get(assetId) !== entry) {
        media.input.dispose();
        return null;
      }
      entry.media = media;
      return media;
    });
    return entry;
  }

  private trimIdle(): void {
    let idle = 0;
    for (const entry of this.entries.values()) if (entry.users === 0) idle++;
    for (const [assetId, entry] of this.entries) {
      if (idle <= MAX_IDLE) return;
      if (entry.users > 0) continue;
      this.entries.delete(assetId);
      entry.media?.input.dispose();
      idle--;
    }
  }
}
