import { writeFile } from 'node:fs/promises';
import { expect, test } from './fixture';
import { mediaPath } from './media';

test('imports every kind of file with the Import button', async ({ editor }) => {
  await editor.import('rgb.mp4', 'card.webm', 'rotated.mp4', 'tone.mp3', 'tone.wav', 'picture.png');
  await expect(editor.bin.getByRole('option')).toHaveCount(6);
  await expect(editor.asset('rgb.mp4')).toContainText('640×360');
  await expect(editor.asset('rgb.mp4')).toContainText('30 fps');
  // Phone footage: stored lying down, shown upright.
  await expect(editor.asset('rotated.mp4')).toContainText('360×640');
  await expect(editor.asset('picture.png')).toContainText('800×600');
  await expect(editor.asset('tone.mp3')).toContainText('MP3');
  const { assets } = await editor.project();
  const seconds = Object.fromEntries(Object.values(assets).map((a) => [a.name, a.duration]));
  expect(seconds['rgb.mp4']).toBeCloseTo(6, 1);
  expect(seconds['tone.wav']).toBeCloseTo(3, 2);
});

test('takes files dropped from outside, and explains why one is refused', async ({ editor }) => {
  const box = (await editor.bin.boundingBox())!;
  await editor.dropFiles({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, [mediaPath('rgb.mp4'), mediaPath('broken.mp4'), mediaPath('tone.wav')]);
  await expect(editor.asset('rgb.mp4')).toBeVisible();
  await expect(editor.asset('tone.wav')).toBeVisible();
  const alert = editor.messages.getByRole('alert');
  await expect(alert).toContainText('broken.mp4 was not imported.');
  // A sentence for people, not the text of an exception.
  await expect(alert.locator('.toast-detail')).toHaveText(/^[A-Z][^{}<>]{15,}\.$/);
  await expect(editor.bin.getByRole('option')).toHaveCount(2);
});

test('a file dropped on the timeline is imported and placed there', async ({ editor }) => {
  await editor.importRgb();
  await editor.place('rgb.mp4', 1, 0);
  await editor.dropFiles(await editor.at(2, 60), [mediaPath('tone.wav')]);
  await expect.poll(async () => (await editor.layout()).filter((c) => c.name === 'tone.wav')).toEqual([
    { track: 'A1', name: 'tone.wav', start: 60, duration: 90, sourceIn: 0 },
  ]);
});

test('importing the same file again does not add it twice', async ({ editor }) => {
  await editor.import('tone.wav');
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [mediaPath('tone.wav')]);
  await expect(editor.messages).toContainText('already in the bin');
  await expect(editor.bin.getByRole('option')).toHaveCount(1);
});

test('the clip monitor plays a file and its marked part goes to the timeline', async ({ editor, page }) => {
  await editor.importRgb();
  await editor.asset('rgb.mp4').dblclick();
  const picture = editor.clipMonitor.locator('canvas').first();
  await editor.expectColour('red', 0.2, 0.3, picture);
  const position = editor.clipMonitor.getByRole('textbox', { name: 'Position' });
  await position.fill('75');
  await position.press('Enter');
  await editor.expectColour('lime', 0.2, 0.3, picture);
  await page.keyboard.press('i');
  await position.fill('104');
  await position.press('Enter');
  await page.keyboard.press('o');
  await page.keyboard.press('v');
  // The picture under the out mark is part of the clip.
  expect(await editor.layout()).toEqual([
    { track: 'V1', name: 'rgb.mp4', start: 0, duration: 30, sourceIn: 2.5 },
    { track: 'A1', name: 'rgb.mp4', start: 0, duration: 30, sourceIn: 2.5 },
  ]);
});

test.describe('a wrong project file', () => {
  test('is refused with a readable message', async ({ editor, page, allowedErrors }, info) => {
    // The failure is also written to the console, on purpose.
    allowedErrors.push(/console: wrong\.vidr\.json could not be opened/);
    const wrong = info.outputPath('wrong.vidr.json');
    await writeFile(wrong, '{"version": 1, "tracks": 5}');
    await editor.chooseFiles(() => editor.menu('Project', 'Open from file…'), [wrong]);
    await expect(page.getByRole('alert')).toContainText('wrong.vidr.json could not be opened.');
  });
});
