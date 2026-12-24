import { readFile, writeFile } from 'node:fs/promises';
import type { Page, TestInfo } from '@playwright/test';
import { type Colour, colourName, expect, type Editor, test } from './fixture';
import { fullPicture, Pictures, probe, subtitlesIn } from './media';

const WIDTH = 640;
const HEIGHT = 360;
const LONG = 'A sentence that is much too long for one line of a picture of this size, and that therefore has to be divided over more than one line of text';
const ARABIC = 'مرحبا بالعالم، هذا نص طويل جدا يجب أن ينقسم إلى أكثر من سطر واحد داخل الصورة حتى يستطيع الجميع قراءته بسهولة';
const JAPANESE = '今日はとても良い天気ですね。「散歩に行きましょう」と彼女は言いました。そして二人は出かけました。楽しい一日でした。';

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Export' });

/** The rgb.mp4 clip, 120 frames at 30: red 0–30, lime 30–60 … with subtitles from a file. */
async function build(editor: Editor, info: TestInfo, cues: string): Promise<void> {
  await editor.importRgb();
  await editor.place('rgb.mp4', 1, 0);
  const path = info.outputPath('in.srt');
  await writeFile(path, cues);
  await editor.chooseFiles(() => editor.menu('Subtitles', 'Import…'), [path]);
  await expect(editor.messages.getByText(/subtitles? from in\.srt/)).toBeVisible();
}

/** Exports a WebM in the size of the project. */
async function exportWebM(page: Page, info: TestInfo, subtitles?: string, withFile = false): Promise<string> {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const box = dialog(page);
  await box.getByRole('radio', { name: /^WebM/ }).click();
  await box.getByRole('combobox', { name: 'Size' }).selectOption({ label: 'Project size, 640 × 360' });
  if (subtitles) await box.getByRole('combobox', { name: 'Subtitles' }).selectOption({ label: subtitles });
  if (withFile) await box.getByRole('checkbox', { name: 'Also as an .srt file' }).check();
  await box.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(box.getByText('The video is ready.')).toBeVisible({ timeout: 90_000 });
  const path = info.outputPath('out.webm');
  const download = page.waitForEvent('download');
  await box.getByRole('button', { name: 'Download', exact: true }).click();
  await (await download).saveAs(path);
  return path;
}

/** Whether there are light letters anywhere: rgb.mp4 itself has none. */
const lit = (pictures: Pictures): boolean[] => Array.from({ length: pictures.count }, (_, i) => pictures.extremes(i).max > 105);

const SHORT = `1
00:00:00,333 --> 00:00:00,833
MMMM MMMM MMMM

2
00:00:02,000 --> 00:00:03,000
WWWW & <b>WWWW</b>
WWWW
`;
const frames = (from: number, to: number, count: number) => Array.from({ length: count }, (_, i) => i >= from && i < to);

test('in the picture from exactly their first frame to their last', async ({ editor, page }, info) => {
  await build(editor, info, SHORT);
  const file = await exportWebM(page, info);
  const pictures = await Pictures.read(file);
  const shown = lit(pictures);
  expect(shown).toEqual(frames(10, 25, pictures.count).map((on, i) => on || (i >= 60 && i < 90)));
  expect(await subtitlesIn(file)).toBeNull();
  // The picture around them is as it was.
  expect(colourName(pictures.at(12, 0.05, 0.1))).toBe('red' satisfies Colour);
});

test('left out, with a file beside the video', async ({ editor, page }, info) => {
  await build(editor, info, SHORT);
  const file = await exportWebM(page, info, 'Leave them out', true);
  expect(lit(await Pictures.read(file))).not.toContain(true);
  expect(await subtitlesIn(file)).toBeNull();
  const download = page.waitForEvent('download');
  await dialog(page).getByRole('button', { name: 'Download subtitles' }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toMatch(/\.srt$/);
  await saved.saveAs(info.outputPath('beside.srt'));
  const text = await readFile(info.outputPath('beside.srt'), 'utf8');
  expect(text.replaceAll('\r', '')).toContain('00:00:02,000 --> 00:00:03,000\nWWWW & WWWW\nWWWW');
});

test('as a track in WebM that FFmpeg reads, with the picture left alone', async ({ editor, page }, info) => {
  await build(editor, info, SHORT + `\n3\n00:00:03,200 --> 00:00:03,900\n${ARABIC}\n`);
  const file = await exportWebM(page, info, 'As a track to switch on');
  expect(lit(await Pictures.read(file))).not.toContain(true);
  const track = await subtitlesIn(file);
  expect(track?.codec).toBe('webvtt');
  expect(track?.text).toContain('00:00:00,333 --> 00:00:00,833\nMMMM MMMM MMMM');
  expect(track?.text).toContain('00:00:02,000 --> 00:00:03,000\nWWWW & WWWW\nWWWW');
  expect(track?.text).toContain(ARABIC);
  expect((await probe(file)).video?.frames).toBe((await Pictures.read(file)).count);
});

test('only WebM offers the track', async ({ editor, page }, info) => {
  await build(editor, info, SHORT);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const box = dialog(page);
  for (const [format, offered] of [['MP4', 0], ['Matroska (MKV)', 0], ['WebM', 1]] as const) {
    await box.getByRole('combobox', { name: 'Format' }).selectOption({ label: format });
    await expect(box.getByRole('combobox', { name: 'Subtitles' }).getByRole('option', { name: 'As a track to switch on' })).toHaveCount(offered);
  }
});

/** The part of the picture that has light letters, and the number of lines of text. */
async function letters(file: string, frame: number): Promise<{ left: number; right: number; top: number; bottom: number; lines: number }> {
  const data = await fullPicture(file, frame);
  expect(data.length).toBe(WIDTH * HEIGHT * 3);
  const rows = new Array<boolean>(HEIGHT).fill(false);
  let [left, right] = [WIDTH, -1];
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const o = (y * WIDTH + x) * 3;
      if (Math.min(data[o]!, data[o + 1]!, data[o + 2]!) < 150) continue;
      rows[y] = true;
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
  }
  return { left, right, top: rows.indexOf(true), bottom: rows.lastIndexOf(true), lines: rows.filter((on, y) => on && !rows[y - 1]).length };
}

test('long, Arabic and Japanese text is divided and stays inside the picture', async ({ editor, page }, info) => {
  const texts = [LONG, ARABIC, JAPANESE, 'X'.repeat(300)];
  await build(editor, info, texts.map((text, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},900\n${text}\n`).join('\n'));
  const file = await exportWebM(page, info);
  for (const [i, text] of texts.entries()) {
    const box = await letters(file, i * 30 + 10);
    const where = `${text.slice(0, 12)}: ${JSON.stringify(box)}`;
    // Wide text, in the lower half, clear of every edge and in the middle.
    expect(box.right - box.left, where).toBeGreaterThan(WIDTH * 0.4);
    expect(box.lines, where).toBeGreaterThan(1);
    expect(box.top, where).toBeGreaterThan(HEIGHT * 0.3);
    expect(box.bottom, where).toBeLessThan(HEIGHT - 8);
    expect(box.left, where).toBeGreaterThan(20);
    expect(box.right, where).toBeLessThan(WIDTH - 20);
    expect(Math.abs(box.left + box.right - WIDTH), where).toBeLessThan(30);
  }
});
