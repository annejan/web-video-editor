import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Locator } from '@playwright/test';
import { type Editor, expect, test } from './fixture';
import type { Rgb } from './media';

/** Curves, look-up tables and lift, gamma and gain: exact to the pixel in the monitor, and the same in the export. */

const run = promisify(execFile);
const WIDTH = 320;
const HEIGHT = 180;
/** The test picture has flat squares of this size, each with another colour. */
const PATCH = 20;

let folder = '';
const file = (name: string) => path.join(folder, name);
const raw = async (...args: string[]): Promise<Buffer> =>
  (await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args, '-'], { encoding: 'buffer', maxBuffer: 2 ** 28 })).stdout;

/** A table that bends every channel and mixes them. */
function look(size: number): string {
  const lines = [`TITLE "Look of ${size}"`, `LUT_3D_SIZE ${size}`];
  const channel = (v: number) => Math.min(1, Math.max(0, v)).toFixed(6);
  for (let i = 0; i < size ** 3; i++) {
    const [r, g, b] = [i % size, Math.floor(i / size) % size, Math.floor(i / size / size)].map((v) => v / (size - 1)) as Rgb;
    lines.push([channel(0.9 * r ** 0.8 + 0.1 * g), channel(0.5 - 0.5 * Math.cos(Math.PI * g) + 0.1 * (r - b)), channel(0.8 * b ** 1.4 + 0.15 * (1 - r) * g)].join(' '));
  }
  return `${lines.join('\r\n')}\r\n`;
}

test.beforeAll(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'vidr-colour-'));
  const level = (a: number, b: number, c: number) => `mod(floor(X/${PATCH})*${a}+floor(Y/${PATCH})*${b}+${c}\\,256)`;
  await Promise.all([
    run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi',
      '-i', `nullsrc=s=${WIDTH}x${HEIGHT},format=gbrp,geq=r=${level(53, 91, 0)}:g=${level(37, 113, 40)}:b=${level(101, 29, 90)}`,
      '-frames:v', '1', '-pix_fmt', 'rgb24', file('patches.png')]),
    writeFile(file('look.cube'), look(17)),
    writeFile(file('gamma.cube'), `LUT_1D_SIZE 65\n${Array.from({ length: 65 }, (_, i) => `${(i / 64) ** 0.6} ${(i / 64) ** 1.7} ${1 - i / 64}`).join('\n')}`),
    writeFile(file('cut-off.cube'), look(17).slice(0, 5000)),
    writeFile(file('photo.cube'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3])),
  ]);
});
test.afterAll(() => rm(folder, { recursive: true, force: true }));

/** Red, green and blue of every pixel, row by row. */
const original = (): Promise<Buffer> => raw('-i', file('patches.png'), '-f', 'rawvideo', '-pix_fmt', 'rgb24');

/** The test picture on V1 in a project of its size, selected, with one effect from the menu. */
async function start(editor: Editor, effect: string): Promise<void> {
  const { page } = editor;
  await page.getByRole('combobox', { name: 'Preview quality' }).selectOption({ label: 'Full quality' });
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [file('patches.png')]);
  await expect(editor.asset('patches.png')).toBeVisible();
  await page.evaluate(([width, height]) => {
    const { store, ops } = window.__vidr;
    store.edit('Place', (p) => {
      const trackId = p.tracks.find((t) => t.name === 'V1')!.id;
      const small = ops.setSettings(p, { width, height });
      return ops.placeAsset(small, { assetId: Object.keys(p.assets)[0]!, trackId, start: 0, mode: 'overwrite', sourceOut: 1 }).project;
    });
  }, [WIDTH, HEIGHT] as const);
  await editor.fit();
  await editor.select(1);
  await editor.seek(5);
  await editor.properties.getByRole('button', { name: 'Add effect' }).first().click();
  await page.getByRole('menuitem', { name: effect, exact: true }).click();
}

