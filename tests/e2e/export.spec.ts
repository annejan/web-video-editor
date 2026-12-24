import type { Page } from '@playwright/test';
import { colourName, expect, type Editor, test } from './fixture';
import { Pictures, probe, type Rgb, Sound } from './media';

/**
 * 640 × 360 at 30 frames per second, 200 frames:
 *
 *   V2            Title 90 to 200
 *   V1  red 0–30 | lime 30–60 | blue 60–120 | colour clip 120–200, crossfade 15 frames
 *   A1  440 Hz 0–120                        | 550 Hz 130–200
 */
async function buildTimeline(editor: Editor): Promise<void> {
  const { page } = editor;
  await editor.importRgb();
  await editor.import('tone.wav');
  await editor.place('rgb.mp4', 1, 0);
  // Second 1 to 3 goes: red runs straight into green.
  for (const frame of [30, 90]) {
    await editor.seek(frame);
    await page.getByTestId('tl-split').click();
  }
  await editor.select(1, 1);
  await page.keyboard.press('Shift+Delete');
  await editor.seek(120);
  await editor.menu('Add', 'Colour');
  await editor.properties.getByRole('textbox', { name: 'Duration', exact: true }).fill('80');
  await page.keyboard.press('Enter');
  const colour = editor.properties.getByRole('textbox', { name: 'Colour, hexadecimal' });
  await colour.fill('#c08040');
  await page.keyboard.press('Enter');
  await editor.properties.getByRole('combobox', { name: 'Transition into this clip' }).selectOption({ label: 'Crossfade' });
  await editor.seek(90);
  await editor.menu('Add', 'Title');
  await editor.properties.getByRole('textbox', { name: 'Duration', exact: true }).fill('110');
  await page.keyboard.press('Enter');
  await editor.properties.getByRole('textbox', { name: 'Text', exact: true }).fill('MMMM');
  await editor.setNumber('Size', 90);
  await editor.place('tone.wav', 2, 130);
  const tone = editor.clips(2).last();
  await tone.click();
  await editor.properties.getByRole('textbox', { name: 'Duration', exact: true }).fill('70');
  await page.keyboard.press('Enter');
  expect((await editor.layout()).map((c) => [c.track, c.start, c.duration])).toEqual([
    ['V2', 90, 110], ['V1', 0, 30], ['V1', 30, 90], ['V1', 120, 80], ['A1', 0, 30], ['A1', 30, 90], ['A1', 130, 70],
  ]);
}

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Export' });

/** Presses Export in the dialog, waits, and downloads the result. Returns the file and the seconds it took. */
async function finish(page: Page, saveTo: (name: string) => string): Promise<string> {
  const box = dialog(page);
  await box.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(box.getByText('The video is ready.')).toBeVisible({ timeout: 90_000 });
  const download = page.waitForEvent('download');
  await box.getByRole('button', { name: 'Download' }).click();
  const file = await download;
  const path = saveTo(file.suggestedFilename());
  await file.saveAs(path);
  return path;
}

const near = (a: Rgb, b: Rgb, within: number) => a.every((v, i) => Math.abs(v - b[i]!) <= within);

async function checkPictures(file: string): Promise<void> {
  const pictures = await Pictures.read(file);
  expect(pictures.count).toBe(200);
  const names = Array.from({ length: 120 }, (_, i) => colourName(pictures.at(i, 0.05, 0.1)));
  const expected = [...Array<string>(30).fill('red'), ...Array<string>(30).fill('lime'), ...Array<string>(60).fill('blue')];
  // Every single picture, so the cuts are exact to the frame.
  expect(names).toEqual(expected);
  // The crossfade: 15 frames, sampled in the middle of each. The blue clip runs on under it.
  for (let i = 0; i < 15; i++) {
    const p = (i + 0.5) / 15;
    const goal: Rgb = [0xc0 * p, 0x80 * p, 255 + (0x40 - 255) * p];
    expect(near(pictures.at(120 + i, 0.05, 0.1), goal, 12), `frame ${120 + i}: ${pictures.at(120 + i, 0.05, 0.1)} for ${goal.map(Math.round)}`).toBe(true);
  }
  for (const frame of [135, 160, 199]) expect(near(pictures.at(frame, 0.05, 0.1), [0xc0, 0x80, 0x40], 8)).toBe(true);
  // The title: white letters in the middle from frame 90 on, not before.
  expect(pictures.extremes(89).max).toBeLessThan(110);
  expect(pictures.extremes(90).max).toBeGreaterThan(170);
  expect(pictures.extremes(199).max).toBeGreaterThan(200);
}

