import { type Editor, expect, test } from './fixture';
import { probe } from './media';
import { exportFile, FLAC, importNumbered, makeNumbered, numbersIn, run, wave } from './numbered';

/** The largest difference between a sound and another one played backwards. */
function mirrorError(sound: Float32Array, other: Float32Array): number {
  expect(sound.length).toBe(other.length);
  return sound.reduce((most, v, i) => Math.max(most, Math.abs(v - other[other.length - 1 - i]!)), 0);
}

const reverse = (editor: Editor) => editor.properties.getByRole('checkbox', { name: 'Reverse' });

test('a reversed clip is exported picture by picture and sample by sample', async ({ editor, page }, info) => {
  makeNumbered(info.outputPath('numbered.mkv'), 12, FLAC);
  await importNumbered(editor, info.outputPath('numbered.mkv'));
  const forwards = await wave(page, info.outputPath('forwards.wav'));

  await page.keyboard.press('Shift+B');
  await expect(reverse(editor)).toBeChecked();
  await expect(editor.clips(1)).toHaveAccessibleName(/, reversed/);
  await expect(editor.clips(2)).toHaveAccessibleName(/, reversed/);
  const file = await exportFile(page, info.outputPath('whole.mp4'));
  expect((await probe(file)).video!.frames).toBe(360);
  expect(await numbersIn(file)).toEqual(run(359, 360, -1));
  // One step of a file with 16 bits.
  expect(mirrorError(await wave(page, info.outputPath('backwards.wav')), forwards)).toBeLessThanOrEqual(1.01 / 32768);

  // Split where one group of pictures ends, and elsewhere: nothing may change.
  for (const frame of [47, 110, 203]) {
    await editor.seek(frame);
    await page.getByTestId('tl-split').click();
  }
  await expect(editor.clips(1)).toHaveCount(4);
  expect(await numbersIn(await exportFile(page, info.outputPath('split.mp4')))).toEqual(run(359, 360, -1));
  expect(mirrorError(await wave(page, info.outputPath('split.wav')), forwards)).toBeLessThanOrEqual(1.01 / 32768);
});

test('a reversed clip keeps its pictures at other speeds, when trimmed, and through a transition', async ({ editor, page }, info) => {
  makeNumbered(info.outputPath('numbered.mkv'), 10, FLAC);
  await importNumbered(editor, info.outputPath('numbered.mkv'));
  await reverse(editor).check();
  const speed = editor.properties.getByRole('textbox', { name: 'Speed' });
  await speed.fill('200');
  await speed.press('Enter');
  // The first frame lasts from the end of the file to a fifteenth before it.
  expect(await numbersIn(await exportFile(page, info.outputPath('double.mp4')))).toEqual(run(298, 150, -2));
  await speed.fill('50');
  await speed.press('Enter');
  await expect(editor.clips(1)).toHaveAccessibleName(/length 00:00:20:00/);
  expect(await numbersIn(await exportFile(page, info.outputPath('half.mp4')))).toEqual(run(0, 600, 1).map((i) => 299 - Math.floor(i / 2)));
  await editor.properties.getByRole('button', { name: 'Normal', exact: true }).click();

  // Cut off a second at the start and at the end, and put the middle in a crossfade with itself.
  await page.evaluate(() => {
    const { store, ops } = window.__vidr;
    const clip = () => store.getState().project.tracks[1]!.clips[0]!;
    store.edit('trim', (p) => ops.trimClip(p, { id: clip().id, edge: 'start', delta: 30 }));
    store.edit('trim', (p) => ops.trimClip(p, { id: clip().id, edge: 'end', delta: -30 }));
    store.edit('split', (p) => ops.splitAt(p, { frame: 100 }));
    const second = store.getState().project.tracks[1]!.clips[1]!;
    store.edit('transition', (p) => ops.setTransition(p, second.id, { type: 'crossfade', duration: 20 }));
  });
  const numbers = await numbersIn(await exportFile(page, info.outputPath('trimmed.mp4')));
  // Nothing on the timeline for the first second. Both sides of the crossfade show the same picture.
  expect(numbers.slice(30)).toEqual(run(269, 240, -1));
});

for (const [name, sound] of [['aac', ['-c:a', 'aac', '-b:a', '160k']], ['opus', ['-c:a', 'libopus']], ['mp3', ['-c:a', 'libmp3lame']]] as const) {
  test(`${name} sound is the same backwards, also where its pieces meet`, async ({ editor, page }, info) => {
    makeNumbered(info.outputPath('numbered.mkv'), 10, [...sound]);
    await importNumbered(editor, info.outputPath('numbered.mkv'));
    const forwards = await wave(page, info.outputPath('forwards.wav'));
    await reverse(editor).check();
    const backwards = await wave(page, info.outputPath('backwards.wav'));
    expect(mirrorError(backwards, forwards)).toBeLessThan(0.002);
    // With its own pitch at another speed, the blocks are those of the clip played forwards.
    const speed = editor.properties.getByRole('textbox', { name: 'Speed' });
    await speed.fill('125');
    await speed.press('Enter');
    const slowBackwards = await wave(page, info.outputPath('pitch-backwards.wav'));
    await reverse(editor).uncheck();
    expect(mirrorError(slowBackwards, await wave(page, info.outputPath('pitch-forwards.wav')))).toBeLessThan(0.002);
  });
}
