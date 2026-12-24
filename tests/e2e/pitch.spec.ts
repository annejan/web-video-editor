import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { type Editor, expect, test } from './fixture';
import { Pictures, probe, Sound } from './media';

/** Source seconds of the flashes, and of the clicks that go with them. */
const EVENTS = [0.5, 1.7, 2.9, 4.1, 5.3, 6.5, 7.7, 8.9, 10.1, 11.3];
const FPS = 30;

/** Twelve seconds of a low tone on a black picture. At each event the picture is white for two frames and there is a click. */
function makeFlashes(file: string): void {
  const at = (test: string) => EVENTS.map((t) => test.replaceAll('T', String(t))).join('+');
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `color=black:s=320x180:r=${FPS}:d=12,drawbox=t=fill:c=white:enable='${at(`between(t,T-0.01,T+${1.5 / FPS})`)}'`,
    '-f', 'lavfi', '-i', `aevalsrc='0.1*sin(2*PI*440*t)+0.7*sin(2*PI*5000*t)*(${at('between(t,T,T+0.002)')})':s=48000:d=12`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'flac', '-strict', '-2', file,
  ]);
}

async function importFlashes(editor: Editor, file: string): Promise<void> {
  makeFlashes(file);
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [file]);
  await editor.messages.getByRole('button', { name: /^Use 320 × 180, 30 fps/ }).click();
  await editor.place('flashes.mkv', 1, 0);
  await editor.select(1);
}

async function setSpeed(editor: Editor, percent: number): Promise<void> {
  const field = editor.properties.getByRole('textbox', { name: 'Speed' });
  await field.fill(String(percent));
  await field.press('Enter');
}

const pitchSwitch = (editor: Editor) => editor.properties.getByRole('checkbox', { name: 'Keep the pitch of the sound' });

async function exportFile(page: Page, preset: RegExp, saveTo: (name: string) => string, format?: string): Promise<string> {
  const box = page.getByRole('dialog', { name: 'Export' });
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await box.getByRole('radio', { name: preset }).click();
  if (format) await box.getByRole('combobox', { name: 'Format' }).selectOption({ label: format });
  await box.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(box.getByText('The video is ready.')).toBeVisible({ timeout: 60_000 });
  const download = page.waitForEvent('download');
  await box.getByRole('button', { name: 'Download' }).click();
  const file = await download;
  const path = saveTo(file.suggestedFilename());
  await file.saveAs(path);
  await box.getByRole('button', { name: 'Close' }).first().click();
  return path;
}

test('a clip at 1.5 times its speed is exported with its own pitch, in time with the picture', async ({ editor, page }, info) => {
  await importFlashes(editor, info.outputPath('flashes.mkv'));
  await expect(pitchSwitch(editor)).toHaveCount(0);
  await setSpeed(editor, 150);
  await expect(pitchSwitch(editor)).toBeChecked();
  // A cut in the middle must not be heard.
  await editor.seek(100);
  await page.getByTestId('tl-split').click();

  const file = await exportFile(page, /^Best quality/, (name) => info.outputPath(name));
  expect(await probe(file)).toMatchObject({ video: { frames: 240 }, audio: { sampleRate: 48000 } });
  const pictures = await Pictures.read(file);
  const flashes = Array.from({ length: pictures.count }, (_, i) => i)
    .filter((i) => pictures.at(i, 0.5, 0.5)[0] > 128 && pictures.at(i - 1, 0.5, 0.5)[0] <= 128).map((i) => i / FPS);
  const sound = await Sound.read(file);
  const clicks: number[] = [];
  sound.samples.forEach((v, i) => { if (Math.abs(v) > 0.3 && i / 48000 - (clicks.at(-1) ?? -1) > 0.05) clicks.push(i / 48000); });
  expect(clicks).toHaveLength(EVENTS.length);
  expect(flashes).toHaveLength(EVENTS.length);
  EVENTS.forEach((time, i) => {
    expect(Math.abs(clicks[i]! - time / 1.5), `click ${i}`).toBeLessThan(0.02);
    // The picture can only change at a frame.
    expect(Math.abs(flashes[i]! - clicks[i]!), `flash ${i}`).toBeLessThan(0.02 + 1 / FPS);
  });
  for (let i = 1; i < EVENTS.length; i++) {
    const [from, to] = [EVENTS[i - 1]! / 1.5 + 0.05, EVENTS[i]! / 1.5 - 0.05];
    expect(Math.abs(sound.tone(from, to) / 440 - 1), `tone from ${from}`).toBeLessThan(0.003);
    expect(sound.level(from, to)).toBeGreaterThan(0.06);
  }

  await page.keyboard.press('Control+z');
  await editor.select(1);
  await pitchSwitch(editor).uncheck();
  const other = await Sound.read(await exportFile(page, /^Sound only/, (name) => info.outputPath(name), 'WAV, sound only'));
  expect(other.samples.length).toBe(8 * 48000);
  expect(other.tone(0.4, 1.1)).toBeCloseTo(660, 0);
  const flags = (await editor.project()).tracks.flatMap((t) => t.clips.map((c) => (c.kind === 'media' ? c.keepPitch : null)));
  expect(flags).toEqual([false, false]);
  // Switched off by the user, so it stays off at another speed, and says when it is not possible.
  await editor.select(1);
  await setSpeed(editor, 200);
  await expect(pitchSwitch(editor)).not.toBeChecked();
  await pitchSwitch(editor).check();
  await setSpeed(editor, 500);
  await expect(editor.properties).toContainText('Only possible from 25% to 400%');
});

