import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Locator } from '@playwright/test';
import { type Editor, expect, test } from './fixture';
import type { Rgb } from './media';

/** The scopes against pictures whose levels are known. */

const run = promisify(execFile);
let folder = '';
const file = (name: string) => path.join(folder, name);
const make = (name: string, geq: string) => run('ffmpeg', [
  '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `nullsrc=s=256x144,format=gbrp,geq=${geq}`, '-frames:v', '1', '-pix_fmt', 'rgb24', file(name),
]);

/** Grey, yellow, cyan, green, magenta, red and blue at three quarters, over eight columns: the last is black. */
const BAR = 191;
const BARS: Rgb[] = [[1, 1, 1], [1, 1, 0], [0, 1, 1], [0, 1, 0], [1, 0, 1], [1, 0, 0], [0, 0, 1], [0, 0, 0]].map((c) => c.map((v) => v * BAR) as Rgb);
const bars = (channel: number) => BARS.map((c, i) => `${c[channel]}*eq(floor(X/32)\\,${i})`).join('+');

test.beforeAll(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'vidr-scopes-'));
  await Promise.all([
    make('plain.png', 'r=30:g=200:b=90'),
    make('ramp.png', 'r=X:g=X:b=X'),
    make('bars.png', `r=${bars(0)}:g=${bars(1)}:b=${bars(2)}`),
  ]);
});
test.afterAll(() => rm(folder, { recursive: true, force: true }));

const luma = ([r, g, b]: Rgb): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const chroma = (c: Rgb): [cb: number, cr: number] => [(c[2] - luma(c)) / 1.8556, (c[0] - luma(c)) / 1.5748];

const scopes = ({ page }: Editor): Locator => page.getByRole('region', { name: 'Scopes' });
const scope = (editor: Editor, name: string): Locator => scopes(editor).getByRole('img', { name, exact: true });
const toggle = (editor: Editor): Locator => editor.monitor.getByRole('button', { name: 'Scopes', exact: true });

async function openAll(editor: Editor): Promise<void> {
  await toggle(editor).click();
  for (const name of ['RGB parade', 'Histogram']) await scopes(editor).getByRole('button', { name, exact: true }).click();
  await expect(scopes(editor).getByRole('img')).toHaveCount(4);
}

/** One picture on V1, in a project of its size, with the scopes open. */
async function start(editor: Editor, name: string): Promise<void> {
  await editor.page.getByRole('combobox', { name: 'Preview quality' }).selectOption({ label: 'Full quality' });
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [file(name)]);
  await expect(editor.asset(name)).toBeVisible();
  await editor.page.evaluate(() => {
    const { store, ops } = window.__vidr;
    store.edit('Place', (p) => {
      const trackId = p.tracks.find((t) => t.name === 'V1')!.id;
      const small = ops.setSettings(p, { width: 256, height: 144 });
      return ops.placeAsset(small, { assetId: Object.keys(p.assets)[0]!, trackId, start: 0, mode: 'overwrite', sourceOut: 1 }).project;
    });
  });
  await openAll(editor);
}

/** The bright pixels of a scope, in CSS pixels, without its lines and letters. */
const bright = (canvas: Locator, colour: 'white' | 'any'): Promise<{ width: number; height: number; points: [x: number, y: number][] }> =>
  canvas.evaluate((element, colour) => {
    const c = element as HTMLCanvasElement;
    const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
    const points: [number, number][] = [];
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b, a] = [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
      const lit = colour === 'white' ? Math.min(r, g, b) > 200 : Math.max(r, g, b) > 150 && Math.max(r, g, b) - Math.min(r, g, b) > 40;
      if (a > 200 && lit) points.push([(i / 4) % c.width, Math.floor(i / 4 / c.width)]);
    }
    return { width: c.width, height: c.height, points };
  }, colour);

/** The plot of a waveform: 26 pixels at the left for the numbers, 2 at the right, 6 above and below. */
const levelOf = (y: number, height: number): number => 255.5 - ((y + 0.5 - 6) / (height - 12)) * 256;

