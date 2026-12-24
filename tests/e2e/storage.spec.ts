import { execFileSync } from 'node:child_process';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { chromium, type Page } from '@playwright/test';
import { stored } from './bundle';
import { Editor, expect, test, withoutPickers } from './fixture';
import { mediaPath, mediaSize } from './media';
import { installMicrophone, recordedClips } from './microphone';
import { ffmpeg, importFile } from './proxy';

/**
 * What the editor writes into the browser's storage must never take the last of the disk. When a record does not fit in
 * IndexedDB then, Chrome deletes everything that the site has stored.
 */

const MB = 1024 * 1024;
const NO_COPY = 'No copy could be kept in this browser: there is not enough browser storage free';
const pane = (page: Page) => page.getByRole('region', { name: 'Voice-over' });
const button = (page: Page, name: string) => pane(page).getByRole('button', { name, exact: true });
/** Longer than the autosave waits. */
const autosaved = (page: Page): Promise<void> => page.waitForTimeout(1200);

/** Lets the site store so many bytes more than it does now. */
async function allow(page: Page, room: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const { origin } = new URL(page.url());
  const { usage } = await cdp.send('Storage.getUsageAndQuota', { origin });
  await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: usage + room });
}

const noise = (file: string, seconds: number): void => ffmpeg('-f', 'lavfi', '-i', `anoisesrc=r=48000:d=${seconds}`, '-ac', '2', '-c:a', 'pcm_s16le', file);

async function record(page: Page): Promise<void> {
  await page.keyboard.press('r');
  await pane(page).getByLabel('Count down three seconds first').uncheck();
  await button(page, 'Record').click();
}

test('copies of files leave some room', async ({ editor, page }, info) => {
  await editor.import('tone.wav');
  await expect.poll(async () => Object.values(await stored(page))).toEqual([288_078]);
  // Left behind by a page that crashed.
  await page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('spare', { create: true });
    await folder.getFileHandle('old', { create: true });
  });
  const [large, small] = [info.outputPath('large.wav'), info.outputPath('small.wav')];
  noise(large, 80);
  noise(small, 10);
  // The large one has 15.4 MB, so there is room for it, but not for much more.
  await allow(page, 28 * MB);
  await importFile(editor, large);
  await expect(editor.asset('large.wav')).toContainText(NO_COPY);
  expect(Object.values(await stored(page))).toEqual([288_078]);
  await importFile(editor, small);
  await expect.poll(async () => Object.values(await stored(page)).sort()).toEqual([1_920_078, 288_078]);
  await expect(editor.asset('small.wav')).not.toContainText(NO_COPY);
});

