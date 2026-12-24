import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import type { Page } from '@playwright/test';
import { Editor, expect, test } from './fixture';
import { probe } from './media';

/** Chrome on Linux has no AAC encoder, so these exports use the editor's own. */

const run = promisify(execFile);
const RATE = 48000;
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Export' });

/** Bursts of noise and chords, different on both sides, so that every moment is unlike every other. */
function material(seconds: number): Float32Array[] {
  let seed = 1;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const [left, right] = [new Float32Array(seconds * RATE), new Float32Array(seconds * RATE)];
  for (let from = 0; from < left.length;) {
    const count = Math.round((0.1 + 0.1 * Math.abs(random())) * RATE);
    const pitch = 200 + 300 * Math.abs(random());
    const side = 0.3 + 0.7 * Math.abs(random());
    for (let i = 0; i < count && from + i < left.length; i++) {
      const fade = Math.exp((-6 * i) / count);
      const chord = Math.sin((2 * Math.PI * pitch * i) / RATE) + Math.sin((2 * Math.PI * pitch * 2.52 * i) / RATE);
      left[from + i] = 0.25 * fade * (chord + 0.5 * random());
      right[from + i] = 0.25 * side * fade * (chord + 0.5 * random());
    }
    from += count;
  }
  return [left, right];
}

function wav(planes: Float32Array[]): Buffer {
  const count = planes[0]!.length;
  const data = Buffer.alloc(44 + count * 4);
  data.write('RIFF', 0);
  data.writeUInt32LE(36 + count * 4, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(2, 22);
  data.writeUInt32LE(RATE, 24);
  data.writeUInt32LE(RATE * 4, 28);
  data.writeUInt16LE(4, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(count * 4, 40);
  for (let i = 0; i < count; i++) planes.forEach((plane, c) => data.writeInt16LE(Math.round(plane[i]! * 32767), 44 + i * 4 + c * 2));
  return data;
}

/** Samples of the left and right channel in turn. Fails when ffmpeg has anything to say about the file. */
async function decode(file: string): Promise<Float32Array> {
  const { stdout, stderr } = await run('ffmpeg', ['-hide_banner', '-loglevel', 'warning', '-i', file, '-vn', '-f', 'f32le', '-ac', '2', '-'],
    { encoding: 'buffer', maxBuffer: 2 ** 30 });
  expect(stderr.toString().split('\n').filter((line) => line && !line.includes('Guessed Channel Layout'))).toEqual([]);
  return new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.byteLength));
}

/** By how many samples `sound` comes after `original` around a moment, and how alike they are there, from 0 to 1. */
function offset(original: Float32Array, sound: Float32Array, second: number, channel: number): { lag: number; match: number } {
  const from = Math.round(second * RATE);
  const count = RATE / 4;
  let best = { lag: 0, match: -1 };
  for (let lag = -1200; lag <= 1200; lag++) {
    let both = 0;
    let a2 = 0;
    let b2 = 0;
    for (let i = from; i < from + count; i++) {
      const a = original[2 * i + channel] ?? 0;
      const b = sound[2 * (i + lag) + channel] ?? 0;
      both += a * b;
      a2 += a * a;
      b2 += b * b;
    }
    const match = both / Math.sqrt(a2 * b2 || 1);
    if (match > best.match) best = { lag, match };
  }
  return best;
}

async function exportAs(page: Page, choose: () => Promise<unknown>, saveTo: (name: string) => string): Promise<string> {
  const box = dialog(page);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await choose();
  await box.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(box.getByText('The video is ready.')).toBeVisible({ timeout: 90_000 });
  const download = page.waitForEvent('download');
  await box.getByRole('button', { name: 'Download' }).click();
  const path = saveTo((await download).suggestedFilename());
  await (await download).saveAs(path);
  await box.getByRole('button', { name: 'Close', exact: true }).last().click();
  return path;
}