/** The picture of the monitor with one pixel of the project on one of the screen, as `original` gives it. */
async function shown({ page, picture }: Editor): Promise<Buffer> {
  const place = (on: boolean) => picture.evaluate((canvas, [on, width, height]) => {
    const change = (e: HTMLElement | SVGElement, style: string) => {
      if (on) e.dataset['style'] = e.style.cssText;
      e.style.cssText = on ? `${e.style.cssText};${style}` : e.dataset['style']!;
    };
    // Everything around it that cuts it off or gives it another corner to start from.
    for (let e = canvas.parentElement; e; e = e.parentElement) change(e, 'contain:none;container-type:normal;overflow:visible;transform:none');
    change(canvas, `position:fixed;left:0;top:0;width:${width}px;height:${height}px;z-index:9999`);
  }, [on, WIDTH, HEIGHT] as const);
  await place(true);
  const png = file(`shown-${Math.random()}.png`);
  await writeFile(png, await page.screenshot({ clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT } }));
  await place(false);
  return raw('-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgb24');
}

/** The largest difference of any channel of any pixel, in steps of 8 bits. */
function difference(a: ArrayLike<number>, b: ArrayLike<number>): number {
  expect(a.length).toBe(b.length);
  let most = 0;
  for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i]! - b[i]!));
  return most;
}

/** Waits until the monitor shows this. */
const expectShown = (editor: Editor, wanted: ArrayLike<number>, within: number) =>
  expect.poll(async () => difference(await shown(editor), wanted), { message: 'largest difference with the monitor' }).toBeLessThanOrEqual(within);

/** What ffmpeg makes of the picture, not rounded. Its own way from 8 bits to fractions is off by up to a step, so not that. */
async function filtered(filter: string): Promise<Float32Array> {
  const pixels = await original();
  const count = WIDTH * HEIGHT;
  const planes = new Float32Array(count * 3);
  // Green, blue, red.
  for (let i = 0; i < count; i++) [1, 2, 0].forEach((c, plane) => { planes[plane * count + i] = pixels[i * 3 + c]! / 255; });
  const input = file(`${Math.random()}.raw`);
  await writeFile(input, Buffer.from(planes.buffer));
  const out = await raw('-f', 'rawvideo', '-pix_fmt', 'gbrpf32le', '-s', `${WIDTH}x${HEIGHT}`, '-i', input, '-vf', filter, '-f', 'rawvideo', '-pix_fmt', 'gbrpf32le');
  const result = new Float32Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength));
  return Float32Array.from({ length: count * 3 }, (_, i) => Math.min(1, Math.max(0, result[[2, 0, 1][i % 3]! * count + Math.floor(i / 3)]!)) * 255);
}

const loadTable = (editor: Editor, name: string) =>
  editor.chooseFiles(() => editor.properties.getByRole('button', { name: 'Load file…' }).click(), [file(name)]);

/** Exports the project and compares every square with the monitor. */
async function expectSameInExport(editor: Editor, save: (name: string) => string): Promise<void> {
  const { page } = editor;
  const monitor = await shown(editor);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('radio', { name: /^Best quality/ }).click();
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(dialog.getByText('The video is ready.')).toBeVisible({ timeout: 60_000 });
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download' }).click();
  const video = save((await download).suggestedFilename());
  await (await download).saveAs(video);
  // Averages of small squares, with the exact conversion from the colours of video: the usual one is a few steps off.
  const [width, height] = [WIDTH / 5, HEIGHT / 5];
  const pictures = await raw('-i', video, '-vf', `scale=${width}:${height}:flags=area+accurate_rnd+full_chroma_int`, '-f', 'rawvideo', '-pix_fmt', 'rgb24');
  const start = 5 * width * height * 3;
  let most = 0;
  let sum = 0;
  let count = 0;
  for (let y = PATCH / 2; y < HEIGHT; y += PATCH) {
    for (let x = PATCH / 2; x < WIDTH; x += PATCH) {
      for (let c = 0; c < 3; c++) {
        const exported = pictures[start + (Math.floor(y / 5) * width + Math.floor(x / 5)) * 3 + c]!;
        const off = Math.abs(exported - monitor[(y * WIDTH + x) * 3 + c]!);
        most = Math.max(most, off);
        sum += off;
        count++;
      }
    }
  }
  // What the codec does to the same picture without any effect: 7 at most, 1.2 on average.
  expect(most).toBeLessThanOrEqual(8);
  expect(sum / count).toBeLessThan(1.5);
}

