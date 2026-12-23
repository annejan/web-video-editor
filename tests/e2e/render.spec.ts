import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Clip, ProjectSettings, TitleStyle } from '../../src/core/types';
import { type Editor, expect, test } from './fixture';
import type { Rgb } from './media';

/** Pictures that the renderer once got wrong. Projects are set up through the store; what counts is on the screen. */

const run = promisify(execFile);
let folder = '';
const file = (name: string) => path.join(folder, name);
const box = (colour: string, x: number, y: number, w: number, h: number) => `drawbox=${x}:${y}:${w}:${h}:${colour}:fill`;
const make = (name: string, size: string, filters: string[], ...options: string[]) => run('ffmpeg', [
  '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=black:s=${size}:r=30:d=1,format=rgb24,${filters.join()}`, ...options, file(name),
]);

test.beforeAll(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'vidr-render-'));
  await Promise.all([
    // 480 × 360 stored, 640 × 360 shown.
    make('wide-pixels.mp4', '480x360', [
      box('red', 0, 0, 120, 360), box('lime', 120, 0, 240, 360), box('blue', 360, 0, 120, 360), 'setsar=4/3',
    ], '-c:v', 'libx264', '-crf', '10', '-pix_fmt', 'yuv420p'),
    make('stripes.png', '2560x1440', ["geq=r='255*lt(mod(X,4),2)':g='255*lt(mod(X,4),2)':b='255*lt(mod(X,4),2)'"], '-frames:v', '1'),
    // An ordinary green screen, and white, grey, black and skin in front of it.
    make('screen.png', '640x360', [
      box('0x3caa46', 0, 0, 320, 360), box('white', 320, 0, 80, 360), box('gray', 400, 0, 80, 360), box('0xc89678', 560, 0, 80, 360),
    ], '-frames:v', '1'),
    make('photo-a.png', '4000x3000', [box('red', 0, 0, 4000, 3000)], '-frames:v', '1'),
    make('photo-b.png', '4000x3000', [box('lime', 0, 0, 2000, 3000), box('blue', 2000, 0, 2000, 2990), box('white', 0, 2000, 2000, 1000)], '-frames:v', '1'),
  ]);
});
test.afterAll(() => rm(folder, { recursive: true, force: true }));

async function setUp(editor: Editor, settings: Partial<ProjectSettings>, ...files: string[]): Promise<void> {
  await editor.page.getByRole('combobox', { name: 'Preview quality' }).selectOption({ label: 'Full quality' });
  if (files.length > 0) {
    await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), files.map(file));
    for (const name of files) await expect(editor.asset(name)).toBeVisible();
  }
  await editor.page.evaluate((patch) => {
    const { store, ops } = window.__vidr;
    store.edit('Settings', (p) => ops.setSettings(p, patch));
  }, { width: 640, height: 360, ...settings });
}

interface Look {
  fit?: Clip['fit'];
  /** Types, with their default values. */
  effects?: string[];
}

/** Puts a picture on V1 for some frames, and the playhead at 0. */
async function place(editor: Editor, name: string, start: number, duration: number, look: Look = {}): Promise<void> {
  await editor.page.evaluate(({ name, start, duration, look }) => {
    const { store, ops } = window.__vidr;
    store.edit('Place', (p) => {
      const asset = Object.values(p.assets).find((a) => a.name === name)!;
      const trackId = p.tracks.find((t) => t.name === 'V1')!.id;
      const { project, clipIds } = ops.placeAsset(p, { assetId: asset.id, trackId, start, mode: 'overwrite', sourceOut: duration / 25 });
      const id = clipIds[0]!;
      const placed = ops.updateClip(project, id, (c) => ({ ...c, fit: look.fit ?? c.fit }));
      return (look.effects ?? []).reduce((q, type) => ops.addEffect(q, id, type), placed);
    });
    store.set({ selection: [], playhead: 0 });
  }, { name, start, duration, look });
}

async function placeTitle(editor: Editor, title: Partial<TitleStyle>, y = 0): Promise<void> {
  await editor.page.evaluate(({ title, y }) => {
    const { store, ops } = window.__vidr;
    store.edit('Title', (p) => {
      const { project, clipIds } = ops.placeTitle(p, { trackId: null, start: 0, title });
      return ops.updateClip(project, clipIds[0]!, (c) => ({ ...c, transform: { ...c.transform, y: { value: y, keyframes: [] } } }));
    });
    store.set({ selection: [], playhead: 0 });
  }, { title, y });
}

const near = (a: Rgb, b: Rgb, within: number) => a.every((v, i) => Math.abs(v - b[i]!) <= within);

/** The colours at some heights and widths, by eye. */
const expectColours = (editor: Editor, goals: [x: number, y: number, colour: Rgb][], within = 14) => expect.poll(async () => {
  const seen = await editor.colours(goals.map(([x, y]) => [x, y]));
  return seen.flatMap((c, i) => (near(c, goals[i]![2], within) ? [] : [`${goals[i]!.slice(0, 2).join()}: ${c.join()} for ${goals[i]![2].join()}`]));
}).toEqual([]);

/** Difference between the lightest and the darkest point on a short line in the middle. */
async function contrast(editor: Editor, across: 'x' | 'y'): Promise<number> {
  const steps = Array.from({ length: 300 }, (_, i) => 0.4 + (0.2 * i) / 300);
  const levels = (await editor.colours(steps.map((v) => (across === 'x' ? [v, 0.5] : [0.5, v])))).map((c) => c[1]);
  return Math.max(...levels) - Math.min(...levels);
}

const RED: Rgb = [255, 0, 0];
const LIME: Rgb = [0, 255, 0];
const BLUE: Rgb = [0, 0, 255];
const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];