test('a single colour: exact numbers, and one line at its level', async ({ editor }) => {
  await start(editor, 'plain.png');
  const [cb, cr] = chroma([30, 200, 90]).map((v) => String(Math.round(v)).replace('-', '−'));
  await expect(scope(editor, 'Waveform')).toHaveAccessibleDescription('Luma 156, mean 156');
  await expect(scope(editor, 'RGB parade')).toHaveAccessibleDescription('R 30, G 200, B 90');
  await expect(scope(editor, 'Vectorscope')).toHaveAccessibleDescription(`Mean Cb ${cb}, Cr ${cr}`);
  await expect(scope(editor, 'Histogram')).toHaveAccessibleDescription('Mean R 30, G 200, B 90');
  const { width, height, points } = await bright(scope(editor, 'Waveform'), 'white');
  expect(points.length).toBeGreaterThan((width - 28) * 0.95);
  // One step of the scale, or one pixel of the screen where that is more.
  const step = Math.max(1, 256 / (height - 12));
  for (const [, y] of points) expect(Math.abs(levelOf(y, height) - 156)).toBeLessThanOrEqual(step);
});

test('a ramp is a diagonal from 0 to 255', async ({ editor }) => {
  await start(editor, 'ramp.png');
  await expect(scope(editor, 'Waveform')).toHaveAccessibleDescription('Luma 0–255, mean 128');
  await expect(scope(editor, 'RGB parade')).toHaveAccessibleDescription('R 0–255, G 0–255, B 0–255');
  await expect(scope(editor, 'Vectorscope')).toHaveAccessibleDescription('Mean Cb 0, Cr 0');
  // Alone it has all the room, so that a row of the screen is at most a step.
  for (const name of ['RGB parade', 'Vectorscope', 'Histogram']) await scopes(editor).getByRole('button', { name, exact: true }).click();
  await expect(scopes(editor).getByRole('img')).toHaveCount(1);
  await expect.poll(async () => (await bright(scope(editor, 'Waveform'), 'white')).points.length).toBeGreaterThan(200);
  const { width, height, points } = await bright(scope(editor, 'Waveform'), 'white');
  expect(height).toBeGreaterThan(268);
  for (const [x, y] of points) {
    const level = ((x + 0.5 - 26) / (width - 28)) * 256 - 0.5;
    expect(Math.abs(levelOf(y, height) - level), `${x}, ${y}`).toBeLessThanOrEqual(1.5);
  }
});

test('bars are on their targets in the vectorscope', async ({ editor }) => {
  await start(editor, 'bars.png');
  await expect(scope(editor, 'RGB parade')).toHaveAccessibleDescription('R 0–191, G 0–191, B 0–191');
  await expect(scope(editor, 'Waveform')).toHaveAccessibleDescription(`Luma 0–191, mean ${Math.round(BARS.reduce((sum, c) => sum + luma(c), 0) / 8)}`);
  for (const name of ['Waveform', 'RGB parade', 'Histogram']) await scopes(editor).getByRole('button', { name, exact: true }).click();
  await expect(scopes(editor).getByRole('img')).toHaveCount(1);
  const vectorscope = scope(editor, 'Vectorscope');
  const colours = BARS.filter((c) => Math.min(...c) !== Math.max(...c)).map(chroma);
  await expect.poll(async () => {
    const { width, height, points } = await bright(vectorscope, 'any');
    const side = Math.min(width, height) - 8;
    const found = points.map(([x, y]) => [((x + 0.5 - width / 2) / side) * 257, ((height / 2 - y - 0.5) / side) * 257] as const);
    return colours.filter(([cb, cr]) => found.some(([x, y]) => Math.abs(x - cb) <= 1.5 && Math.abs(y - cr) <= 1.5)).length;
  }).toBe(6);
});