const point = (editor: Editor, index: number): Locator => editor.properties.getByRole('button', { name: new RegExp(`^Point ${index}:`) });

test('a look-up table gives the colours that ffmpeg gives, in the monitor and in the export', async ({ editor }, info) => {
  await start(editor, 'Look-up table (LUT)');
  const before = await original();
  await expectShown(editor, before, 0);
  await loadTable(editor, 'look.cube');
  await expect(editor.properties.getByText('17 × 17 × 17 points, “Look of 17”')).toBeVisible();
  const goal = await filtered(`lut3d=${file('look.cube')}`);
  expect(difference(goal, before)).toBeGreaterThan(40);
  await expectShown(editor, goal, 0.6);
  await editor.setNumber('Strength', 0.5);
  await expectShown(editor, goal.map((v, i) => (v + before[i]!) / 2), 0.6);
  await editor.setNumber('Strength', 1);
  await expectShown(editor, goal, 0.6);
  await expectSameInExport(editor, (name) => info.outputPath(name));
});

test('a table per channel, choosing between tables, and undo', async ({ editor, page }) => {
  await start(editor, 'Look-up table (LUT)');
  await loadTable(editor, 'gamma.cube');
  const goal = await filtered(`lut1d=${file('gamma.cube')}`);
  await expectShown(editor, goal, 0.6);
  await loadTable(editor, 'look.cube');
  const tables = async () => Object.values((await editor.project()).luts ?? {}).map((l) => l.name);
  await expect.poll(tables).toEqual(['look']);
  await page.keyboard.press('Control+z');
  await expect.poll(tables).toEqual(['gamma']);
  await expectShown(editor, goal, 0.6);
  await editor.properties.getByRole('combobox', { name: 'Look-up table' }).selectOption({ label: 'None' });
  await expectShown(editor, await original(), 0);
  expect(await editor.project()).not.toHaveProperty('luts');
  await page.keyboard.press('Control+z');
  await expectShown(editor, goal, 0.6);
});

test('a damaged table is explained and changes nothing', async ({ editor, page, allowedErrors }) => {
  allowedErrors.push(/could not be used/);
  await start(editor, 'Look-up table (LUT)');
  await loadTable(editor, 'cut-off.cube');
  await expect(editor.messages.getByText(/should have 4,913 lines of values.*It may have been cut off/)).toBeVisible();
  await loadTable(editor, 'photo.cube');
  await expect(editor.messages.getByText(/photo\.cube.*not a colour look-up table/)).toBeVisible();
  expect(await editor.project()).not.toHaveProperty('luts');
  await expect(page.getByRole('button', { name: 'Load file…' })).toBeVisible();
});

