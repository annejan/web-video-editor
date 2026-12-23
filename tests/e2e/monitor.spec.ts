import type { Rgb } from './media';
import { expect, type Editor, test } from './fixture';

async function withClip(editor: Editor): Promise<void> {
  await editor.importRgb();
  await editor.place('rgb.mp4', 1, 0);
  await expect(editor.clips(1)).toHaveCount(1);
}

/** Shares of the picture on a grid that are almost white. */
async function whiteShare(editor: Editor): Promise<number> {
  const points = Array.from({ length: 60 * 34 }, (_, i): [number, number] => [((i % 60) + 0.5) / 60, (Math.floor(i / 60) + 0.5) / 34]);
  const colours = await editor.colours(points);
  return colours.filter((c) => c.every((v) => v > 200)).length / colours.length;
}

const expectNear = async (editor: Editor, goal: Rgb, x = 0.2, y = 0.3, within = 16) => {
  await expect.poll(async () => {
    const colour = await editor.colour(x, y);
    return colour.every((v, i) => Math.abs(v - goal[i]!) <= within) ? 'near' : `${colour.join()} is not near ${goal.join()}`;
  }).toBe('near');
};

test('shows the right picture at every cut of rgb.mp4', async ({ editor }) => {
  await withClip(editor);
  for (const [frame, colour] of [[0, 'red'], [59, 'red'], [60, 'lime'], [119, 'lime'], [120, 'blue'], [179, 'blue'], [61, 'lime'], [58, 'red']] as const) {
    await editor.seek(frame);
    await editor.expectColour(colour);
  }
  await editor.seek(200);
  await editor.expectColour('black');
});

