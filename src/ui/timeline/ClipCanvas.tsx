import { memo, useEffect, useLayoutEffect, useRef } from 'react';
import { media } from '../../media';
import type { Asset, MediaClip, TrackKind } from '../../core/types';
import { paintEdges, paintThumbnails, paintWaveform } from './paint';
import { cancelRepaint, forgetRequests, setUnfinished } from './thumbs';
import type { Painter } from './thumbs';

interface Props {
  clip: MediaClip;
  asset: Asset;
  kind: TrackKind;
  width: number;
  height: number;
  offset: number;
  zoom: number;
  fps: number;
}

/** Pictures or waveform of the drawn part of a clip. */
export const ClipCanvas = memo(function ClipCanvas(props: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const painterRef = useRef<Painter | null>(null);
  painterRef.current ??= { repaint: () => ref.current && paint(ref.current, painterRef.current!, latest.current) };

  const { clip, asset, kind, width, height, offset, zoom, fps } = props;
  const volume = kind === 'audio' ? clip.volume : null;
  useLayoutEffect(() => {
    painterRef.current?.repaint();
  }, [clip.sourceIn, clip.speed, volume, asset, kind, width, height, offset, zoom, fps]);

  useEffect(() => {
    const painter = painterRef.current!;
    return () => {
      forgetRequests(painter);
      cancelRepaint(painter);
      setUnfinished(painter, false);
    };
  }, []);

  return <canvas ref={ref} className="tl-clip-canvas" aria-hidden="true" />;
}, sameDrawing);

function sameDrawing(a: Props, b: Props): boolean {
  return a.asset === b.asset && a.kind === b.kind && a.width === b.width && a.height === b.height && a.offset === b.offset
    && a.zoom === b.zoom && a.fps === b.fps && a.clip.sourceIn === b.clip.sourceIn && a.clip.speed === b.clip.speed
    && a.clip.volume === b.clip.volume;
}

function paint(canvas: HTMLCanvasElement, painter: Painter, { clip, asset, kind, width, height, offset, zoom, fps }: Props): void {
  const ratio = devicePixelRatio || 1;
  const w = Math.max(1, Math.round(width * ratio));
  const h = Math.max(1, Math.round(height * ratio));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  forgetRequests(painter);
  const area = { width, height, offset, zoom, fps };
  if (kind === 'video') {
    if (asset.video) paintThumbnails(ctx, painter, clip, asset, area);
    paintEdges(ctx, clip, area);
    setUnfinished(painter, media.status(asset.id) !== 'ready');
  } else {
    setUnfinished(painter, !paintWaveform(ctx, clip, asset, area));
  }
}
