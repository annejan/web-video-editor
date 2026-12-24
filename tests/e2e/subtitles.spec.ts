import { readFile, writeFile } from 'node:fs/promises';
import type { Locator, Page, TestInfo } from '@playwright/test';
import { expect, type Editor, test } from './fixture';

const lane = (page: Page): Locator => page.getByTestId('subtitle-lane');
const items = (page: Page): Locator => lane(page).locator('[data-subtitle-id]');
const list = (page: Page): Locator => page.getByRole('region', { name: 'List of subtitles' });

/** Start, end and text of every subtitle. */
const facts = async (editor: Editor): Promise<[number, number, string][]> =>
  ((await editor.project()).subtitles?.items ?? []).map((s) => [s.start, s.start + s.duration, s.text]);

const time = (frame: number): string => {
  const ms = Math.round((frame * 1000) / 30);
  const part = (n: number, size = 2) => String(n).padStart(size, '0');
  return `${part(Math.floor(ms / 3_600_000))}:${part(Math.floor(ms / 60_000) % 60)}:${part(Math.floor(ms / 1000) % 60)},${part(ms % 1000, 3)}`;
};
const srt = (cues: [number, number, string][]): string =>
  cues.map(([from, to, text], i) => `${i + 1}\n${time(from)} --> ${time(to)}\n${text}\n`).join('\n');

async function make(info: TestInfo, name: string, content: string | Uint8Array): Promise<string> {
  const path = info.outputPath(name);
  await writeFile(path, content);
  return path;
}

async function importFile(editor: Editor, path: string): Promise<void> {
  await editor.chooseFiles(() => editor.menu('Subtitles', 'Import…'), [path]);
}

/** An entry of the Subtitles menu with a tick. */
async function toggle(page: Page, name: string): Promise<void> {
  await page.getByRole('menubar').getByText('Subtitles', { exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name }).click();
}

/** Where a frame is on the subtitle track, when the timeline has been fitted. */
async function at(page: Page, frame: number): Promise<{ x: number; y: number }> {
  const box = (await lane(page).boundingBox())!;
  const zoom = await page.evaluate(() => window.__vidr.store.getState().zoom);
  return { x: box.x + frame * zoom, y: box.y + 12 };
}

const CUES: [number, number, string][] = [[10, 40, 'One'], [60, 90, 'Two'], [100, 130, 'Three']];

async function withCues(editor: Editor, info: TestInfo, cues = CUES): Promise<void> {
  await editor.importRgb();
  await editor.place('rgb.mp4', 1, 0);
  await importFile(editor, await make(info, 'film.srt', srt(cues)));
  await expect.poll(() => facts(editor)).toEqual(cues);
  await editor.fit();
}

test('a subtitle is added at the playhead, typed in place, and shows in the picture', async ({ editor, page }) => {
  await editor.importRgb();
  await editor.place('rgb.mp4', 1, 0);
  await expect(page.getByTestId('subtitle-row')).toHaveCount(0);
  await toggle(page, 'Subtitle track');
  await expect(page.getByTestId('subtitle-row')).toBeVisible();
  await editor.seek(30);
  await page.keyboard.press('Shift+S');
  const field = page.getByRole('textbox', { name: 'Subtitle text' });
  await expect(field).toBeFocused();
  const light = async () => {
    const colours = await editor.colours(Array.from({ length: 1200 }, (_, i) => [0.3 + (i % 60) * 0.4 / 60, 0.8 + Math.floor(i / 60) * 0.01]));
    // No colour of the clip has red and blue together.
    return colours.filter((c) => Math.min(c[0], c[2]) > 90).length;
  };
  expect(await light()).toBe(0);
  await field.fill('MMMM MMMM');
  await field.press('Shift+Enter');
  await field.pressSequentially('WWWW');
  await expect.poll(light).toBeGreaterThan(10);
  await field.press('Enter');
  await expect(field).toHaveCount(0);
  expect(await facts(editor)).toEqual([[30, 120, 'MMMM MMMM\nWWWW']]);
  // It is over on its last frame, not one later.
  await editor.seek(119);
  await expect.poll(light).toBeGreaterThan(10);
  await editor.seek(120);
  await expect.poll(light).toBe(0);
  // The text is one step, the subtitle another.
  await page.keyboard.press('Control+z');
  expect(await facts(editor)).toEqual([[30, 120, '']]);
  await page.keyboard.press('Control+z');
  await expect(items(page)).toHaveCount(0);
});

