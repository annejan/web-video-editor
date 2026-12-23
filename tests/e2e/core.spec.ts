import type { Page } from '@playwright/test';
import { type Editor, expect, test as base, withoutPickers, Editor as Driver } from './fixture';

/** Regression tests for projects, the properties and the keyboard. */

const test = base.extend({
  // What the tests with a failing disk or a damaged project provoke on purpose.
  allowedErrors: async ({}, use) => { await use([/could not be (saved|opened)/, /QuotaExceededError/]); },
});

const names = async (editor: Editor) => (await editor.layout()).map((c) => c.name).sort();
const markers = async (editor: Editor) => (await editor.project()).markers.length;
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName);

/** The names of the clips of every project in the browser's storage, and what else is needed of the records. */
const stored = (page: Page) => page.evaluate(() => new Promise<{ id: string; name: string; clips: string[] }[]>((resolve, reject) => {
  const request = indexedDB.open('vidr-editor');
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const all = request.result.transaction('projects').objectStore('projects').getAll();
    all.onsuccess = () => {
      request.result.close();
      resolve(all.result.map(({ id, name, project }) => ({
        id, name, clips: project.tracks.flatMap((t: { clips: { name: string }[] }) => t.clips.map((c) => c.name)).sort(),
      })));
    };
  };
}));
const storedClips = async (page: Page, id: string) => (await stored(page)).find((r) => r.id === id)?.clips;

