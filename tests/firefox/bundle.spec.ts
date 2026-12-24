import { readFile, writeFile } from 'node:fs/promises';
import { contents, sha256 } from '../e2e/bundle';
import { mediaPath } from '../e2e/media';
import type { Editor } from './editor';
import { expect, test } from './fixture';

/** Name, status and a checksum of the file of every asset, as the editor gets to read it. */
const media = (editor: Editor) => editor.tab.evaluate(async () => {
  const { store, media: service } = window.__vidr;
  return Promise.all(Object.values(store.getState().project.assets).map(async ({ id, name }) => {
    const file = await service.file(id);
    const hash = file ? [...new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))].map((v) => v.toString(16).padStart(2, '0')).join('') : '';
    return { name, status: service.status(id), hash };
  }));
});

const openFile = (editor: Editor, file: string): Promise<void> =>
  editor.tab.chooseFiles(() => editor.menu('Project', 'Open from file…'), [file]);

test('a project goes to another computer with its files, and a damaged one is refused', async ({ editor, elsewhere, allowedErrors }) => {
  allowedErrors.push(/cut\.zip could not be opened/);
  const { tab } = editor;
  await editor.importRgb();
  await editor.import('tone.wav', 'picture.png');
  await expect.poll(async () => (await media(editor)).length).toBe(3);
  await editor.insert('rgb.mp4');
  await editor.seek(0);
  await editor.click({ role: 'menu', name: 'Add' });
  await editor.click({ role: 'menuitem', name: 'Voice-over…' });
  await tab.evaluate(() => { for (const box of document.querySelectorAll<HTMLInputElement>('[aria-label="Voice-over"] input[type=checkbox]')) if (box.labels?.[0]?.textContent?.startsWith('Count down') && box.checked) box.click(); });
  await editor.button('Record', 'Voice-over');
  await expect.poll(() => editor.text('Voice-over'), { timeout: 30_000 }).toMatch(/0:(0[2-9]|[1-5]\d)/);
  await editor.button('Stop', 'Voice-over');
  await expect.poll(async () => (await media(editor)).map((f) => f.status), { timeout: 20_000 }).toEqual(['ready', 'ready', 'ready', 'ready']);
  // This takes the focus when the recording is on the disk, which closes a menu that is open by then.
  await expect.poll(() => editor.shows({ role: 'button', name: 'Record', within: 'Voice-over' })).toBe(true);
  const project = await editor.project();
  const files = await media(editor);

  await editor.menu('Project', 'Save with all files…');
  await editor.button('Save…', 'Save with all files');
  const archive = await editor.download(() => editor.button('Download', 'Save with all files'), (name) => test.info().outputPath(name));
  expect(archive).toMatch(/\.vidr\.zip$/);
  await editor.button('Close', 'Save with all files');
  const inside = await contents(archive);
  expect(inside.slice(1).map((f) => f.hash)).toEqual(files.map((f) => f.hash));
  expect(inside[1]!.hash).toBe(await sha256(mediaPath('rgb.mp4')));

  const there = await elsewhere();
  const cut = test.info().outputPath('cut.zip');
  const whole = await readFile(archive);
  await writeFile(cut, whole.subarray(0, whole.length / 2));
  await openFile(there, cut);
  await expect.poll(() => there.text('Messages')).toContain('cut short');
  expect((await there.project()).assets).toEqual({});

  await openFile(there, archive);
  await expect.poll(() => there.text('Messages')).toContain(`Opened ${project.name}.`);
  expect(await there.project()).toEqual(project);
  expect(await media(there)).toEqual(files);
  // Longer than the autosave waits.
  await new Promise((resolve) => { setTimeout(resolve, 1200); });
  await there.tab.reload();
  await there.ready();
  await expect.poll(() => media(there)).toEqual(files);
  expect(await there.project()).toEqual(project);
  await there.seek(130);
  await there.expectColour('blue');
});