test('subtitles are moved, trimmed, split, joined and deleted, and never overlap', async ({ editor, page }, info) => {
  await withCues(editor, info);
  await test.step('move, with snapping to the next one', async () => {
    await editor.drag(await at(page, 25), await at(page, 44));
    expect((await facts(editor))[0]).toEqual([30, 60, 'One']);
    await page.keyboard.press('Control+z');
  });
  await test.step('a place that is taken is not overwritten', async () => {
    await editor.drag(await at(page, 25), await at(page, 78));
    const now = await facts(editor);
    expect(now).toHaveLength(3);
    now.slice(1).forEach((s, i) => expect(s[0]).toBeGreaterThanOrEqual(now[i]![1]));
    await page.keyboard.press('Control+z');
    expect(await facts(editor)).toEqual(CUES);
  });
  await test.step('trim, as far as the neighbour', async () => {
    const edge = await at(page, 40);
    await editor.drag({ x: edge.x - 3, y: edge.y }, await at(page, 75));
    expect((await facts(editor))[0]).toEqual([10, 60, 'One']);
    await page.keyboard.press('Control+z');
  });
  await test.step('split with the razor, and at the playhead', async () => {
    await page.keyboard.press('x');
    const cut = await at(page, 75);
    await page.mouse.click(cut.x, cut.y);
    await page.keyboard.press('s');
    expect(await facts(editor)).toEqual([[10, 40, 'One'], [60, 75, 'Two'], [75, 90, 'Two'], [100, 130, 'Three']]);
  });
  await test.step('join with the next, by the menu of the subtitle', async () => {
    await items(page).nth(1).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Join with the next' }).click();
    expect(await facts(editor)).toEqual(CUES);
    await items(page).nth(1).click();
    await editor.menu('Subtitles', 'Join with the next');
    expect((await facts(editor))[1]).toEqual([60, 130, 'Two\nThree']);
  });
  await test.step('delete', async () => {
    await items(page).nth(1).click();
    await page.keyboard.press('Delete');
    expect(await facts(editor)).toEqual([[10, 40, 'One']]);
  });
});

