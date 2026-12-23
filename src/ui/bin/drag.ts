import type { DragEvent } from 'react';
import type { Asset, Id } from '../../core/types';

export const ASSET_DRAG_TYPE = 'application/x-vidr-asset';

export type Streams = 'both' | 'video' | 'audio';

export interface AssetDrag {
  assetId: Id;
  /** Seconds in the source. */
  sourceIn?: number;
  sourceOut?: number;
  streams?: Streams;
}

/** What is being dragged now. The browser hides the data itself from `dragover`, and the timeline needs it for its preview. */
export const dragPayload: { current: AssetDrag | null } = { current: null };

export function startAssetDrag(e: DragEvent, payload: AssetDrag): void {
  dragPayload.current = payload;
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData(ASSET_DRAG_TYPE, JSON.stringify(payload));
}

export function endAssetDrag(): void {
  dragPayload.current = null;
}

/** The parts of a file this browser can decode; null when there is nothing to use. */
export function usableStreams(asset: Asset): Streams | null {
  const video = asset.kind === 'image' ? asset.video?.decodable !== false : asset.video?.decodable === true;
  const audio = asset.audio?.decodable === true;
  if (video && audio) return 'both';
  return video ? 'video' : audio ? 'audio' : null;
}
