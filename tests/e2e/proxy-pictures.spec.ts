import { readFile, writeFile } from 'node:fs/promises';
import { type Editor, expect, test } from './fixture';
import { mediaPath } from './media';
import { compare, ffmpeg, importFile, makeProxy, mark, storedProxies } from './proxy';

/** A proxy shows the same picture at the same time as its original, whatever the file is like. */

const card = (size: string, rate = '30', seconds = 3): string[] => ['-f', 'lavfi', '-i', `testsrc2=s=${size}:r=${rate}:d=${seconds}`];
const X264 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '250'];

interface Case {
  name: string;
  file: string;
  make(file: string): void;
  /** Upright and with square pixels. */
  size: [number, number];
}

const cases: Case[] = [
  {
    name: 'a variable frame rate', file: 'variable.mkv', size: [1280, 720],
    make: (file) => ffmpeg(...card('1280x720'), '-vf', "setpts='(N/30+0.013*mod(N,4)*lt(mod(N,7),3))/TB'", '-fps_mode', 'vfr', '-enc_time_base', '1:90000', ...X264, file),
  },
  {
    name: 'time stamps in 90000ths that start late', file: 'late.ts', size: [1280, 720],
    make: (file) => ffmpeg(...card('1280x720', '60000/1001'), ...X264, '-output_ts_offset', '1.5', file),
  },
  {
    name: 'pictures before its start', file: 'cut.mp4', size: [1280, 720],
    make: (file) => ffmpeg('-ss', '1.13', '-i', mediaPath('card.mp4'), '-t', '4', '-c', 'copy', file),
  },
  {
    name: 'a picture that lies on its side', file: 'turned.mp4', size: [720, 1280],
    make: (file) => ffmpeg('-display_rotation', '90', '-i', mediaPath('card.mp4'), '-t', '4', '-c', 'copy', file),
  },
  {
    name: 'pixels that are not square', file: 'wide.mp4', size: [1920, 1080],
    make: (file) => ffmpeg(...card('1440x1080', '25'), '-vf', 'setsar=4/3', ...X264, file),
  },
  {
    // Chrome leaves out the last line and column, also of the original.
    name: 'an odd size, time stamps in milliseconds and VP9', file: 'odd.webm', size: [1278, 718],
    make: (file) => ffmpeg(...card('1279x719', '24000/1001'), '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p', '-deadline', 'realtime', '-cpu-used', '8', file),
  },
  {
    name: 'a small picture with colours that it does not name', file: 'small.mp4', size: [720, 576],
    make: (file) => ffmpeg(...card('720x576', '25'), ...X264, file),
  },
  {
    name: 'colours in the full range', file: 'full.mp4', size: [1280, 720],
    make: (file) => ffmpeg(...card('1280x720', '25'), '-vf', 'scale=out_range=full:out_color_matrix=bt709', ...X264.with(3, 'yuvj420p'),
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'pc', file),
  },
];

for (const { name, file, make, size: [width, height] } of cases) {
  test(`the same pictures: ${name}`, async ({ editor, page }, info) => {
    const path = info.outputPath(file);
    make(path);
    await importFile(editor, path);
    await makeProxy(editor, file);
    // Forwards, and then all over the place; between pictures, on them and just before them.
    const times = [0, 0.02, 0.0334, 0.1, 0.5, 1, 1.001, 1.9, 0.7, 1.4999, 0.2, 1.7, 0.04, 1.2];
    const pictures = await compare(page, file, times);
    for (const { time, original, proxy, mean, most } of pictures) {
      expect(original, `at ${time}`).toMatchObject({ width, height, small: false });
      expect(proxy, `at ${time}`).toEqual({ ...original, small: true });
      // Without a graphics card Chrome shows strong blues up to 6 levels too dark, and here it does so twice. With one
      // the mean stays below 1.
      expect(mean, `mean difference at ${time}`).toBeLessThan(4);
      expect(most, `largest difference at ${time}`).toBeLessThan(24);
    }
    info.annotations.push({ type: 'difference', description: `mean ${Math.max(...pictures.map((p) => p.mean)).toFixed(2)}, most ${Math.max(...pictures.map((p) => p.most)).toFixed(1)}` });
    expect(new Set(pictures.map((p) => p.original.timestamp)).size).toBeGreaterThan(8);
  });
}

test('a picture so small that Chrome cannot read its own H.264 of it', async ({ editor, page }, info) => {
  const path = info.outputPath('icon.mp4');
  ffmpeg(...card('96x64', '25'), ...X264, path);
  await importFile(editor, path);
  await makeProxy(editor, 'icon.mp4');
  for (const { original, proxy, mean } of await compare(page, 'icon.mp4', [0, 1.02, 0.5])) {
    expect(proxy).toEqual({ ...original, small: true });
    expect(mean).toBeLessThan(6);
  }
  await expect(mark(editor, 'icon.mp4')).toBeVisible();
});

async function refuse(editor: Editor, name: string, why: RegExp): Promise<void> {
  await editor.asset(name).click({ button: 'right' });
  await editor.page.getByRole('menuitem', { name: /^Make proxy/ }).click();
  await expect(editor.messages.getByRole('alert').filter({ hasText: `There is no proxy of ${name}.` })).toContainText(why, { timeout: 30_000 });
  await expect(mark(editor, name)).toHaveCount(0);
  expect(await storedProxies(editor.page)).toEqual([]);
}

test('a video with transparency gets no proxy, and is told why', async ({ editor }, info) => {
  const file = info.outputPath('clear.webm');
  ffmpeg(...card('640x360', '25', 1), '-vf', 'format=yuva420p,colorchannelmixer=aa=0.5', '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', file);
  await importFile(editor, file);
  await refuse(editor, 'clear.webm', /would lose the transparency/);
});

test('a video with damaged pictures gets no proxy', async ({ editor }, info) => {
  const file = info.outputPath('damaged.mp4');
  ffmpeg('-i', mediaPath('card.mp4'), '-c', 'copy', '-movflags', '+faststart', file);
  const bytes = await readFile(file);
  // In the middle of the pictures; the index is at the start.
  bytes.fill(0xff, Math.floor(bytes.length * 0.5), Math.floor(bytes.length * 0.6));
  await writeFile(file, bytes);
  await importFile(editor, file);
  await refuse(editor, 'damaged.mp4', /Part of its picture is damaged/);
});

test('a video whose picture changes size gets no proxy', async ({ editor }, info) => {
  const parts = ['640x360', '320x180'].map((size) => {
    const part = info.outputPath(`${size}.webm`);
    ffmpeg(...card(size, '25', 1), '-c:v', 'libvpx', '-b:v', '1M', part);
    return part;
  });
  const file = info.outputPath('sizes.webm');
  const list = info.outputPath('list.txt');
  await writeFile(list, parts.map((part) => `file '${part}'`).join('\n'));
  ffmpeg('-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', file);
  await importFile(editor, file);
  await refuse(editor, 'sizes.webm', /size of its picture changes/);
});
