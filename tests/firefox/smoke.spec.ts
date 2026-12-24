import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { colourName } from '../e2e/fixture';
import { mediaPath, Pictures, probe, type Rgb, Sound } from '../e2e/media';
import { FLAC, makeNumbered, numbersIn, run } from '../e2e/numbered';
import { compare, ffmpeg } from '../e2e/proxy';
import type { Editor } from './editor';
import { middle } from './editor';
import { expect, test } from './fixture';

test('imports video, sound and a picture, and explains why a broken file is refused', async ({ editor }) => {
  await editor.import('rgb.mp4', 'card.webm', 'rotated.mp4', 'tone.mp3', 'tone.wav', 'picture.png', 'broken.mp4');
  await expect.poll(() => editor.text('Messages')).toMatch(/broken\.mp4 was not imported\.\s+[A-Z][^{}<>]{15,}\./);
  const bin = await editor.text('Project bin');
  for (const part of ['640×360', '30 fps', 'H.264', 'VP9', '360×640', '800×600', 'MP3']) expect(bin).toContain(part);
  expect(Object.values((await editor.project()).assets).map((a) => a.name).sort())
    .toEqual(['card.webm', 'picture.png', 'rgb.mp4', 'rotated.mp4', 'tone.mp3', 'tone.wav']);
  const media = await editor.tab.evaluate(async () => {
    const { media: service, store } = window.__vidr;
    const asset = (name: string): string => Object.values(store.getState().project.assets).find((a) => a.name === name)!.id;
    const colour = async (name: string, time: number): Promise<number[]> => {
      const context = new OffscreenCanvas(64, 36).getContext('2d')!;
      context.drawImage((await service.thumbnail(asset(name), time, 36))!, 0, 0);
      return [...context.getImageData(6, 18, 1, 1).data].slice(0, 3);
    };
    const colours = [await colour('rgb.mp4', 1), await colour('rgb.mp4', 3), await colour('rgb.mp4', 5)];
    let wave = service.waveform(asset('tone.wav'));
    while (!wave?.done) {
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      wave = service.waveform(asset('tone.wav'));
    }
    return { colours, peak: Math.max(...wave.peaks) };
  });
  expect(media.colours.map((c) => colourName(c as Rgb))).toEqual(['red', 'lime', 'blue']);
  expect(media.peak).toBeCloseTo(0.125, 2);
});

test('shows the right picture at the cuts, plays, and stops at the end', async ({ editor }) => {
  await editor.importRgb();
  await editor.insert('rgb.mp4');
  for (const [frame, colour] of [[59, 'red'], [60, 'lime'], [119, 'lime'], [120, 'blue'], [0, 'red'], [179, 'blue']] as const) {
    await editor.seek(frame);
    await editor.expectColour(colour);
  }
  await editor.seek(30);
  // On Linux a single read can hang the page for good, but does so too seldom to wait for it here.
  await editor.tab.evaluate(() => {
    Object.defineProperty(AudioContext.prototype, 'outputLatency', {
      get: () => { if (navigator.platform.startsWith('Linux')) console.error('The latency was read.'); return 0.03; },
    });
  });
  await editor.click({ role: 'button', name: /^Play/, within: 'Project monitor' });
  const started = Date.now();
  await expect.poll(() => editor.playhead(), { intervals: [50] }).toBeGreaterThan(75);
  await editor.expectColour('lime');
  const loudest = await editor.tab.evaluate(async () => {
    let level = 0;
    // A sound device can take two seconds to start.
    for (let i = 0; i < 100 && level <= 0.05; i++) {
      await new Promise((resolve) => { setTimeout(resolve, 30); });
      level = Math.max(level, ...window.__vidr.player.levels());
    }
    return level;
  });
  expect(loudest, 'the level meters; without any sound device, not even an empty one, they stay at 0').toBeGreaterThan(0.05);
  await expect.poll(() => editor.tab.evaluate(() => window.__vidr.player.getState().playing)).toBe(false);
  // Five seconds are left.
  expect(Date.now() - started).toBeGreaterThan(4500);
  expect(await editor.playhead()).toBe(179);
  await editor.expectColour('blue');
  const { dropped } = await editor.tab.evaluate(() => window.__vidr.player.getState());
  test.info().annotations.push({ type: 'dropped', description: `${dropped} of 150 pictures` });
});

