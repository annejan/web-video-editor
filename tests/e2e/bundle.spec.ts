import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { contents, elsewhere, media, openFile, saveBundle, sha256, shell, stored } from './bundle';
import { Editor, expect, test } from './fixture';
import { mediaPath, mediaSize, Sound } from './media';
import { installMicrophone, recordedClips } from './microphone';

const SWAP = ['LUT_3D_SIZE 2', '0 0 0', '0 0 1', '0 1 0', '0 1 1', '1 0 0', '1 0 1', '1 1 0', '1 1 1'].join('\n');

/** The whole film as WebM with the pictures and the sound that the editor makes for it. */
async function exported(editor: Editor, to: string): Promise<string> {
  const { page } = editor;
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const box = page.getByRole('dialog', { name: 'Export' });
  await box.getByRole('radio', { name: /^WebM/ }).click();
  await box.getByRole('combobox', { name: 'Size' }).selectOption({ label: 'Project size, 640 × 360' });
  await box.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(box.getByText('The video is ready.')).toBeVisible({ timeout: 90_000 });
  const download = page.waitForEvent('download');
  await box.getByRole('button', { name: 'Download', exact: true }).click();
  await (await download).saveAs(to);
  await box.getByRole('button', { name: 'Close' }).last().click();
  return to;
}

/** A checksum of every picture. */
const pictures = (file: string): Promise<string> => shell('ffmpeg', ['-loglevel', 'error', '-i', file, '-map', '0:v', '-f', 'framehash', '-hash', 'md5', '-']);

async function busyProject(editor: Editor, table: string): Promise<void> {
  const { page } = editor;
  await writeFile(table, SWAP);
  await editor.importRgb();
  await editor.import('picture.png', 'tone.mp3');
  await editor.place('rgb.mp4', 1, 0);
  await editor.properties.getByRole('button', { name: 'Add effect' }).first().click();
  await page.getByRole('menuitem', { name: 'Look-up table (LUT)', exact: true }).click();
  await editor.chooseFiles(() => editor.properties.getByRole('button', { name: 'Load file…' }).click(), [table]);
  await expect.poll(async () => Object.keys((await editor.project()).luts ?? {}).length).toBe(1);
  await editor.place('picture.png', 0, 90);
  await editor.place('tone.mp3', 3, 20);
  await page.evaluate(() => {
    const { store, ops } = window.__vidr;
    store.edit('Subtitles', (p) => ops.addSubtitles(p, { replace: true, items: [{ start: 10, duration: 40, text: 'Één ondertitel' }] }).project);
  });
  await editor.seek(0);
  await editor.menu('Add', 'Voice-over…');
  const pane = page.getByRole('region', { name: 'Voice-over' });
  await pane.getByLabel('Count down three seconds first').uncheck();
  await pane.getByRole('button', { name: 'Record', exact: true }).click();
  await page.waitForFunction(() => (window.__vidr.player.position()?.heard ?? 0) > 1.6, undefined, { timeout: 60_000 });
  await pane.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(pane.getByRole('button', { name: 'Record', exact: true })).toBeEnabled();
  await expect.poll(async () => (await recordedClips(page)).length).toBe(1);
}