test('the keyboard alone is enough', async ({ editor, page }, info) => {
  await withCues(editor, info);
  await items(page).first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(items(page).nth(1)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(items(page).nth(1)).toHaveAttribute('aria-pressed', 'true');
  await items(page).nth(1).focus();
  await page.keyboard.press('F2');
  await page.getByRole('textbox', { name: 'Subtitle text' }).fill('Second');
  await page.keyboard.press('Enter');
  expect((await facts(editor))[1]).toEqual([60, 90, 'Second']);
  await page.getByRole('button', { name: 'Lock subtitles' }).press('Enter');
  await items(page).nth(1).focus();
  await page.keyboard.press('Delete');
  expect(await facts(editor)).toHaveLength(3);
});

test('text opens selected, and does not open again when undo and redo bring a subtitle back', async ({ editor, page }, info) => {
  await withCues(editor, info);
  const field = page.getByRole('textbox', { name: 'Subtitle text' });
  await items(page).first().dblclick();
  await expect(field).toBeFocused();
  await page.keyboard.type('Other');
  await page.keyboard.press('Enter');
  expect((await facts(editor))[0]).toEqual([10, 40, 'Other']);
  await editor.seek(45);
  await page.keyboard.press('Shift+S');
  await expect(field).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(items(page)).toHaveCount(3);
  await page.keyboard.press('Control+Shift+Z');
  await expect(items(page)).toHaveCount(4);
  await expect(field).toHaveCount(0);
});

test('the properties count clips and subtitles apart', async ({ editor, page }, info) => {
  await withCues(editor, info);
  await page.keyboard.press('Control+a');
  await expect(editor.properties.getByText('2 clips and 3 subtitles selected')).toBeVisible();
});

test('ripple delete takes the subtitles along, and a clip on another track does not', async ({ editor, page }, info) => {
  await withCues(editor, info);
  for (const frame of [50, 95]) {
    await editor.seek(frame);
    await page.getByTestId('tl-split').click();
  }
  expect(await facts(editor), 'the razor on everything leaves subtitles whole').toEqual(CUES);
  await editor.select(1, 1);
  await page.keyboard.press('Shift+Delete');
  // Frames 50 to 95 are gone: with the second subtitle, and the third is 45 earlier.
  expect(await facts(editor)).toEqual([[10, 40, 'One'], [55, 85, 'Three']]);
  await page.keyboard.press('Control+z');
  expect(await facts(editor)).toEqual(CUES);
});

test('the list edits, goes to a moment and warns about the reading speed', async ({ editor, page }, info) => {
  await withCues(editor, info, [[10, 40, 'One'], [60, 90, 'This is far too much text to read in one second'], [100, 130, 'Three']]);
  await toggle(page, 'List of subtitles');
  const rows = list(page).getByRole('listitem');
  await expect(rows).toHaveCount(3);
  await rows.nth(2).getByRole('button', { name: 'Go to subtitle 3' }).click();
  expect(await editor.playhead()).toBe(100);
  await expect(rows.nth(1)).toContainText('47 characters per second, too fast to read');
  await expect(rows.nth(0)).not.toContainText('too fast');
  await list(page).getByRole('button', { name: '1 too fast, go to the next' }).click();
  expect(await editor.playhead()).toBe(60);
  await rows.nth(1).getByRole('textbox', { name: 'Text of subtitle 2' }).fill('Short');
  await expect(list(page).getByRole('button', { name: /too fast/ })).toHaveCount(0);
  // Enter goes on to the next text.
  await page.keyboard.press('Enter');
  await expect(rows.nth(2).getByRole('textbox', { name: 'Text of subtitle 3' })).toBeFocused();
  expect(await editor.playhead()).toBe(100);
  const end = rows.nth(0).getByRole('textbox', { name: 'End of subtitle 1' });
  await end.fill('50');
  await end.press('Enter');
  const start = rows.nth(1).getByRole('textbox', { name: 'Start of subtitle 2' });
  await start.fill('20');
  await start.press('Enter');
  // The second starts where the first ends: they do not overlap.
  expect(await facts(editor)).toEqual([[10, 50, 'One'], [50, 90, 'Short'], [100, 130, 'Three']]);
  await rows.nth(1).getByRole('button', { name: 'Delete subtitle 2' }).press('Enter');
  await expect(rows).toHaveCount(2);
  // The keyboard stays in the list, on the one that takes its place.
  await expect(rows.nth(1).getByRole('button', { name: 'Delete subtitle 2' })).toBeFocused();
  await list(page).getByRole('button', { name: 'Close the list' }).click();
  await expect(editor.bin).toBeVisible();
});

test('files come in by menu, by the bin and by dropping, and go out unchanged', async ({ editor, page }, info) => {
  await editor.importRgb();
  await editor.place('rgb.mp4', 1, 0);
  const text = srt([[10, 40, '<i>Één</i>'], [60, 90, 'مرحبا'], [100, 130, '今日は']]);
  const wanted = [[10, 40, 'Één'], [60, 90, 'مرحبا'], [100, 130, '今日は']];
  await test.step('UTF-16 with CRLF, by the menu', async () => {
    const bytes = Buffer.from(`\ufeff${text.replaceAll('\n', '\r\n')}`, 'utf16le');
    await importFile(editor, await make(info, 'a.srt', bytes));
    await expect.poll(() => facts(editor)).toEqual(wanted);
    await page.keyboard.press('Control+z');
    expect(await facts(editor)).toEqual([]);
  });
  await test.step('WebVTT, by dropping on the timeline', async () => {
    const vtt = `WEBVTT\n\nNOTE a remark\n\n${text.replaceAll(/(\d),(\d{3})/g, '$1.$2').replaceAll(/^\d+\n/gm, '')}`;
    await editor.dropFiles(await editor.at(0, 50), [await make(info, 'b.vtt', vtt)]);
    await expect.poll(() => facts(editor)).toEqual(wanted);
  });
  await test.step('Windows-1252, by the button of the bin; the ones that are there are asked about', async () => {
    const latin = Buffer.from(srt([[0, 60, 'Café – ça va']]).replace('–', '\u0096'), 'latin1');
    const path = await make(info, 'c.srt', latin);
    await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [path]);
    await page.getByRole('button', { name: 'Replace all' }).click();
    await expect.poll(() => facts(editor)).toEqual([[0, 60, 'Café – ça va']]);
    await page.keyboard.press('Control+z');
    expect(await facts(editor)).toEqual(wanted);
  });
  for (const format of ['srt', 'vtt']) {
    await test.step(`out as .${format} and in again`, async () => {
      const download = page.waitForEvent('download');
      await editor.menu('Subtitles', `Save as .${format}`);
      const file = await download;
      expect(file.suggestedFilename()).toMatch(new RegExp(`\\.${format}$`));
      const path = info.outputPath(`out.${format}`);
      await file.saveAs(path);
      expect(await readFile(path, 'utf8')).toContain(format === 'srt' ? '00:00:02,000 --> 00:00:03,000' : '00:00:02.000 --> 00:00:03.000');
      await importFile(editor, path);
      await page.getByRole('button', { name: 'Replace all' }).click();
      await expect.poll(() => facts(editor)).toEqual(wanted);
    });
  }
});

