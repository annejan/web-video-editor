import { expect, type Editor, test } from './fixture';

/** rgb.mp4 as a linked pair on V1 and A1, lanes 1 and 2: 180 frames. */
async function withClip(editor: Editor, frame = 0): Promise<void> {
  await editor.importRgb();
  await editor.place('rgb.mp4', 1, frame);
  await expect(editor.clips(1)).toHaveCount(1);
}

const pair = (...clips: [start: number, duration: number, sourceIn: number][]) => ['V1', 'A1'].flatMap((track) =>
  clips.map(([start, duration, sourceIn]) => ({ track, name: 'rgb.mp4', start, duration, sourceIn })));

const V = 1;
const A = 2;

test('drag from the bin makes a linked pair, dropped exactly where it was shown', async ({ editor }) => {
  await withClip(editor, 40);
  expect(await editor.layout()).toEqual(pair([40, 180, 0]));
  await expect(editor.clips(V)).toHaveAttribute('aria-pressed', 'true');
  await expect(editor.clips(A)).toHaveAttribute('aria-pressed', 'true');
});

test('move by dragging, with snapping, and to another track', async ({ editor, page }) => {
  await withClip(editor);
  const from = await editor.at(V, 90);
  await editor.drag(from, await editor.at(V, 140, false));
  expect(await editor.layout()).toEqual(pair([50, 180, 0]));

  // A few pixels from the start of the timeline it jumps to it.
  const grab = await editor.at(V, 100);
  const near = await editor.at(V, 50, false);
  await editor.drag(grab, { x: near.x + 5, y: near.y });
  expect(await editor.layout()).toEqual(pair([0, 180, 0]));

  // The picture goes up to V2, its sound stays on A1.
  await editor.drag(await editor.at(V, 90), await editor.at(0, 90, false));
  expect((await editor.layout()).map((c) => [c.track, c.start])).toEqual([['V2', 0], ['A1', 0]]);

  // Escape in the middle of a drag leaves everything as it was.
  const before = await editor.layout();
  const start = await editor.at(0, 90);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 200, start.y, { steps: 5 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await editor.layout()).toEqual(before);
});

test('trim both edges, and ripple trim with Shift', async ({ editor }) => {
  await withClip(editor);
  const edge = async (frame: number, inside: number) => {
    const at = await editor.at(V, frame);
    return { x: at.x + inside, y: at.y };
  };
  const end = await edge(180, -3);
  await editor.drag(end, { ...end, x: (await editor.at(V, 120, false)).x - 3 });
  expect(await editor.layout()).toEqual(pair([0, 120, 0]));

  const start = await edge(0, 3);
  await editor.drag(start, { ...start, x: (await editor.at(V, 30, false)).x + 3 });
  expect(await editor.layout()).toEqual(pair([30, 90, 1]));

  // The file has no more pictures than it has.
  const last = await edge(120, -3);
  await editor.drag(last, { ...last, x: last.x + 600 });
  expect(await editor.layout()).toEqual(pair([30, 150, 1]));

  await editor.place('rgb.mp4', V, 180);
  const cut = await edge(180, -3);
  await editor.drag(cut, { ...cut, x: (await editor.at(V, 100, false)).x - 3 }, ['Shift']);
  expect(await editor.layout()).toEqual(pair([30, 70, 1], [100, 180, 0]));
});

