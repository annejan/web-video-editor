import { expect, test } from './fixture';
import { Sound } from './media';
import { BITS, exportFile, FLAC, importNumbered, makeNumbered, numbersIn, run } from './numbered';

test('a freeze frame holds the picture at the playhead and makes room on all tracks', async ({ editor, page }, info) => {
  makeNumbered(info.outputPath('numbered.mkv'), 6, FLAC);
  await importNumbered(editor, info.outputPath('numbered.mkv'));
  const before = await editor.project();
  await editor.seek(75);
  await page.keyboard.press('Shift+F');
  await expect(editor.clips(1)).toHaveCount(3);
  await expect(editor.clips(1).nth(1)).toHaveAccessibleName(/length 00:00:02:00, freeze frame, selected/);
  await expect(editor.properties.getByRole('textbox', { name: 'Speed' })).toHaveCount(0);
  await expect(editor.clips(2)).toHaveCount(2);
  const held = [...run(0, 75, 1), ...run(75, 60, 0), ...run(75, 105, 1)];
  const file = await exportFile(page, info.outputPath('frozen.mp4'));
  expect(await numbersIn(file)).toEqual(held);
  const sound = await Sound.read(file);
  expect(sound.level(2.6, 4.4)).toBeLessThan(0.001);
  expect(sound.level(4.6, 5)).toBeGreaterThan(0.05);

  // Another length: what comes later goes along, the sound as well.
  const length = editor.properties.getByRole('textbox', { name: 'Duration', exact: true });
  for (const [frames, start] of [[90, 165], [30, 105]] as const) {
    await length.fill(String(frames));
    await length.press('Enter');
    await expect.poll(async () => (await editor.layout()).filter((c) => c.start > 75).map((c) => c.start)).toEqual([start, start]);
  }
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z');
  expect((await editor.project()).tracks).toEqual(before.tracks);
});

test('the first and the last picture can be held, of a clip in either direction', async ({ editor, page }, info) => {
  makeNumbered(info.outputPath('numbered.mkv'), 2, FLAC);
  await importNumbered(editor, info.outputPath('numbered.mkv'));
  await page.getByRole('menubar').getByText('Edit', { exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: /^Reverse/ }).click();
  const hold = async (which: string, index: number): Promise<void> => {
    await editor.clips(1).nth(index).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Freeze frame' }).click();
    await page.getByRole('menuitem', { name: `Hold the ${which} picture` }).click();
  };
  await hold('first', 0);
  await expect(editor.clips(1)).toHaveCount(2);
  await editor.fit();
  await hold('last', 1);
  await expect(editor.clips(1)).toHaveCount(3);
  expect(await numbersIn(await exportFile(page, info.outputPath('held.mp4')))).toEqual([...run(59, 60, 0), ...run(59, 60, -1), ...run(0, 60, 0)]);
});

test('reversing is one step for all selected clips, and says why it is not possible', async ({ editor, page }, info) => {
  makeNumbered(info.outputPath('numbered.mkv'), 4, FLAC);
  await importNumbered(editor, info.outputPath('numbered.mkv'));
  await editor.seek(50);
  await page.getByTestId('tl-split').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Shift+B');
  const directions = async () => (await editor.project()).tracks.flatMap((t) => t.clips.map((c) => c.kind === 'media' && c.reversed === true));
  expect(await directions()).toEqual([true, true, true, true]);
  await page.keyboard.press('Control+z');
  expect(await directions()).toEqual([false, false, false, false]);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__vidr.store.set({ selection: [] }));
  await page.keyboard.press('Shift+B');
  await expect(editor.messages.getByText('Select a clip to reverse first.')).toBeVisible();
  await editor.seek(1000);
  await page.keyboard.press('Shift+F');
  await expect(editor.messages.getByText(/There is no video under the playhead/)).toBeVisible();
});

test('a reversed clip plays smoothly in the preview, and shows its own place in the clip monitor', async ({ editor, page }, info) => {
  makeNumbered(info.outputPath('numbered.mkv'), 10, FLAC);
  await importNumbered(editor, info.outputPath('numbered.mkv'));
  await editor.properties.getByRole('checkbox', { name: 'Reverse' }).check();
  await editor.seek(0);
  const state = () => page.evaluate(() => { const { frame, dropped } = window.__vidr.player.getState(); return { frame, dropped }; });
  await page.keyboard.press('Space');
  await expect.poll(async () => (await state()).frame, { timeout: 30_000 }).toBeGreaterThan(200);
  await page.keyboard.press('Space');
  const { frame, dropped } = await state();
  // On a busy computer without a graphics card pictures are dropped in both directions.
  expect(dropped).toBeLessThan(frame / 2);

  const shown = async (): Promise<number> => {
    const colours = await editor.colours(run(0, BITS, 1).map((bit) => [(bit + 1.5) / 16, 0.875]));
    return colours.reduce((sum, [level], bit) => sum + (level > 128 ? 1 << bit : 0), 0);
  };
  for (const at of [250, 49, 51, 299, 0]) {
    await editor.seek(at);
    await expect.poll(shown).toBe(299 - at);
  }
  await page.evaluate(() => {
    const { store, ops } = window.__vidr;
    store.edit('trim', (p) => ops.trimClip(p, { id: p.tracks[1]!.clips[0]!.id, edge: 'end', delta: -60 }));
  });
  await editor.properties.getByRole('button', { name: 'Show source' }).click();
  const marks = await page.evaluate(() => window.__vidr.store.getState().clipMonitor);
  expect(marks.in).toBeCloseTo(2, 3);
  expect(marks.out).toBeCloseTo(10, 1);
});
