import type { Page } from '@playwright/test';
import type { Project } from '../../src/core/types';
import { type Editor, expect, test } from './fixture';
import { mediaPath } from './media';

/** What goes wrong at the edges of the view, with many clips, and when the timeline changes under the pointer. */

type Lane = [start: number, duration: number][];

/** Opens a project of colour clips, one lane per video track from the top, and an empty A1. Shown whole. */
async function openLanes({ page }: Editor, lanes: Lane[], name = 'Lanes'): Promise<void> {
  await page.evaluate(([lanes, name]) => {
    const { ops, store } = window.__vidr;
    let p = ops.createProject({ fps: { num: 25, den: 1 } }, name);
    while (p.tracks.filter((t) => t.kind === 'video').length < lanes.length) p = ops.addTrack(p, 'video');
    lanes.forEach((clips, lane) => {
      const made = clips.map(([start, duration]) => ops.placeColor(ops.createProject(), { trackId: null, start, duration, color: '#336699' }));
      const list = made.map(({ project, clipIds }) => project.tracks.flatMap((t) => t.clips).find((c) => c.id === clipIds[0])!);
      p = { ...p, tracks: p.tracks.map((t, i) => (i === lane ? { ...t, clips: list } : t)) };
    });
    store.load(p);
  }, [lanes, name] as const);
}

const project = (page: Page): Promise<Project> => page.evaluate(() => window.__vidr.store.getState().project);
const lane = async (page: Page, index: number): Promise<Lane> => (await project(page)).tracks[index]!.clips.map((c) => [c.start, c.duration]);
const setZoom = (page: Page, zoom: number) => page.evaluate((z) => window.__vidr.store.set({ zoom: z }), zoom);
const getZoom = (page: Page) => page.evaluate(() => window.__vidr.store.getState().zoom);
const lanesBox = async (page: Page) => (await page.getByTestId('lanes').boundingBox())!;
const clipBox = async (page: Page, track: number, index = 0) =>
  (await page.getByTestId(`track-${track}`).locator('[data-clip-id]').nth(index).boundingBox())!;

test('grabbing a clip close to an edge does not scroll until the pointer goes on to that edge', async ({ editor, page }) => {
  await openLanes(editor, Array.from({ length: 9 }, (_, i): Lane => [[100 + i, 200]]));
  const body = page.locator('.tl-body');
  const area = (await body.boundingBox())!;
  // The lowest lane that is partly in view, a few pixels from the bottom of the track area.
  const boxes = await Promise.all(Array.from({ length: 9 }, (_, i) => clipBox(page, i)));
  const y = area.y + area.height - 12;
  const low = boxes.findIndex((b) => b.y < y && y < b.y + b.height);
  expect(low).toBeGreaterThan(0);
  const before = await project(page);
  const x = boxes[low]!.x + 60;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, { steps: 5 });
  await page.waitForTimeout(300);
  expect(await body.evaluate((el) => el.scrollTop)).toBe(0);
  // Down to the edge is what scrolls.
  await page.mouse.move(x + 60, area.y + area.height + 6, { steps: 3 });
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(20);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await project(page)).toEqual(before);

  // The same without the detour: only that clip has moved, on its own track.
  await body.evaluate((el) => { el.scrollTop = 0; });
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, { steps: 5 });
  await page.waitForTimeout(300);
  await page.mouse.up();
  for (const [i, track] of (await project(page)).tracks.entries()) {
    if (i !== low) expect(track.clips).toEqual(before.tracks[i]!.clips);
  }
  expect((await lane(page, low))[0]![0]).toBeGreaterThan(110);
});

test('trimming next to the left edge of the view changes what was asked for', async ({ editor, page }) => {
  await openLanes(editor, [[[0, 100], [3000, 120], [6000, 100]]]);
  await page.evaluate(() => window.__vidr.store.set({ snapping: false }));
  await setZoom(page, 2);
  const area = await lanesBox(page);
  await page.mouse.move(area.x + 300, area.y + 20);
  // Brings the start of the second clip to 22 pixels from the left edge.
  await page.mouse.wheel(5978, 0);
  const handle = editor.clips(0).filter({ has: page.locator('[data-part=trim-start]') }).first().locator('[data-part=trim-start]');
  await expect.poll(async () => Math.round((await handle.boundingBox())!.x - area.x)).toBe(22);
  const at = (await handle.boundingBox())!;
  await page.mouse.move(at.x + 2, at.y + 40);
  await page.mouse.down();
  await page.mouse.move(at.x + 10, at.y + 40, { steps: 4 });
  await page.waitForTimeout(300);
  await page.mouse.up();
  expect((await lane(page, 0))[1]).toEqual([3004, 116]);
});