async function placeMaterial(editor: Editor, file: string, seconds: number): Promise<void> {
  writeFileSync(file, wav(material(seconds)));
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [file]);
  await expect(editor.asset('noise.wav')).toBeVisible();
  await expect(editor.bin.getByRole('progressbar')).toHaveCount(0);
  await editor.place('noise.wav', 2, 0);
}

test('AAC in MP4 and MOV is in time to the sample: at the start, after a cut and at the end', async ({ editor, page }, info) => {
  const seconds = 6;
  await placeMaterial(editor, info.outputPath('noise.wav'), seconds);
  // From the second to the third second goes.
  for (const frame of [50, 75]) {
    await editor.seek(frame);
    await page.getByTestId('tl-split').click();
  }
  await editor.select(2, 1);
  await page.keyboard.press('Shift+Delete');
  const save = (name: string) => info.outputPath(name);
  const box = dialog(page);
  const format = (label: string) => box.getByRole('combobox', { name: 'Format' }).selectOption({ label });
  const original = await decode(await exportAs(page, async () => {
    await box.getByRole('radio', { name: /^Sound only/ }).click();
    await format('WAV, sound only');
  }, save));
  const samples = (seconds - 1) * RATE;
  expect(original.length).toBe(samples * 2);

  for (const label of ['MP4', 'QuickTime (MOV)']) {
    const file = await exportAs(page, async () => {
      await box.getByRole('radio', { name: /^Web 720p/ }).click();
      await format(label);
      await expect(box.getByRole('combobox', { name: 'Sound' })).toHaveValue('aac');
      await expect(box.getByText('QuickTime and on some televisions')).toHaveCount(0);
    }, save);
    const facts = await probe(file);
    expect(facts).toMatchObject({ video: { frames: (seconds - 1) * 25 }, audio: { codec: 'aac', channels: 2, sampleRate: RATE } });
    expect(facts.duration).toBeCloseTo(seconds - 1, 2);
    const sound = await decode(file);
    // ffmpeg gives whole packets, so the silence that fills the last one can follow.
    expect(sound.length / 2 - samples).toBeGreaterThanOrEqual(0);
    expect(sound.length / 2 - samples).toBeLessThan(1024);
    for (const at of [0, 1.9, 2.01, seconds - 1 - 0.25]) {
      for (const channel of [0, 1]) {
        const { lag, match } = offset(original, sound, at, channel);
        expect(lag, `${label}, channel ${channel} at ${at} s`).toBe(0);
        expect(match).toBeGreaterThan(0.98);
      }
    }
  }
});

test('the browser reads our AAC back as the same sound, in time to the sample', async ({ editor, page }, info) => {
  const seconds = 3;
  await placeMaterial(editor, info.outputPath('noise.wav'), seconds);
  const box = dialog(page);
  const save = (name: string) => info.outputPath(name);
  const asWav = async () => {
    await box.getByRole('radio', { name: /^Sound only/ }).click();
    await box.getByRole('combobox', { name: 'Format' }).selectOption({ label: 'WAV, sound only' });
  };
  const original = await decode(await exportAs(page, asWav, (name) => save(`1 ${name}`)));
  const file = await exportAs(page, async () => { await box.getByRole('radio', { name: /^Web 720p/ }).click(); }, () => save('made.mp4'));

  await editor.select(2, 0);
  await page.keyboard.press('Delete');
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [file]);
  await expect(editor.asset('made.mp4')).toBeVisible();
  await expect(editor.bin.getByRole('progressbar')).toHaveCount(0);
  const asset = Object.values((await editor.project()).assets).find((a) => a.name === 'made.mp4')!;
  expect(asset.audio).toMatchObject({ codec: 'aac', channels: 2, sampleRate: RATE, decodable: true });
  expect(asset.duration).toBeCloseTo(seconds, 2);
  await editor.place('made.mp4', 2, 0);
  await expect(editor.clips(2)).toHaveCount(1);
  const back = await decode(await exportAs(page, asWav, (name) => save(`2 ${name}`)));
  expect(back.length).toBe(original.length);
  for (const at of [0, 1.5, seconds - 0.25]) {
    for (const channel of [0, 1]) {
      const { lag, match } = offset(original, back, at, channel);
      expect(lag, `channel ${channel} at ${at} s`).toBe(0);
      expect(match).toBeGreaterThan(0.98);
    }
  }
});

