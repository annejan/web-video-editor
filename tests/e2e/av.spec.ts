import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { colourName, expect, test } from './fixture';
import { mediaPath, Pictures } from './media';

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Export' });
const wait = (page: Page, ms: number) => page.waitForTimeout(ms);

async function startExport(page: Page, preset: RegExp): Promise<void> {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await dialog(page).getByRole('radio', { name: preset }).click();
  await dialog(page).getByRole('button', { name: 'Export', exact: true }).click();
}

async function download(page: Page, path: string): Promise<string> {
  await expect(dialog(page).getByText('The video is ready.')).toBeVisible({ timeout: 60_000 });
  const file = page.waitForEvent('download');
  await dialog(page).getByRole('button', { name: 'Download' }).click();
  await (await file).saveAs(path);
  return path;
}

/** Overwrites the pictures between two times with noise. */
function damage(file: string, from: number, to: number): void {
  const list = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,pos,size', '-of', 'json', file]);
  const { packets } = JSON.parse(list.toString()) as { packets: Record<'pts_time' | 'pos' | 'size', string>[] };
  const data = readFileSync(file);
  let noise = 1;
  for (const packet of packets) {
    if (Number(packet.pts_time) < from || Number(packet.pts_time) >= to) continue;
    for (let i = 0; i < Number(packet.size); i++) {
      noise = (noise * 48271) % 2147483647;
      data[Number(packet.pos) + i] = noise & 255;
    }
  }
  writeFileSync(file, data);
}

test('an export never goes over a file of the project', async ({ editor, page, allowedErrors }) => {
  allowedErrors.push(/console: Export failed/);
  const source = readFileSync(mediaPath('rgb.mp4'));
  await page.evaluate(async (base64) => {
    const { media, store, ops } = window.__vidr;
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle('holiday.mp4', { create: true });
    const writable = await handle.createWritable();
    await writable.write(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
    await writable.close();
    const { assets } = await media.importFiles([{ file: await handle.getFile(), handle }]);
    store.edit('test', (p) => ops.rename(ops.addAssets(p, assets), 'Holiday'));
    store.edit('test', (p) => ops.placeAsset(p, { assetId: assets[0]!.id, trackId: null, start: 0, mode: 'overwrite', sourceIn: 0, sourceOut: 1 }).project);
    Object.assign(window, {
      showSaveFilePicker: async (o: { suggestedName: string }) => {
        document.title = o.suggestedName;
        return handle;
      },
    });
  }, source.toString('base64'));
  await startExport(page, /^Best quality/);
  await expect(dialog(page).getByRole('alert')).toContainText('“holiday.mp4” is a file that this project uses');
  await expect(page).toHaveTitle('Holiday export.mp4');
  expect(await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    return (await (await root.getFileHandle('holiday.mp4')).getFile()).size;
  })).toBe(source.length);
  await expect(editor.asset('holiday.mp4')).toBeVisible();
});

test('a damaged spot does not matter any more once it is cut out', async ({ editor, page, allowedErrors }, info) => {
  allowedErrors.push(/console: Export failed/);
  const file = info.outputPath('damaged.mp4');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=5', '-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', file]);
  damage(file, 2.5, 2.8);
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [file]);
  await editor.messages.getByRole('button', { name: /^Use 640 × 360, 30 fps/ }).click();
  await editor.place('damaged.mp4', 1, 0);
  await startExport(page, /^Best quality/);
  await expect(dialog(page).getByRole('alert')).toContainText('the picture of “damaged.mp4” from 00:00:02:', { timeout: 30_000 });
  await dialog(page).getByRole('button', { name: 'Back' }).click();
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  // Frame 75 is the first with damage, and 90 the next key frame.
  const text = await page.evaluate(() => {
    const { media, store } = window.__vidr;
    const [asset] = Object.values(store.getState().project.assets);
    return { status: media.status(asset!.id), damage: media.damage(asset!.id).map((d) => [Math.round(d.from * 30), Math.round(d.to * 30)]) };
  });
  expect(text.status).toBe('ready');
  expect(text.damage).toHaveLength(1);
  const [first, last] = text.damage[0]!;
  expect(first).toBeGreaterThanOrEqual(73);
  expect(first).toBeLessThanOrEqual(75);
  expect(last).toBe(90);
  for (const frame of [first!, last!]) {
    await editor.seek(frame);
    await page.getByTestId('tl-split').click();
  }
  await editor.select(1, 1);
  await page.keyboard.press('Shift+Delete');
  await startExport(page, /^Best quality/);
  const pictures = await Pictures.read(await download(page, info.outputPath('repaired.mp4')));
  expect(pictures.count).toBe(150 - (last! - first!));
});