test('a clip stays under the pointer when the wheel scrolls or zooms during a drag', async ({ editor, page }) => {
  await openLanes(editor, [[[100, 100], [5000, 100]]]);
  await page.evaluate(() => window.__vidr.store.set({ snapping: false }));
  await setZoom(page, 3);
  const box = await clipBox(page, 0);
  const at = { x: box.x + 90, y: box.y + 40 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 60, at.y, { steps: 4 });
  await page.mouse.wheel(600, 0);
  await expect.poll(async () => Math.round((await clipBox(page, 0)).x)).toBe(Math.round(box.x + 60));
  // Keys zoom around the playhead, so another frame comes under the pointer; the clip is held 30 frames from its start.
  await setZoom(page, 1.5);
  await expect.poll(async () => Math.abs((await clipBox(page, 0)).x - (at.x + 60 - 45))).toBeLessThanOrEqual(2);
  const shown = await clipBox(page, 0);
  await page.mouse.up();
  expect((await lane(page, 0))[0]![0]).toBeGreaterThan(200);
  await expect.poll(async () => Math.round((await clipBox(page, 0)).x)).toBe(Math.round(shown.x));
});

test('a clip that a locked partner holds says so', async ({ editor, page }) => {
  await editor.importRgb();
  await editor.place('rgb.mp4', 1, 0);
  await page.getByRole('button', { name: 'Lock A1' }).click();
  const before = await editor.layout();
  const hint = page.locator('.tl-hint');
  const at = await editor.at(1, 90);
  const drag = async (from: { x: number; y: number }) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 60, from.y, { steps: 3 });
    await expect(hint).toHaveText('Linked sound on A1 is locked');
    await expect(page.getByTestId('timeline')).toHaveCSS('cursor', 'not-allowed');
    await page.mouse.up();
    await expect(hint).toHaveCount(0);
  };
  await drag(at);
  await drag({ x: (await editor.at(1, 0)).x + 3, y: at.y });
  await page.getByTestId('tool-slip').click();
  await drag(at);
  expect(await editor.layout()).toEqual(before);

  // Together with a free clip only that one moves, and the hint tells why the other does not.
  await page.getByTestId('tool-select').click();
  await page.evaluate(() => {
    const { ops, store } = window.__vidr;
    store.edit('Title', (p) => ops.placeTitle(p, { trackId: p.tracks[0]!.id, start: 100, duration: 50 }).project);
  });
  await page.keyboard.press('Control+a');
  const title = await editor.at(0, 120);
  await page.mouse.move(title.x, title.y);
  await page.mouse.down();
  await page.mouse.move(title.x + 60, title.y, { steps: 3 });
  await expect(hint).toContainText('Linked sound on A1 is locked');
  await expect(hint).toContainText('+00:00:0');
  await page.mouse.up();
  const after = await editor.layout();
  expect(after.filter((c) => c.name === 'rgb.mp4')).toEqual(before);
  expect(after.find((c) => c.track === 'V2')!.start).toBeGreaterThan(100);
});

test('the razor cuts narrow clips and close to an edge', async ({ editor, page }) => {
  // The second clip touches the first: their common edge is no place for a cut.
  await openLanes(editor, [[[0, 40], [40, 40], [3000, 40]]]);
  await setZoom(page, 0.4);
  await page.keyboard.press('x');
  const box = await clipBox(page, 0, 1);
  expect(Math.round(box.width)).toBe(16);
  for (const share of [0.2, 0.8]) await page.mouse.click(box.x + box.width * share, box.y + 40);
  const cuts = await lane(page, 0);
  expect(cuts).toHaveLength(5);
  expect(cuts[0]).toEqual([0, 40]);

  // It still snaps to where a cut is possible.
  await page.evaluate(() => window.__vidr.store.set({ playhead: 3020 }));
  await setZoom(page, 4);
  const last = await page.locator('[data-clip-id]').last().boundingBox();
  await page.mouse.click(last!.x + 20 * 4 + 5, last!.y + 40);
  expect((await lane(page, 0)).slice(-2)).toEqual([[3000, 20], [3020, 20]]);
});