test('plays with the pictures moving along, and stops at the end', async ({ editor, page }) => {
  await withClip(editor);
  await editor.seek(0);
  await page.keyboard.press('Space');
  const pause = editor.monitor.getByRole('button', { name: 'Pause', exact: true });
  await expect(pause).toBeVisible();
  await expect.poll(() => editor.playhead()).toBeGreaterThan(20);
  const first = await editor.playhead();
  await expect.poll(() => editor.playhead()).toBeGreaterThan(Math.max(75, first));
  await editor.expectColour('lime');
  await expect(editor.monitor.getByRole('button', { name: 'Play', exact: true })).toBeVisible({ timeout: 15_000 });
  expect(await editor.playhead()).toBe(179);
  await editor.expectColour('blue');
  // Playing again from the end begins at the start.
  await page.keyboard.press('Space');
  await expect.poll(() => editor.playhead()).toBeLessThan(100);
  await page.keyboard.press('Space');
  await expect(editor.monitor.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
});

test('playback keeps time with the clock', async ({ editor, page }) => {
  await withClip(editor);
  await editor.seek(0);
  const run = await page.evaluate(async () => {
    const { player } = window.__vidr;
    await player.play();
    const wait = (ms: number) => new Promise((r) => { setTimeout(r, ms); });
    while (player.getState().frame < 15) await wait(5);
    const from = { at: performance.now(), frame: player.getState().frame };
    await wait(3000);
    const to = { at: performance.now(), frame: player.getState().frame };
    player.pause();
    return { rate: (to.frame - from.frame) / ((to.at - from.at) / 1000) };
  });
  expect(run.rate).toBeGreaterThan(28.5);
  expect(run.rate).toBeLessThan(31.5);
});

test('scrubbing on the ruler and stepping with the keys', async ({ editor, page }) => {
  await withClip(editor);
  const ruler = (await page.getByTestId('ruler').boundingBox())!;
  const at = async (frame: number) => ({ x: (await editor.at(1, frame, false)).x, y: ruler.y + 10 });
  await editor.fit();
  await editor.drag(await at(10), await at(130));
  await expect.poll(() => editor.playhead()).toBe(130);
  await editor.expectColour('blue');
  await page.keyboard.press('ArrowLeft');
  expect(await editor.playhead()).toBe(129);
  await page.keyboard.press('Shift+ArrowLeft');
  expect(await editor.playhead()).toBe(99);
  await page.keyboard.press('Home');
  expect(await editor.playhead()).toBe(0);
  await editor.expectColour('red');
});

test('a title is drawn over the picture and can be edited', async ({ editor }) => {
  await withClip(editor);
  await editor.seek(0);
  await editor.expectColour('red');
  // The clip is selected, and its grips are white.
  expect(await whiteShare(editor)).toBeLessThan(0.005);
  await editor.menu('Add', 'Title');
  expect((await editor.layout())[0]).toMatchObject({ track: 'V2', name: 'Title', start: 0, duration: 150 });
  await editor.setNumber('Size', 90);
  await expect.poll(() => whiteShare(editor)).toBeGreaterThan(0.01);
  const before = await whiteShare(editor);
  await editor.properties.getByRole('textbox', { name: 'Text', exact: true }).fill('MMMMM\nMMMMM');
  await expect.poll(() => whiteShare(editor)).toBeGreaterThan(before * 1.5);
  // Around the letters the clip below stays visible.
  await editor.expectColour('red', 0.05, 0.1);
  await expect(editor.clips(0)).toContainText('MMMMM MMMMM');
});

test('an effect changes the picture, can be switched off and removed', async ({ editor, page }) => {
  await withClip(editor);
  await editor.select(1);
  await editor.seek(10);
  await editor.properties.getByRole('button', { name: 'Add effect' }).first().click();
  await page.getByRole('menuitem', { name: 'Invert' }).click();
  await expectNear(editor, [0, 255, 255]);
  const effect = editor.properties.getByRole('group', { name: 'Invert' });
  await effect.getByRole('button', { name: 'Invert on' }).click();
  await editor.expectColour('red');
  await effect.getByRole('button', { name: 'Invert on' }).click();
  await editor.setNumber('Amount', 0.5);
  await expectNear(editor, [128, 128, 128]);
  await effect.getByRole('button', { name: 'Remove Invert' }).click();
  await editor.expectColour('red');
});

test('a crossfade mixes both pictures', async ({ editor, page }) => {
  await withClip(editor);
  for (const frame of [60, 120]) {
    await editor.seek(frame);
    await page.getByTestId('tl-split').click();
  }
  await editor.select(1, 1);
  await page.keyboard.press('Shift+Delete');
  await editor.select(1, 1);
  await editor.properties.getByRole('combobox', { name: 'Transition into this clip' }).selectOption({ label: 'Crossfade' });
  await expect(editor.clips(1).nth(1).locator('.tl-transition')).toBeVisible();
  await editor.seek(59);
  await editor.expectColour('red');
  // The first clip plays on under the transition: its file is green after frame 60.
  await editor.seek(60);
  await expectNear(editor, [0, 246, 8]);
  await editor.seek(67);
  await expectNear(editor, [0, 128, 128]);
  await editor.seek(75);
  await editor.expectColour('blue');
});

test('keyframes animate the opacity', async ({ editor }) => {
  await withClip(editor);
  await editor.select(1);
  await editor.seek(0);
  await editor.properties.getByRole('button', { name: 'Animate Opacity' }).click();
  await editor.setNumber('Opacity', 0);
  await editor.seek(40);
  await editor.setNumber('Opacity', 100);
  await expect(editor.properties.getByRole('button', { name: /^Keyframe at/ })).toHaveCount(2);
  await editor.expectColour('red');
  await editor.seek(20);
  await expectNear(editor, [128, 0, 0]);
  await editor.seek(0);
  await editor.expectColour('black');
  // Dragging the second keyframe along the strip.
  const key = editor.properties.getByRole('button', { name: 'Keyframe at 00:00:01:10' });
  const box = (await key.boundingBox())!;
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await editor.drag(middle, { x: middle.x + 20, y: middle.y });
  await editor.seek(40);
  const [red] = await editor.colour();
  expect(red).toBeLessThan(245);
});

test('the picture is moved and scaled with the mouse', async ({ editor, page }) => {
  await withClip(editor);
  await editor.select(1);
  await editor.seek(10);
  await editor.setNumber('Scale', 50);
  await editor.expectColour('black', 0.1, 0.1);
  await editor.expectColour('red', 0.4, 0.4);
  const box = (await editor.picture.boundingBox())!;
  const centre = { x: box.x + box.width * 0.45, y: box.y + box.height * 0.45 };
  await editor.drag(centre, { x: centre.x - box.width * 0.25, y: centre.y - box.height * 0.25 });
  await editor.expectColour('red', 0.1, 0.1);
  await editor.expectColour('black', 0.7, 0.7);
  await page.keyboard.press('Control+z');
  await editor.expectColour('black', 0.1, 0.1);
  await editor.expectColour('red', 0.4, 0.4);
});

test('hiding a track and muting take effect at once', async ({ editor, page }) => {
  await withClip(editor);
  await editor.seek(10);
  await editor.expectColour('red');
  await page.getByRole('button', { name: 'Hide V1' }).click();
  await editor.expectColour('black');
  await page.getByRole('button', { name: 'Hide V1' }).click();
  await editor.expectColour('red');

  const level = () => page.evaluate(() => Math.max(...window.__vidr.player.levels()));
  await page.keyboard.press('Space');
  await expect.poll(level).toBeGreaterThan(0.05);
  await page.getByRole('button', { name: 'Mute A1' }).click();
  await expect.poll(level).toBeLessThan(0.001);
  await page.keyboard.press('k');
});