async function addTitle(editor: Editor): Promise<void> {
  await editor.menu('Add', 'Title');
  await editor.page.keyboard.press('Escape');
  await editor.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

async function saveToFile(editor: Editor, path: string): Promise<void> {
  const download = editor.page.waitForEvent('download');
  await editor.menu('Project', /^Save to file(?! as)/);
  await (await download).saveAs(path);
}

test.describe('projects', () => {
  test('an older project file does not replace the newer project in the browser', async ({ editor, page }, info) => {
    await addTitle(editor);
    const { id } = await editor.project();
    const file = info.outputPath('monday.vidr.json');
    await saveToFile(editor, file);
    await editor.menu('Add', 'Colour');
    await editor.menu('Add', 'Marker at the playhead');

    // With the same project open, before its last change is stored.
    await editor.chooseFiles(() => editor.menu('Project', 'Open from file…'), [file]);
    await expect.poll(() => names(editor)).toEqual(['Title']);
    expect((await editor.project()).id).not.toBe(id);
    await expect(page.getByRole('button', { name: 'Untitled project (from file)' })).toBeVisible();
    await expect.poll(() => storedClips(page, id)).toEqual(['Colour', 'Title']);

    // With another one open.
    await editor.menu('Project', 'New project');
    await editor.chooseFiles(() => editor.menu('Project', 'Open from file…'), [file]);
    await expect.poll(() => names(editor)).toEqual(['Title']);
    await page.waitForTimeout(1000);
    expect(await storedClips(page, id)).toEqual(['Colour', 'Title']);
  });

  test('a second tab leaves the project of the first one alone', async ({ editor, page, context }) => {
    await addTitle(editor);
    const { id } = await editor.project();
    await expect.poll(() => storedClips(page, id)).toEqual(['Title']);

    const second = await context.newPage();
    await second.addInitScript(withoutPickers);
    const other = new Driver(second);
    await other.open();
    await expect(other.messages).toContainText('open in another tab');
    expect(await other.layout()).toEqual([]);
    await other.menu('Add', 'Colour');
    const { id: otherId } = await other.project();
    await other.menu('Project', 'Open project…');
    const row = second.getByRole('dialog').getByRole('listitem').filter({ hasText: 'Open in another tab' });
    await expect(row.getByRole('button', { name: /^Untitled project/ })).toBeDisabled();
    await expect(row.getByRole('button', { name: 'Delete Untitled project' })).toBeDisabled();

    await editor.menu('Add', 'Marker at the playhead');
    await expect.poll(async () => (await stored(page)).map((r) => [r.id, r.clips]).sort()).toEqual([[id, ['Title']], [otherId, ['Colour']]].sort());
    // Each tab comes back to its own project.
    await Promise.all([page.reload(), second.reload()]);
    await expect(editor.timeline).toBeVisible();
    await expect(other.timeline).toBeVisible();
    expect([(await editor.project()).id, (await other.project()).id]).toEqual([id, otherId]);

    // Free again once the other tab is closed.
    await second.close();
    await editor.menu('Project', 'Open project…');
    await page.getByRole('dialog').getByRole('listitem').filter({ hasNotText: 'Open now' }).getByRole('button', { name: /^Untitled project/ }).click();
    await expect.poll(async () => (await editor.project()).id).toBe(otherId);
  });

  test('work that cannot be stored is not given up without a question', async ({ editor, page }) => {
    await addTitle(editor);
    const { id } = await editor.project();
    await expect.poll(() => storedClips(page, id)).toEqual(['Title']);
    await page.evaluate(() => {
      const { put } = IDBObjectStore.prototype;
      const w = window as unknown as { repair: () => void };
      IDBObjectStore.prototype.put = () => { throw new DOMException('Full', 'QuotaExceededError'); };
      w.repair = () => { IDBObjectStore.prototype.put = put; };
    });
    await editor.menu('Add', 'Colour');
    const sign = page.getByRole('button', { name: /^Not saved/ });
    await expect(sign).toBeVisible();

    await editor.menu('Project', 'New project');
    const question = page.getByRole('dialog', { name: 'Your work is not saved' });
    await question.getByRole('button', { name: 'Cancel' }).click();
    expect(await names(editor)).toEqual(['Colour', 'Title']);

    const asked = page.waitForEvent('dialog').then(async (dialog) => {
      const type = dialog.type();
      await dialog.dismiss();
      return type;
    });
    await page.close({ runBeforeUnload: true });
    expect(await asked).toBe('beforeunload');

    // Even then it is kept, and stored as soon as that is possible.
    await editor.menu('Project', 'New project');
    await question.getByRole('button', { name: 'Go on without saving' }).click();
    expect(await names(editor)).toEqual([]);
    await expect(sign).toBeVisible();
    await page.evaluate(() => (window as unknown as { repair: () => void }).repair());
    await editor.menu('Add', 'Title');
    await expect.poll(() => storedClips(page, id)).toEqual(['Colour', 'Title']);
    await expect(sign).toHaveCount(0);
  });

  test('a position beyond every limit is refused, and a damaged project is not passed over in silence', async ({ editor, page }) => {
    await addTitle(editor);
    await editor.select(1);
    const position = editor.properties.getByRole('textbox', { name: 'Position on the timeline' });
    await position.fill('9999999999');
    await position.press('Enter');
    expect((await editor.layout())[0]!.start).toBe(0);
    await expect(editor.messages).toContainText('cannot be moved there');

    const { id } = await editor.project();
    await expect.poll(() => storedClips(page, id)).toEqual(['Title']);
    await page.evaluate((key) => new Promise<void>((resolve) => {
      const request = indexedDB.open('vidr-editor');
      request.onsuccess = () => {
        const tx = request.result.transaction('projects', 'readwrite');
        const objects = tx.objectStore('projects');
        const get = objects.get(key);
        get.onsuccess = () => {
          get.result.project.tracks[1].clips[0].start = 9999999999;
          objects.put(get.result, key);
        };
        tx.oncomplete = () => { request.result.close(); resolve(); };
      };
    }), id);
    await page.reload();
    await expect(editor.messages).toContainText('Untitled project could not be opened. It is still stored in this browser.');
    const download = page.waitForEvent('download');
    await editor.messages.getByRole('button', { name: 'Save its data to a file' }).click();
    expect((await download).suggestedFilename()).toBe('Untitled project.vidr.json');
    expect(await storedClips(page, id)).toEqual(['Title']);
  });

  test('files go to the project that they were imported for', async ({ editor, page }) => {
    await page.evaluate(() => {
      const { media } = window.__vidr;
      const read = media.importFiles.bind(media);
      media.importFiles = async (...args) => {
        const result = await read(...args);
        await new Promise((resolve) => setTimeout(resolve, 700));
        return result;
      };
    });
    const { mediaPath } = await import('./media');
    await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [mediaPath('rgb.mp4')]);
    await expect(editor.bin.getByRole('progressbar')).toBeVisible();
    await editor.menu('Project', 'New project');
    await expect(editor.bin.getByRole('progressbar')).toHaveCount(0);
    await expect(editor.messages).toContainText('rgb.mp4 was not imported');
    expect(Object.keys((await editor.project()).assets)).toEqual([]);
  });

  test('says why a file on a locked track stays, and undoes nothing else', async ({ editor, page }) => {
    await editor.importRgb();
    await editor.place('rgb.mp4', 1, 0);
    await editor.menu('Add', 'Marker at the playhead');
    await page.getByRole('button', { name: /^Lock V1/ }).click();
    const before = await editor.project();
    await editor.asset('rgb.mp4').click();
    await page.keyboard.press('Delete');
    await expect(editor.messages).toContainText('rgb.mp4 is used on a locked track. Unlock V1 first.');
    await expect(editor.messages).not.toContainText('Removed');
    await expect(editor.messages.getByRole('button', { name: 'Undo' })).toHaveCount(0);
    expect(await editor.project()).toEqual(before);

    await page.getByRole('button', { name: /^Lock V1/ }).click();
    await editor.asset('rgb.mp4').click();
    await page.keyboard.press('Delete');
    await expect(editor.messages).toContainText('Removed rgb.mp4 and 2 clips');
    await editor.messages.getByRole('button', { name: 'Undo' }).click();
    await expect(editor.asset('rgb.mp4')).toBeVisible();
    expect(await markers(editor)).toBe(1);
  });
});

