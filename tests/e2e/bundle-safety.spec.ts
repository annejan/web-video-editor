import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { elsewhere, media, openFile, saveBundle, sha256, shell, stored } from './bundle';
import { type Editor, expect, test } from './fixture';
import { mediaPath, mediaSize } from './media';

/** What may go wrong while a project with its files is saved or opened, and must not cost the user anything. */

/** Reading from a file takes this long, so that there is time to do something else. */
const slowly = (page: Page, milliseconds: number): Promise<void> => page.evaluate((wait) => {
  const { arrayBuffer } = Blob.prototype;
  Blob.prototype.arrayBuffer = async function slow() {
    if (this.size > 10_000) await new Promise((resolve) => { setTimeout(resolve, wait); });
    return arrayBuffer.call(this);
  };
}, milliseconds);

/** Longer than the autosave waits. */
const autosaved = (page: Page): Promise<void> => page.waitForTimeout(1200);

async function smallBundle(editor: Editor, to: string): Promise<string> {
  await editor.import('rgb.mp4', 'tone.wav');
  await expect.poll(async () => Object.values(await stored(editor.page)).sort()).toEqual([mediaSize('tone.wav'), mediaSize('rgb.mp4')]);
  return saveBundle(editor, to);
}

test('a disk that is full costs nothing that was in the browser', async ({ editor, page, allowedErrors, browser, baseURL }, info) => {
  allowedErrors.push(/could not be opened/);
  const archive = await smallBundle(editor, info.outputPath('small.vidr.zip'));
  const there = await elsewhere(browser, baseURL!);
  const other = there.editor.page;
  await there.editor.import('picture.png');
  await expect.poll(async () => Object.keys(await stored(other)).length).toBe(1);
  await autosaved(other);
  const before = { project: await there.editor.project(), media: await media(other), stored: await stored(other) };
  // There seems to be room, as in Chrome, but it runs out during the second file.
  await other.evaluate(() => {
    navigator.storage.estimate = async () => ({ quota: 10 * 1024 ** 3, usage: 0 });
    const { createWritable } = FileSystemFileHandle.prototype;
    FileSystemFileHandle.prototype.createWritable = function noted(...args) {
      document.body.dataset['written'] = 'by the page';
      return createWritable.apply(this, args);
    };
  });
  const cdp = await other.context().newCDPSession(other);
  await cdp.send('Storage.overrideQuotaForOrigin', { origin: new URL(baseURL!).origin, quotaSize: 250_000 });
  await openFile(there.editor, archive);
  await expect(there.editor.messages).toContainText('The disk is full, or the browser does not allow more: the files take 353 kB.');
  // Chrome deletes all that the site has stored when the disk is full while a page writes. A worker is safe from that.
  await expect(other.locator('body[data-written]')).toHaveCount(0);
  await cdp.send('Storage.overrideQuotaForOrigin', { origin: new URL(baseURL!).origin });
  expect(await stored(other)).toEqual(before.stored);
  await other.reload();
  await expect(there.editor.timeline).toBeVisible();
  expect(await there.editor.project()).toEqual(before.project);
  expect(await media(other)).toEqual(before.media);
  await openFile(there.editor, archive);
  await expect(there.editor.messages).toContainText('Opened');
  expect(await media(other)).toEqual(await media(page));
  await there.close();
});

test('brings back a file as it was, when it was changed on the disk since', async ({ editor, page }, info) => {
  const file = info.outputPath('tone.wav');
  await copyFile(mediaPath('tone.wav'), file);
  await editor.dropFiles({ x: 100, y: 300 }, [file]);
  await expect(editor.bin.getByRole('option')).toHaveCount(1);
  const before = await editor.project();
  const archive = await saveBundle(editor, info.outputPath('good.vidr.zip'));
  await autosaved(page);
  // The same size, but silence in the middle.
  await writeFile(file, (await readFile(file)).fill(0, 1000, 90_000));
  await openFile(editor, archive);
  await expect(editor.messages).toContainText('as a copy, because this browser has another version of it');
  expect((await media(page)).map((f) => [f.status, f.hash])).toEqual([['ready', await sha256(mediaPath('tone.wav'))]]);
  // The project that was here goes on with what is on the disk.
  await autosaved(page);
  await editor.menu('Project', 'Open project…');
  await page.getByRole('dialog').getByRole('button', { name: new RegExp(`^${before.name}(?! \\(from)`) }).first().click();
  await expect.poll(async () => (await editor.project()).id).toBe(before.id);
  expect(await editor.project()).toEqual(before);

  // A bundle made after the change has the same file, so nothing has to be copied.
  await page.reload();
  const newer = await saveBundle(editor, info.outputPath('newer.vidr.zip'));
  await openFile(editor, newer);
  await expect(editor.messages).toContainText('is open already.');
  expect(await editor.project()).toEqual(before);
});