test('files dropped on the timeline go where the mark is', async ({ editor, page }) => {
  await editor.importRgb();
  const at = await editor.at(1, 100, false);
  const cdp = await page.context().newCDPSession(page);
  /** Drops a file, and tells on which lane the mark stood before and what the hint said. */
  const drop = async (name: string, modifiers = 0) => {
    const data = { items: [], files: [mediaPath(name)], dragOperationsMask: 1 };
    const send = (type: 'dragEnter' | 'dragOver' | 'drop') => cdp.send('Input.dispatchDragEvent', { type, ...at, data, modifiers });
    for (const type of ['dragEnter', 'dragOver', 'dragOver'] as const) await send(type);
    const mark = (await page.locator('.tl-drop-mark').boundingBox())!;
    const hint = await page.locator('.tl-hint').textContent();
    const middle = mark.y + mark.height / 2;
    const boxes = await Promise.all([0, 1, 2, 3].map(async (i) => (await page.getByTestId(`track-${i}`).boundingBox())!));
    await send('drop');
    return { lane: boxes.findIndex((b) => b.y < middle && middle < b.y + b.height), hint };
  };
  const clips = async () => (await editor.layout()).map((c) => [c.track, c.name]);
  // A sound over a video track, and a picture over a locked one.
  expect(await drop('tone.mp3')).toEqual({ lane: 2, hint: expect.stringMatching(/^Import and overwrite at /) });
  await expect.poll(clips).toEqual([['A1', 'tone.mp3']]);
  await page.getByRole('button', { name: 'Lock V1' }).click();
  expect(await drop('picture.png', 2)).toEqual({ lane: 0, hint: expect.stringMatching(/^Import and insert at /) });
  await expect.poll(clips).toEqual([['V2', 'picture.png'], ['A1', 'tone.mp3']]);
});

test('what happens while dropped files are read is not undone by them', async ({ editor, page }) => {
  await openLanes(editor, [[[0, 400]]]);
  await setZoom(page, 1);
  const at = await editor.at(0, 600, false);
  /** Drops a file and runs something before the reading of it is done. */
  const meanwhile = async (name: string, act: () => Promise<unknown>) => {
    await page.evaluate(() => {
      const { media } = window.__vidr;
      const read = media.importFiles;
      const ready = new Promise<void>((resolve) => addEventListener('test:go-on', () => resolve(), { once: true }));
      media.importFiles = async (...args) => {
        media.importFiles = read;
        await ready;
        return read(...args);
      };
    });
    await editor.dropFiles(at, [mediaPath(name)]);
    await act();
    await page.evaluate(() => dispatchEvent(new Event('test:go-on')));
  };

  // A clip that comes to lie there is not overwritten.
  await meanwhile('card.webm', () => page.evaluate(() => {
    const { ops, store } = window.__vidr;
    store.edit('Title', (p) => ops.placeTitle(p, { trackId: p.tracks[0]!.id, start: 500, duration: 5000 }).project);
  }));
  await expect(editor.messages).toContainText('in the bin only');
  await expect(editor.asset('card.webm')).toBeVisible();
  expect(await lane(page, 0)).toEqual([[0, 400], [500, 5000]]);

  // Another project is opened.
  await meanwhile('card.mp4', () => openLanes(editor, [[[0, 1000]]], 'Other'));
  await expect(editor.messages).toContainText('another project was opened');
  const other = await project(page);
  expect(other.name).toBe('Other');
  expect(Object.keys(other.assets)).toEqual([]);
  expect(await lane(page, 0)).toEqual([[0, 1000]]);

  // Something elsewhere on the timeline is no reason not to place it.
  await meanwhile('card.mp4', () => page.evaluate(() => {
    const { ops, store } = window.__vidr;
    store.edit('Title', (p) => ops.placeTitle(p, { trackId: p.tracks[0]!.id, start: 5000, duration: 100 }).project);
  }));
  await expect.poll(async () => (await editor.layout()).filter((c) => c.name === 'card.mp4').length).toBeGreaterThan(0);
});