test('a copy that was cut short is deleted at the next start, also when its file is still missing in the project', async ({ editor, page }) => {
  await editor.import('tone.wav', 'rgb.mp4');
  await expect.poll(async () => Object.values(await stored(page)).sort()).toEqual([mediaSize('tone.wav'), mediaSize('rgb.mp4')]);
  await autosaved(page);
  // The record is what a copy gets last.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const { assets } = window.__vidr.store.getState().project;
    const { id } = Object.values(assets).find((a) => a.name === 'tone.wav')!;
    const request = indexedDB.open('vidr-editor');
    request.onsuccess = () => {
      const tx = request.result.transaction('handles', 'readwrite');
      tx.objectStore('handles').delete(id);
      tx.oncomplete = () => { request.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await page.reload();
  await expect(editor.timeline).toBeVisible();
  // It cleans up ten seconds after the start.
  await expect.poll(async () => Object.values(await stored(page)), { timeout: 20_000 }).toEqual([mediaSize('rgb.mp4')]);
  expect(await page.evaluate(() => Object.keys(window.__vidr.store.getState().project.assets).map((id) => window.__vidr.media.status(id)).sort())).toEqual(['missing', 'ready']);
});

test('a recording keeps room for the project, and gives it back when it does not fit any more', async ({ page }) => {
  await installMicrophone(page);
  const editor = new Editor(page);
  await editor.open();
  await page.keyboard.press('g');
  await autosaved(page);
  await record(page);
  await page.waitForFunction(() => (window.__vidr.player.position()?.heard ?? 0) > 1);
  const spare = async () => Object.entries(await stored(page)).filter(([name]) => name.startsWith('spare/')).map(([, size]) => size);
  expect(await spare()).toEqual([16 * MB]);
  await allow(page, 100_000);
  await expect(editor.messages).toContainText('There is no more room to store the recording, so it was stopped.', { timeout: 30_000 });
  await expect(button(page, 'Record')).toBeEnabled();
  expect(await spare()).toEqual([]);
  const [clip] = await recordedClips(page);
  await autosaved(page);
  await expect(editor.messages).not.toContainText('could not be');
  await page.reload();
  await expect(editor.timeline).toBeVisible();
  await expect.poll(async () => (await recordedClips(page)).map((c) => c.seconds)).toEqual([clip!.seconds]);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(Object.keys(await stored(page))).toEqual([expect.stringMatching(/^media\//)]);
});

test('stopping during the count-in leaves nothing behind', async ({ page }) => {
  await installMicrophone(page);
  const editor = new Editor(page);
  await editor.open();
  await page.keyboard.press('r');
  await button(page, 'Record').click();
  // The last second is recorded already.
  await expect.poll(async () => Math.max(0, ...Object.values(await stored(page)).filter((size) => size < MB))).toBeGreaterThan(80_000);
  await page.keyboard.press('Escape');
  await expect(button(page, 'Record')).toBeEnabled();
  await expect.poll(() => stored(page)).toEqual({});
});

test('the clean-up after the start leaves alone what has just come in', async ({ editor, page }) => {
  await editor.import('tone.wav');
  // The project gets the files of an import when all of them have been read. This is one of which the others take long.
  await page.evaluate(async () => {
    const { store, media } = window.__vidr;
    const file = (await media.file(Object.keys(store.getState().project.assets)[0]!))!;
    await media.importFiles([{ file: new File([file.slice(0, 100_044)], 'first.wav') }]);
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('media', { create: true });
    await folder.getFileHandle('left-over', { create: true });
  });
  await expect.poll(async () => Object.values(await stored(page)).sort()).toEqual([0, 100_044, 288_078]);
  // It runs ten seconds after the start.
  await expect.poll(async () => Object.values(await stored(page)).sort(), { timeout: 20_000 }).toEqual([100_044, 288_078]);
  await page.waitForTimeout(1000);
  expect(Object.values(await stored(page)).sort()).toEqual([100_044, 288_078]);
});

test('the files of a project that is deleted go at once', async ({ editor, page }) => {
  await editor.import('tone.wav');
  await expect.poll(async () => Object.values(await stored(page))).toEqual([288_078]);
  await autosaved(page);
  await editor.menu('Project', 'New project');
  await expect(editor.asset('tone.wav')).toHaveCount(0);
  await editor.menu('Project', 'Open project…');
  const list = page.getByRole('dialog', { name: 'Projects on this computer' });
  await list.getByRole('button', { name: /^Delete / }).and(list.locator(':enabled')).click();
  await list.getByRole('button', { name: 'Delete for good' }).click();
  await expect.poll(async () => Object.values(await stored(page))).toEqual([]);
});

/** Runs Chrome with its profile on a disk of its own of 1000 MB, with 3 MB left. Linux only, where users may do that. */
const SMALL_DISK = `#!/bin/sh
export DISK="$(dirname "$0")/disk"
exec unshare -Urm sh -c '
  mount -t tmpfs -o size=1000m none "$DISK" || exit 1
  # Room for the new profile, the copy and the project comes first.
  (while [ ! -e "$DISK/../fill" ]; do sleep 0.1; done
   head -c "$(($(df --output=avail -B1 "$DISK" | tail -1) - 3000000))" /dev/zero > "$DISK/filled"
   touch "$DISK/../filled") &
  exec google-chrome --no-sandbox "$@"' sh "$@"
`;

function canMount(): boolean {
  try {
    execFileSync('unshare', ['-Urm', 'sh', '-c', 'mount -t tmpfs none /mnt'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('a recording that really fills the disk does not cost what was in the browser', async ({ baseURL }, info) => {
  test.skip(!canMount(), 'This system does not let users mount a disk.');
  const [disk, wrapper] = [info.outputPath('disk'), info.outputPath('chrome.sh')];
  await mkdir(disk, { recursive: true });
  await writeFile(wrapper, SMALL_DISK);
  await chmod(wrapper, 0o755);
  const context = await chromium.launchPersistentContext(`${disk}/profile`, {
    executablePath: wrapper, headless: true, baseURL: baseURL!, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
  });
  try {
    await context.addInitScript(withoutPickers);
    const page = context.pages()[0]!;
    await installMicrophone(page);
    const editor = new Editor(page);
    await editor.open();
    // Chrome only does it when there is much to delete.
    const large = info.outputPath('large.wav');
    noise(large, 1000);
    await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [large, mediaPath('tone.wav')]);
    await expect.poll(async () => Object.values(await stored(page)).sort()).toEqual([192_000_078, 288_078]);
    await autosaved(page);
    await writeFile(info.outputPath('fill'), '');
    await expect.poll(() => execFileSync('ls', [info.outputPath()]).toString()).toContain('filled');
    await record(page);
    await expect(editor.messages).toContainText('There is no more room to store the recording, so it was stopped.', { timeout: 40_000 });
    await expect(button(page, 'Record')).toBeEnabled();
    const project = await editor.project();
    await autosaved(page);
    await page.reload();
    await expect(editor.timeline).toBeVisible();
    expect(await editor.project()).toEqual(project);
    expect(Object.values(project.assets)).toHaveLength(3);
    await expect.poll(() => page.evaluate(async (ids) => Promise.all(ids.map(async (id) => (await window.__vidr.media.file(id))?.size ?? 0)), Object.keys(project.assets)))
      .toEqual(Object.values(project.assets).map((a) => a.size));
  } finally {
    await context.close();
  }
});