test('after unpacking, Find files connects each file to its own place, also those with another name', async ({ editor, page, browser, baseURL }, info) => {
  const tone = await readFile(mediaPath('tone.wav'));
  const input = page.waitForEvent('filechooser');
  await editor.bin.getByRole('button', { name: 'Import' }).click();
  await (await input).setFiles([
    { name: 'same.wav', mimeType: 'audio/wav', buffer: tone },
    { name: 'same.wav', mimeType: 'audio/wav', buffer: Buffer.from(tone).fill(0, 1000, 50_000) },
    { name: 'a:b|c.png', mimeType: 'image/png', buffer: await readFile(mediaPath('picture.png')) },
  ]);
  await expect(editor.bin.getByRole('option')).toHaveCount(3);
  const files = await media(page);
  const archive = await saveBundle(editor, info.outputPath('names.vidr.zip'));
  const folder = info.outputPath('unpacked');
  await mkdir(folder);
  await shell('unzip', ['-q', archive, '-d', folder]);

  const there = await elsewhere(browser, baseURL!);
  const project = (await readdir(folder)).find((name) => name.endsWith('.vidr.json'))!;
  await openFile(there.editor, path.join(folder, project));
  await expect(there.editor.messages).toContainText('Opened');
  const unpacked = (await readdir(path.join(folder, 'media'))).map((name) => path.join(folder, 'media', name));
  await there.editor.chooseFiles(() => there.editor.bin.getByRole('button', { name: /^Find files/ }).click(), unpacked);
  await expect(there.editor.messages).toContainText('All 3 files are connected again.');
  expect((await media(there.editor.page)).map((f) => f.hash)).toEqual(files.map((f) => f.hash));
  await there.close();
});