test('a table and curves come back after a reload and from a project file', async ({ editor, page }, info) => {
  await start(editor, 'Look-up table (LUT)');
  await loadTable(editor, 'look.cube');
  const goal = await filtered(`lut3d=${file('look.cube')}`);
  await expectShown(editor, goal, 0.6);
  // A second clip with the same table.
  await page.keyboard.press('Control+c');
  await editor.seek(40);
  await page.keyboard.press('Control+v');
  const before = await editor.project();
  expect(before.tracks.flatMap((t) => t.clips).map((c) => c.effects[0]!.lut)).toEqual(Array(2).fill(Object.keys(before.luts!)[0]));

  const download = page.waitForEvent('download');
  await page.keyboard.press('Control+s');
  const saved = info.outputPath('look.vidr.json');
  await (await download).saveAs(saved);
  const text = await readFile(saved, 'utf8');
  expect(text.split('"low"')).toHaveLength(2);
  // 17³ points of three values of two bytes, in base64.
  expect(text.length).toBeLessThan(17 ** 3 * 8 + 12_000);

  await page.reload();
  await expect(editor.clips(1)).toHaveCount(2);
  expect((await editor.project()).luts).toEqual(before.luts);
  await editor.seek(5);
  await expectShown(editor, goal, 0.6);

  await editor.menu('Project', 'New project');
  await expect(editor.clips(1)).toHaveCount(0);
  await editor.chooseFiles(() => editor.menu('Project', 'Open from file…'), [saved]);
  await expect(editor.clips(1)).toHaveCount(2);
  expect((await editor.project()).luts).toEqual(before.luts);
  await editor.seek(5);
  await expectShown(editor, goal, 0.6);
});

test('curves with the mouse: add, move and remove points', async ({ editor, page }, info) => {
  await start(editor, 'Curves');
  const { properties } = editor;
  await expectShown(editor, await original(), 0);
  const curve = async (key: string) => (await editor.project()).tracks.flatMap((t) => t.clips)[0]!.effects[0]!.curves![key]!;
  const square = properties.getByRole('group', { name: 'Master curve' });
  await square.scrollIntoViewIfNeeded();
  const box = (await square.boundingBox())!;
  const at = (x: number, y: number) => ({ x: box.x + (x / 255) * box.width, y: box.y + (1 - y / 255) * box.height });

  await editor.drag(at(100, 100), at(80, 160));
  await expect(square.getByRole('button')).toHaveCount(3);
  const [, middle] = await curve('master');
  expect(Math.abs(middle!.x * 255 - 80)).toBeLessThan(1.5);
  expect(Math.abs(middle!.y * 255 - 160)).toBeLessThan(1.5);
  // Adding and dragging is one step.
  await page.keyboard.press('Control+z');
  expect(await curve('master')).toHaveLength(2);
  await page.keyboard.press('Control+Shift+z');
  expect(await curve('master')).toHaveLength(3);

  // Dragged far outside, a point stops at its neighbours and at the edge.
  await editor.drag(at(middle!.x * 255, middle!.y * 255), at(400, -100));
  const [, moved] = await curve('master');
  expect(moved!.x).toBeLessThan(1);
  expect(moved!.x).toBeGreaterThan(0.99);
  expect(moved!.y).toBe(0);
  await properties.getByRole('button', { name: 'Remove the point' }).click();
  expect(await curve('master')).toEqual([{ x: 0, y: 0 }, { x: 1, y: 1 }]);

  // A straight line from white to black turns a channel round.
  await properties.getByRole('button', { name: 'Red', exact: true }).click();
  await editor.drag(at(0, 0), at(0, 255));
  await editor.drag(at(255, 255), at(255, 0));
  const pixels = await original();
  await expectShown(editor, pixels.map((v, i) => (i % 3 === 0 ? 255 - v : v)), 0);
  await expectSameInExport(editor, (name) => info.outputPath(name));
});

