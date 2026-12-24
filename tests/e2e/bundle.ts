import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { Browser, Page } from '@playwright/test';
import { Editor, expect, withoutPickers } from './fixture';

/** Saving and opening projects with all their files. */

const run = promisify(execFile);

export const dialog = (page: Page) => page.getByRole('dialog', { name: 'Save with all files' });

/** Downloads the bundle of the open project. */
export async function saveBundle(editor: Editor, to: string, prepare: (box: ReturnType<typeof dialog>) => Promise<unknown> = async () => {}): Promise<string> {
  const { page } = editor;
  await editor.menu('Project', 'Save with all files…');
  const box = dialog(page);
  await prepare(box);
  await box.getByRole('button', { name: /^Save( without .*)?…$/ }).click();
  await expect(box.getByText('The file is ready.')).toBeVisible();
  const download = page.waitForEvent('download');
  await box.getByRole('button', { name: 'Download' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.vidr\.zip$/);
  await file.saveAs(to);
  await box.getByRole('button', { name: 'Close' }).last().click();
  await expect(box).toHaveCount(0);
  return to;
}

export const openFile = (editor: Editor, file: string): Promise<void> =>
  editor.chooseFiles(() => editor.menu('Project', 'Open from file…'), [file]);

/** A browser that has never seen the editor. */
export async function elsewhere(browser: Browser, baseURL: string): Promise<{ editor: Editor; another: () => Promise<Editor>; close: () => Promise<void> }> {
  const context = await browser.newContext({ baseURL });
  await context.addInitScript(withoutPickers);
  const another = async (): Promise<Editor> => {
    const editor = new Editor(await context.newPage());
    await editor.open();
    return editor;
  };
  return { editor: await another(), another, close: () => context.close() };
}

/** Every file that the browser has stored for the editor, by name, with its size. */
export const stored = (page: Page): Promise<Record<string, number>> => page.evaluate(async () => {
  const found: Record<string, number> = {};
  const walk = async (folder: FileSystemDirectoryHandle, path: string): Promise<void> => {
    for await (const [name, handle] of folder.entries()) {
      if (handle.kind === 'directory') await walk(handle as FileSystemDirectoryHandle, `${path}${name}/`);
      else {
        // One that is being written may be gone, or have its real name, by now.
        const file = await (handle as FileSystemFileHandle).getFile().catch(() => null);
        if (file) found[path + name] = file.size;
      }
    }
  };
  await walk(await navigator.storage.getDirectory(), '');
  return found;
});

/** Name, status, size and a checksum of the file of every asset, as the editor gets to read it. */
export const media = (page: Page): Promise<{ name: string; status: string; size: number; hash: string }[]> => page.evaluate(async () => {
  const { store, media: service } = window.__vidr;
  return Promise.all(Object.values(store.getState().project.assets).map(async ({ id, name }) => {
    const file = await service.file(id);
    const hash = file ? [...new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))].map((v) => v.toString(16).padStart(2, '0')).join('') : '';
    return { name, status: service.status(id), size: file?.size ?? 0, hash };
  }));
});

export async function python(code: string, ...args: string[]): Promise<string> {
  return (await run('python3', ['-I', '-c', code, ...args])).stdout;
}

export const shell = async (command: string, args: string[], cwd?: string): Promise<string> => (await run(command, args, { cwd })).stdout;

/** The files in an archive as Python reads them, which checks the checksums too. */
export async function contents(archive: string): Promise<{ name: string; size: number; packed: number; hash: string }[]> {
  return JSON.parse(await python(`
import hashlib, json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    assert z.testzip() is None
    print(json.dumps([dict(name=i.filename, size=i.file_size, packed=i.compress_size, hash=hashlib.sha256(z.read(i)).hexdigest()) for i in z.infolist()]))
`, archive)) as { name: string; size: number; packed: number; hash: string }[];
}

export const sha256 = async (file: string): Promise<string> => createHash('sha256').update(await readFile(file)).digest('hex');
