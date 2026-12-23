import type { Waveform } from '../../core/contracts';

/** Draws a whole file's wave over the canvas, one bar every `step` pixels. Fills up while the analysis goes on. */
export function paintWave(canvas: HTMLCanvasElement, wave: Waveform, step: number, share: number): void {
  const g = canvas.getContext('2d');
  if (!g) return;
  const { width, height } = canvas;
  g.clearRect(0, 0, width, height);
  g.fillStyle = '#56b892';
  for (let x = 0; x < width; x += step) {
    const from = Math.floor((x / width) * wave.peaks.length);
    const to = Math.max(from + 1, Math.floor(((x + step) / width) * wave.peaks.length));
    let peak = 0;
    for (let i = from; i < to && i < wave.filled; i++) peak = Math.max(peak, wave.peaks[i] ?? 0);
    const bar = Math.max(1, peak * height * share);
    g.fillRect(x, (height - bar) / 2, 1, bar);
  }
}