async function checkSound(file: string): Promise<void> {
  const sound = await Sound.read(file);
  expect(Math.abs(sound.seconds - 200 / 30)).toBeLessThan(0.05);
  expect(sound.tone(0.2, 0.9)).toBeCloseTo(440, 0);
  expect(sound.tone(1.2, 3.8)).toBeCloseTo(440, 0);
  expect(sound.tone(4.5, 6.5)).toBeCloseTo(550, 0);
  // Silence between the two, from 4.00 to 4.33 s.
  expect(sound.level(3.9, 3.98)).toBeGreaterThan(0.05);
  expect(sound.level(4.03, 4.31)).toBeLessThan(0.003);
  expect(sound.level(4.35, 4.45)).toBeGreaterThan(0.05);
}

test('WebM: every picture, the transition, the title and the sound are right', async ({ editor, page }, info) => {
  await buildTimeline(editor);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await dialog(page).getByRole('radio', { name: /^WebM/ }).click();
  await dialog(page).getByRole('combobox', { name: 'Size' }).selectOption({ label: 'Project size, 640 × 360' });
  const file = await finish(page, (name) => info.outputPath(name));
  expect(file).toMatch(/\.webm$/);
  expect(await probe(file)).toMatchObject({
    format: 'matroska,webm', video: { codec: 'vp9', width: 640, height: 360, frames: 200 }, audio: { codec: 'opus', channels: 2, sampleRate: 48000 },
  });
  await checkPictures(file);
  await checkSound(file);
});

test('MP4: the same timeline, and what the monitor shows is what is exported', async ({ editor, page }, info) => {
  await buildTimeline(editor);
  const shown: Rgb[] = [];
  for (const frame of [10, 45, 100, 127, 180]) {
    await editor.seek(frame);
    await page.waitForTimeout(300);
    shown.push(await editor.colour(0.05, 0.1));
  }
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await dialog(page).getByRole('radio', { name: /^Best quality/ }).click();
  const file = await finish(page, (name) => info.outputPath(name));
  expect(file).toMatch(/\.mp4$/);
  const facts = await probe(file);
  expect(facts).toMatchObject({ video: { codec: 'h264', width: 640, height: 360, fps: '30/1', frames: 200, range: 'tv' }, audio: { codec: 'aac', channels: 2, sampleRate: 48000 } });
  expect(Math.abs(facts.duration - 200 / 30)).toBeLessThan(0.05);
  await checkPictures(file);
  await checkSound(file);
  const pictures = await Pictures.read(file);
  [10, 45, 100, 127, 180].forEach((frame, i) => {
    expect(near(pictures.at(frame, 0.05, 0.1), shown[i]!, 10), `frame ${frame}: ${pictures.at(frame, 0.05, 0.1)}, monitor ${shown[i]}`).toBe(true);
  });
});

test('only the marked part, in another size', async ({ editor, page }, info) => {
  await buildTimeline(editor);
  await editor.seek(50);
  await editor.monitor.getByRole('button', { name: 'Mark in' }).click();
  await editor.seek(69);
  await editor.monitor.getByRole('button', { name: 'Mark out' }).click();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await dialog(page).getByRole('radio', { name: /^Web 720p/ }).click();
  await expect(dialog(page).getByRole('radio', { name: /^Marked part/ })).toBeChecked();
  const file = await finish(page, (name) => info.outputPath(name));
  expect(await probe(file)).toMatchObject({ video: { width: 1280, height: 720, frames: 20 } });
  const pictures = await Pictures.read(file);
  const names = Array.from({ length: 20 }, (_, i) => colourName(pictures.at(i, 0.05, 0.1)));
  expect(names).toEqual([...Array<string>(10).fill('lime'), ...Array<string>(10).fill('blue')]);
});

