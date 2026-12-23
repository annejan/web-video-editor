import type { Id } from '../core/types';
import { describeError, isUnreadable, MediaError } from './errors';
import { reopen } from './locate';
import { fileOf, getEntry, onFileChange, setStatus } from './registry';

/** Larger pictures are scaled down: beyond this textures fail on common graphics hardware. */
const MAX_SIDE = 8192;
const MAX_PIXELS = 36_000_000;
/** Decoded pictures nobody shows at the moment are dropped above this. */
const MAX_IDLE_BYTES = 384 * 1024 * 1024;

export interface Picture {
  bitmap: ImageBitmap;
  /** Size of the original, upright. The bitmap is smaller for very large pictures. */
  width: number;
  height: number;
}

export interface PictureLease {
  readonly picture: Picture;
  release(): void;
}

interface CachedPicture {
  loading: Promise<Picture | null>;
  picture: Picture | null;
  users: number;
  dropped: boolean;
}

const cache = new Map<Id, CachedPicture>();

export const looksLikeImage = (file: File): boolean =>
  file.type.startsWith('image/') || /\.(png|jpe?g|jfif|gif|webp|avif|bmp|ico|svgz?|hei[cf]|tiff?|jxl)$/i.test(file.name);

const BITMAP_OPTIONS: ImageBitmapOptions = { imageOrientation: 'from-image', premultiplyAlpha: 'premultiply' };

/** Decodes a picture upright, with premultiplied alpha. Animated pictures give their first frame. */
export async function decodeImage(file: File): Promise<Picture> {
  if (file.type === 'image/svg+xml' || /\.svgz?$/i.test(file.name)) {
    // Browsers only draw SVG through an <img> with a blob: or data: address, which the site's policy blocks.
    throw new MediaError('SVG drawings cannot be opened here. Save the drawing as a PNG file and import that.');
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, BITMAP_OPTIONS);
  } catch (error) {
    if (isUnreadable(error)) throw error;
    // Blink says NotReadableError only for some causes: find out whether the file or the format is the problem.
    await file.slice(0, 1).arrayBuffer();
    throw new MediaError('This browser cannot open this picture. PNG, JPEG, WebP, AVIF, GIF and BMP work.');
  }
  const { width, height } = bitmap;
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
  if (scale === 1) return { bitmap, width, height };
  try {
    const smaller = await createImageBitmap(bitmap, {
      premultiplyAlpha: 'premultiply',
      resizeWidth: Math.max(1, Math.floor(width * scale)),
      resizeHeight: Math.max(1, Math.floor(height * scale)),
      resizeQuality: 'high',
    });
    return { bitmap: smaller, width, height };
  } finally {
    bitmap.close();
  }
}

/** Shares one decoded picture per asset. It stays open until everybody has released it. */
export async function acquirePicture(assetId: Id): Promise<PictureLease | null> {
  let entry = cache.get(assetId);
  if (entry) {
    cache.delete(assetId);
  } else {
    entry = { loading: Promise.resolve(null), picture: null, users: 0, dropped: false };
    entry.loading = load(assetId, entry);
  }
  cache.set(assetId, entry);
  const own = entry;
  own.users++;
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    own.users--;
    if (own.dropped && own.users === 0) closePicture(own);
    trimIdle();
  };
  const picture = await own.loading;
  if (picture) return { picture, release };
  release();
  if (cache.get(assetId) === own && own.users === 0) cache.delete(assetId);
  return null;
}

async function load(assetId: Id, entry: CachedPicture): Promise<Picture | null> {
  for (let attempt = 0; ; attempt++) {
    const file = await fileOf(assetId);
    if (!file) return null;
    try {
      const picture = await decodeImage(file);
      entry.picture = picture;
      return picture;
    } catch (error) {
      if (attempt === 0 && isUnreadable(error) && (await reopen(assetId))) {
        // Reopening replaced the file, which took this entry out of the cache.
        if (!cache.has(assetId)) {
          cache.set(assetId, entry);
          entry.dropped = false;
        }
        continue;
      }
      if (getEntry(assetId)?.file === file) setStatus(assetId, 'error', describeError(error));
      return null;
    }
  }
}

function closePicture(entry: CachedPicture): void {
  entry.picture?.bitmap.close();
  entry.picture = null;
}

const bytesOf = (entry: CachedPicture): number =>
  entry.picture ? entry.picture.bitmap.width * entry.picture.bitmap.height * 4 : 0;

function trimIdle(): void {
  let idle = 0;
  for (const entry of cache.values()) if (entry.users === 0) idle += bytesOf(entry);
  for (const [assetId, entry] of cache) {
    if (idle <= MAX_IDLE_BYTES) return;
    if (entry.users > 0) continue;
    idle -= bytesOf(entry);
    cache.delete(assetId);
    closePicture(entry);
  }
}

onFileChange((assetId) => {
  const entry = cache.get(assetId);
  if (!entry) return;
  cache.delete(assetId);
  entry.dropped = true;
  if (entry.users === 0) closePicture(entry);
});