test('small VP9 video that does not name its colours has the right ones, forwards and backwards', async ({ editor }) => {
  const file = test.info().outputPath('small.webm');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', mediaPath('rgb.mp4'), '-an', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', file]);
  await editor.tab.chooseFiles(() => editor.button('Import', 'Project bin'), [file]);
  await editor.button(/^Use 640 × 360, 30 fps/);
  await editor.insert('small.webm');
  for (const [frame, colour] of [[150, 'blue'], [100, 'lime'], [59, 'red'], [60, 'lime']] as const) {
    await editor.seek(frame);
    await editor.expectColour(colour);
  }
});

test('what is half transparent in a video lets half of what is below it through', async ({ editor }) => {
  const file = test.info().outputPath('overlay.webm');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=0xc08040:s=640x360:r=30:d=1,format=rgba,colorchannelmixer=aa=0.5,format=yuva420p',
    '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', file]);
  await editor.tab.chooseFiles(() => editor.button('Import', 'Project bin'), [file]);
  await editor.button(/^Use 640 × 360, 30 fps/);
  await editor.insert('overlay.webm');
  await editor.seek(10);
  // Over black. Without the exact matrix there is some room.
  const isHalf = (c: number[]): boolean => [96, 64, 32].every((v, i) => Math.abs(c[i]! - v) < 12);
  await expect.poll(async () => isHalf(await editor.colour()), { message: 'half of the colour in the monitor' }).toBe(true);
  const thumbnail = await editor.tab.evaluate(async () => {
    const { media, store } = window.__vidr;
    const context = new OffscreenCanvas(64, 36).getContext('2d')!;
    context.fillRect(0, 0, 64, 36);
    context.drawImage((await media.thumbnail(Object.keys(store.getState().project.assets)[0]!, 0.5, 36))!, 0, 0);
    return [...context.getImageData(32, 18, 1, 1).data];
  });
  expect(isHalf(thumbnail), `thumbnail: ${thumbnail}`).toBe(true);
});

test('a look-up table, curves and the scopes', async ({ editor }) => {
  const { tab } = editor;
  const table = test.info().outputPath('half.cube');
  // Red becomes half as light, and blue what green was.
  await writeFile(table, `LUT_3D_SIZE 2\n${Array.from({ length: 8 }, (_, i) => `${(i & 1) / 2} 0 ${(i >> 1) & 1}`).join('\n')}\n`);
  await editor.importRgb();
  await editor.insert('rgb.mp4');
  await editor.select(1, 10);
  await editor.seek(10);
  const near = (goal: number[]) => expect.poll(async () => {
    const colour = await editor.colour();
    return goal.every((v, i) => Math.abs(colour[i]! - v) < 14) ? 'near' : String(colour);
  }, { message: `about ${goal}` }).toBe('near');
  await editor.button('Add effect', 'Properties');
  await editor.click({ role: 'menuitem', name: 'Look-up table (LUT)' });
  await tab.chooseFiles(() => editor.button('Load file…', 'Properties'), [table]);
  await near([128, 0, 0]);
  await editor.button('Scopes', 'Project monitor');
  await expect.poll(() => tab.evaluate(() => document.querySelector('section[aria-label=Scopes] figcaption')?.textContent ?? ''), { message: 'the numbers of the scopes' }).toMatch(/Luma (2[4-9]|3[0-4])/);
  await tab.press('Control+z');
  await editor.expectColour('red');

  await editor.button('Add effect', 'Properties');
  await editor.click({ role: 'menuitem', name: 'Curves' });
  await editor.fill('To level', '255');
  await near([255, 255, 255]);
});

