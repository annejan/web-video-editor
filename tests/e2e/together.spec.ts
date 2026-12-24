import { writeFile } from 'node:fs/promises';
import type { TestInfo } from '@playwright/test';
import { type Editor, expect, test } from './fixture';
import { contents, elsewhere, openFile, saveBundle } from './bundle';
import { Pictures, probe } from './media';
import { makeProxy, mark, storedProxies } from './proxy';

/** Each of these has its own tests. Here they meet in one project. */

/** Red becomes blue and the other way round. */
const SWAP = ['LUT_3D_SIZE 2', '0 0 0', '0 0 1', '0 1 0', '0 1 1', '1 0 0', '1 0 1', '1 1 0', '1 1 1'].join('\n');

/** Six seconds, backwards and with a table, a freeze frame of a second in the middle, and two subtitles. */
async function build(editor: Editor, info: TestInfo): Promise<void> {
  const table = info.outputPath('swap.cube');
  await writeFile(table, SWAP);
  await editor.importRgb();
  await editor.place('rgb.mp4', 1, 0);
  await editor.page.keyboard.press('Shift+B');
  await editor.properties.getByRole('button', { name: 'Add effect' }).first().click();
  await editor.page.getByRole('menuitem', { name: 'Look-up table (LUT)', exact: true }).click();
  await editor.chooseFiles(() => editor.properties.getByRole('button', { name: 'Load file…' }).click(), [table]);
  await expect.poll(async () => Object.keys((await editor.project()).luts ?? {}).length).toBe(1);
  await editor.page.evaluate(() => {
    const { store, ops } = window.__vidr;
    store.edit('Subtitles', (p) => ops.addSubtitles(p, {
      replace: true,
      items: [{ start: 80, duration: 20, text: 'Over the still' }, { start: 130, duration: 10, text: 'After it' }],
    }).project);
    const [clip] = store.getState().project.tracks[1]!.clips;
    store.edit('Freeze', (p) => ops.freezeFrame(p, { id: clip!.id, frame: 90, duration: 30 }).project);
  });
}

test('reversed, frozen, with a table, subtitles and an even loudness in one export', async ({ editor, page }, info) => {
  await build(editor, info);
  // Backwards the film is blue, lime, red, and the table swaps the outer two.
  for (const [frame, colour] of [[0, 'red'], [59, 'red'], [60, 'lime'], [105, 'lime'], [149, 'lime'], [150, 'blue'], [209, 'blue']] as const) {
    await editor.seek(frame);
    await editor.expectColour(colour);
  }

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const box = page.getByRole('dialog', { name: 'Export' });
  await box.getByRole('radio', { name: /^WebM/ }).click();
  await box.getByRole('combobox', { name: 'Size' }).selectOption({ label: 'Project size, 640 × 360' });
  const loudness = box.getByRole('combobox', { name: 'Loudness' });
  await loudness.selectOption((await loudness.getByRole('option', { name: /^To −23/ }).getAttribute('value'))!);
  await box.getByRole('checkbox', { name: 'Also as an .srt file' }).check();
  await box.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(box.getByText('The video is ready.')).toBeVisible({ timeout: 90_000 });
  await expect(box.getByText('The sound has −23.0 LUFS')).toBeVisible();
  await expect(box.getByRole('button', { name: 'Download subtitles' })).toBeVisible();
  const download = page.waitForEvent('download');
  await box.getByRole('button', { name: 'Download', exact: true }).click();
  const path = info.outputPath('out.webm');
  await (await download).saveAs(path);

  expect(await probe(path)).toMatchObject({ video: { frames: 210 }, audio: { sampleRate: 48000 } });
  const pictures = await Pictures.read(path);
  const lit = Array.from({ length: pictures.count }, (_, i) => i).filter((i) => pictures.extremes(i).max > 105);
  const span = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);
  // The first one stays up over the still, the second one comes a second later.
  expect(lit).toEqual([...span(80, 130), ...span(160, 170)]);
});

test('everything together is copied, and comes back after a reload', async ({ editor, page }, info) => {
  await build(editor, info);
  await editor.select(1);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');
  await editor.seek(300);
  await page.keyboard.press('Control+v');
  const before = await editor.project();
  const [first, again] = [before.tracks[1]!.clips.slice(0, 3), before.tracks[1]!.clips.slice(3)];
  expect(again.map((c) => c.start - 300)).toEqual(first.map((c) => c.start));
  expect(again).toMatchObject(first.map(({ duration, effects }) => ({ duration, effects: effects.map(({ type, lut }) => ({ type, lut })) })));
  expect(Object.keys(before.luts ?? {})).toHaveLength(1);
  expect(before.subtitles!.items.map((s) => s.start)).toEqual([80, 160, 380, 460]);

  await page.reload();
  await expect(editor.clips(1)).toHaveCount(6);
  expect(await editor.project()).toEqual(before);
  await editor.seek(300);
  await editor.expectColour('red');
});

test('a project with proxies goes to another computer with its originals only', async ({ editor, page, browser, baseURL }, info) => {
  await build(editor, info);
  await makeProxy(editor, 'rgb.mp4');
  // The picture at rest is the original's and in motion the proxy's, with the same effects.
  for (const [frame, colour] of [[10, 'red'], [105, 'lime'], [200, 'blue']] as const) {
    await editor.seek(frame);
    await editor.expectColour(colour);
  }
  const archive = await saveBundle(editor, info.outputPath('film.vidr.zip'));
  const packed = await contents(archive);
  expect(packed.map(({ name }) => name).filter((name) => !name.endsWith('.json'))).toEqual([expect.stringMatching(/rgb\.mp4$/)]);
  await expect(mark(editor, 'rgb.mp4')).toBeVisible();

  const there = await elsewhere(browser, baseURL!);
  await openFile(there.editor, archive);
  await expect(there.editor.messages).toContainText('Opened');
  const { luts, subtitles, tracks } = await editor.project();
  expect(await there.editor.project()).toMatchObject({ luts, subtitles, tracks });
  await expect(mark(there.editor, 'rgb.mp4')).toHaveCount(0);
  // What came with the bundle can have a proxy like any other file, also after a reload.
  await makeProxy(there.editor, 'rgb.mp4');
  await there.editor.page.waitForTimeout(1200);
  await there.editor.page.reload();
  await expect(mark(there.editor, 'rgb.mp4')).toBeVisible();
  expect(await storedProxies(there.editor.page)).toHaveLength((await storedProxies(page)).length);
  for (const [frame, colour] of [[10, 'red'], [105, 'lime'], [200, 'blue']] as const) {
    await there.editor.seek(frame);
    await there.editor.expectColour(colour);
  }
  await there.close();
});