test('a project with everything goes to another computer in one file, and gives the same film there', async ({ page, browser, baseURL }, info) => {
  test.setTimeout(240_000);
  await installMicrophone(page);
  const editor = new Editor(page);
  await editor.open();
  await busyProject(editor, info.outputPath('swap.cube'));
  const before = await editor.project();
  const files = await media(page);
  expect(files.map((f) => f.status)).toEqual(['ready', 'ready', 'ready', 'ready']);

  const archive = await saveBundle(editor, info.outputPath('film.vidr.zip'));
  // Two other programs have nothing to complain about, and get the same files out of it.
  expect(await shell('unzip', ['-t', archive])).toContain('No errors detected');
  const inside = await contents(archive);
  expect(inside.map((f) => f.name)).toEqual([expect.stringMatching(/\.vidr\.json$/), ...files.map((f) => `media/${f.name}`)]);
  expect(inside.every((f) => f.packed === f.size)).toBe(true);
  expect(inside.slice(1).map((f) => f.hash)).toEqual(files.map((f) => f.hash));
  expect(inside[1]!.hash).toBe(await sha256(mediaPath('rgb.mp4')));

  // The voice-over is safe now.
  const saving = page.waitForEvent('download');
  await page.keyboard.press('Control+s');
  await saving;
  await expect(page.getByText('The project file does not contain')).toHaveCount(0);

  const there = await elsewhere(browser, baseURL!);
  await openFile(there.editor, archive);
  await expect(there.editor.messages).toContainText(`Opened ${before.name}.`);
  expect(await there.editor.project()).toEqual(before);
  expect(await media(there.editor.page)).toEqual(files);
  // Longer than the autosave waits.
  await there.editor.page.waitForTimeout(1200);
  await there.editor.page.reload();
  await expect(there.editor.timeline).toBeVisible();
  await expect.poll(() => media(there.editor.page)).toEqual(files);
  await expect(there.editor.bin.getByText(/missing|permission/)).toHaveCount(0);
  expect((await recordedClips(there.editor.page)).length).toBe(1);

  const [here, copy] = await Promise.all([exported(editor, info.outputPath('here.webm')), exported(there.editor, info.outputPath('there.webm'))]);
  expect((await pictures(here)).length).toBeGreaterThan(5000);
  expect(await pictures(copy)).toBe(await pictures(here));
  // The browser adds up sound with rounding that differs from one export to the next, by some −100 dB.
  const [a, b] = [(await Sound.read(here)).samples, (await Sound.read(copy)).samples];
  expect(a.length).toBe(b.length);
  expect(a.reduce((most, v) => Math.max(most, Math.abs(v)), 0)).toBeGreaterThan(0.1);
  expect(a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i]!)), 0)).toBeLessThan(1e-4);
  await there.close();
});

/** Two small files in a project, saved with them. */
async function smallBundle(editor: Editor, to: string): Promise<string> {
  await editor.importRgb();
  await editor.import('tone.wav');
  await editor.place('rgb.mp4', 1, 0);
  return saveBundle(editor, to);
}

test('opens what others have unpacked and packed again', async ({ editor, browser, baseURL }, info) => {
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [mediaPath('tone.wav')]);
  const input = editor.page.waitForEvent('filechooser');
  await editor.bin.getByRole('button', { name: 'Import' }).click();
  await (await input).setFiles([
    { name: 'Café 東京.wav', mimeType: 'audio/wav', buffer: await readFile(mediaPath('tone.wav')) },
    { name: 'plaatje.png', mimeType: 'image/png', buffer: await readFile(mediaPath('picture.png')) },
  ]);
  await expect(editor.bin.getByRole('option')).toHaveCount(3);
  const files = await media(editor.page);
  const archive = await saveBundle(editor, info.outputPath('p.vidr.zip'));
  const folder = info.outputPath('unpacked');
  await mkdir(folder);
  await shell('unzip', ['-q', archive, '-d', folder]);
  await shell('zip', ['-qr9', info.outputPath('with zip.zip'), 'unpacked'], path.dirname(folder));
  const python = `
import sys, zipfile, pathlib
root = pathlib.Path(sys.argv[2])
with zipfile.ZipFile(sys.argv[1], 'w', getattr(zipfile, sys.argv[3])) as z:
    for f in sorted(root.rglob('*'), reverse=True): z.write(f, f.relative_to(root))
`;
  await shell('python3', ['-I', '-c', python, info.outputPath('with python.zip'), folder, 'ZIP_DEFLATED']);
  await shell('python3', ['-I', '-c', python, info.outputPath('other packing.zip'), folder, 'ZIP_LZMA']);

  for (const name of ['with zip.zip', 'with python.zip']) {
    const there = await elsewhere(browser, baseURL!);
    await openFile(there.editor, info.outputPath(name));
    await expect(there.editor.messages).toContainText('Opened');
    expect(await media(there.editor.page), name).toEqual(files);
    await there.close();
  }
  const there = await elsewhere(browser, baseURL!);
  await openFile(there.editor, info.outputPath('other packing.zip'));
  await expect(there.editor.messages).toContainText('was packed in a way that cannot be opened here');
  await there.close();
});