test.describe('properties', () => {
  test('a clip without room keeps its speed, and says so; so does a duration that was cut short', async ({ editor }) => {
    await editor.importRgb();
    await editor.place('rgb.mp4', 1, 0);
    await editor.place('rgb.mp4', 1, 180);
    await editor.select(1, 0);
    const before = await editor.layout();
    await editor.properties.getByRole('textbox', { name: 'Speed' }).fill('50');
    await editor.page.keyboard.press('Enter');
    await expect(editor.messages).toContainText('no room for this speed');
    expect(await editor.layout()).toEqual(before);

    const duration = editor.properties.getByRole('textbox', { name: 'Duration', exact: true });
    await duration.fill('60');
    await duration.press('Enter');
    await expect.poll(async () => (await editor.layout()).find((c) => c.track === 'V1')?.duration).toBe(60);
    await duration.fill('1:00');
    await duration.press('Enter');
    await expect(editor.messages).toContainText('as long as it can be');
    expect((await editor.layout()).find((c) => c.track === 'V1')?.duration).toBe(180);
  });

  /** A title with keyframes for its opacity at these frames, selected. */
  async function animated(editor: Editor, frames: number[]): Promise<void> {
    await addTitle(editor);
    for (const [i, frame] of frames.entries()) {
      await editor.seek(frame);
      if (i === 0) await editor.properties.getByRole('button', { name: 'Animate Opacity' }).click();
      else await editor.setNumber('Opacity', 100 - 10 * i);
    }
  }
  const opacity = async (editor: Editor, index = 0) => {
    const clip = (await editor.project()).tracks.flatMap((t) => t.clips)[index]!;
    return clip.transform.opacity;
  };
  const frames = async (editor: Editor) => (await opacity(editor)).keyframes.map((k) => k.frame);
  const strip = (editor: Editor) => editor.properties.getByRole('group', { name: 'Keyframes of Opacity' });
  const dots = (editor: Editor) => strip(editor).getByRole('button', { name: /^Keyframe at/ });

  test('Delete in the keyframe strip never deletes the clip', async ({ editor, page }) => {
    await animated(editor, [0, 40, 80]);
    await dots(editor).last().click();
    await page.keyboard.press('Delete');
    expect(await frames(editor)).toEqual([0, 40]);
    await expect(dots(editor).last()).toBeFocused();
    await page.keyboard.press('Delete');
    expect(await frames(editor)).toEqual([0]);
    await page.keyboard.press('Delete');
    expect(await frames(editor)).toEqual([]);
    await page.keyboard.press('Delete');
    await page.keyboard.press('Backspace');
    expect(await editor.layout()).toHaveLength(1);
    expect(await focused(page)).toBe('Animate Opacity');
  });

  test('a keyframe passes others without harm, with the mouse and with the keys', async ({ editor, page }) => {
    await animated(editor, [0, 3, 6]);
    await dots(editor).nth(1).focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    expect(await frames(editor)).toEqual([0, 6, 9]);
    expect((await opacity(editor)).keyframes.map((k) => Math.round(k.value * 100))).toEqual([100, 80, 90]);
    await expect(dots(editor).nth(2)).toBeFocused();
    for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowLeft');
    expect(await frames(editor)).toEqual([0, 1, 6]);

    await editor.seek(80);
    await editor.setNumber('Opacity', 30);
    const box = (await strip(editor).locator('.key-strip').boundingBox())!;
    const x = (frame: number) => box.x + (frame / 124) * box.width;
    const y = box.y + box.height / 2;
    await page.mouse.move(x(80), y);
    await page.mouse.down();
    await page.mouse.move(box.x - 5, y, { steps: 6 });
    expect(await frames(editor)).toEqual([0, 1, 2, 6]);
    await page.mouse.move(x(70), y, { steps: 6 });
    const near = await frames(editor);
    expect(near.slice(0, 3)).toEqual([0, 1, 6]);
    expect(Math.abs(near[3]! - 70)).toBeLessThan(3);
    await page.mouse.up();
    await page.mouse.move(x(70) + 2, y);
    await page.mouse.move(x(40), y, { steps: 3 });
    expect(await frames(editor)).toEqual(near);
  });

  test('keyframes outside a clip are shown and can be removed', async ({ editor, page }) => {
    await animated(editor, [0, 20, 100]);
    await editor.seek(60);
    await page.getByTestId('tl-split').click();
    await editor.fit();
    await editor.select(1, 1);
    await expect(strip(editor)).toContainText('2 keyframes outside the clip');
    await editor.seek(100);
    await strip(editor).getByRole('button', { name: 'Remove all keyframes of Opacity' }).click();
    expect(await opacity(editor, 1)).toEqual({ value: 0.8, keyframes: [] });
    await editor.setNumber('Opacity', 50);
    expect(await opacity(editor, 1)).toEqual({ value: 0.5, keyframes: [] });
  });

  test('values that are being typed survive a click in the monitor and beside a dialog', async ({ editor, page }) => {
    await editor.menu('Add', 'Colour');
    await addTitle(editor);
    const title = async () => (await editor.project()).tracks.flatMap((t) => t.clips).find((c) => c.kind === 'title')!;
    const picture = (await editor.picture.boundingBox())!;
    const clickBelow = () => page.mouse.click(picture.x + 20, picture.y + 20);
    await editor.properties.getByRole('textbox', { name: 'Opacity, value' }).fill('50');
    await clickBelow();
    await expect(editor.properties).toContainText('Colour');
    expect((await title()).transform.opacity.value).toBe(0.5);
    await editor.select(0);
    await editor.properties.getByRole('textbox', { name: 'Name' }).fill('Opening');
    await clickBelow();
    await expect.poll(async () => (await title()).name).toBe('Opening');

    await editor.menu('Project', 'Project settings…');
    await page.getByRole('dialog').getByRole('textbox', { name: 'Name' }).fill('Holiday');
    await page.mouse.click(5, 940);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Holiday' })).toBeVisible();
    await editor.menu('Project', 'Project settings…');
    await page.getByRole('dialog').getByRole('textbox', { name: 'Width' }).fill('1000');
    await page.mouse.click(5, 940);
    await expect.poll(async () => (await editor.project()).settings.width).toBe(1000);
  });

  test('looking at the position does not move the playhead', async ({ editor, page }) => {
    await addTitle(editor);
    await page.keyboard.press('Space');
    await expect.poll(() => editor.playhead()).toBeGreaterThan(5);
    await editor.monitor.getByRole('textbox', { name: 'Position' }).click();
    const clicked = await editor.playhead();
    await expect.poll(() => editor.playhead()).toBeGreaterThan(clicked + 20);
    await editor.properties.getByText('Properties').click();
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    expect(await editor.playhead()).toBeGreaterThan(clicked + 20);
  });
});