test('a curve point keeps to the pointer, and Escape gives up a drag', async ({ editor, page }) => {
  await start(editor, 'Curves');
  const values = async () => (await editor.project()).tracks.flatMap((t) => t.clips)[0]!.effects[0]!.curves!['master']!
    .map((p) => [p.x, p.y].map((v) => Math.round(v * 255)));
  await editor.properties.getByRole('button', { name: 'Add a point' }).click();
  await page.keyboard.press('Shift+ArrowUp');
  const before = [[0, 0], [128, 138], [255, 255]];
  expect(await values()).toEqual(before);
  const undoLabel = () => page.evaluate(() => window.__vidr.store.getState().undoLabel);
  const last = await undoLabel();

  const middle = async () => {
    const box = (await point(editor, 2).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const { x, y } = await middle();
  // Taken at its edge by an unsteady hand it stays where it is.
  await page.mouse.move(x + 4, y + 4);
  await page.mouse.down();
  await page.mouse.move(x + 5, y + 4);
  await page.mouse.up();
  expect(await values()).toEqual(before);
  expect(await undoLabel()).toBe(last);
  // Dragged, it goes as far as the pointer and does not jump to it.
  await editor.drag({ x: x + 4, y: y + 4 }, { x: x + 4, y: y + 34 });
  const moved = await middle();
  expect(Math.abs(moved.x - x)).toBeLessThan(1);
  expect(Math.abs(moved.y - y - 30)).toBeLessThan(1);
  await page.keyboard.press('Control+z');
  expect(await values()).toEqual(before);

  const square = (await editor.properties.getByRole('group', { name: 'Master curve' }).boundingBox())!;
  for (const from of [{ x, y }, { x: square.x + square.width * 0.2, y: square.y + square.height * 0.3 }]) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 10, from.y + 40, { steps: 3 });
    expect(await values()).not.toEqual(before);
    await page.keyboard.press('Escape');
    expect(await values()).toEqual(before);
    await page.mouse.move(from.x, from.y + 20);
    await page.mouse.up();
    expect(await values()).toEqual(before);
  }
  expect(await undoLabel()).toBe(last);
});

test('curves with the keyboard', async ({ editor, page }) => {
  await start(editor, 'Curves');
  const { properties } = editor;
  const values = async (key = 'master') => (await editor.project()).tracks.flatMap((t) => t.clips)[0]!.effects[0]!.curves![key]!
    .map((p) => [p.x, p.y].map((v) => Math.round(v * 255)));
  await properties.getByRole('button', { name: 'Add a point' }).press('Enter');
  await expect(point(editor, 2)).toBeFocused();
  await expect(point(editor, 2)).toHaveAccessibleName('Point 2: 128 becomes 128');
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowLeft');
  expect(await values()).toEqual([[0, 0], [127, 139], [255, 255]]);
  // The arrows do not move the playhead, nor does Delete remove the clip.
  expect(await editor.playhead()).toBe(5);
  await page.keyboard.press('Delete');
  expect(await values()).toEqual([[0, 0], [255, 255]]);
  await expect(point(editor, 1)).toBeFocused();
  await page.keyboard.press('Delete');
  await expect(editor.clips(1)).toHaveCount(1);
  expect(await values()).toEqual([[0, 0], [255, 255]]);

  // Black to 51 and white to 204: every level in between on a straight line.
  await properties.getByRole('textbox', { name: 'To level' }).fill('51');
  await page.keyboard.press('Enter');
  await point(editor, 2).focus();
  await properties.getByRole('textbox', { name: 'To level' }).fill('204');
  await page.keyboard.press('Enter');
  const pixels = await original();
  await expectShown(editor, Float32Array.from(pixels, (v) => 51 + v * 0.6), 0.51);
  await properties.getByRole('button', { name: 'Reset the master curve' }).click();
  await expectShown(editor, pixels, 0);
});

test('lift, gamma and gain per channel', async ({ editor }, info) => {
  await start(editor, 'Lift / gamma / gain');
  const pixels = await original();
  await expectShown(editor, pixels, 0);
  await expect(editor.properties.getByRole('textbox', { name: 'Gain red, value' })).toHaveCount(0);
  await editor.properties.getByRole('button', { name: 'Red, green and blue' }).click();
  await editor.setNumber('Gain red', 0.5);
  await editor.setNumber('Lift blue', 0.2);
  await editor.setNumber('Gamma green', 2);
  const goal = Float32Array.from(pixels, (v, i) => [v * 0.5, 255 * Math.sqrt(v / 255), v + 0.2 * (255 - v)][i % 3]!);
  await expectShown(editor, goal, 0.6);
  await expectSameInExport(editor, (name) => info.outputPath(name));
});