test('a picture that could not be read back while the graphics driver restarted is drawn again', async ({ editor, page }, info) => {
  await editor.importRgb();
  await editor.place('rgb.mp4', 1, 0);
  await page.evaluate(() => {
    const real = WebGL2RenderingContext.prototype.readPixels as (...a: unknown[]) => void;
    let count = 0;
    WebGL2RenderingContext.prototype.readPixels = function readPixels(this: WebGL2RenderingContext, ...args: unknown[]) {
      // The first green picture would come out red.
      if (args[2] !== 1 && ++count === 61) return;
      real.apply(this, args);
    };
  });
  await startExport(page, /^Best quality/);
  const pictures = await Pictures.read(await download(page, info.outputPath('restart.mp4')));
  const names = Array.from({ length: pictures.count }, (_, i) => colourName(pictures.at(i, 0.1, 0.1)));
  expect(names).toEqual(['red', 'lime', 'blue'].flatMap((c) => Array<string>(60).fill(c)));
});

test('playing backwards shows the pictures on the way', async ({ editor, page }) => {
  await editor.importRgb();
  await editor.place('rgb.mp4', 1, 0);
  await editor.seek(179);
  await editor.expectColour('blue');
  await page.evaluate(() => void window.__vidr.player.play(-1));
  await expect.poll(() => editor.playhead(), { intervals: [50] }).toBeLessThan(110);
  await editor.expectColour('lime');
  await expect.poll(() => editor.playhead(), { timeout: 15_000 }).toBe(0);
  await editor.expectColour('red');
});

test('muting a track right after pressing play reaches the sound', async ({ editor, page }) => {
  await editor.import('tone.wav');
  await editor.place('tone.wav', 2, 0);
  const levels = await page.evaluate(async () => {
    const { player, store, ops } = window.__vidr;
    const highest = async (): Promise<number> => {
      let level = 0;
      for (let i = 0; i < 40; i++) {
        await new Promise((resolve) => { setTimeout(resolve, 25); });
        level = Math.max(level, ...player.levels());
      }
      return level;
    };
    const started = player.play();
    store.edit('mute', (p) => p.tracks.filter((t) => t.kind === 'audio').reduce((q, t) => ops.updateTrack(q, t.id, { muted: true }), p));
    await started;
    const muted = await highest();
    store.undo();
    return { muted, heard: await highest() };
  });
  expect(levels.muted).toBeLessThan(0.001);
  expect(levels.heard).toBeGreaterThan(0.05);
});

test('a visit to another tab does not count as skipping frames', async ({ editor, page }) => {
  await editor.importRgb();
  await editor.place('rgb.mp4', 1, 0);
  await page.evaluate(() => window.__vidr.player.play());
  const hide = (hidden: boolean) => page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
  }, hidden);
  await hide(true);
  const before = await page.evaluate(() => window.__vidr.player.getState().dropped);
  await wait(page, 2000);
  await hide(false);
  await wait(page, 500);
  const state = await page.evaluate(() => window.__vidr.player.getState());
  expect(state.playing).toBe(true);
  // Two seconds are 60 pictures.
  expect(state.dropped - before).toBeLessThan(30);
});

