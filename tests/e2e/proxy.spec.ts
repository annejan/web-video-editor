import { mkdir } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { Editor as Driver, type Editor, expect, test, withoutPickers } from './fixture';
import { fullPicture, mediaPath } from './media';
import { installMicrophone } from './microphone';
import { exportFile, numbersIn, run } from './numbered';
import {
  compare, ffmpeg, forgetSeen, importFile, makeProxy, makeStriped, mark, seen, storedProxies, STRIPED, watchStriped,
} from './proxy';

/** Small copies of heavy videos: when they are used, how they are made, and what becomes of them. */

const card = (file: string, seconds = 8, ...more: string[]): void =>
  ffmpeg('-f', 'lavfi', '-i', `testsrc2=s=1280x720:r=30:d=${seconds}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', ...more, file);

/** Looked for often, because it may not last, and for long, because a computer without a graphics card takes its time. */
const SOON = { intervals: [50], timeout: 30_000 };

const switchProxies = async (editor: Editor): Promise<void> => {
  await editor.page.getByRole('menubar').getByText('View', { exact: true }).click();
  await editor.page.getByRole('menuitemcheckbox', { name: 'Preview with proxies' }).click();
};

const jobs = (editor: Editor) => editor.page.evaluate(() => window.__vidr.proxies.jobs().map(({ asset, state, share }) => ({ name: asset.name, state, share })));
const making = (editor: Editor) => editor.bin.getByRole('group', { name: 'Proxies' });

/** A striped film on the timeline, in a project of its size, at full quality. */
async function placeStriped(editor: Editor, file: string): Promise<string> {
  const name = file.split('/').at(-1)!;
  await importFile(editor, file);
  await editor.messages.getByRole('button', { name: /^Use 1920 × 1080, 30 fps/ }).click();
  await editor.place(name, 1, 0);
  await editor.monitor.getByRole('combobox', { name: /quality/i }).selectOption({ label: 'Full quality' });
  return name;
}

/** The part of the pixels in the lines of a picture that are black or white. */
async function sharpness(file: string, frame: number): Promise<number> {
  const picture = await fullPicture(file, frame);
  const { width, height } = STRIPED;
  let count = 0;
  let sharp = 0;
  for (let y = 40; y < height * 0.7; y += 7) {
    for (let x = 0; x < width; x++) {
      const level = picture[(y * width + x) * 3]!;
      count++;
      if (level < 60 || level > 195) sharp++;
    }
  }
  return sharp / count;
}

test('the monitor uses the proxy in motion and the original at rest, and an export only the original', async ({ editor, page }, info) => {
  makeStriped(info.outputPath('striped.mp4'), 4);
  const name = await placeStriped(editor, info.outputPath('striped.mp4'));
  await makeProxy(editor, name);
  await watchStriped(page);
  await expect.poll(async () => (await seen(page)).at(-1)).toEqual({ sharp: true, number: 0 });

  // A jump shows the right picture from the proxy, and then the same one from the original, without another in between.
  let before = 0;
  for (const frame of [100, 17, 63]) {
    await forgetSeen(page);
    await editor.seek(frame);
    await expect.poll(async () => (await seen(page)).at(-1)).toEqual({ sharp: true, number: frame });
    // Until the new picture is there the old one may be drawn again, which changes nothing on the screen.
    const all = await seen(page);
    const drawn = all.slice(all.findIndex(({ number }) => number !== before));
    expect(drawn[0]).toEqual({ sharp: false, number: frame });
    expect(drawn.every(({ number }) => number === frame), JSON.stringify(all)).toBe(true);
    before = frame;
  }

  // It stays sharp while the clip is changed.
  await editor.select(1);
  await expect.poll(async () => (await seen(page)).at(-1)!.sharp).toBe(true);
  await forgetSeen(page);
  await editor.setNumber('Opacity', 99);
  await expect.poll(async () => (await seen(page)).length).toBeGreaterThan(0);
  expect((await seen(page)).every(({ sharp }) => sharp)).toBe(true);
  await page.keyboard.press('Control+z');

  // All of the playback is from the proxy.
  await editor.seek(0);
  await expect.poll(async () => (await seen(page)).at(-1)).toEqual({ sharp: true, number: 0 });
  await page.evaluate(() => window.__vidr.player.play(1));
  await expect.poll(() => editor.playhead()).toBeGreaterThan(20);
  await forgetSeen(page);
  await expect.poll(() => editor.playhead()).toBeGreaterThan(60);
  const played = await seen(page);
  await page.evaluate(() => window.__vidr.player.pause());
  // A busy computer leaves many out.
  expect(played.length).toBeGreaterThan(2);
  expect(played.filter(({ sharp }) => sharp)).toEqual([]);

  // A freeze frame and the film itself, backwards.
  await editor.seek(75);
  await page.keyboard.press('Shift+F');
  await expect(editor.clips(1)).toHaveCount(3);
  await editor.select(1, 2);
  await editor.properties.getByRole('checkbox', { name: 'Reverse' }).check();
  const file = await exportFile(page, info.outputPath('out.mp4'));
  const numbers = await numbersIn(file);
  expect(numbers).toEqual([...run(0, 75, 1), ...run(75, 60, 0), ...run(119, 45, -1)]);
  for (const frame of [10, 100, 160]) expect(await sharpness(file, frame), `picture ${frame}`).toBeGreaterThan(0.97);
});

test('the switch is remembered, works at once, and does not touch the project', async ({ editor, page }, info) => {
  makeStriped(info.outputPath('striped.mp4'), 2);
  const name = await placeStriped(editor, info.outputPath('striped.mp4'));
  await makeProxy(editor, name);
  const before = await editor.project();
  await switchProxies(editor);
  await watchStriped(page);
  await editor.seek(30);
  await expect.poll(async () => (await seen(page)).at(-1)).toEqual({ sharp: true, number: 30 });
  expect((await seen(page)).every(({ sharp }) => sharp)).toBe(true);
  await expect(mark(editor, name)).toHaveAttribute('title', /It is not used now/);
  expect(await editor.project()).toEqual(before);
  expect(JSON.stringify(before)).not.toMatch(/proxy|proxies/i);

  await page.reload();
  await expect(mark(editor, name)).toHaveAttribute('title', /It is not used now/);
  await switchProxies(editor);
  await expect(mark(editor, name)).toHaveAttribute('title', /takes [\d.]+ .?B\.$/);
  await editor.monitor.getByRole('combobox', { name: /quality/i }).selectOption({ label: 'Full quality' });
  await watchStriped(page);
  await expect.poll(async () => (await seen(page)).at(-1)).toEqual({ sharp: true, number: 0 });
  await forgetSeen(page);
  await editor.seek(45);
  await expect.poll(async () => (await seen(page)).at(-1)).toEqual({ sharp: true, number: 45 });
  expect((await seen(page))[0]).toEqual({ sharp: false, number: 45 });
});

test('several at once, by keyboard, one after the other; stopped and removed again', async ({ editor, page }, info) => {
  const files = ['one.mp4', 'two.mp4', 'three.mp4'];
  for (const [i, file] of files.entries()) card(info.outputPath(file), 6 + i);
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), files.map((file) => info.outputPath(file)));
  await expect(editor.bin.getByRole('option')).toHaveCount(3);
  await editor.import('tone.wav');

  await editor.asset('one.mp4').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: /^Make 3 proxies \(about [\d.]+ MB\)$/ }).press('Enter');
  await expect(making(editor)).toContainText('and 2 more after it');
  await expect(making(editor).getByRole('progressbar', { name: 'Proxy of one.mp4' })).toBeVisible();
  // Never two at the same time.
  await expect.poll(async () => (await jobs(editor))[0]?.name, { intervals: [50], timeout: 60_000 }).toBe('two.mp4');
  await expect.poll(async () => (await jobs(editor)).map(({ name, state }) => `${name} ${state}`), SOON).toEqual(['two.mp4 making', 'three.mp4 queued']);
  await expect.poll(async () => (await jobs(editor))[0]!.share, SOON).toBeGreaterThan(0);
  await making(editor).getByRole('button', { name: 'Stop making proxies' }).press('Enter');
  await expect(making(editor)).toHaveCount(0);
  await expect(mark(editor, 'one.mp4')).toBeVisible();
  await expect(mark(editor, 'two.mp4')).toHaveCount(0);
  // One video and its note.
  await expect.poll(async () => (await storedProxies(page)).length).toBe(2);

  await editor.asset('one.mp4').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Remove one proxy|^Remove proxy/ }).click();
  await expect(mark(editor, 'one.mp4')).toHaveCount(0);
  await expect.poll(() => storedProxies(page)).toEqual([]);

  // A file that is taken out of the project does not need one any more.
  await editor.asset('three.mp4').click();
  await editor.asset('three.mp4').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Make proxy/ }).click();
  await expect.poll(async () => (await jobs(editor))[0]?.state).toBe('making');
  await editor.asset('three.mp4').press('Delete');
  await expect(making(editor)).toHaveCount(0);
  await expect.poll(() => storedProxies(page)).toEqual([]);
});

test('it waits while the project plays, records or is exported', async ({ page }, info) => {
  await installMicrophone(page);
  const editor = new Driver(page);
  await editor.open();
  card(info.outputPath('long.mp4'), 30);
  await editor.importRgb();
  await editor.place('rgb.mp4', 1, 0);
  await importFile(editor, info.outputPath('long.mp4'));
  await editor.asset('long.mp4').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Make proxy/ }).click();
  await expect.poll(async () => (await jobs(editor))[0]?.share ?? 0, SOON).toBeGreaterThan(0);
  await page.evaluate(() => window.__vidr.player.play(1));
  await expect.poll(async () => (await jobs(editor))[0]?.state, SOON).toBe('paused');
  await expect(making(editor)).toContainText('waits while the editor is in use');
  await page.waitForTimeout(300);
  const { share } = (await jobs(editor))[0]!;
  await page.waitForTimeout(1500);
  expect((await jobs(editor))[0]).toMatchObject({ state: 'paused', share });
  await page.evaluate(() => window.__vidr.player.pause());
  await expect.poll(async () => (await jobs(editor))[0]?.state, SOON).toBe('making');

  await exportFile(page, info.outputPath('out.mp4'));
  // The export has just ended, and there is a second of rest.
  expect((await jobs(editor))[0]?.state).toBe('paused');
  await expect.poll(async () => (await jobs(editor))[0]?.state, SOON).toBe('making');

  await editor.menu('Add', 'Voice-over…');
  const recorder = page.getByRole('region', { name: 'Voice-over' });
  await recorder.getByRole('button', { name: 'Record', exact: true }).click();
  await expect.poll(async () => (await jobs(editor))[0]?.state, SOON).toBe('paused');
  await expect(recorder.getByRole('timer', { name: 'Recorded' })).toBeVisible();
  expect((await jobs(editor))[0]?.state).toBe('paused');
  await page.keyboard.press('Escape');
  await expect(mark(editor, 'long.mp4')).toBeVisible({ timeout: 90_000 });
});

test('heavy files get one offer, and nothing is made without an answer', async ({ editor, page }, info) => {
  // A single key frame, so that a jump to the end means decoding 3000 pictures. No computer does that in no time.
  card(info.outputPath('heavy.mp4'), 100, '-g', '9999', '-keyint_min', '9999', '-sc_threshold', '0');
  await editor.import('rgb.mp4');
  await importFile(editor, info.outputPath('heavy.mp4'));
  const offer = editor.messages.getByText('heavy.mp4 is heavy for this computer, so the preview may stutter.');
  await expect(offer).toBeVisible({ timeout: 30_000 });
  await expect(editor.messages).toContainText('The export always uses the original.');
  await expect(editor.messages.getByText('rgb.mp4 is heavy')).toHaveCount(0);
  expect(await jobs(editor)).toEqual([]);
  expect(await storedProxies(page)).toEqual([]);
  await editor.messages.getByRole('button', { name: 'Make proxy' }).click();
  await expect(making(editor)).toBeVisible();
  await expect(offer).toHaveCount(0);
  await making(editor).getByRole('button', { name: 'Stop making the proxy' }).click();
  await expect.poll(() => storedProxies(page)).toEqual([]);
});

test('a proxy goes when its file is replaced by another', async ({ editor, page }, info) => {
  card(info.outputPath('film.mp4'), 2);
  await importFile(editor, info.outputPath('film.mp4'));
  await makeProxy(editor, 'film.mp4');
  await page.reload();
  await expect(mark(editor, 'film.mp4')).toBeVisible();
  // The stored copy is lost, and another film with the same name takes its place.
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle('media');
    for await (const name of folder.keys()) await folder.removeEntry(name);
  });
  await page.reload();
  await expect(editor.bin.getByText('One file is missing.')).toBeVisible();
  await expect(mark(editor, 'film.mp4')).toHaveCount(0);
  // The missing file does not stand in the way of others.
  await importFile(editor, mediaPath('rgb.mp4'));
  await editor.asset('rgb.mp4').click();
  await page.keyboard.press('Control+a');
  await editor.asset('rgb.mp4').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: /^Make one proxy/ })).toBeEnabled();
  await page.keyboard.press('Escape');
  const other = info.outputPath('other/film.mp4');
  await mkdir(info.outputPath('other'));
  card(other, 2, '-vf', 'negate');
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Find files…' }).click(), [other]);
  await expect(editor.messages).toContainText('connected again');
  await expect.poll(() => storedProxies(page)).toEqual([]);
  await expect(mark(editor, 'film.mp4')).toHaveCount(0);
});

test('the same file that is found again keeps its proxy', async ({ editor, page }, info) => {
  card(info.outputPath('film.mp4'), 2);
  await importFile(editor, info.outputPath('film.mp4'));
  await makeProxy(editor, 'film.mp4');
  await page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('media');
    for await (const name of folder.keys()) await folder.removeEntry(name);
  });
  await page.reload();
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Find files…' }).click(), [info.outputPath('film.mp4')]);
  await expect(mark(editor, 'film.mp4')).toBeVisible();
});

test('a full disk is told about, before and during the work, and leaves nothing behind', async ({ editor, page, allowedErrors }, info) => {
  allowedErrors.push(/QuotaExceeded/);
  card(info.outputPath('film.mp4'), 12);
  await importFile(editor, info.outputPath('film.mp4'));
  const cdp = await page.context().newCDPSession(page);
  const origin = new URL(page.url()).origin;
  const limit = async (room: number | null): Promise<void> => {
    const { usage } = await cdp.send('Storage.getUsageAndQuota', { origin });
    await cdp.send('Storage.overrideQuotaForOrigin', { origin, ...(room === null ? {} : { quotaSize: usage + room }) });
  };
  const start = async (): Promise<void> => {
    await editor.asset('film.mp4').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Make proxy/ }).click();
  };
  const message = editor.messages.getByRole('alert').filter({ hasText: 'There is no proxy of film.mp4.' });
  // The copy of the film itself comes first.
  await page.waitForTimeout(1000);
  // Chrome never tells that there is little; Firefox does.
  await page.evaluate(() => {
    const { estimate } = navigator.storage;
    navigator.storage.estimate = async () => {
      navigator.storage.estimate = estimate;
      return { quota: 21_000_000, usage: 20_000_000 };
    };
  });
  await start();
  await expect(message).toContainText('not enough browser storage free');
  await message.getByRole('button', { name: 'Dismiss message' }).click();
  await start();
  await expect.poll(async () => (await jobs(editor))[0]?.state, SOON).toBe('making');
  await limit(100_000);
  await expect(message).toContainText('not enough browser storage free', { timeout: 60_000 });
  await limit(null);
  await expect.poll(() => storedProxies(page)).toEqual([]);
  await makeProxy(editor, 'film.mp4');
});

test('a film whose proxy takes more than Chrome says is free gets one all the same', async ({ baseURL }, info) => {
  const film = info.outputPath('slow-motion.mp4');
  // Black pictures take next to nothing, but the proxy of a quarter of an hour at 240 a second is expected to take 10 GB.
  ffmpeg('-f', 'lavfi', '-i', 'color=black:s=960x540:r=240:d=10', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '240', info.outputPath('part.mp4'));
  ffmpeg('-stream_loop', '89', '-i', info.outputPath('part.mp4'), '-c', 'copy', film);
  // With a profile, as every user has one. Then every site hears that 10 GB are free, and can ask for more.
  const context = await chromium.launchPersistentContext(info.outputPath('profile'), { channel: 'chrome', headless: true, baseURL: baseURL! });
  try {
    await context.addInitScript(withoutPickers);
    const editor = new Driver(context.pages()[0]!);
    const { page } = editor;
    await editor.open();
    const { quota, usage } = await page.evaluate(() => navigator.storage.estimate());
    expect(quota! - usage!).toBe(10 * 1024 ** 3);
    await importFile(editor, film);
    await editor.asset('slow-motion.mp4').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Make proxy \(about 9\.8 GB\)/ }).click();
    await expect.poll(async () => (await jobs(editor))[0]?.share ?? 0, { timeout: 30_000 }).toBeGreaterThan(0);
    await making(editor).getByRole('button', { name: 'Stop making the proxy' }).click();
    await expect(making(editor)).toHaveCount(0);
    await expect(editor.messages.getByRole('alert')).toHaveCount(0);
    await expect.poll(() => storedProxies(page)).toEqual([]);
  } finally {
    await context.close();
  }
});

test.describe('when the tab crashes', () => {
  test.use({ allowedErrors: async ({}, use) => { await use([/the page crashed/]); } });
  test('a proxy that was being made is not taken for a whole one, and its remains are cleaned up', async ({ editor, page, context }, info) => {
    card(info.outputPath('film.mp4'), 12);
    await importFile(editor, info.outputPath('film.mp4'));
    await expect.poll(() => page.evaluate(() => new Promise<number>((resolve) => {
      const request = indexedDB.open('vidr-editor');
      request.onsuccess = () => {
        const all = request.result.transaction('projects').objectStore('projects').getAll();
        all.onsuccess = () => { request.result.close(); resolve(Object.keys(all.result[0]?.project.assets ?? {}).length); };
      };
    }))).toBe(1);
    await editor.asset('film.mp4').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Make proxy/ }).click();
    await expect.poll(async () => (await jobs(editor))[0]?.share ?? 0, SOON).toBeGreaterThan(0.05);
    expect((await storedProxies(page)).length).toBe(1);
    const cdp = await context.newCDPSession(page);
    cdp.send('Page.crash').catch(() => {});
    await page.waitForEvent('crash');

    const second = await context.newPage();
    await second.addInitScript(withoutPickers);
    const other = new Driver(second);
    await other.open();
    await expect(other.asset('film.mp4')).toBeVisible();
    await expect(mark(other, 'film.mp4')).toHaveCount(0);
    // The page cleans up ten seconds after its start.
    await expect.poll(() => storedProxies(second), { timeout: 30_000 }).toEqual([]);
    await makeProxy(other, 'film.mp4');
  });
});

test('two tabs make one at a time', async ({ editor, page, context }, info) => {
  card(info.outputPath('film.mp4'), 8);
  await importFile(editor, info.outputPath('film.mp4'));
  const second = await context.newPage();
  await second.addInitScript(withoutPickers);
  const other = new Driver(second);
  await other.open();
  await importFile(other, info.outputPath('film.mp4'));
  for (const tab of [editor, other]) {
    await tab.asset('film.mp4').click({ button: 'right' });
    await tab.page.getByRole('menuitem', { name: /^Make proxy/ }).click();
  }
  let both = 0;
  await expect.poll(async () => {
    const [one, two] = [(await jobs(editor))[0], (await jobs(other))[0]];
    // The second may begin while the first tab still reads what is ready, but does not get anywhere before it has.
    if ([one, two].every((job) => job !== undefined && job.state !== 'waiting' && job.share > 0 && job.share < 0.9)) both++;
    return !one && !two;
  }, { intervals: [50], timeout: 60_000 }).toBe(true);
  expect(both).toBe(0);
  await expect(mark(editor, 'film.mp4')).toBeVisible();
  await expect(mark(other, 'film.mp4')).toBeVisible();
  expect((await storedProxies(page)).length).toBe(4);
});

test('it gives way to another tab when its own has been hidden for long', async ({ page, context }, info) => {
  // Browsers let the timers of such a page run once a minute.
  await page.addInitScript(() => {
    const { setInterval } = window;
    window.setInterval = ((fn: () => void, ms: number) => setInterval(fn, ms < 1000 ? 60_000 : ms)) as typeof window.setInterval;
  });
  const editor = new Driver(page);
  await editor.open();
  card(info.outputPath('film.mp4'), 40);
  await importFile(editor, info.outputPath('film.mp4'));
  const second = await context.newPage();
  await second.addInitScript(withoutPickers);
  const other = new Driver(second);
  await other.open();
  await other.importRgb();
  await other.place('rgb.mp4', 1, 0);
  await editor.asset('film.mp4').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Make proxy/ }).click();
  await expect.poll(async () => (await jobs(editor))[0]?.share ?? 0, SOON).toBeGreaterThan(0);
  await second.evaluate(() => window.__vidr.player.play(1));
  await page.waitForTimeout(500);
  const { share } = (await jobs(editor))[0]!;
  await page.waitForTimeout(1000);
  expect((await jobs(editor))[0]!.share).toBe(share);
  await second.evaluate(() => window.__vidr.player.pause());
  await expect.poll(async () => (await jobs(editor))[0]!.share, SOON).toBeGreaterThan(share);
});

test('undoing an import stops its proxy', async ({ editor, page }, info) => {
  card(info.outputPath('film.mp4'), 20);
  await importFile(editor, info.outputPath('film.mp4'));
  await editor.asset('film.mp4').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Make proxy/ }).click();
  await expect.poll(async () => (await jobs(editor))[0]?.state).toBe('making');
  await page.keyboard.press('Control+z');
  await expect(making(editor)).toHaveCount(0);
  await expect.poll(() => storedProxies(page)).toEqual([]);
});

test.describe('when the graphics card fails', () => {
  test.use({ allowedErrors: async ({}, use) => { await use([/CONTEXT_LOST|context lost/i]); } });
  for (const paused of [false, true]) {
    test(`the proxy has the right pictures all the same${paused ? ', also after a rest' : ''}`, async ({ editor, page, context }, info) => {
      card(info.outputPath('film.mp4'), 12);
      await editor.importRgb();
      await editor.place('rgb.mp4', 1, 0);
      await importFile(editor, info.outputPath('film.mp4'));
      await editor.asset('film.mp4').click({ button: 'right' });
      await page.getByRole('menuitem', { name: /^Make proxy/ }).click();
      await expect.poll(async () => (await jobs(editor))[0]?.share ?? 0, SOON).toBeGreaterThan(0.1);
      if (paused) {
        await page.evaluate(() => window.__vidr.player.play(1));
        await expect.poll(async () => (await jobs(editor))[0]?.state, SOON).toBe('paused');
      }
      const cdp = await context.newCDPSession(page);
      await cdp.send('Browser.crashGpuProcess').catch(() => undefined);
      if (paused) await page.evaluate(() => window.__vidr.player.pause());
      await expect(mark(editor, 'film.mp4')).toBeVisible({ timeout: 90_000 });
      const pictures = await compare(page, 'film.mp4', Array.from({ length: 72 }, (_, i) => i / 6));
      expect(pictures.filter(({ original, proxy, mean }) => !proxy.small || proxy.timestamp !== original.timestamp || mean > 5)).toEqual([]);
      expect((await storedProxies(page)).length).toBe(2);
    });
  }
});

test('a graphics card that gives nothing more is told about as such', async ({ page }, info) => {
  // After some failures Chrome refuses a page every graphics context, until it is loaded again.
  await page.route(/proxy\.worker.*\.js/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `OffscreenCanvas.prototype.getContext = () => null;${await response.text()}` });
  });
  const editor = new Driver(page);
  await editor.open();
  card(info.outputPath('film.mp4'), 2);
  await importFile(editor, info.outputPath('film.mp4'));
  await editor.asset('film.mp4').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Make proxy/ }).click();
  const message = editor.messages.getByRole('alert').filter({ hasText: 'There is no proxy of film.mp4.' });
  await expect(message).toContainText('The graphics card keeps failing. Load the page again, and try once more.', { timeout: 20_000 });
  expect(await storedProxies(page)).toEqual([]);
});

test('files that are deleted from every project lose their proxy', async ({ editor, page }, info) => {
  card(info.outputPath('film.mp4'), 2);
  await editor.importRgb();
  await importFile(editor, info.outputPath('film.mp4'));
  await makeProxy(editor, 'film.mp4');
  await editor.asset('film.mp4').press('Delete');
  // Removing can be undone, so it stays until the page starts again.
  expect((await storedProxies(page)).length).toBe(2);
  await page.keyboard.press('Control+z');
  await expect(mark(editor, 'film.mp4')).toBeVisible();
  await editor.asset('film.mp4').press('Delete');
  await page.waitForTimeout(1500);
  await page.reload();
  await expect(editor.asset('rgb.mp4')).toBeVisible();
  // The page cleans up ten seconds after its start.
  await expect.poll(() => storedProxies(page), { timeout: 30_000 }).toEqual([]);
});

test('the sound is that of the original while the picture comes from a proxy', async ({ editor, page }, info) => {
  makeStriped(info.outputPath('striped.mp4'), 4, ['-c:a', 'aac']);
  const name = await placeStriped(editor, info.outputPath('striped.mp4'));
  await makeProxy(editor, name);
  await editor.seek(0);
  await page.evaluate(() => window.__vidr.player.play(1));
  await expect.poll(() => page.evaluate(() => Math.max(...window.__vidr.player.levels())), { intervals: [30] }).toBeGreaterThan(0.05);
  expect(await page.evaluate(() => Object.values(window.__vidr.store.getState().project.assets).every((a) => a.audio !== undefined))).toBe(true);
});

test('a turned film keeps its place on the screen', async ({ editor }) => {
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [mediaPath('rotated.mp4')]);
  await expect(editor.asset('rotated.mp4')).toBeVisible();
  await editor.place('rotated.mp4', 1, 0);
  const points: [number, number][] = [[0.25, 0.5], [0.3, 0.5], [0.35, 0.05], [0.5, 0.5], [0.65, 0.95], [0.7, 0.5], [0.75, 0.5]];
  await editor.seek(30);
  await editor.expectColour('red', 0.5, 0.5);
  const before = await editor.colours(points);
  await makeProxy(editor, 'rotated.mp4');
  await editor.seek(31);
  const after = await editor.colours(points);
  for (const [i, colour] of after.entries()) for (const [c, level] of colour.entries()) expect(Math.abs(level - before[i]![c]!)).toBeLessThan(12);
});