test('the zoom keys keep their direction at the limits', async ({ editor, page }) => {
  await openLanes(editor, [[[0, 100]]]);
  await setZoom(page, 80);
  await page.keyboard.press('+');
  expect(await getZoom(page)).toBe(80);
  await setZoom(page, 0.001);
  await page.keyboard.press('-');
  expect(await getZoom(page)).toBeCloseTo(0.0008, 6);
});

test('Tab reaches a clip that is on the screen, also after scrolling away from the last one', async ({ editor, page }) => {
  await openLanes(editor, [Array.from({ length: 60 }, (_, i) => [i * 60, 40])]);
  await setZoom(page, 2);
  const area = await lanesBox(page);
  const focused = () => page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const box = el.getBoundingClientRect();
    return el.dataset['clipId'] ? { left: box.left, right: box.right } : null;
  });
  const scroll = async (by: number) => {
    await page.mouse.move(area.x + 300, area.y + 20);
    await page.mouse.wheel(by, 0);
    await page.waitForTimeout(250);
  };
  /** From the scroll position on, Tab goes through the headers first. */
  const tabToClip = async () => {
    await page.locator('.tl-body').focus();
    for (let i = 0; i < 80 && !(await focused()); i++) await page.keyboard.press('Tab');
    const box = await focused();
    expect(box).not.toBeNull();
    return box!;
  };
  await scroll(3000);
  const first = await tabToClip();
  expect(first.right).toBeGreaterThan(area.x);
  expect(first.left).toBeLessThan(area.x + area.width);

  // The focused clip keeps the focus when it is scrolled away, and the arrow keys bring the view back to its neighbour.
  await scroll(-3000);
  expect(await focused()).not.toBeNull();
  await page.keyboard.press('ArrowRight');
  const next = (await focused())!;
  expect(next.left).toBeGreaterThanOrEqual(area.x);
  expect(next.right).toBeLessThan(area.x + area.width);

  // Left behind, it is no longer the one that Tab goes to.
  await page.locator('.tl-body').focus();
  await scroll(-3000);
  const again = await tabToClip();
  expect(again.right).toBeGreaterThan(area.x);
  expect(again.left).toBeLessThan(area.x + area.width);
});

test('thousands of clips are drawn without an element each, and can be clicked, moved and cut all the same', async ({ editor, page }) => {
  await openLanes(editor, [Array.from({ length: 3000 }, (_, i) => [i * 50, 25]), [[0, 150_000]]]);
  await editor.fit();
  await expect(editor.clips(0)).toHaveCount(1);
  await expect(page.locator('.tl-lanes canvas')).toHaveCount(4);
  const zoom = await getZoom(page);
  const area = await lanesBox(page);
  const point = { x: area.x + 1000 * 50 * zoom, y: area.y + 40 };
  await page.mouse.click(point.x, point.y);
  const { selection, start } = await page.evaluate(() => {
    const state = window.__vidr.store.getState();
    return { selection: state.selection, start: state.project.tracks[0]!.clips.find((c) => c.id === state.selection[0])?.start };
  });
  expect(selection).toHaveLength(1);
  expect(Math.abs(start! - 50_000) * zoom).toBeLessThanOrEqual(2);
  await editor.drag(point, { x: point.x + 200, y: point.y });
  const moved = (await project(page)).tracks[0]!.clips.find((c) => c.id === selection[0])!;
  expect(Math.abs((moved.start - start!) * zoom - 200)).toBeLessThanOrEqual(10);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('x');
  await page.mouse.click(point.x, point.y);
  expect(await lane(page, 0)).toHaveLength(3001);

  // The canvases stay while the zoom goes through all sizes.
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('.tl-lanes canvas')) (el as HTMLElement).dataset['old'] = '1';
  });
  await page.keyboard.down('Control');
  for (let i = 0; i < 24; i++) await page.mouse.wheel(0, -120);
  await page.keyboard.up('Control');
  await expect.poll(() => getZoom(page)).toBeGreaterThan(1);
  await expect(page.locator('.tl-lanes canvas[data-old]')).toHaveCount(4);
  expect(await editor.clips(0).count()).toBeLessThan(100);
});
