import { execFileSync } from 'node:child_process';
import { type Page, expect } from '@playwright/test';
import type { Editor } from './fixture';
import { BITS } from './numbered';

/** Films for proxies, and what the editor makes of them. */

export const ffmpeg = (...args: string[]): void => {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
};

export const importFile = async (editor: Editor, file: string): Promise<void> => {
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [file]);
  await expect(editor.asset(file.split('/').at(-1)!)).toBeVisible();
};

/** From the menu of the file in the bin, until it is there. */
export async function makeProxy(editor: Editor, name: string): Promise<void> {
  await editor.asset(name).click({ button: 'right' });
  await editor.page.getByRole('menuitem', { name: /^Make proxy \(about/ }).click();
  await expect(editor.messages.getByText(`The proxy of ${name} is ready.`)).toBeVisible({ timeout: 60_000 });
  await expect(mark(editor, name)).toBeVisible();
}

export const mark = (editor: Editor, name: string) => editor.asset(name).getByText('Proxy', { exact: true });

/** Names of the files in the browser's own folder for proxies. */
export const storedProxies = (page: Page): Promise<string[]> => page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle('proxies').catch(() => null);
  const names: string[] = [];
  if (folder) for await (const name of folder.keys()) names.push(name);
  return names.sort();
});

export interface Comparison {
  time: number;
  /** Of the original and of the proxy. */
  original: PictureFacts;
  proxy: PictureFacts;
  /** Of the levels, 0..255, of 16 × 12 blocks: the mean difference and the largest. */
  mean: number;
  most: number;
}

interface PictureFacts {
  timestamp: number;
  width: number;
  height: number;
  small: boolean;
}

interface Asked {
  name: string;
  times: number[];
}

/** A page of Playwright, or a tab of Firefox. */
interface Browser {
  evaluate(fn: (asked: Asked) => Promise<Comparison[]>, asked: Asked): Promise<Comparison[]>;
}

/** Pictures at source times from the original and from the proxy. */
export const compare = (page: Browser, name: string, times: number[]): Promise<Comparison[]> => page.evaluate(async ({ name, times }) => {
  const { media, store } = window.__vidr;
  const asset = Object.values(store.getState().project.assets).find((a) => a.name === name)!;
  const [originals, previews] = [media.createFrameSource(), media.createFrameSource()];
  const [columns, rows, size] = [16, 12, 40];
  const [width, height] = [columns * size, rows * size];
  const canvas = new OffscreenCanvas(width, height);
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  const look = async (time: number, preview: boolean) => {
    const frame = await (preview ? previews : originals).get({ assetId: asset.id, streamKey: 'compare', time, preview });
    if (!frame) throw new Error(`No picture at ${time}`);
    const turned = frame.rotation % 180 !== 0;
    g.setTransform(1, 0, 0, 1, width / 2, height / 2);
    g.rotate((frame.rotation * Math.PI) / 180);
    const [w, h] = turned ? [height, width] : [width, height];
    g.drawImage(frame.image as CanvasImageSource, -w / 2, -h / 2, w, h);
    const facts = { timestamp: frame.timestamp, width: frame.width, height: frame.height, small: frame.proxy === true };
    const { data } = g.getImageData(0, 0, width, height);
    const blocks = new Float64Array(columns * rows * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const block = (Math.floor(y / size) * columns + Math.floor(x / size)) * 3;
        for (let c = 0; c < 3; c++) blocks[block + c]! += data[(y * width + x) * 4 + c]! / size ** 2;
      }
    }
    return { facts, blocks };
  };
  const result = [];
  for (const time of times) {
    const a = await look(time, false);
    const b = await look(time, true);
    const differences = a.blocks.map((v, i) => Math.abs(v - b.blocks[i]!));
    result.push({
      time, original: a.facts, proxy: b.facts,
      mean: differences.reduce((sum, v) => sum + v, 0) / differences.length, most: Math.max(...differences),
    });
  }
  originals.dispose();
  previews.dispose();
  return result;
}, { name, times });

export const STRIPED = { width: 1920, height: 1080, fps: 30 };

/**
 * Upright lines of a single pixel, black and white, which no smaller copy can hold: there they are grey. Below them each
 * picture has its number, as in `makeNumbered`.
 */
export function makeStriped(file: string, seconds: number, sound: string[] = ['-an']): void {
  const { width, height, fps } = STRIPED;
  const frames = seconds * fps;
  const blocks = Array.from({ length: BITS }, (_, bit) =>
    `drawbox=x=iw*${bit + 1}/16:y=ih*0.8:w=iw/16:h=ih*0.15:t=fill:c=white:enable='gt(bitand(n,${1 << bit}),0)'`).join(',');
  ffmpeg(
    '-f', 'lavfi', '-i', `color=black:s=${width}x${height}:r=${fps}:d=${1 / fps},format=yuv420p,geq=lum='if(mod(X,2),235,16)':cb=128:cr=128`,
    '-f', 'lavfi', '-i', `sine=440:d=${seconds}:r=48000`,
    '-vf', `loop=${frames - 1}:1,setpts=N/${fps}/TB,fps=${fps},drawbox=x=0:y=ih*0.78:w=iw:h=ih*0.19:t=fill:c=black,${blocks}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '10', '-pix_fmt', 'yuv420p', '-g', '250', ...sound, file,
  );
}

export interface Seen {
  /** From the original, not from its proxy. */
  sharp: boolean;
  number: number;
}

/** What the project monitor draws of a striped film from now on, as `window.seen`. Needs the full quality. */
export const watchStriped = (page: Page): Promise<void> => page.evaluate((bits) => {
  const seen: Seen[] = [];
  Object.assign(window, { seen });
  window.__vidr.player.watch(({ width, height, pixels }) => {
    const at = (x: number, y: number): number => pixels[(Math.floor(y * height) * width + Math.floor(x * width)) * 4]!;
    const levels = Array.from({ length: 40 }, (_, i) => at((i + 0.5) / 40, 0.4));
    const number = Array.from({ length: bits }, (_, bit) => (at((bit + 1.5) / 16, 0.875) > 128 ? 1 << bit : 0)).reduce((a, b) => a + b, 0);
    seen.push({ sharp: levels.every((v) => v < 60 || v > 195), number });
  });
}, BITS);

export const seen = (page: Page): Promise<Seen[]> => page.evaluate(() => (window as unknown as { seen: Seen[] }).seen);
/** Forgets what was drawn before. */
export const forgetSeen = (page: Page): Promise<void> => page.evaluate(() => { (window as unknown as { seen: Seen[] }).seen.length = 0; });