test('thumbnails that came out empty are made again', async ({ editor, page }) => {
  await editor.import('rgb.mp4');
  const colours = await page.evaluate(async () => {
    const { media, store } = window.__vidr;
    const [asset] = Object.values(store.getState().project.assets);
    // As if the graphics process was gone for a moment: drawing does nothing and gives no error.
    const { prototype } = OffscreenCanvasRenderingContext2D;
    const real = prototype.drawImage as (...a: unknown[]) => void;
    prototype.drawImage = () => {};
    setTimeout(() => { prototype.drawImage = real as typeof prototype.drawImage; }, 800);
    const context = new OffscreenCanvas(8, 8).getContext('2d')!;
    const result: number[][] = [];
    for (const bitmap of await Promise.all([1, 3, 5].map((time) => media.thumbnail(asset!.id, time, 77)))) {
      real.call(context, bitmap, 0, 0);
      result.push([...context.getImageData(4, 4, 1, 1).data]);
    }
    return result;
  });
  expect(colours.map(([r, g, b]) => colourName([r!, g!, b!]))).toEqual(['red', 'lime', 'blue']);
});

test.describe('a sound device that takes two seconds to wake up', () => {
  test.beforeEach(async ({ editor, page }) => {
    await editor.import('tone.wav');
    await editor.place('tone.wav', 2, 0);
    await page.evaluate(() => {
      window.AudioContext = class extends AudioContext {
        private readonly awake: Promise<void>;
        constructor(options?: AudioContextOptions) {
          super(options);
          void super.suspend();
          this.awake = new Promise((resolve) => { setTimeout(resolve, 2000); });
        }
        override resume(): Promise<void> { return this.awake.then(() => super.resume()); }
      };
    });
  });

  test('does not hold up the picture, and is heard as soon as it is there', async ({ page }) => {
    const seen = await page.evaluate(async () => {
      const { player } = window.__vidr;
      const started = performance.now();
      void player.play();
      const samples: { time: number; frame: number; level: number }[] = [];
      while (performance.now() - started < 3500) {
        await new Promise((resolve) => { setTimeout(resolve, 25); });
        samples.push({ time: performance.now() - started, frame: player.getState().frame, level: Math.max(...player.levels()) });
      }
      return { samples, playing: player.getState().playing };
    });
    expect(seen.playing).toBe(true);
    const at = (ms: number) => seen.samples.findLast((s) => s.time <= ms)!;
    expect(at(1800).frame).toBeGreaterThan(20);
    expect(at(1800).level).toBe(0);
    expect(at(3400).level).toBeGreaterThan(0.05);
    // The position goes on from where it was: never back, and without a leap.
    seen.samples.slice(1).forEach((s, i) => {
      const step = s.frame - seen.samples[i]!.frame;
      expect(step).toBeGreaterThanOrEqual(0);
      expect(step).toBeLessThan(15);
    });
  });

  test('does not start playback again after a pause', async ({ page }) => {
    const states = await page.evaluate(async () => {
      const { player } = window.__vidr;
      await player.play();
      player.pause();
      const { frame } = player.getState();
      await new Promise((resolve) => { setTimeout(resolve, 2500); });
      return { before: frame, after: player.getState() };
    });
    expect(states.after.playing).toBe(false);
    expect(states.after.frame).toBe(states.before);
  });
});

test('playing again while the sound device is still going to sleep does not get stuck', async ({ editor, page }) => {
  await editor.import('tone.wav');
  await editor.place('tone.wav', 2, 0);
  const frame = await page.evaluate(async () => {
    const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
    // It says that it is running until it has stopped, which takes a while on some computers.
    let asleep: Promise<void> | null = null;
    let sleeping = false;
    window.AudioContext = class extends AudioContext {
      override suspend(): Promise<void> {
        sleeping = true;
        asleep = wait(400).then(() => super.suspend());
        return asleep;
      }
      override async resume(): Promise<void> {
        await asleep;
        return super.resume();
      }
    };
    const { player } = window.__vidr;
    await player.play();
    await wait(300);
    player.pause();
    while (!sleeping) await wait(10);
    const from = player.getState().frame;
    void player.play();
    await wait(2000);
    return player.getState().frame - from;
  });
  expect(frame).toBeGreaterThan(25);
});