test('title, effect, transition, trim, split and undo', async ({ editor }) => {
  const { tab } = editor;
  await editor.importRgb();
  await editor.insert('rgb.mp4');
  await editor.seek(60);
  await tab.press('Shift+R');
  expect(await editor.layout()).toEqual([['V1', 0, 60], ['V1', 60, 120], ['A1', 0, 60], ['A1', 60, 120]]);

  // The right edge of the second clip, 30 frames to the left.
  await editor.fit();
  const end = await editor.at(1, 180);
  await tab.drag([{ x: end.x - 2, y: end.y }, await editor.at(1, 148), { ...(await editor.at(1, 150)), x: (await editor.at(1, 150)).x - 2 }]);
  expect(await editor.layout()).toEqual([['V1', 0, 60], ['V1', 60, 90], ['A1', 0, 60], ['A1', 60, 90]]);

  await editor.select(1, 100);
  await editor.choose('Transition into this clip', 'Dip to black', 'Properties');
  await editor.seek(67);
  await expect.poll(async () => Math.max(...await editor.colour()), { message: 'dark in the middle of the dip' }).toBeLessThan(60);
  await editor.seek(100);
  await editor.expectColour('lime');

  await editor.button('Add effect', 'Properties');
  await editor.click({ role: 'menuitem', name: 'Invert' });
  await expect.poll(async () => {
    const [r, g, b] = await editor.colour();
    return r > 240 && g < 16 && b > 240;
  }, { message: 'lime becomes magenta' }).toBe(true);
  await tab.press('Control+z');
  await editor.expectColour('lime');

  await editor.menu('Add', 'Title');
  await editor.fill('Text', '█████');
  await editor.expectColour('white', 0.5, 0.5);
  await editor.expectColour('lime');
  // Everything back, one step at a time.
  await tab.evaluate(() => (document.activeElement as HTMLElement).blur());
  await expect.poll(async () => {
    await tab.press('Control+z');
    return editor.layout();
  }).toEqual([['V1', 0, 180], ['A1', 0, 180]]);
});

test('a subtitle shows as it is typed, and Arabic and Japanese text is divided over lines', async ({ editor }) => {
  const { tab } = editor;
  await editor.importRgb();
  await editor.insert('rgb.mp4');
  await editor.seek(10);
  await tab.press('Shift+S');
  /** Rows of the picture with light letters, of 36. */
  const rows = async (): Promise<number> => {
    const lit = await editor.colours(Array.from({ length: 36 * 120 }, (_, i) => [((i % 120) + 0.5) / 120, (Math.floor(i / 120) + 0.5) / 36]));
    return new Set(lit.flatMap((c, i) => (Math.min(c[0], c[2]) > 90 ? [Math.floor(i / 120)] : []))).size;
  };
  expect(await rows()).toBe(0);
  await tab.type('Hello there');
  await expect.poll(rows).toBeGreaterThan(0);
  const one = await rows();
  for (const text of ['مرحبا بالعالم، هذا نص طويل جدا يجب أن ينقسم إلى أكثر من سطر واحد داخل الصورة', '今日はとても良い天気ですね。「散歩に行きましょう」と彼女は言いました。そして二人は出かけました。']) {
    await tab.press('Control+a');
    await tab.type(text);
    await expect.poll(rows).toBeGreaterThan(one);
  }
  await tab.press('Enter');
  const [subtitle] = (await editor.project()).subtitles!.items;
  await editor.seek(subtitle!.start + subtitle!.duration);
  await expect.poll(rows).toBe(0);
});

