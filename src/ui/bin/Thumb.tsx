import { useEffect, useRef } from 'react';
import type { Asset } from '../../core/types';
import { media } from '../../media';
import { paintWave } from '../components/wave';
import { Icon } from '../icons';
import { useAssetStatus } from './media-state';

const RATIO = 16 / 9;

/** A still of a video or picture, or the wave of a sound, drawn in a canvas: the site's policy allows no image URLs. */
export function Thumb({ asset, height }: { asset: Asset; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const status = useAssetStatus(asset.id);
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const pixels = { width: Math.round(height * RATIO * scale), height: Math.round(height * scale) };
  const picture = !!asset.video?.decodable || asset.kind === 'image';

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || status !== 'ready') return;
    if (!picture) return drawWave(canvas, asset);
    let live = true;
    // Not the first picture: it is often black.
    media.thumbnail(asset.id, Math.min(2, asset.duration * 0.1), canvas.height).then((image) => {
      if (live && image) drawContained(canvas, image);
    }).catch((error: unknown) => console.warn('No thumbnail for', asset.name, error));
    return () => { live = false; };
  }, [asset, status, picture, pixels.width, pixels.height]);

  return (
    <span className={`thumb thumb-${asset.kind}`} style={{ width: height * RATIO, height }}>
      <Icon name={asset.kind === 'image' ? 'image' : asset.kind === 'audio' ? 'sound' : 'film'} />
      <canvas ref={ref} width={pixels.width} height={pixels.height} aria-hidden="true" />
    </span>
  );
}

function drawContained(canvas: HTMLCanvasElement, image: ImageBitmap): void {
  const g = canvas.getContext('2d');
  if (!g || !image.width || !image.height) return;
  const s = Math.min(canvas.width / image.width, canvas.height / image.height);
  const w = image.width * s;
  const h = image.height * s;
  g.fillStyle = '#000';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(image, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
}

/** Draws now and again while the analysis goes on. Returns the function that stops it. */
function drawWave(canvas: HTMLCanvasElement, asset: Asset): () => void {
  let drawn = -1;
  const draw = () => {
    const wave = media.waveform(asset.id);
    // Every tenth is enough for a picture this small.
    if (!wave || wave.filled === drawn || (!wave.done && drawn >= 0 && wave.filled < drawn + wave.peaks.length / 10)) return;
    drawn = wave.filled;
    paintWave(canvas, wave, 2, 0.9);
  };
  draw();
  return media.subscribe(draw);
}
