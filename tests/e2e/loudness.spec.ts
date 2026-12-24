import { execFileSync } from 'node:child_process';
import type { Loudness } from '../../src/audio/loudness';
import { type Editor, expect, test } from './fixture';
import { ffmpegLoudness, MATERIAL, ownLoudness } from './loudness';

const near = (is: number, goal: number, within: number) => expect(Math.abs(is - goal), `${is} is near ${goal}`).toBeLessThanOrEqual(within);

/** Makes a file with one of the sounds and puts it in the bin. */
async function importSound(editor: Editor, material: string, file: string): Promise<void> {
  const [, input] = MATERIAL.find(([name]) => name === material)!;
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...input, '-c:a', 'pcm_s24le', file]);
  await editor.chooseFiles(() => editor.bin.getByRole('button', { name: 'Import' }).click(), [file]);
}

const dialogOf = (editor: Editor) => editor.page.getByRole('dialog', { name: 'Export' });

/** Exports the sound as WAV and measures the file. `loudness` is the choice in the export window. */
async function exportSound(editor: Editor, file: string, loudness: string | RegExp = 'As it is'): Promise<{ levels: Loudness; said: string }> {
  const { page } = editor;
  const box = dialogOf(editor);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await box.getByRole('combobox', { name: 'Format' }).selectOption({ label: 'WAV, sound only' });
  const choice = box.getByRole('combobox', { name: 'Loudness' });
  await choice.selectOption((await choice.getByRole('option', { name: loudness }).getAttribute('value'))!);
  await box.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(box.getByRole('button', { name: 'Download' })).toBeVisible({ timeout: 90_000 });
  const said = await box.getByRole('status').innerText();
  const download = page.waitForEvent('download');
  await box.getByRole('button', { name: 'Download' }).click();
  await (await download).saveAs(file);
  await box.getByRole('button', { name: 'Close' }).last().click();
  return { levels: await ffmpegLoudness(['-i', file]), said };
}

test.describe('the loudness meter agrees with ffmpeg', () => {
  test.use({ watch: async ({}, use) => { await use([]); } });
  for (const [name, input, rate, channels] of MATERIAL) {
    test(name, async () => {
      const [theirs, ours] = await Promise.all([ffmpegLoudness(input), ownLoudness(input, rate, channels)]);
      near(ours.integrated, theirs.integrated, 0.1);
      near(ours.truePeak, theirs.truePeak, 0.2);
    });
  }
});

test('a clip is brought to a loudness, as one step', async ({ editor, page }, info) => {
  await importSound(editor, 'quiet speech', info.outputPath('talk.wav'));
  await editor.place('talk.wav', 2, 0);
  await editor.select(2);
  const target = editor.properties.getByRole('combobox', { name: 'Loudness to aim for' });
  await target.selectOption({ label: '−23 LUFS, television (EBU R 128)' });
  // Too much for the volume of a clip.
  await editor.properties.getByRole('button', { name: 'Normalise' }).click();
  await expect(editor.messages).toContainText('is too soft: its volume cannot go above +24 dB.');
  await editor.menu('Edit', 'Undo: Normalise');
  const volume = async () => (await editor.project()).tracks[2]!.clips[0]!;
  expect(await volume()).toMatchObject({ volume: { value: 1, keyframes: [] } });

  await importSound(editor, 'speech', info.outputPath('loud.wav'));
  await editor.place('loud.wav', 3, 0);
  await editor.select(3);
  for (const [label, goal] of [['−23 LUFS, television (EBU R 128)', -23], ['−16 LUFS, podcasts and speech', -16]] as const) {
    await target.selectOption({ label });
    await editor.properties.getByRole('button', { name: 'Normalise' }).click();
    await expect(editor.messages).toContainText(goal === -23 ? 'and is −23.0 LUFS' : 'and is −16.0 LUFS');
    await page.getByTestId('track-header-2').getByRole('button', { name: /^Mute/ }).click();
    const { levels } = await exportSound(editor, info.outputPath(`out${goal}.wav`));
    await page.getByTestId('track-header-2').getByRole('button', { name: /^Mute/ }).click();
    near(levels.integrated, goal, 0.1);
  }
  // Louder than its peaks allow.
  await target.selectOption({ label: '−14 LUFS, music and video sites' });
  await editor.clips(3).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Normalise' }).hover();
  await page.getByRole('menuitem', { name: 'Peaks to −1 dB' }).click();
  await expect(editor.messages).toContainText('with peaks at −1.0 dB now');
});

test('the whole mix is measured and normalised in the export', async ({ editor, page }, info) => {
  await importSound(editor, 'speech', info.outputPath('talk.wav'));
  await importSound(editor, 'pink noise at 44.1 kHz', info.outputPath('noise.wav'));
  await editor.place('talk.wav', 2, 0);
  await editor.place('noise.wav', 3, 100);
  const plain = (await exportSound(editor, info.outputPath('plain.wav'))).levels;

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const box = dialogOf(editor);
  await box.getByRole('button', { name: 'Measure' }).click();
  await expect(box.getByText(/^The mix has −/)).toBeVisible();
  const [, shown, peak] = /The mix has −([\d.]+) LUFS with peaks at −([\d.]+) dB/.exec(await box.getByText(/^The mix has/).innerText())!;
  near(-Number(shown), plain.integrated, 0.1);
  near(-Number(peak), plain.truePeak, 0.2);
  await box.getByRole('button', { name: 'Cancel', exact: true }).click();

  const quiet = await exportSound(editor, info.outputPath('quiet.wav'), /^To −23/);
  near(quiet.levels.integrated, -23, 0.1);
  expect(quiet.said).toContain('The sound has −23.0 LUFS');
  // More than the peaks have room for: then they are at the limit.
  const loud = await exportSound(editor, info.outputPath('loud.wav'), /^To −14/);
  expect(loud.levels.integrated).toBeLessThanOrEqual(-13.9);
  expect(loud.levels.truePeak).toBeLessThanOrEqual(-0.9);
});