test('keys, wheel and sliders do what they say', async ({ editor }) => {
  const { tab } = editor;
  await editor.importRgb();
  await editor.insert('rgb.mp4');
  await editor.seek(100);
  await tab.press('ArrowLeft');
  await tab.press('Shift+ArrowLeft');
  expect(await editor.playhead()).toBe(69);
  await tab.press('Home');
  expect(await editor.playhead()).toBe(0);

  await editor.fit();
  const zoom = (): Promise<number> => tab.evaluate(() => window.__vidr.store.getState().zoom);
  const place = await editor.at(1, 90);
  const before = await zoom();
  await tab.wheel(place, 0, -120, ['Control']);
  await expect.poll(zoom).toBeGreaterThan(before * 1.2);
  // The place under the pointer stays there, and the page itself does not zoom.
  expect((await editor.at(1, 90)).y).toBe(place.y);
  expect(await tab.evaluate(() => window.devicePixelRatio)).toBe(1);

  await editor.select(1, 90);
  const opacity = async (): Promise<number> => {
    const clip = (await editor.project()).tracks[1]!.clips[0]!;
    return clip.kind === 'media' ? clip.transform.opacity.value : NaN;
  };
  const slider = await editor.place({ role: 'slider', name: 'Opacity', within: 'Properties' });
  const { x, y } = middle(slider);
  await tab.drag([{ x: slider.x + slider.width - 6, y }, { x: x + 10, y }, { x, y }]);
  await expect.poll(opacity).toBeCloseTo(0.5, 1);
  await tab.press('ArrowRight');
  await tab.press('Control+z');
  await tab.press('Control+z');
  expect(await opacity()).toBe(1);

  await tab.press('F1');
  await expect.poll(() => editor.shows({ role: 'dialog', name: 'Keyboard shortcuts' })).toBe(true);
  await tab.press('Escape');
  await expect.poll(() => editor.shows({ role: 'dialog', name: 'Keyboard shortcuts' })).toBe(false);
});

test('saves to a file, opens it again, and comes back after a reload', async ({ editor }) => {
  const { tab } = editor;
  await editor.importRgb();
  await editor.insert('rgb.mp4');
  await editor.seek(60);
  await tab.press('Shift+R');
  const before = await editor.project();
  const saved = await editor.download(() => tab.press('Control+s'), (name) => test.info().outputPath(name));
  expect(saved).toMatch(/\.vidr\.json$/);

  await editor.menu('Project', 'New project');
  await expect.poll(() => editor.layout()).toEqual([]);
  await tab.chooseFiles(() => editor.menu('Project', 'Open from file…'), [saved]);
  await expect.poll(async () => (await editor.layout()).length).toBe(4);
  expect(await editor.project()).toEqual(before);

  // The copy of the media in the browser's private file system is what is read after a reload.
  await expect.poll(() => tab.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('media');
    let bytes = 0;
    for await (const file of folder.values()) bytes += (await (file as FileSystemFileHandle).getFile()).size;
    return bytes;
  })).toBeGreaterThan(60_000);
  await tab.reload();
  await editor.ready();
  expect(await editor.project()).toEqual(before);
  await editor.seek(130);
  await editor.expectColour('blue');
});

test('a second tab leaves the project of the first one alone', async ({ editor, another }) => {
  await editor.menu('Add', 'Title');
  const { id } = await editor.project();
  await expect.poll(() => editor.tab.evaluate(async () => (await indexedDB.databases()).length)).toBeGreaterThan(0);
  await editor.tab.reload();
  await editor.ready();
  expect((await editor.project()).id).toBe(id);

  const other = await another();
  await expect.poll(() => other.text('Messages')).toContain('open in another tab');
  expect(await other.layout()).toEqual([]);
  expect((await other.project()).id).not.toBe(id);
  await editor.tab.close();
  await other.menu('Project', 'Open project…');
  await other.button(/^Untitled project/);
  await expect.poll(async () => (await other.project()).id).toBe(id);
});

/**
 * 640 × 360 at 30 frames per second, 150 frames: red 0–30, lime 30–60, blue 60–90 and a colour that comes in by a
 * crossfade of 15 frames; under it 440 Hz up to frame 90.
 */