/** Lets the editor write to a file as if the user had chosen it in the browser's window. Slow, so that there is time to cancel. */
const withPlace = (page: Page, slow = false): Promise<void> => page.evaluate(async (wait) => {
  const root = await navigator.storage.getDirectory();
  Object.assign(window, {
    async showSaveFilePicker({ suggestedName }: { suggestedName: string }) {
      const handle = await root.getFileHandle(suggestedName, { create: true });
      const { createWritable } = handle;
      if (wait) {
        handle.createWritable = async (...args) => {
          const writable = await createWritable.apply(handle, args);
          const { write } = writable;
          writable.write = async (data) => {
            await new Promise((resolve) => { setTimeout(resolve, 400); });
            return write.call(writable, data);
          };
          return writable;
        };
      }
      return handle;
    },
  });
}, slow);

test('writes straight to the file that was chosen, and leaves nothing of one that was cancelled', async ({ editor, page }) => {
  await editor.importRgb();
  await editor.import('tone.wav');
  // The import goes on copying the files after it has shown them.
  await expect.poll(async () => Object.values(await stored(page)).sort()).toEqual([mediaSize('tone.wav'), mediaSize('rgb.mp4')]);
  const before = await stored(page);
  await withPlace(page, true);
  await editor.menu('Project', 'Save with all files…');
  const box = page.getByRole('dialog', { name: 'Save with all files' });
  await expect(box.getByRole('radio', { name: /^All files in the bin \(2 files, / })).toBeChecked();
  await box.getByRole('button', { name: 'Save…' }).press('Enter');
  await expect(box.getByRole('progressbar')).toBeVisible();
  await expect(box.getByText(/^\d+ %$/)).toBeVisible();
  // It cannot be closed by accident, and the button has the focus.
  await page.keyboard.press('Escape');
  await expect(box.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(box.getByRole('button', { name: 'Save…' })).toBeVisible();
  await expect.poll(() => stored(page)).toEqual(before);

  await withPlace(page);
  await box.getByRole('button', { name: 'Save…' }).click();
  await expect(box.getByText(/^Saved as .*\.vidr\.zip\.$/)).toBeVisible();
  await expect(box.getByRole('button', { name: 'Download' })).toHaveCount(0);
  const [name] = Object.keys(await stored(page)).filter((n) => n.endsWith('.vidr.zip'));
  // As a user would open it, from the disk.
  const bytes = await page.evaluate(async (n) => {
    const file = await (await (await navigator.storage.getDirectory()).getFileHandle(n)).getFile();
    return [file.size, new DataView(await file.slice(0, 4).arrayBuffer()).getUint32(0, true)];
  }, name!);
  expect(bytes[0]).toBeGreaterThan(350_000);
  expect(bytes[1]).toBe(0x04034b50);
});

test('names that cannot be used elsewhere, and two files with the same name', async ({ editor, page, browser, baseURL }, info) => {
  const tone = await readFile(mediaPath('tone.wav'));
  const other = Buffer.from(tone);
  other.fill(0, 1000, 50_000);
  const input = page.waitForEvent('filechooser');
  await editor.bin.getByRole('button', { name: 'Import' }).click();
  const long = `${'ü'.repeat(120)}.wav`;
  const names = ['same.wav', 'same.wav', 'con.wav', 'a\tb|c.wav', long];
  await (await input).setFiles(names.map((name, i) => ({ name, mimeType: 'audio/wav', buffer: i === 1 ? other : tone })));
  await expect(editor.bin.getByRole('option')).toHaveCount(5);
  const files = await media(page);
  expect(new Set(files.map((f) => f.hash)).size).toBe(2);
  const archive = await saveBundle(editor, info.outputPath('names.vidr.zip'));
  const inside = (await contents(archive)).slice(1);
  expect(inside.map((f) => f.name)).toEqual(['media/same.wav', 'media/same (2).wav', 'media/_con.wav', 'media/a_b_c.wav', `media/${'ü'.repeat(68)}.wav`]);
  expect(inside.map((f) => f.hash)).toEqual(files.map((f) => f.hash));
  const there = await elsewhere(browser, baseURL!);
  await openFile(there.editor, archive);
  await expect(there.editor.messages).toContainText('Opened');
  expect(await media(there.editor.page)).toEqual(files);
  await there.close();
});

test('only the files on the timeline, by choice', async ({ editor, page, browser, baseURL }, info) => {
  await editor.importRgb();
  await editor.import('tone.wav', 'picture.png');
  await editor.place('rgb.mp4', 1, 0);
  const archive = await saveBundle(editor, info.outputPath('used.vidr.zip'), async (box) => {
    await expect(box.getByRole('radio', { name: /^Only files on the timeline \(1 file, 65\.\d kB\)/ })).toBeVisible();
    await box.getByRole('radio', { name: /^Only files/ }).check();
    await expect(box.getByText('The other files are not in the bin of the saved project either.')).toBeVisible();
    await expect(box.getByText(/^1 file, 65\.\d kB$/)).toBeVisible();
  });
  expect((await contents(archive)).map((f) => f.name)).toEqual([expect.stringMatching(/json$/), 'media/rgb.mp4']);
  const there = await elsewhere(browser, baseURL!);
  await openFile(there.editor, archive);
  await expect(there.editor.messages).toContainText('Opened');
  expect((await media(there.editor.page)).map((f) => [f.name, f.status])).toEqual([['rgb.mp4', 'ready']]);
  expect((await there.editor.layout()).length).toBe(2);
  await there.close();
  expect(Object.keys((await editor.project()).assets).length, 'the open project keeps them all').toBe(3);
  expect(page.url()).toContain('/editor/');
});

test('tells which files are missing or changed, and goes on without them', async ({ editor, page }, info) => {
  const names = ['tone.wav', 'tone.mp3', 'picture.png'];
  const files = names.map((name) => info.outputPath(name));
  await Promise.all(names.map((name, i) => copyFile(mediaPath(name), files[i]!)));
  // A dropped file is read from its own place, not copied into the browser.
  await editor.dropFiles({ x: 100, y: 300 }, files);
  await expect(editor.bin.getByRole('option')).toHaveCount(3);
  await expect.poll(async () => (await media(page)).map((f) => f.status)).toEqual(['ready', 'ready', 'ready']);
  expect(await stored(page)).toEqual({});
  await rm(files[1]!);
  const changed = (await readFile(files[0]!)).fill(0, 1000, 5000);
  await writeFile(files[0]!, changed);
  const archive = await saveBundle(editor, info.outputPath('rest.vidr.zip'), async (box) => {
    await expect(box.getByRole('status')).toContainText(/One file is missing or cannot be read\. It will not be in it:\s*tone\.mp3/);
    await expect(box.getByRole('status')).toContainText(/One file was changed on the disk after the import\. It goes in as it is now:\s*tone\.wav/);
    await expect(box.getByRole('button', { name: 'Save without it…' })).toBeVisible();
  });
  const inside = await contents(archive);
  expect(inside.map((f) => f.name)).toEqual([expect.stringMatching(/json$/), 'media/tone.wav', 'media/picture.png']);
  expect(inside[1]!.hash).toBe(await sha256(files[0]!));

  // Opened here it is the project that is open already. The missing file stays missing, and the bin says so.
  await openFile(editor, archive);
  await expect(editor.messages).toContainText('is open already.');
  expect(Object.keys((await editor.project()).assets).length).toBe(3);
});

test('a bundle brings back what this browser has lost, and never replaces what it has', async ({ editor, page, browser, baseURL }, info) => {
  const archive = await smallBundle(editor, info.outputPath('small.vidr.zip'));
  const files = await media(page);
  const before = await editor.project();
  await page.waitForTimeout(1200);

  // The same project again: nothing happens.
  const storage = await stored(page);
  await openFile(editor, archive);
  await expect(editor.messages).toContainText('is open already.');
  expect(await editor.project()).toEqual(before);
  expect(await stored(page)).toEqual(storage);

  // From the list of projects, with one of its files gone.
  await editor.menu('Project', 'New project');
  const lost = Object.values(before.assets).find((a) => a.name === 'tone.wav')!.id;
  await page.evaluate(async (id) => {
    const root = await navigator.storage.getDirectory();
    await (await root.getDirectoryHandle('media')).removeEntry(id);
  }, lost);
  await page.waitForTimeout(1200);
  await page.reload();
  await expect(editor.timeline).toBeVisible();
  await openFile(editor, archive);
  await expect(editor.messages).toContainText(`Opened ${before.name}.`);
  expect(await editor.project()).toEqual(before);
  expect(await media(page)).toEqual(files);
  expect(await stored(page)).toEqual(storage);

  // Lost while the project is open.
  await page.evaluate(async (id) => {
    const root = await navigator.storage.getDirectory();
    await (await root.getDirectoryHandle('media')).removeEntry(id);
  }, lost);
  await openFile(editor, archive);
  await expect(editor.messages).toContainText('A file that was missing was taken from small.vidr.zip.');
  expect(await media(page)).toEqual(files);

  // Changed here since: both stay, and they share the files, which are the same.
  await editor.menu('Add', 'Marker at the playhead');
  const changed = await editor.project();
  await openFile(editor, archive);
  await expect(editor.messages).toContainText('as a copy, because this browser has another version of it');
  const copy = await editor.project();
  expect(copy).toEqual({ ...before, id: copy.id, name: `${before.name} (from file)` });
  expect(copy.id).not.toBe(before.id);
  expect(await stored(page)).toEqual(storage);
  await page.waitForTimeout(1200);

  // Another file under the same id: it gets one of its own, and the project that was here keeps its file.
  const there = await elsewhere(browser, baseURL!);
  const folder = info.outputPath('changed');
  await mkdir(folder);
  await shell('unzip', ['-q', archive, '-d', folder]);
  await writeFile(path.join(folder, 'media/tone.wav'), (await readFile(mediaPath('tone.wav'))).fill(0, 1000, 5000));
  await shell('zip', ['-qr', '../changed.zip', '.'], folder);
  await openFile(editor, info.outputPath('changed.zip'));
  await expect.poll(async () => Object.keys((await editor.project()).assets).includes(lost)).toBe(false);
  const mixed = await media(page);
  expect(mixed.map((f) => f.status)).toEqual(['ready', 'ready']);
  expect(mixed[0]).toEqual(files[0]);
  expect(mixed[1]!.hash).toBe(await sha256(path.join(folder, 'media/tone.wav')));
  await page.waitForTimeout(1200);
  await editor.menu('Project', 'Open project…');
  await page.getByRole('dialog').getByRole('button', { name: new RegExp(`^${before.name}(?! \\(from)`) }).first().click();
  await expect.poll(async () => (await editor.project()).id).toBe(before.id);
  expect(await editor.project()).toEqual(changed);
  expect(await media(page)).toEqual(files);
  await there.close();
});

test('a bundle that cannot be used changes nothing', async ({ editor, page, allowedErrors, browser, baseURL }, info) => {
  allowedErrors.push(/could not be opened/);
  const archive = await smallBundle(editor, info.outputPath('good.vidr.zip'));
  const good = await readFile(archive);
  const flipped = Buffer.from(good);
  // In the last of the files, so that the others have been copied by then.
  flipped[good.length - 5000]! ^= 1;
  const evil = info.outputPath('evil.zip');
  await shell('python3', ['-I', '-c', `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w') as z: z.writestr('../../evil.vidr.json', '{}')
`, evil]);
  const cases: [string, Buffer, RegExp][] = [
    ['flipped.zip', flipped, /the content of “media\/tone\.wav” is not what was put in/],
    ['cut.vidr.zip', good.subarray(0, good.length - 5000), /cut short/],
    ['evil.zip', await readFile(evil), /not safe/],
    ['text.zip', Buffer.from('hello'), /not a ZIP file/],
    ['empty.zip', Buffer.alloc(0), /not a ZIP file/],
  ];
  const there = await elsewhere(browser, baseURL!);
  await there.editor.import('picture.png');
  await there.editor.page.waitForTimeout(1200);
  const before = { project: await there.editor.project(), stored: await stored(there.editor.page) };
  for (const [name, content, message] of cases) {
    const file = info.outputPath(name);
    await writeFile(file, content);
    await openFile(there.editor, file);
    await expect(there.editor.messages.getByRole('alert').filter({ hasText: `${name} could not be opened.` })).toContainText(message);
    await expect(there.editor.page.getByRole('dialog')).toHaveCount(0);
    expect(await there.editor.project()).toEqual(before.project);
    expect(await stored(there.editor.page), name).toEqual(before.stored);
  }

  // Too large for what the browser may store.
  await there.editor.page.evaluate(() => { navigator.storage.estimate = async () => ({ quota: 1_000_000, usage: 900_000 }); });
  await openFile(there.editor, archive);
  await expect(there.editor.messages).toContainText('the files take 353 kB and this browser can store 100 kB more');
  expect(await stored(there.editor.page)).toEqual(before.stored);
  await there.close();
  expect(page.url()).toContain('/editor/');
});

test('opens a bundle that is dropped on the window, and can be stopped', async ({ editor, page, browser, baseURL }, info) => {
  const archive = await smallBundle(editor, info.outputPath('small.vidr.zip'));
  const there = await elsewhere(browser, baseURL!);
  const other = there.editor.page;
  const before = { project: await there.editor.project(), stored: await stored(other) };
  // A slow disk.
  await other.evaluate(() => {
    const { arrayBuffer } = Blob.prototype;
    Blob.prototype.arrayBuffer = async function slowly() {
      if (this.size > 10_000) await new Promise((resolve) => { setTimeout(resolve, 700); });
      return arrayBuffer.call(this);
    };
  });
  const lane = (await other.getByTestId('track-1').boundingBox())!;
  await there.editor.dropFiles({ x: lane.x + 200, y: lane.y + 20 }, [archive]);
  const box = other.getByRole('dialog', { name: 'Opening small.vidr.zip' });
  await expect(box.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expect(box.getByText('Copying into this browser')).toBeVisible();
  await expect.poll(async () => Object.keys(await stored(other)).length).toBeGreaterThan(0);
  await other.keyboard.press('Enter');
  await expect(box).toHaveCount(0);
  await expect.poll(() => stored(other)).toEqual(before.stored);
  expect(await there.editor.project()).toEqual(before.project);
  await expect(there.editor.messages.getByRole('alert')).toHaveCount(0);

  await there.editor.dropFiles({ x: 200, y: 500 }, [archive]);
  await expect(there.editor.messages).toContainText('Opened');
  expect((await media(other)).map((f) => f.status)).toEqual(['ready', 'ready']);
  await there.close();
});

test('asks for permission for files on the disk, and stops when one changes while it is saved', async ({ editor, page }, info) => {
  const file = info.outputPath('tone.wav');
  await copyFile(mediaPath('tone.wav'), file);
  await editor.dropFiles({ x: 100, y: 300 }, [file]);
  await expect(editor.bin.getByRole('option')).toHaveCount(1);
  // As after a restart of the browser.
  await page.addInitScript(() => {
    let answer: PermissionState = 'prompt';
    Object.assign(FileSystemFileHandle.prototype, { queryPermission: async () => answer, requestPermission: async () => { answer = 'granted'; return answer; } });
  });
  await page.waitForTimeout(1200);
  await page.reload();
  await editor.menu('Project', 'Save with all files…');
  const box = page.getByRole('dialog', { name: 'Save with all files' });
  await expect(box.getByRole('status')).toContainText(/One file waits for your permission\. Without it, it is left out:\s*tone\.wav/);
  await box.getByRole('button', { name: 'Reconnect files' }).click();
  await expect(box.getByText('1 file, 288 kB', { exact: true })).toBeVisible();
  await expect(box.getByRole('status')).toHaveText('');

  const before = await stored(page);
  await page.evaluate(() => {
    const { arrayBuffer } = Blob.prototype;
    Blob.prototype.arrayBuffer = async function slowly() {
      if (this.size > 100_000) {
        document.body.dataset['reading'] = 'true';
        await new Promise((resolve) => { setTimeout(resolve, 1000); });
      }
      return arrayBuffer.call(this);
    };
  });
  await box.getByRole('button', { name: 'Save…' }).click();
  await expect(page.locator('body[data-reading]')).toBeAttached();
  await writeFile(file, (await readFile(file)).subarray(0, 200_000));
  await expect(box.getByRole('alert')).toContainText('“tone.wav” could not be read to the end.');
  await expect.poll(() => stored(page)).toEqual(before);
  await box.getByRole('button', { name: 'Back' }).click();
  await expect(box.getByRole('button', { name: 'Save…' })).toBeVisible();
});
