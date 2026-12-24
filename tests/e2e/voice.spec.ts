import { stat, writeFile } from 'node:fs/promises';
import type { Locator, Page } from '@playwright/test';
import { expect, test, withoutPickers, Editor } from './fixture';
import { probe } from './media';
import { clickErrors, installMicrophone, type RecordedClip, recordedClips } from './microphone';

/** For the tests that leave the browser its own microphone: it beeps, and nobody is asked for permission. */
test.use({
  launchOptions: { args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

const pane = (page: Page): Locator => page.getByRole('region', { name: 'Voice-over' });
const button = (page: Page, name: string): Locator => pane(page).getByRole('button', { name, exact: true });
const isRecording = (page: Page) => expect(pane(page).getByRole('timer', { name: 'Recorded' })).toBeVisible();

async function openRecorder(editor: Editor): Promise<void> {
  await editor.menu('Add', 'Voice-over…');
  await expect(button(editor.page, 'Record')).toBeFocused();
}

/** Records until the playhead has come past `seconds` on the timeline. */
async function record(page: Page, seconds: number, countIn = false): Promise<void> {
  if (!countIn) await pane(page).getByLabel('Count down three seconds first').uncheck();
  await button(page, 'Record').click();
  await isRecording(page);
  await page.waitForFunction((s) => (window.__vidr.player.position()?.heard ?? 0) > s, seconds, { timeout: 60_000 });
  await button(page, 'Stop').click();
  await expect(button(page, 'Record')).toBeEnabled();
}

async function reload(page: Page): Promise<void> {
  await page.reload();
  await expect(page.getByTestId('timeline')).toBeVisible();
}

/**
 * The middle one of the errors, in milliseconds. A computer that is busy with other tests holds up the sound now and then,
 * which moves single clicks.
 */
const typical = (errors: number[]): number => errors.toSorted((a, b) => a - b)[errors.length >> 1]!;
/** Half a frame would be 20. */
const IN_TIME = 10;

const withMicrophone = async (page: Page, options = {}): Promise<Editor> => {
  await installMicrophone(page, options);
  const editor = new Editor(page);
  await editor.open();
  return editor;
};

test('a voice-over is recorded at the playhead, in time with the project, and undone in one step', async ({ page }) => {
  const editor = await withMicrophone(page);
  await editor.import('tone.wav');
  await editor.place('tone.wav', 2, 0);
  await editor.seek(50);
  await openRecorder(editor);
  expect(await page.evaluate(() => window.__mic.asked), 'nothing is asked before the user wants to record').toEqual([]);
  await button(page, 'Record').click();
  await expect(pane(page).getByRole('status').first()).toHaveText(/Recording starts in [321]/);
  await expect(page.locator('.count-in')).toHaveText(/[321]/);
  await isRecording(page);
  await expect(page).toHaveTitle(/^● Recording/);
  await expect(page.getByText(/^Recording 0:0\d$/)).toBeVisible();
  await expect(page.getByTestId('recording')).toBeVisible();
  expect(await page.evaluate(() => window.__mic.asked)).toEqual([
    expect.objectContaining({ echoCancellation: false, noiseSuppression: false, autoGainControl: false }),
  ]);

  // Everything else rests, the playhead too.
  const before = await editor.project();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Home');
  await page.keyboard.press('g');
  expect(await editor.project()).toEqual(before);
  expect(await editor.playhead()).toBeGreaterThanOrEqual(50);

  await page.waitForFunction(() => (window.__vidr.player.position()?.heard ?? 0) > 7);
  await page.keyboard.press('Escape');
  await expect(button(page, 'Record')).toBeEnabled();
  await expect(page).not.toHaveTitle(/Recording/);
  const [clip, ...others] = await recordedClips(page);
  expect(others).toEqual([]);
  expect(clip).toMatchObject({ start: 50, sampleRate: 48000, name: expect.stringMatching(/^Voice-over \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\.wav$/) });
  expect(clip!.duration).toBeGreaterThanOrEqual(124);
  expect(clip!.duration).toBeLessThan(140);
  const errors = clickErrors(clip!);
  expect(errors.length).toBeGreaterThanOrEqual(5);
  expect(Math.abs(typical(errors)), errors.join()).toBeLessThan(IN_TIME);

  const row = editor.asset(clip!.name);
  await expect(row).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const { store, media } = window.__vidr;
    const asset = Object.values(store.getState().project.assets).find((a) => a.recorded)!;
    return media.waveform(asset.id)?.done ?? false;
  })).toBe(true);

  // Still there after a reload, as one step that can be undone before it.
  await page.waitForTimeout(1500);
  await reload(page);
  await expect.poll(async () => (await recordedClips(page)).length).toBe(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('the button keeps the keyboard, and messages change nothing while recording', async ({ page }) => {
  const editor = await withMicrophone(page);
  // Offers another frame rate for the project.
  await editor.import('rgb.mp4');
  await openRecorder(editor);
  await pane(page).getByLabel('Count down three seconds first').uncheck();
  await button(page, 'Record').press('Enter');
  await isRecording(page);
  await expect(button(page, 'Stop')).toBeFocused();
  await expect(editor.messages.getByRole('button', { name: /^Use 640 × 360/ })).toBeDisabled();
  await page.waitForFunction(() => (window.__vidr.player.position()?.heard ?? 0) > 1);
  await page.keyboard.press('Enter');
  await expect(button(page, 'Record')).toBeEnabled();
  await expect(button(page, 'Record')).toBeFocused();
  await expect(editor.messages.getByRole('button', { name: /^Use 640 × 360/ })).toBeEnabled();
  expect((await recordedClips(page)).length).toBe(1);
});

test('files dropped while recording change nothing', async ({ page }, info) => {
  const editor = await withMicrophone(page);
  const cues = info.outputPath('in.srt');
  await writeFile(cues, '1\n00:00:01,000 --> 00:00:02,000\nHello\n');
  await openRecorder(editor);
  await pane(page).getByLabel('Count down three seconds first').uncheck();
  await button(page, 'Record').click();
  await isRecording(page);
  await editor.dropFiles({ x: 300, y: 700 }, [cues]);
  await expect(editor.messages).toContainText('Stop the recording first.');
  await button(page, 'Stop').click();
  await expect(button(page, 'Record')).toBeEnabled();
  expect((await editor.project()).subtitles).toBeUndefined();
});

test('makes way for the properties when those are asked for', async ({ page }) => {
  const editor = await withMicrophone(page);
  await openRecorder(editor);
  await editor.menu('Subtitles', /look/i);
  await expect(pane(page)).toHaveCount(0);
  await expect(editor.properties).toBeVisible();
});

test('one undo takes back the whole recording', async ({ page }) => {
  const editor = await withMicrophone(page);
  await openRecorder(editor);
  await record(page, 1.2);
  const [clip] = await recordedClips(page);
  expect(clip, 'an empty timeline plays on as well').toMatchObject({ track: 'A1', start: 0 });
  await editor.menu('Edit', /^Undo: Record voice-over/);
  const project = await editor.project();
  expect(Object.keys(project.assets)).toEqual([]);
  expect(project.tracks.every((t) => t.clips.length === 0)).toBe(true);
  await editor.menu('Edit', /^Redo: Record voice-over/);
  expect((await recordedClips(page)).length).toBe(1);
});

test('a microphone whose clock is off stays in time to the end', async ({ page }) => {
  await withMicrophone(page, { ppm: 1200 });
  await page.keyboard.press('r');
  await record(page, 34);
  const [clip] = await recordedClips(page);
  const errors = clickErrors(clip!);
  expect(errors.length).toBeGreaterThanOrEqual(33);
  expect(Math.abs(typical(errors)), errors.join()).toBeLessThan(IN_TIME);
  // Uncorrected, 40 ms would lie between the first and the last.
  expect(Math.abs(typical(errors.slice(-8)) - typical(errors.slice(0, 8))), errors.join()).toBeLessThan(20);
});

test('the chosen track, the timing and the settings are used and remembered', async ({ page }) => {
  const editor = await withMicrophone(page);
  await openRecorder(editor);
  await pane(page).getByLabel('Track', { exact: true }).selectOption('A2');
  await pane(page).getByRole('checkbox', { name: /^Echo cancellation/ }).check();
  const timing = pane(page).getByRole('textbox', { name: 'Move recordings by' });
  await timing.fill('-120');
  await timing.press('Enter');
  await record(page, 3.2);
  const [clip] = await recordedClips(page);
  expect(clip!.track).toBe('A2');
  expect(Math.abs(typical(clickErrors(clip!)) + 120)).toBeLessThan(IN_TIME);
  expect(await page.evaluate(() => window.__mic.asked[0])).toMatchObject({ echoCancellation: true, noiseSuppression: true, autoGainControl: true });
  await page.waitForTimeout(1000);
  await reload(page);
  await page.keyboard.press('r');
  await expect(timing).toHaveValue('-120');
  await expect(pane(page).getByLabel('Count down three seconds first')).not.toBeChecked();
});

test('the level is shown before recording, and Space cancels the count-in', async ({ page }) => {
  const editor = await withMicrophone(page);
  await openRecorder(editor);
  await button(page, 'Check the microphone').click();
  const meter = pane(page).getByRole('meter', { name: 'Level of the microphone' });
  await expect.poll(async () => Number(await meter.getAttribute('aria-valuenow'))).toBeGreaterThan(-59);
  await page.keyboard.press('r');
  await expect(page.locator('.count-in')).toBeVisible();
  await page.mouse.click(5, 5);
  await page.keyboard.press('Space');
  await expect(button(page, 'Record')).toBeVisible();
  await expect(button(page, 'Turn the microphone off')).toBeVisible();
  expect(await recordedClips(page)).toEqual([]);
  expect(await page.evaluate(() => window.__vidr.player.getState().playing)).toBe(false);
  await button(page, 'Close the recorder').click();
  await expect(editor.properties).toBeVisible();
});

test('says why there is no microphone', async ({ page }) => {
  const editor = await withMicrophone(page, { error: 'NotAllowedError' });
  await openRecorder(editor);
  const problem = pane(page).getByRole('alert');
  for (const [error, text] of [
    ['NotAllowedError', 'was not allowed to use the microphone'], ['NotFoundError', 'No microphone was found'],
    ['NotReadableError', 'Another program may be using it'],
  ] as const) {
    await page.evaluate((name) => { window.__mic.error = name; }, error);
    await button(page, 'Record').click();
    await expect(problem).toContainText(text);
    await expect(button(page, 'Record')).toBeEnabled();
  }
});

test('keeps what was said when the microphone is pulled out', async ({ page }) => {
  const editor = await withMicrophone(page);
  await openRecorder(editor);
  await pane(page).getByLabel('Count down three seconds first').uncheck();
  await button(page, 'Record').click();
  await isRecording(page);
  await page.waitForFunction(() => (window.__vidr.player.position()?.heard ?? 0) > 2.2);
  await page.evaluate(() => window.__mic.unplug());
  await expect(editor.messages).toContainText('The microphone was disconnected. Everything until then was kept.');
  await expect(pane(page).getByRole('alert')).toHaveText(/The microphone was disconnected/);
  await expect.poll(async () => (await recordedClips(page)).length).toBe(1);
  const [clip] = await recordedClips(page);
  expect(clip!.duration).toBeGreaterThan(50);
  expect(clip!.duration).toBeLessThan(75);
});

test.describe('when the page dies', () => {
  test.use({ allowedErrors: async ({}, use) => { await use([/the page crashed/]); } });

  test('a recording that has just been completed is still there', async ({ page, context }) => {
    await withMicrophone(page);
    await page.keyboard.press('r');
    await record(page, 1.5);
    const cdp = await context.newCDPSession(page);
    cdp.send('Page.crash').catch(() => {});
    await page.waitForEvent('crash');
    const second = await context.newPage();
    await second.goto('./');
    await expect.poll(async () => second.evaluate(() => Object.keys(window.__vidr?.store.getState().project.assets ?? {}).length)).toBe(1);
    await expect.poll(async () => (await recordedClips(second)).length).toBe(1);
  });

  test('a recording is offered again and goes to its place', async ({ page, context }) => {
    const editor = await withMicrophone(page);
    await editor.import('tone.wav');
    await editor.place('tone.wav', 3, 0);
    await editor.seek(25);
    await openRecorder(editor);
    await pane(page).getByLabel('Count down three seconds first').uncheck();
    await button(page, 'Record').click();
    await isRecording(page);
    await page.waitForFunction(() => (window.__vidr.player.position()?.heard ?? 0) > 6);
    const cdp = await context.newCDPSession(page);
    cdp.send('Page.crash').catch(() => {});
    await page.waitForEvent('crash');

    const second = await context.newPage();
    await second.addInitScript(withoutPickers);
    await second.goto('./');
    const question = second.getByRole('dialog', { name: 'A recording was cut short' });
    await expect(question).toContainText('It can go to its place on the timeline.');
    await question.getByRole('button', { name: 'Add to the project' }).click();
    await expect.poll(async () => (await recordedClips(second)).length).toBe(1);
    const [clip] = await recordedClips(second);
    expect(clip).toMatchObject({ start: 25, track: 'A1' });
    expect(clip!.duration, 'at most the last half second is lost').toBeGreaterThan(110);
    const errors = clickErrors(clip!);
    expect(Math.abs(typical(errors)), errors.join()).toBeLessThan(IN_TIME);
    // Once is enough.
    await second.waitForTimeout(1500);
    await reload(second);
    await second.waitForTimeout(500);
    await expect(question).toHaveCount(0);
  });
});

test.describe('when the disk is full', () => {
  test.use({ allowedErrors: async ({}, use) => { await use([/The project could not be saved in this browser/]); } });

  /** Records until there is no room left, and starts the page again with room. */
  async function recordAndReload(editor: Editor, before: () => Promise<void> = async () => {}): Promise<RecordedClip> {
    const { page } = editor;
    const cdp = await page.context().newCDPSession(page);
    const { origin } = new URL(page.url());
    const usage = await page.evaluate(async () => (await navigator.storage.estimate()).usage!);
    // Room for some two seconds of sound.
    await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: usage + 300_000 });
    await page.keyboard.press('r');
    await pane(page).getByLabel('Count down three seconds first').uncheck();
    await button(page, 'Record').click();
    await expect(editor.messages).toContainText('There is no more room to store the recording, so it was stopped.');
    await expect(button(page, 'Record')).toBeEnabled();
    const [clip] = await recordedClips(page);
    expect(clip!.seconds).toBeGreaterThan(1);
    await cdp.send('Storage.overrideQuotaForOrigin', { origin });
    await before();
    await reload(page);
    return clip!;
  }

  test('what there is of a recording is kept', async ({ page }) => {
    const editor = await withMicrophone(page);
    await page.keyboard.press('g');
    await page.waitForTimeout(1200);
    const clip = await recordAndReload(editor);
    // Moving the file takes no room, so it is neither missing nor offered again.
    await expect.poll(async () => (await recordedClips(page)).map((c) => c.seconds)).toEqual([clip.seconds]);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('a recording is offered again when not even the project could be stored', async ({ page }) => {
    const editor = await withMicrophone(page);
    const clip = await recordAndReload(editor);
    const question = page.getByRole('dialog', { name: 'A recording was cut short' });
    await question.getByRole('button', { name: 'Add to the project' }).click();
    await expect(editor.asset(clip.name)).toBeVisible();
    await page.waitForTimeout(1200);
    await reload(page);
    await expect(editor.asset(clip.name)).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => {
      const { store, media } = window.__vidr;
      return Object.keys(store.getState().project.assets).map((id) => media.status(id));
    })).toEqual(['ready']);
    await expect(question).toHaveCount(0);
  });

  test('a recording goes back to its own clip, also when the note about it is damaged', async ({ page }) => {
    const editor = await withMicrophone(page);
    const clip = await recordAndReload(editor, () => page.evaluate(async () => {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings');
      for await (const [name, handle] of folder as unknown as AsyncIterable<[string, FileSystemFileHandle]>) {
        if (!name.endsWith('.json')) continue;
        const note = await (await handle.getFile()).text();
        const file = await handle.createWritable();
        await file.write(note.trimEnd().slice(0, -1));
        await file.close();
      }
      // There is room again, so now the project can be stored.
      window.dispatchEvent(new Event('pagehide'));
      await new Promise((resolve) => { setTimeout(resolve, 700); });
    }));
    await page.getByRole('dialog', { name: 'A recording was cut short' }).getByRole('button', { name: 'Add to the project' }).click();
    await expect.poll(() => page.evaluate(() => {
      const { store, media } = window.__vidr;
      return Object.values(store.getState().project.assets).map((a) => `${a.name} ${media.status(a.id)}`);
    })).toEqual([`${clip.name} ready`]);
    expect((await recordedClips(page)).length).toBe(1);
  });
});

test('works with the browser’s own microphone, with and without direct access to the samples', async ({ page }) => {
  for (const direct of [true, false]) {
    if (!direct) await page.addInitScript(() => { delete (window as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor; });
    await new Editor(page).open();
    await page.keyboard.press('r');
    await record(page, 2.5);
    const clips = await recordedClips(page);
    expect(clips.length).toBe(direct ? 1 : 2);
    for (const { duration, seconds } of clips) {
      expect(duration).toBeGreaterThan(55);
      expect(seconds).toBeGreaterThan(2.3);
    }
    await expect(pane(page).getByLabel('Microphone', { exact: true }).getByRole('option')).not.toHaveCount(1);
    await page.waitForTimeout(1000);
  }
});

test('a project with a recording can go to another computer', async ({ page, browser }, info) => {
  const editor = await withMicrophone(page);
  await openRecorder(editor);
  await record(page, 1.5);
  const [clip] = await recordedClips(page);
  const saving = page.waitForEvent('download');
  await editor.menu('Project', /^Save to file\b(?! as)/);
  const projectFile = info.outputPath('project.vidr.json');
  await (await saving).saveAs(projectFile);
  await expect(editor.messages).toContainText('The project file does not contain the voice-over.');
  // The better way is offered; the recording can also be saved on its own.
  await editor.messages.getByRole('button', { name: 'Save with all files…' }).click();
  await expect(page.getByRole('dialog', { name: 'Save with all files' })).toBeVisible();
  await page.keyboard.press('Escape');
  const second = page.waitForEvent('download');
  await editor.menu('Project', 'Save recordings…');
  const download = await second;
  expect(download.suggestedFilename()).toBe(clip!.name);
  const sound = info.outputPath(clip!.name);
  await download.saveAs(sound);
  expect(await probe(sound)).toMatchObject({ format: 'wav', audio: { codec: 'pcm_s24le', channels: 1, sampleRate: 48000 } });
  expect((await stat(sound)).size).toBeGreaterThan(200_000);
  // Reminded once is enough.
  await editor.messages.getByRole('button', { name: 'Dismiss message' }).first().click();
  const again = page.waitForEvent('download');
  await editor.menu('Project', /^Save to file\b(?! as)/);
  await again;
  await expect(page.getByText('The project file does not contain')).toHaveCount(0);

  const elsewhere = await browser.newContext();
  const other = await elsewhere.newPage();
  await other.addInitScript(withoutPickers);
  await other.goto('./');
  const there = new Editor(other);
  await there.chooseFiles(() => there.menu('Project', 'Open from file…'), [projectFile]);
  await expect(there.asset(clip!.name)).toContainText('This voice-over is in the browser that it was recorded with.');
  await there.chooseFiles(() => there.bin.getByRole('button', { name: 'Find files…' }).click(), [sound]);
  await expect(there.messages).toContainText('The file is connected again.');
  expect((await recordedClips(other)).length).toBe(1);
  await elsewhere.close();
});