test('follows the picture while seeking, editing and playing', async ({ editor, page }) => {
  await editor.importRgb();
  await editor.place('rgb.mp4', 1, 0);
  await openAll(editor);
  const levels = async (): Promise<number[]> =>
    ((await scopes(editor).locator('.scope-summary').last().textContent()) ?? '').match(/\d+/g)?.map(Number) ?? [];
  const main = async () => (await levels()).map((v) => (v > 128 ? 1 : 0)).join('');
  // rgb.mp4 is a second of red, one of green and one of blue, and so on.
  await editor.seek(10);
  await expect.poll(main).toBe('100');
  await editor.seek(75);
  await expect.poll(main).toMatch(/^(010|001)$/);
  await editor.select(1);
  await editor.properties.getByRole('button', { name: 'Add effect' }).first().click();
  await page.getByRole('menuitem', { name: 'Invert' }).click();
  await expect.poll(main).toMatch(/^(101|110)$/);
  await page.keyboard.press('Control+z');
  await editor.seek(0);
  await expect.poll(main).toBe('100');
  // Green and blue go by while it plays.
  await page.evaluate(() => {
    const seen = new Set<string>();
    Object.assign(window, { seenByScopes: seen });
    const all = document.querySelectorAll('.scope-summary');
    const last = all[all.length - 1]!;
    new MutationObserver(() => { if (window.__vidr.player.getState().playing) seen.add(last.textContent ?? ''); })
      .observe(last, { childList: true, characterData: true, subtree: true });
  });
  await page.keyboard.press('Space');
  await expect.poll(() => editor.playhead(), { timeout: 15_000 }).toBeGreaterThan(130);
  await page.keyboard.press('Space');
  const seen = await page.evaluate(() => [...(window as unknown as { seenByScopes: Set<string> }).seenByScopes]);
  const kinds = new Set(seen.map((text) => (text.match(/\d+/g) ?? []).map((v) => (Number(v) > 128 ? 1 : 0)).join('')));
  expect([...kinds]).toEqual(expect.arrayContaining(['010', '001']));
});

test('opens and closes, by mouse, menu and keyboard, and stays as it was', async ({ editor, page }) => {
  await expect(scopes(editor)).toHaveCount(0);
  await toggle(editor).press('Enter');
  await expect(toggle(editor)).toHaveAttribute('aria-pressed', 'true');
  await expect(scopes(editor).getByRole('img')).toHaveCount(2);
  await scopes(editor).getByRole('button', { name: 'Vectorscope', exact: true }).press('Enter');
  await scopes(editor).getByRole('button', { name: 'Histogram', exact: true }).click();
  await page.reload();
  await expect(editor.timeline).toBeVisible();
  await expect(scope(editor, 'Waveform')).toBeVisible();
  await expect(scope(editor, 'Histogram')).toBeVisible();
  await expect(scopes(editor).getByRole('img')).toHaveCount(2);

  const split = page.getByRole('separator', { name: 'Width of the scopes' });
  const before = (await scopes(editor).boundingBox())!.width;
  await split.press('ArrowLeft');
  await expect.poll(async () => (await scopes(editor).boundingBox())!.width).toBeGreaterThan(before);

  await page.getByRole('menubar').getByText('View', { exact: true }).click();
  const entry = page.getByRole('menuitemcheckbox', { name: 'Scopes' });
  await expect(entry).toBeChecked();
  await entry.click();
  await expect(scopes(editor)).toHaveCount(0);
  await toggle(editor).click();
  await scopes(editor).getByRole('button', { name: 'Close the scopes' }).click();
  await page.reload();
  await expect(editor.timeline).toBeVisible();
  await expect(scopes(editor)).toHaveCount(0);
});

test('leaves the tools of the timeline in reach in a small window', async ({ editor, page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await toggle(editor).click();
  const split = page.getByRole('separator', { name: 'Width of the scopes' });
  for (const key of ['Home', 'End']) {
    await split.press(key);
    const box = (await editor.timeline.boundingBox())!;
    for (const name of ['Zoom in', 'Fit the whole timeline']) {
      const button = (await editor.timeline.getByRole('button', { name, exact: true }).boundingBox())!;
      expect(button.x + button.width, `${name}, ${key}`).toBeLessThanOrEqual(box.x + box.width);
    }
  }
});