test.describe('keyboard', () => {
  test('Ctrl+S saves from a text, a number and a dialog', async ({ editor, page }) => {
    await editor.menu('Add', 'Title');
    const save = async () => {
      const download = page.waitForEvent('download');
      await page.keyboard.press('Control+s');
      const chunks: Buffer[] = [];
      for await (const chunk of await (await download).createReadStream()) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks).toString();
    };
    await editor.properties.getByRole('textbox', { name: 'Text', exact: true }).fill('Opening night');
    expect(await save()).toContain('Opening night');
    expect(await focused(page)).toBe('Text');
    await editor.properties.getByRole('textbox', { name: 'Opacity, value' }).fill('35');
    expect(await save()).toContain('0.35');
    await editor.menu('Project', 'Project settings…');
    await page.getByRole('dialog').getByRole('textbox', { name: 'Name' }).fill('Holiday');
    expect(await save()).toContain('"Holiday"');
    await expect(page.getByRole('dialog', { name: 'Project settings' })).toBeVisible();
  });

  test('a new title takes the typing, and a double-click leads back to its text', async ({ editor, page }) => {
    await editor.importRgb();
    await editor.asset('rgb.mp4').dblclick();
    const text = editor.properties.getByRole('textbox', { name: 'Text', exact: true });
    // Also when that part of the properties is folded.
    await editor.menu('Add', 'Title');
    await editor.properties.getByRole('button', { name: 'Title', exact: true }).click();
    await expect(text).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await editor.menu('Add', 'Title');
    await expect(text).toBeFocused();
    await page.keyboard.press('Control+z');
    expect(await editor.layout()).toHaveLength(0);
    await editor.menu('Add', 'Title');
    await page.keyboard.type('Bob');
    await expect(text).toHaveValue('Bob');
    expect(await editor.layout()).toHaveLength(1);

    await editor.fit();
    const clip = (await editor.clips(1).first().boundingBox())!;
    await page.mouse.dblclick(clip.x + clip.width / 2, clip.y + clip.height * 0.6);
    await expect(text).toBeFocused();
    await page.keyboard.type('Ann');
    await expect(text).toHaveValue('Ann');
    await editor.properties.getByRole('textbox', { name: 'Name' }).click();
    const picture = (await editor.picture.boundingBox())!;
    await page.mouse.dblclick(picture.x + picture.width / 2, picture.y + picture.height / 2);
    await expect(text).toBeFocused();
  });

  test('after choosing a font the keys belong to the editor again', async ({ editor, page }) => {
    await addTitle(editor);
    const font = editor.properties.getByRole('combobox', { name: 'Font' });
    await font.focus();
    await font.selectOption({ label: 'Serif' });
    const family = async () => {
      const clip = (await editor.project()).tracks[1]!.clips[0]!;
      return clip.kind === 'title' ? clip.title.fontFamily : '';
    };
    expect(await family()).toBe('serif');
    await page.keyboard.press('m');
    expect(await family()).toBe('serif');
    expect(await page.evaluate(() => window.__vidr.store.getState().tool)).toBe('spacer');
    // Undo also works while a list still has the focus.
    await font.focus();
    await page.keyboard.press('Control+z');
    expect(await family()).not.toBe('serif');
  });
});