test('sound only', async ({ editor, page }, info) => {
  await buildTimeline(editor);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await dialog(page).getByRole('radio', { name: /^Sound only/ }).click();
  await dialog(page).getByRole('combobox', { name: 'Format' }).selectOption({ label: 'WAV, sound only' });
  const file = await finish(page, (name) => info.outputPath(name));
  expect(file).toMatch(/\.wav$/);
  expect(await probe(file)).toMatchObject({ format: 'wav', video: null, audio: { codec: 'pcm_s16le', channels: 2, sampleRate: 48000 } });
  const sound = await Sound.read(file);
  // Uncompressed, so exact to the sample.
  expect(sound.samples.length).toBe(320_000);
  await checkSound(file);
});

test('a finished export stays available after the clean-up that follows a start', async ({ editor, page }, info) => {
  await editor.import('tone.wav');
  await editor.place('tone.wav', 2, 0);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await dialog(page).getByRole('radio', { name: /^Sound only/ }).click();
  const box = dialog(page);
  await box.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(box.getByText('The video is ready.')).toBeVisible();
  // Old exports are removed ten seconds after the start; this one was made before that.
  expect(await page.evaluate(() => performance.now())).toBeLessThan(9_000);
  await page.waitForFunction(() => performance.now() > 12_000);
  const download = page.waitForEvent('download');
  await box.getByRole('button', { name: 'Download' }).click();
  const file = info.outputPath((await download).suggestedFilename());
  await (await download).saveAs(file);
  expect(Math.abs((await probe(file)).duration - 3)).toBeLessThan(0.05);
});

test('an export can be cancelled, and works after that', async ({ editor, page }, info) => {
  await editor.import('card.mp4');
  await editor.place('card.mp4', 1, 0);
  await editor.seek(200);
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+v');
  }
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const box = dialog(page);
  await box.getByRole('radio', { name: /^Web 1080p/ }).click();
  await box.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(box.getByText('Rendering')).toHaveCount(0);
  await expect(box.locator('.export-percent')).toHaveText(/^\d+ %$/, { timeout: 30_000 });
  await box.getByRole('button', { name: 'Cancel export' }).click();
  await expect(box.getByRole('button', { name: 'Export', exact: true })).toBeVisible();
  // Nothing is left in the browser's storage.
  await expect.poll(() => page.evaluate(async () => {
    const names: string[] = [];
    const walk = async (dir: FileSystemDirectoryHandle, path: string): Promise<void> => {
      for await (const [name, entry] of dir.entries()) {
        if (entry.kind === 'directory') await walk(entry as FileSystemDirectoryHandle, `${path}${name}/`);
        else names.push(path + name);
      }
    };
    await walk(await navigator.storage.getDirectory(), '');
    return names.filter((n) => /export/i.test(n));
  })).toEqual([]);

  await box.getByRole('radio', { name: /^Sound only/ }).click();
  const file = await finish(page, (name) => info.outputPath(name));
  expect(Math.abs((await probe(file)).duration - 40)).toBeLessThan(0.1);
});

test('a missing file stops the export with a readable message', async ({ editor, page, allowedErrors }) => {
  allowedErrors.push(/console: Export failed/);
  await editor.importRgb();
  await editor.place('rgb.mp4', 1, 0);
  await page.evaluate(async () => {
    const { media, store } = window.__vidr;
    await media.forget(Object.keys(store.getState().project.assets)[0]!);
  });
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await dialog(page).getByRole('radio', { name: /^Best quality/ }).click();
  await dialog(page).getByRole('button', { name: 'Export', exact: true }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('rgb.mp4');
});
