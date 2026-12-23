import { Editor, expect, test, withoutPickers } from './fixture';
import { mediaPath } from './media';

async function busyProject(editor: Editor): Promise<void> {
  await editor.importRgb();
  await editor.place('rgb.mp4', 1, 0);
  await editor.seek(60);
  await editor.page.getByTestId('tl-split').click();
  await editor.menu('Add', 'Title');
  await editor.menu('Add', 'Marker at the playhead');
}

/** What must be the same after opening again: everything but what the browser fills in. */
const content = async (editor: Editor) => JSON.parse(JSON.stringify(await editor.project())) as unknown;

test('a reload brings back the project and its media from the browser’s storage', async ({ editor, page }) => {
  await busyProject(editor);
  const before = await content(editor);
  // The copy in the browser's private file system is what is read after a reload.
  await expect.poll(() => page.evaluate(async () => {
    let bytes = 0;
    const walk = async (dir: FileSystemDirectoryHandle): Promise<void> => {
      for await (const entry of dir.values()) {
        if (entry.kind === 'directory') await walk(entry as FileSystemDirectoryHandle);
        else bytes += (await (entry as FileSystemFileHandle).getFile()).size;
      }
    };
    await walk(await navigator.storage.getDirectory());
    return bytes;
  })).toBeGreaterThan(60_000);
  await page.reload();
  await expect(editor.timeline).toBeVisible();
  expect(await content(editor)).toEqual(before);
  await expect(editor.bin.getByText('missing')).toHaveCount(0);
  await editor.seek(130);
  await editor.expectColour('blue');
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();
});

test('saves to a file and opens it again', async ({ editor, page }, info) => {
  await busyProject(editor);
  const before = await content(editor);
  const download = page.waitForEvent('download');
  await page.keyboard.press('Control+s');
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.vidr\.json$/);
  const saved = info.outputPath(file.suggestedFilename());
  await file.saveAs(saved);

  await editor.menu('Project', 'New project');
  expect(await editor.layout()).toEqual([]);
  await expect(editor.bin.getByRole('option')).toHaveCount(0);

  await editor.chooseFiles(() => editor.menu('Project', 'Open from file…'), [saved]);
  await expect(editor.clips(1)).toHaveCount(2);
  expect(await content(editor)).toEqual(before);
  await editor.seek(130);
  await editor.expectColour('blue');
});

test('a project file on another computer asks for its media and finds it', async ({ editor, page, browser, baseURL }, info) => {
  await busyProject(editor);
  const download = page.waitForEvent('download');
  await editor.menu('Project', /^Save to file(?! as)/);
  const saved = info.outputPath('elsewhere.vidr.json');
  await (await download).saveAs(saved);

  // A fresh profile has neither the project nor the files.
  const context = await browser.newContext({ baseURL: baseURL! });
  const other = await context.newPage();
  await other.addInitScript(withoutPickers);
  const there = new Editor(other);
  await there.open();
  await there.chooseFiles(() => there.menu('Project', 'Open from file…'), [saved]);
  await expect(there.bin.getByText('One file is missing.')).toBeVisible();
  await expect(there.clips(1).first()).toContainText('offline');
  await there.chooseFiles(() => there.bin.getByRole('button', { name: 'Find files…' }).click(), [mediaPath('rgb.mp4')]);
  await expect(there.bin.getByText('One file is missing.')).toHaveCount(0);
  await there.seek(130);
  await there.expectColour('blue');
  await context.close();
});

test('stored projects can be opened and deleted from the list', async ({ editor, page }) => {
  await busyProject(editor);
  await page.getByTitle('Project settings', { exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Project settings' });
  await settings.getByRole('textbox', { name: 'Name' }).fill('Holiday');
  await settings.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('button', { name: 'Holiday' })).toBeVisible();

  await editor.menu('Project', 'New project');
  await editor.menu('Project', 'Open project…');
  await page.getByRole('dialog').getByRole('button', { name: /^Holiday/ }).click();
  await expect(editor.clips(1)).toHaveCount(2);

  await editor.menu('Project', 'New project');
  await editor.menu('Project', 'Open project…');
  await page.getByRole('button', { name: 'Delete Holiday' }).click();
  await page.getByRole('button', { name: 'Delete for good' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: /^Holiday/ })).toHaveCount(0);
});

test('changing the frame rate keeps clips at the same time', async ({ editor, page }) => {
  await busyProject(editor);
  await editor.menu('Project', 'Project settings…');
  await page.getByRole('dialog').getByRole('combobox', { name: 'Frames per second' }).selectOption({ label: '60' });
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  expect((await editor.layout()).filter((c) => c.track === 'V1').map((c) => [c.start, c.duration, c.sourceIn])).toEqual([[0, 120, 0], [120, 240, 2]]);
  await editor.seek(119);
  await editor.expectColour('red');
  await editor.seek(120);
  await editor.expectColour('lime');
});