async function buildTimeline(editor: Editor): Promise<void> {
  const { tab } = editor;
  await editor.importRgb();
  await editor.insert('rgb.mp4');
  for (const frame of [30, 90, 150]) {
    await editor.seek(frame);
    await tab.press('Shift+R');
  }
  await editor.select(1, 160);
  await tab.press('Delete');
  await editor.select(1, 60);
  await tab.press('Shift+Delete');
  await editor.seek(90);
  await editor.menu('Add', 'Colour');
  await editor.fill('Duration', '60');
  await editor.fill('Colour, hexadecimal', '#c08040');
  await editor.choose('Transition into this clip', 'Crossfade', 'Properties');
  expect(await editor.layout()).toEqual([
    ['V1', 0, 30], ['V1', 30, 60], ['V1', 90, 60], ['A1', 0, 30], ['A1', 30, 60],
  ]);
}

async function exportAs(editor: Editor, preset: RegExp): Promise<string> {
  await editor.button('Export');
  await editor.click({ role: 'radio', name: preset, within: 'Export' });
  expect(await editor.tab.evaluate(() => document.querySelector('dialog [aria-checked=true]')?.textContent)).toMatch(preset);
  // In 1080p this could take a minute on a slow machine.
  await editor.choose('Size', 'Project size, 640 × 360', 'Export');
  await editor.button('Export', 'Export');
  await expect.poll(() => editor.tab.evaluate(() => document.querySelector('dialog')?.innerText ?? ''), { timeout: 30_000 }).toContain('The video is ready.');
  return editor.download(() => editor.button('Download', 'Export'), (name) => test.info().outputPath(name));
}

async function checkExport(file: string): Promise<void> {
  const pictures = await Pictures.read(file);
  expect(pictures.count).toBe(150);
  // Every single picture, so the cuts are exact to the frame.
  expect(Array.from({ length: 90 }, (_, i) => colourName(pictures.at(i, 0.05, 0.1))))
    .toEqual(['red', 'lime', 'blue'].flatMap((c) => Array<string>(30).fill(c)));
  for (const [frame, share] of [[97, 0.5], [110, 1], [149, 1]] as const) {
    const goal = [0xc0 * share, 0x80 * share, 255 + (0x40 - 255) * share];
    const found = pictures.at(frame, 0.05, 0.1);
    expect(found.every((v, i) => Math.abs(v - goal[i]!) <= 10), `frame ${frame}: ${found} for ${goal}`).toBe(true);
  }
  const sound = await Sound.read(file);
  expect(Math.abs(sound.seconds - 5)).toBeLessThan(0.06);
  expect(sound.tone(0.2, 2.8)).toBeCloseTo(440, 0);
  expect(sound.level(2.8, 2.95)).toBeGreaterThan(0.05);
  expect(sound.level(3.1, 4.9)).toBeLessThan(0.003);
}

test('records a voice-over', async ({ editor }) => {
  const { tab } = editor;
  await tab.press('r');
  await editor.button('Record', 'Voice-over');
  const phase = () => editor.text('Voice-over');
  await expect.poll(phase).toContain('Recording starts in');
  await expect.poll(phase).toContain('0:02');
  await tab.press('Escape');
  const recorded = () => tab.evaluate(async () => {
    const { store, media } = window.__vidr;
    const { tracks, assets } = store.getState().project;
    const clip = tracks.flatMap((t) => t.clips)[0];
    if (clip?.kind !== 'media') return null;
    const file = await media.file(clip.assetId);
    const samples = new Uint8Array(await file!.slice(44).arrayBuffer());
    return { start: clip.start, duration: clip.duration, recorded: assets[clip.assetId]!.recorded, heard: samples.some((v) => v !== 0) };
  });
  await expect.poll(recorded).toMatchObject({ start: 0, recorded: true, heard: true });
  const { duration } = (await recorded())!;
  expect(duration).toBeGreaterThan(48);
  expect(duration).toBeLessThan(100);
});