test('a clip with wide pixels fills the frame with an effect too', async ({ editor }) => {
  await setUp(editor, {}, 'wide-pixels.mp4');
  await place(editor, 'wide-pixels.mp4', 0, 20);
  await expectColours(editor, [[0.1, 0.5, RED], [0.5, 0.5, LIME], [0.72, 0.5, LIME], [0.8, 0.5, BLUE], [0.97, 0.5, BLUE]]);
  await place(editor, 'wide-pixels.mp4', 0, 20, { effects: ['mirror'] });
  await expectColours(editor, [[0.9, 0.5, RED], [0.5, 0.5, LIME], [0.28, 0.5, LIME], [0.2, 0.5, BLUE], [0.03, 0.5, BLUE]]);
});

test('an effect does not soften a photo that is larger than the frame', async ({ editor }) => {
  await setUp(editor, {}, 'stripes.png');
  await place(editor, 'stripes.png', 0, 20, { fit: 'none' });
  await expect.poll(() => contrast(editor, 'x')).toBeGreaterThan(150);
  const plain = await contrast(editor, 'x');
  await place(editor, 'stripes.png', 0, 20, { fit: 'none', effects: ['invert'] });
  await editor.page.waitForTimeout(300);
  expect(Math.abs(await contrast(editor, 'x') - plain)).toBeLessThan(20);
});

test('long rolling credits stay sharp', async ({ editor }) => {
  await setUp(editor, {});
  // 96,000 pixels high: many times the size at which a title still is a single texture. Full blocks give broad stripes
  // of pure white in any font.
  const text = Array.from({ length: 3000 }, () => '\u2588'.repeat(20)).join('\n');
  await placeTitle(editor, { text, fontSize: 16, lineHeight: 2, shadow: false }, 5000);
  await expect.poll(() => contrast(editor, 'y')).toBeGreaterThan(240);
});

test('a line that begins with a Hebrew letter runs from right to left', async ({ editor }) => {
  await setUp(editor, {});
  // Only the letter reaches the upper half of its line.
  await placeTitle(editor, { text: '\u05d0......', fontSize: 160, shadow: false });
  const ink = async (from: number, to: number): Promise<number> => {
    const points = Array.from({ length: 40 }, (_, i): [number, number] => [from + ((to - from) * (i + 0.5)) / 40, 0.48]);
    return (await editor.colours(points)).filter((c) => c[1] > 200).length;
  };
  await expect.poll(() => ink(0.5, 1)).toBeGreaterThan(2);
  expect(await ink(0, 0.5)).toBe(0);
});

test('chroma key: pick the green in the monitor, and white, grey, black and skin stay', async ({ editor, page }) => {
  await setUp(editor, {}, 'screen.png');
  // The real one needs a person who points at the screen.
  await page.exposeFunction('pickedColour', async () => `#${(await editor.colour(0.25, 0.5)).map((v) => v.toString(16).padStart(2, '0')).join('')}`);
  await page.evaluate(() => {
    const { pickedColour } = window as unknown as { pickedColour: () => Promise<string> };
    Object.assign(window, { EyeDropper: class { async open() { return { sRGBHex: await pickedColour() }; } } });
  });
  await place(editor, 'screen.png', 0, 20, { effects: ['chroma-key'] });
  await editor.select(1);
  await editor.properties.getByRole('button', { name: 'Pick from picture' }).click();
  const field = editor.properties.getByRole('textbox', { name: 'Key colour, hexadecimal' });
  await expect(field).not.toHaveValue('#00ff00');
  const key = Number.parseInt((await field.inputValue()).slice(1), 16);
  expect(near([key >> 16, (key >> 8) & 255, key & 255], [0x3c, 0xaa, 0x46], 3), key.toString(16)).toBe(true);
  // Black is the background here, so the black part cannot be told from the green one.
  await expectColours(editor, [[0.25, 0.3, BLACK], [0.56, 0.3, WHITE], [0.68, 0.3, [128, 128, 128]], [0.95, 0.3, [200, 150, 120]]]);
  await page.keyboard.press('Control+z');
  await expect(field).toHaveValue('#00ff00');
});

test('a large photo goes to the graphics card before the cut, and comes out whole', async ({ editor, page }) => {
  await setUp(editor, {}, 'photo-a.png', 'photo-b.png');
  await place(editor, 'photo-b.png', 40, 40);
  await place(editor, 'photo-a.png', 0, 40);
  await expectColours(editor, [[0.5, 0.5, RED]]);
  const uploads = await page.evaluate(async () => {
    const { player } = window.__vidr;
    const frames: number[] = [];
    const { texSubImage2D } = WebGL2RenderingContext.prototype;
    WebGL2RenderingContext.prototype.texSubImage2D = function (this: WebGL2RenderingContext, ...args: never[]) {
      frames.push(player.getState().frame);
      (texSubImage2D as (...a: never[]) => void).apply(this, args);
    } as typeof texSubImage2D;
    await player.play();
    while (player.getState().frame < 45) await new Promise((r) => { setTimeout(r, 10); });
    player.pause();
    return frames;
  });
  expect(uploads.filter((frame) => frame < 40).length).toBeGreaterThan(0);
  const [left, right] = [0.13, 0.87];
  await expectColours(editor, [[0.25, 0.1, LIME], [0.25, 0.6, LIME], [0.25, 0.75, WHITE], [0.25, 0.97, WHITE], [0.75, 0.1, BLUE], [0.75, 0.97, BLUE],
    [left / 2, 0.5, BLACK], [(1 + right) / 2, 0.5, BLACK]]);
});