test('playback uses the same samples as the export, also when it starts in the middle', async ({ editor, page }, info) => {
  await page.evaluate(() => {
    const heard: { live: boolean; at: number; data: Float32Array }[] = [];
    Object.assign(window, { heard });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, when = 0, ...rest: number[]) {
      heard.push({ live: this.context instanceof AudioContext, at: Math.round(when * this.context.sampleRate), data: this.buffer!.getChannelData(0).slice() });
      start.call(this, when, ...rest);
    };
  });
  await importFlashes(editor, info.outputPath('flashes.mkv'));
  await setSpeed(editor, 80);
  const play = async (frame: number) => {
    await editor.seek(frame);
    await page.evaluate(() => void window.__vidr.player.play());
    await expect.poll(() => editor.playhead(), { timeout: 20_000 }).toBeGreaterThan(frame + 30);
    await page.evaluate(() => window.__vidr.player.pause());
    return page.evaluate(() => {
      const { heard } = window as unknown as { heard: { live: boolean; at: number; data: Float32Array }[] };
      const parts = heard.splice(0).filter((h) => h.live);
      const samples = parts.flatMap((p) => [...p.data]);
      // One block follows the other to the sample.
      const joined = parts.every((p, i) => i === 0 || p.at === parts[i - 1]!.at + parts[i - 1]!.data.length);
      return { joined, samples };
    });
  };
  const first = await play(0);
  const later = await play(145);
  expect(first.joined).toBe(true);
  expect(later.joined).toBe(true);
  expect(first.samples.length).toBeGreaterThan(48000);

  await exportFile(page, /^Sound only/, (name) => info.outputPath(name), 'WAV, sound only');
  const exported = await page.evaluate(() => {
    const { heard } = window as unknown as { heard: { live: boolean; data: Float32Array }[] };
    return [...heard.find((h) => !h.live)!.data];
  });
  const worst = (part: number[], at: number) => part.reduce((most, v, i) => (at + i < exported.length ? Math.max(most, Math.abs(v - exported[at + i]!)) : most), 0);
  expect(worst(first.samples, 0)).toBeLessThan(1e-6);
  expect(worst(later.samples, (145 / FPS) * 48000)).toBeLessThan(1e-6);
});

test('the parts of a split clip from a WebM file fit together', async ({ editor, page }, info) => {
  // The times in WebM are rounded to a millisecond, 48 samples.
  const file = info.outputPath('low.webm');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', "aevalsrc='0.4*sin(2*PI*220*t)':s=48000:d=30", '-c:a', 'libopus', '-b:a', '192k', file]);
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [file]);
  await editor.place('low.webm', 2, 0);
  await editor.select(2);
  await setSpeed(editor, 150);
  for (const frame of [105, 242, 433]) {
    await editor.seek(frame);
    await page.getByTestId('tl-split').click();
  }
  expect(await editor.layout()).toHaveLength(4);
  const { samples } = await Sound.read(await exportFile(page, /^Sound only/, (name) => info.outputPath(name), 'WAV, sound only'));
  const smooth = 0.4 * ((2 * Math.PI * 220) / 48000) ** 2;
  const breaks: number[] = [];
  for (let i = 24000; i < samples.length - 24000; i++) {
    if (Math.abs(samples[i]! - 2 * samples[i - 1]! + samples[i - 2]!) > 4 * smooth) breaks.push(i / 48000);
  }
  expect(samples.length).toBeGreaterThan(19 * 48000);
  expect(breaks).toEqual([]);
});

test('a clip that begins right after a damaged spot is heard from its start', async ({ editor, page }, info) => {
  const file = info.outputPath('damaged.m4a');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=440:d=12:r=48000', '-c:a', 'aac', file]);
  const list = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'packet=pts_time,pos,size', '-of', 'json', file]);
  const { packets } = JSON.parse(list.toString()) as { packets: Record<'pts_time' | 'pos' | 'size', string>[] };
  const data = readFileSync(file);
  for (const { pts_time: time, pos, size } of packets) {
    if (Number(time) >= 1 && Number(time) < 4.5) data.fill(0xff, Number(pos), Number(pos) + Number(size));
  }
  writeFileSync(file, data);
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [file]);
  await editor.place('damaged.m4a', 2, 0);
  await editor.seek(Math.round(4.6 * 25));
  await page.getByTestId('tl-split').click();
  await editor.select(2);
  await page.keyboard.press('Shift+Delete');
  await editor.select(2);
  await setSpeed(editor, 200);
  const sound = await Sound.read(await exportFile(page, /^Sound only/, (name) => info.outputPath(name), 'WAV, sound only'));
  const level = sound.level(2.5, 3);
  expect(level).toBeGreaterThan(0.05);
  for (let at = 0.05; at < 2.5; at += 0.1) expect(sound.level(at, at + 0.1) / level, `level at ${at}`).toBeGreaterThan(0.8);
});