test('exports WebM', async ({ editor }) => {
  await buildTimeline(editor);
  const file = await exportAs(editor, /^WebM/);
  expect(await probe(file)).toMatchObject({
    format: 'matroska,webm', video: { codec: 'vp9', width: 640, height: 360, frames: 150, range: 'tv', space: 'bt709' }, audio: { codec: 'opus', channels: 2, sampleRate: 48000 },
  });
  await checkExport(file);
});

test('exports MP4', async ({ editor }) => {
  await buildTimeline(editor);
  const file = await exportAs(editor, /^Best quality/);
  const facts = await probe(file);
  expect(facts).toMatchObject({
    video: { codec: expect.stringMatching(/^(h264|vp9)$/), width: 640, height: 360, fps: '30/1', frames: 150, range: 'tv', space: 'bt709' }, audio: { codec: 'aac', channels: 2, sampleRate: 48000 },
  });
  expect(Math.abs(facts.duration - 5)).toBeLessThan(0.05);
  await checkExport(file);
});

test('exports a reversed clip with a freeze frame picture by picture', async ({ editor }) => {
  const source = test.info().outputPath('numbered.mkv');
  makeNumbered(source, 5, FLAC);
  await editor.tab.chooseFiles(() => editor.button('Import', 'Project bin'), [source]);
  await editor.button(/^Use 640 × 360, 30 fps/);
  await editor.insert('numbered.mkv');
  await editor.select(1, 60);
  await editor.tab.press('Shift+B');
  await editor.seek(100);
  await editor.tab.press('Shift+F');
  expect(await editor.layout()).toEqual([['V1', 0, 100], ['V1', 100, 60], ['V1', 160, 50], ['A1', 0, 100], ['A1', 160, 50]]);
  const file = await exportAs(editor, /^WebM/);
  expect(await numbersIn(file)).toEqual([...run(149, 100, -1), ...run(49, 60, 0), ...run(49, 50, -1)]);
  const sound = await Sound.read(file);
  // The tone in the source rises, so here it falls.
  expect(sound.tone(0.1, 0.4)).toBeGreaterThan(sound.tone(2.8, 3.1) + 150);
  expect(sound.level(3.6, 5.1)).toBeLessThan(0.003);
});

test('makes a proxy with the same pictures as the original', async ({ editor }) => {
  const source = test.info().outputPath('film.mkv');
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=3', '-vf', "setpts='(N/30+0.013*mod(N,4)*lt(mod(N,7),3))/TB'", '-fps_mode', 'vfr',
    '-enc_time_base', '1:90000', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '250', source);
  await editor.tab.chooseFiles(() => editor.button('Import', 'Project bin'), [source]);
  const { x, y } = middle(await editor.place({ role: 'option', name: /film\.mkv/, within: 'Project bin' }));
  await editor.tab.click({ x, y });
  await editor.tab.press('Shift+F10');
  await editor.click({ role: 'menuitem', name: /^Make proxy \(about/ });
  const started = Date.now();
  await expect.poll(() => editor.text('Messages'), { timeout: 45_000 }).toContain('The proxy of film.mkv is ready.');
  test.info().annotations.push({ type: 'proxy', description: `3 s of film in ${((Date.now() - started) / 1000).toFixed(1)} s` });
  const pictures = await compare(editor.tab, 'film.mkv', [0, 0.02, 0.1, 0.5, 1, 1.9, 0.7, 1.4999, 0.04]);
  for (const { time, original, proxy, mean, most } of pictures) {
    expect(original).toMatchObject({ width: 1280, height: 720, small: false });
    expect(proxy, `at ${time}`).toEqual({ ...original, small: true });
    expect(mean, `mean difference at ${time}`).toBeLessThan(4);
    expect(most, `largest difference at ${time}`).toBeLessThan(24);
  }
});