test('a project that is dropped does not stop a save or an export', async ({ editor, page }, info) => {
  const archive = await smallBundle(editor, info.outputPath('small.vidr.zip'));
  const busy = 'A project is being saved, opened or exported.';
  await slowly(page, 700);
  await editor.menu('Project', 'Save with all files…');
  const box = page.getByRole('dialog', { name: 'Save with all files' });
  await box.getByRole('button', { name: 'Save…' }).click();
  await expect(box.getByRole('progressbar')).toBeVisible();
  await editor.dropFiles({ x: 300, y: 500 }, [archive]);
  await expect(editor.messages).toContainText(busy);
  await expect(box.getByText('The file is ready.')).toBeVisible();
  await box.getByRole('button', { name: 'Close' }).last().click();
  await editor.messages.getByRole('alert').getByRole('button', { name: 'Dismiss message' }).click();

  await editor.place('rgb.mp4', 1, 0);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const exporting = page.getByRole('dialog', { name: 'Export' });
  await exporting.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(exporting.getByRole('button', { name: 'Cancel export' })).toBeVisible();
  await editor.dropFiles({ x: 300, y: 500 }, [archive]);
  await expect(editor.messages).toContainText(busy);
  await expect(exporting.getByText('The video is ready.')).toBeVisible({ timeout: 90_000 });

  // One that only shows a form makes way, and does not come back over the project that was opened.
  await exporting.getByRole('button', { name: 'Close' }).last().click();
  await editor.menu('Project', 'Save with all files…');
  await editor.dropFiles({ x: 300, y: 500 }, [archive]);
  await expect(editor.messages).toContainText('as a copy');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('two tabs that open the same bundle do not take each other’s files away', async ({ editor, page, browser, baseURL }, info) => {
  const archive = await smallBundle(editor, info.outputPath('small.vidr.zip'));
  const files = await media(page);
  const there = await elsewhere(browser, baseURL!);
  const first = there.editor;
  const second = await there.another();
  await slowly(first.page, 1500);
  await openFile(first, archive);
  await expect(first.page.getByText('Copying into this browser')).toBeVisible();
  await openFile(second, archive);
  const box = second.page.getByRole('dialog', { name: 'Opening small.vidr.zip' });
  await expect(box).toBeVisible();
  await box.getByRole('button', { name: 'Cancel' }).click();
  await expect(box).toHaveCount(0);
  await expect(first.messages).toContainText('Opened');
  await autosaved(first.page);
  await first.page.reload();
  await expect(first.timeline).toBeVisible();
  expect(await media(first.page)).toEqual(files);

  // And when both go on, they share the files.
  await openFile(second, archive);
  await expect(second.messages).toContainText('as a copy');
  expect(await media(second.page)).toEqual(files);
  expect(Object.keys(await stored(second.page)).length).toBe(2);
  await there.close();
});

test('an import or an export for which the disk is too full costs nothing that was in the browser', async ({ editor, page, allowedErrors, baseURL }) => {
  allowedErrors.push(/Export failed ExportError: The browser has no storage space left/);
  await editor.import('tone.wav');
  await expect.poll(async () => Object.values(await stored(page))).toEqual([288_078]);
  await editor.place('tone.wav', 2, 0);
  await autosaved(page);
  const before = { project: await editor.project(), media: await media(page), stored: await stored(page) };
  await page.evaluate(() => {
    navigator.storage.estimate = async () => ({ quota: 10 * 1024 ** 3, usage: 0 });
    const { createWritable } = FileSystemFileHandle.prototype;
    FileSystemFileHandle.prototype.createWritable = function noted(...args) {
      document.body.dataset['written'] = 'by the page';
      return createWritable.apply(this, args);
    };
  });
  const cdp = await page.context().newCDPSession(page);
  const { origin } = new URL(baseURL!);
  const usage = await cdp.send('Storage.getUsageAndQuota', { origin });
  await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: usage.usage + 30_000 });

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const box = page.getByRole('dialog', { name: 'Export' });
  await box.getByRole('combobox', { name: 'Format' }).selectOption({ label: 'WAV, sound only' });
  await box.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(box).toContainText('The export did not succeed.');
  await expect(box).toContainText('no storage space left');
  await box.getByRole('button', { name: 'Back' }).click();
  await page.keyboard.press('Escape');

  await editor.import('rgb.mp4');
  await expect(editor.asset('rgb.mp4')).toContainText('No copy could be kept in this browser: there is not enough browser storage free');
  // Chrome deletes all that the site has stored when the disk is full while a page writes. A worker is safe from that.
  await expect(page.locator('body[data-written]')).toHaveCount(0);
  await cdp.send('Storage.overrideQuotaForOrigin', { origin });
  expect(await stored(page)).toEqual(before.stored);
  await editor.menu('Edit', /^Undo/);
  await autosaved(page);
  await page.reload();
  await expect(editor.timeline).toBeVisible();
  expect(await editor.project()).toEqual(before.project);
  expect(await media(page)).toEqual(before.media);
});

test('stopping leaves a file alone that is still being copied into the browser after its import', async ({ editor, page }, info) => {
  // The copy of the import stands still until this event.
  await page.evaluate(() => {
    const { stream } = Blob.prototype;
    Blob.prototype.stream = function held() {
      if (!(this instanceof File)) return stream.call(this);
      Blob.prototype.stream = stream;
      const gate = new Promise((resolve) => { window.addEventListener('go-on', resolve, { once: true }); });
      return stream.call(this).pipeThrough(new TransformStream({
        async transform(piece, out) {
          await gate;
          out.enqueue(piece);
        },
      }));
    };
  });
  await editor.import('tone.wav');
  const files = await media(page);
  const archive = await saveBundle(editor, info.outputPath('early.vidr.zip'));
  await editor.menu('Add', 'Marker at the playhead');
  const before = await editor.project();
  await slowly(page, 2500);
  await openFile(editor, archive);
  const box = page.getByRole('dialog', { name: 'Opening early.vidr.zip' });
  await expect(box.getByText('Copying into this browser')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('go-on')));
  await expect.poll(async () => Object.values(await stored(page)).filter((size) => size === 288_078).length).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  await box.getByRole('button', { name: 'Cancel' }).click();
  await expect(box).toHaveCount(0);
  await autosaved(page);
  await page.reload();
  await expect(editor.timeline).toBeVisible();
  expect(await editor.project()).toEqual(before);
  expect(await media(page)).toEqual(files);
});