test('an export with AAC can be cancelled, and works after that', async ({ editor, page }, info) => {
  await placeMaterial(editor, info.outputPath('noise.wav'), 60);
  const box = dialog(page);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await box.getByRole('radio', { name: /^Web 720p/ }).click();
  await box.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(box.locator('.export-percent')).toHaveText(/^\d+ %$/, { timeout: 30_000 });
  await box.getByRole('button', { name: 'Cancel export' }).click();
  await expect(box.getByRole('button', { name: 'Export', exact: true })).toBeVisible();
  // The thread of the encoder is gone too.
  await expect.poll(() => page.workers().length).toBe(0);
  await box.getByRole('button', { name: 'Close', exact: true }).last().click();

  const file = await exportAs(page, async () => {
    await box.getByRole('radio', { name: /^Web 720p/ }).click();
    await box.getByRole('combobox', { name: 'Picture' }).selectOption({ label: 'No picture' });
  }, (name) => info.outputPath(name));
  const facts = await probe(file);
  expect(facts).toMatchObject({ video: null, audio: { codec: 'aac' } });
  expect(facts.duration).toBeCloseTo(60, 1);
});

test.describe('when something else has to happen', () => {
  test.use({ allowedErrors: [/Export failed|priming delay|404|assets\/worker-/] });

  test('the browser’s own encoder goes first, but only at the bitrates that it takes', async ({ page }, info) => {
    await page.addInitScript(() => {
      const configured: string[] = [];
      (window as unknown as { configured: string[] }).configured = configured;
      window.AudioEncoder = class extends AudioEncoder {
        static override async isConfigSupported(config: AudioEncoderConfig): Promise<AudioEncoderSupport> {
          return config.codec.startsWith('mp4a') ? { supported: config.bitrate! < 200_000, config } : super.isConfigSupported(config);
        }
        override configure(config: AudioEncoderConfig): void {
          configured.push(`${config.codec} ${config.bitrate}`);
          super.configure(config);
        }
      };
    });
    const editor = new Editor(page);
    await editor.open();
    await placeMaterial(editor, info.outputPath('noise.wav'), 1);
    const configured = () => page.evaluate(() => (window as unknown as { configured: string[] }).configured);
    const box = dialog(page);
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await box.getByRole('radio', { name: /^Web 720p/ }).click();
    await box.getByRole('button', { name: 'Export', exact: true }).click();
    // Chrome on Linux has no such encoder, so the attempt itself is all there is to see.
    await expect(box.getByRole('alert')).toBeVisible();
    expect(await configured()).toContain('mp4a.40.2 160000');
    await box.getByRole('button', { name: 'Back' }).click();
    await box.getByRole('button', { name: 'Cancel', exact: true }).click();

    const file = await exportAs(page, async () => { await box.getByRole('radio', { name: /^Best quality/ }).click(); }, (name) => info.outputPath(name));
    expect(await probe(file)).toMatchObject({ audio: { codec: 'aac', channels: 2, sampleRate: RATE } });
    expect(await configured()).not.toContain('mp4a.40.2 320000');
  });

  test('an encoder that does not load stops the export with a readable message', async ({ editor, page }, info) => {
    await placeMaterial(editor, info.outputPath('noise.wav'), 1);
    await page.route(/\/assets\/worker-/, (route) => route.fulfill({ status: 404, body: '' }));
    const box = dialog(page);
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await box.getByRole('button', { name: 'Export', exact: true }).click();
    await expect(box.getByRole('alert')).toContainText('The AAC encoder could not be started.', { timeout: 30_000 });
  });
});
