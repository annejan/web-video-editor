import { execFileSync } from 'node:child_process';
import type { Page } from '@playwright/test';
import { type Editor, expect } from './fixture';
import { Pictures, Sound } from './media';

/** Films in which every picture tells its number, and exports of them. */

const FPS = 30;
export const BITS = 9;
const RATE = 48000;

/**
 * Pictures that carry their own number as white and black blocks, with a key frame only every 250 pictures. The sound
 * rises all the time, so that each moment of it is different.
 */
export function makeNumbered(file: string, seconds: number, sound: string[], keyEvery = 250): void {
  const blocks = Array.from({ length: BITS }, (_, bit) =>
    `drawbox=x=iw*${bit + 1}/16:y=ih*0.8:w=iw/16:h=ih*0.15:t=fill:c=white:enable='gt(bitand(n,${1 << bit}),0)'`).join(',');
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=s=640x360:r=${FPS}:d=${seconds},drawbox=x=0:y=ih*0.78:w=iw:h=ih*0.19:t=fill:c=black,${blocks}`,
    '-f', 'lavfi', '-i', `aevalsrc='0.4*sin(2*PI*(200*t+40*t*t))*(0.6+0.4*sin(2*PI*3*t))':s=${RATE}:d=${seconds}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', String(keyEvery), '-sc_threshold', '0', ...sound, file,
  ]);
}

export const FLAC = ['-c:a', 'flac', '-strict', '-2'];

export async function numbersIn(file: string): Promise<number[]> {
  const pictures = await Pictures.read(file);
  return Array.from({ length: pictures.count }, (_, frame) =>
    Array.from({ length: BITS }, (__, bit) => (pictures.at(frame, (bit + 1.5) / 16, 0.875)[0] > 128 ? 1 << bit : 0)).reduce((a, b) => a + b, 0));
}

/** `count` numbers from `first` on. */
export const run = (first: number, count: number, step: number): number[] => Array.from({ length: count }, (_, i) => first + i * step);

export async function importNumbered(editor: Editor, file: string): Promise<void> {
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [file]);
  await editor.messages.getByRole('button', { name: /^Use 640 × 360, 30 fps/ }).click();
  await editor.place(file.split('/').at(-1)!, 1, 0);
  await editor.select(1);
}

export async function exportFile(page: Page, saveTo: string, preset = /^Best quality/): Promise<string> {
  const box = page.getByRole('dialog', { name: 'Export' });
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await box.getByRole('radio', { name: preset }).click();
  if (saveTo.endsWith('.wav')) await box.getByRole('combobox', { name: 'Format' }).selectOption({ label: 'WAV, sound only' });
  await box.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(box.getByText(/is ready\.$/)).toBeVisible({ timeout: 90_000 });
  const download = page.waitForEvent('download');
  await box.getByRole('button', { name: 'Download' }).click();
  await (await download).saveAs(saveTo);
  await box.getByRole('button', { name: 'Close' }).first().click();
  return saveTo;
}

export const wave = async (page: Page, path: string): Promise<Float32Array> => (await Sound.read(await exportFile(page, path, /^Sound only/))).samples;