test('split with the razor, the button and the key; ripple delete; undo and redo', async ({ editor, page }) => {
  await withClip(editor);
  await editor.fit();
  await page.keyboard.press('x');
  await expect(page.getByTestId('tool-razor')).toBeChecked();
  const at = await editor.at(V, 60, false);
  await page.mouse.click(at.x, at.y);
  expect(await editor.layout()).toEqual(pair([0, 60, 0], [60, 120, 2]));
  await page.keyboard.press('s');

  await editor.seek(120);
  await page.getByTestId('tl-split').click();
  expect(await editor.layout()).toEqual(pair([0, 60, 0], [60, 60, 2], [120, 60, 4]));

  // The middle, green part goes and the blue one closes up.
  await editor.select(V, 1);
  await page.keyboard.press('Shift+Delete');
  expect(await editor.layout()).toEqual(pair([0, 60, 0], [60, 60, 4]));
  await editor.seek(59);
  await editor.expectColour('red');
  await editor.seek(60);
  await editor.expectColour('blue');

  // Plain delete leaves the gap.
  await editor.select(V, 0);
  await page.getByTestId('tl-delete').click();
  expect(await editor.layout()).toEqual(pair([60, 60, 4]));

  const steps = [pair([0, 60, 0], [60, 60, 4]), pair([0, 60, 0], [60, 60, 2], [120, 60, 4]), pair([0, 60, 0], [60, 120, 2]), pair([0, 180, 0]), []];
  for (const step of steps) {
    await page.keyboard.press('Control+z');
    expect(await editor.layout()).toEqual(step);
  }
  for (const step of steps.slice(0, -1).reverse()) {
    await page.getByRole('button', { name: 'Redo' }).click();
    expect(await editor.layout()).toEqual(step);
  }
  await page.keyboard.press('Control+Shift+z');
  expect(await editor.layout()).toEqual(pair([60, 60, 4]));
});

test('insert with Ctrl pushes later clips along', async ({ editor }) => {
  await withClip(editor);
  await editor.import('tone.wav');
  await editor.place('tone.wav', A, 60, ['Control']);
  const clips = await editor.layout();
  expect(clips.filter((c) => c.name === 'tone.wav')).toEqual([{ track: 'A1', name: 'tone.wav', start: 60, duration: 90, sourceIn: 0 }]);
  expect(clips.filter((c) => c.name === 'rgb.mp4')).toEqual(pair([0, 60, 0], [150, 120, 2]));
});

test('copy, paste and select all with the keyboard', async ({ editor, page }) => {
  await withClip(editor);
  await editor.select(V);
  await page.keyboard.press('Control+c');
  await page.keyboard.press('End');
  await editor.seek(200);
  await page.keyboard.press('Control+v');
  expect(await editor.layout()).toEqual(pair([0, 180, 0], [200, 180, 0]));
  await page.keyboard.press('Control+a');
  await expect(editor.properties).toContainText('4 clips selected');
  await page.keyboard.press('Delete');
  expect(await editor.layout()).toEqual([]);
});

test('spacer, slip and speed', async ({ editor, page }) => {
  await withClip(editor);
  await editor.seek(90);
  await page.keyboard.press('Shift+r');
  await page.getByTestId('tool-spacer').click();
  await editor.drag(await editor.at(V, 120), await editor.at(V, 150, false));
  expect(await editor.layout()).toEqual(pair([0, 90, 0], [120, 90, 3]));

  await page.getByTestId('tool-slip').click();
  await editor.drag(await editor.at(V, 180), await editor.at(V, 210, false));
  expect(await editor.layout()).toEqual(pair([0, 90, 0], [120, 90, 2]));

  await page.getByTestId('tool-select').click();
  await page.mouse.click((await editor.at(V, 150)).x, (await editor.at(V, 150)).y, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Speed' }).click();
  await page.getByRole('menuitemcheckbox', { name: '200%' }).click();
  expect(await editor.layout()).toEqual(pair([0, 90, 0], [120, 45, 2]));
});

test('a locked track stays as it is', async ({ editor, page }) => {
  await withClip(editor);
  await page.getByRole('button', { name: 'Lock V1' }).click();
  await page.getByRole('button', { name: 'Lock A1' }).click();
  await editor.drag(await editor.at(V, 90), await editor.at(V, 140, false));
  expect(await editor.layout()).toEqual(pair([0, 180, 0]));
});

test('position and duration can be typed', async ({ editor }) => {
  await withClip(editor);
  const type = async (label: string, text: string) => {
    const field = editor.properties.getByRole('textbox', { name: label, exact: true });
    await field.fill(text);
    await field.press('Enter');
  };
  await type('Duration', '120');
  expect(await editor.layout()).toEqual(pair([0, 120, 0]));
  await type('Position on the timeline', '1:00');
  expect(await editor.layout()).toEqual(pair([1800, 120, 0]));
  await type('Position on the timeline', '-30');
  expect(await editor.layout()).toEqual(pair([1770, 120, 0]));
});