test.describe('a file with something else in it', () => {
  test.use({ allowedErrors: [/d\.srt could not be read/] });
  test('is refused, and what was there stays', async ({ editor }, info) => {
    await withCues(editor, info);
    await importFile(editor, await make(info, 'd.srt', 'no subtitles here'));
    await expect(editor.messages.getByText('d.srt could not be read.')).toBeVisible();
    expect(await facts(editor)).toEqual(CUES);
  });
});

test('the look is one for all of them, and is kept with the project', async ({ editor, page }, info) => {
  await withCues(editor, info);
  await editor.menu('Subtitles', 'Look of the subtitles');
  await editor.setNumber('Size', 40);
  await editor.properties.getByRole('combobox', { name: 'Place in the picture' }).selectOption({ label: 'At the top' });
  await expect.poll(async () => (await editor.project()).subtitles?.style).toMatchObject({ position: 'top', fontSize: 40 });
  const project = await editor.project();
  await page.waitForTimeout(1500);
  await page.reload();
  await expect(items(page)).toHaveCount(3);
  expect((await editor.project()).subtitles).toEqual(project.subtitles);
});

test('2000 subtitles: only what is in view is drawn', async ({ editor, page }, info) => {
  await editor.importRgb();
  const many = Array.from({ length: 2000 }, (_, i): [number, number, string] => [i * 60, i * 60 + 45, `Line ${i + 1}`]);
  await importFile(editor, await make(info, 'long.srt', srt(many)));
  await expect.poll(async () => (await facts(editor)).length).toBe(2000);
  expect(await facts(editor)).toEqual(many);
  await editor.fit();
  expect(await items(page).count()).toBeLessThan(5);
  await page.evaluate(() => window.__vidr.store.set({ zoom: 1 }));
  await expect.poll(() => items(page).count()).toBeGreaterThan(10);
  expect(await items(page).count()).toBeLessThan(200);
  await page.getByRole('button', { name: 'Subtitle menu' }).click();
  await page.getByText('List of subtitles', { exact: true }).click();
  await expect(list(page).getByRole('listitem').first()).toBeVisible();
  expect(await list(page).getByRole('listitem').count()).toBeLessThan(40);
  await page.evaluate(() => window.__vidr.store.set({ playhead: 1500 * 60 + 5 }));
  await expect(list(page).getByRole('textbox', { name: 'Text of subtitle 1501' })).toHaveValue('Line 1501');
});
