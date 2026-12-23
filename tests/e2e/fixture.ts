import { expect, test as base, type CDPSession, type Locator, type Page } from '@playwright/test';
import type { Project } from '../../src/core/types';
import { decodePng, mediaPath, type Rgb } from './media';

/** A clip in short form, for comparing. */
export interface ClipFacts {
  track: string;
  name: string;
  start: number;
  duration: number;
  /** Seconds, rounded to 1/1000. */
  sourceIn: number | null;
}

type Point = [x: number, y: number];
type Modifier = 'Shift' | 'Control' | 'Alt';

/** The editor as a person uses it: mouse, keys and what is on the screen. */
export class Editor {
  constructor(readonly page: Page) {}

  async open(): Promise<void> {
    await this.page.goto('./');
    await expect(this.timeline).toBeVisible();
  }

  get timeline(): Locator { return this.page.getByTestId('timeline'); }
  get bin(): Locator { return this.page.getByRole('region', { name: 'Project bin' }); }
  get monitor(): Locator { return this.page.getByRole('region', { name: 'Project monitor' }); }
  get clipMonitor(): Locator { return this.page.getByRole('region', { name: 'Clip monitor' }); }
  get properties(): Locator { return this.page.getByRole('region', { name: 'Properties' }); }
  get picture(): Locator { return this.monitor.getByRole('img', { name: 'Picture at the playhead' }); }
  get messages(): Locator { return this.page.getByRole('region', { name: 'Messages' }); }
  asset(name: string): Locator { return this.bin.getByRole('option').filter({ hasText: name }); }

  /** The clips on one lane, counted from the top: V2, V1, A1, A2 in a new project. */
  clips(lane: number): Locator { return this.page.getByTestId(`track-${lane}`).locator('[data-clip-id]'); }

  async chooseFiles(open: () => Promise<unknown>, files: string[]): Promise<void> {
    const chooser = this.page.waitForEvent('filechooser');
    await open();
    await (await chooser).setFiles(files);
  }

  /** Through the Import button and the browser's file window. */
  async import(...names: string[]): Promise<void> {
    await this.chooseFiles(() => this.bin.getByRole('button', { name: 'Import' }).click(), names.map(mediaPath));
    for (const name of names) await expect(this.asset(name)).toBeVisible();
    await expect(this.bin.getByRole('progressbar')).toHaveCount(0);
  }

  /** Imports rgb.mp4 and gives the project its size and frame rate: 640 × 360 at 30. */
  async importRgb(): Promise<void> {
    await this.import('rgb.mp4');
    await this.messages.getByRole('button', { name: /^Use 640 × 360, 30 fps/ }).click();
    await expect.poll(async () => (await this.project()).settings.fps.num).toBe(30);
  }

  /** Drops files from outside the browser, as the operating system does. */
  async dropFiles(point: { x: number; y: number }, files: string[], modifiers = 0): Promise<void> {
    const cdp: CDPSession = await this.page.context().newCDPSession(this.page);
    const data = { items: [], files, dragOperationsMask: 1 };
    // While files hang over the window the system reports them again and again.
    for (const type of ['dragEnter', 'dragOver', 'dragOver', 'drop'] as const) {
      await cdp.send('Input.dispatchDragEvent', { type, ...point, data, modifiers });
    }
    await cdp.detach();
  }

  async drag(from: { x: number; y: number }, to: { x: number; y: number }, held: Modifier[] = []): Promise<void> {
    const { mouse, keyboard } = this.page;
    await mouse.move(from.x, from.y);
    for (const key of held) await keyboard.down(key);
    await mouse.down();
    await mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await mouse.move(to.x, to.y, { steps: 4 });
    await mouse.up();
    for (const key of held) await keyboard.up(key);
  }

  /** Where a frame is on the screen, on a lane. Fits the timeline first, so that it starts at the left edge. */
  async at(lane: number, frame: number, fit = true): Promise<{ x: number; y: number }> {
    if (fit) await this.fit();
    const box = (await this.page.getByTestId(`track-${lane}`).boundingBox())!;
    const zoom = await this.page.evaluate(() => window.__vidr.store.getState().zoom);
    return { x: box.x + frame * zoom, y: box.y + box.height * 0.6 };
  }

  async fit(): Promise<void> {
    await this.page.getByTestId('zoom-fit').click();
  }

  /** From the bin to a place on the timeline. */
  async place(name: string, lane: number, frame: number, held: Modifier[] = []): Promise<void> {
    const box = (await this.asset(name).boundingBox())!;
    const to = await this.at(lane, frame);
    await this.drag({ x: box.x + 60, y: box.y + box.height / 2 }, to, held);
  }

  async menu(name: string, entry: string | RegExp): Promise<void> {
    await this.page.getByRole('menubar').getByText(name, { exact: true }).click();
    await this.page.getByRole('menu').getByRole('menuitem', { name: entry }).click();
  }

  async seek(frame: number): Promise<void> {
    const field = this.monitor.getByRole('textbox', { name: 'Position' });
    await field.fill(String(frame));
    await field.press('Enter');
    await expect.poll(() => this.playhead()).toBe(frame);
  }

  /** Selects a clip by clicking in its middle. */
  async select(lane: number, index = 0): Promise<void> {
    const box = (await this.clips(lane).nth(index).boundingBox())!;
    await this.page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.6);
    await expect(this.clips(lane).nth(index)).toHaveAttribute('aria-pressed', 'true');
  }

  /** Sets a number in the properties. */
  async setNumber(label: string, value: number): Promise<void> {
    const field = this.properties.getByRole('textbox', { name: `${label}, value`, exact: true });
    await field.fill(String(value));
    await field.press('Enter');
  }

  playhead(): Promise<number> {
    return this.page.evaluate(() => window.__vidr.store.getState().playhead);
  }

  project(): Promise<Project> {
    return this.page.evaluate(() => window.__vidr.store.getState().project);
  }

  async layout(): Promise<ClipFacts[]> {
    const { tracks } = await this.project();
    return tracks.flatMap((t) => t.clips.map((c) => ({
      track: t.name, name: c.name, start: c.start, duration: c.duration,
      sourceIn: c.kind === 'media' ? Math.round(c.sourceIn * 1000) / 1000 : null,
    })));
  }

  /** Colours on the screen inside the project monitor, at shares of its width and height. */
  async colours(points: Point[], picture = this.picture): Promise<Rgb[]> {
    const box = (await picture.boundingBox())!;
    const clip = { x: Math.ceil(box.x), y: Math.ceil(box.y), width: Math.floor(box.width) - 1, height: Math.floor(box.height) - 1 };
    const at = await decodePng(await this.page.screenshot({ clip }), clip.width, clip.height);
    return points.map(([x, y]) => at(x, y));
  }

  async colour(x = 0.2, y = 0.3, picture = this.picture): Promise<Rgb> {
    return (await this.colours([[x, y]], picture))[0]!;
  }

  async expectColour(name: Colour, x = 0.2, y = 0.3, picture = this.picture): Promise<void> {
    await expect.poll(async () => colourName(await this.colour(x, y, picture)), { message: `colour at ${x}, ${y}` }).toBe(name);
  }
}

export type Colour = 'red' | 'lime' | 'blue' | 'black' | 'white' | 'other';

/** The names of the colours in rgb.mp4, with room for what a lossy codec does. */
export function colourName([r, g, b]: Rgb): Colour {
  const near = (v: number, goal: number) => Math.abs(v - goal) <= 16;
  const is = (x: number, y: number, z: number) => near(r, x) && near(g, y) && near(b, z);
  if (is(255, 0, 0)) return 'red';
  if (is(0, 255, 0)) return 'lime';
  if (is(0, 0, 255)) return 'blue';
  if (is(0, 0, 0)) return 'black';
  if (is(255, 255, 255)) return 'white';
  return 'other';
}

/** The browser's own file windows cannot be driven. Without them the editor uses an <input> and a download. */
export function withoutPickers(): void {
  for (const name of ['showOpenFilePicker', 'showSaveFilePicker']) {
    delete (window as unknown as Record<string, unknown>)[name];
    delete (Window.prototype as unknown as Record<string, unknown>)[name];
  }
}

interface Fixtures {
  editor: Editor;
  /** Console errors that a test expects. Anything else fails it. */
  allowedErrors: RegExp[];
  /** Everything that must not happen while a test runs. */
  watch: string[];
}

export const test = base.extend<Fixtures>({
  allowedErrors: async ({}, use) => { await use([]); },
  watch: [async ({ page, context, baseURL, allowedErrors }, use) => {
    const problems: string[] = [];
    const { origin } = new URL(baseURL!);
    context.on('request', (request) => {
      const url = new URL(request.url());
      // blob: is a file the page made itself, for a download.
      if (url.origin !== origin && url.protocol !== 'blob:') problems.push(`request to ${request.url()}`);
    });
    context.on('response', (response) => { if (response.status() >= 400) problems.push(`${response.status()} for ${response.url()}`); });
    context.on('console', (message) => {
      if (message.type() === 'error' || /content security policy|garbage collected without being closed/i.test(message.text())) {
        problems.push(`console: ${message.text()}`);
      }
    });
    page.on('pageerror', (error) => problems.push(`page error: ${error.stack ?? error.message}`));
    page.on('crash', () => problems.push('the page crashed'));
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (e) => console.error(`Content Security Policy: ${e.violatedDirective} ${e.blockedURI}`));
    });
    await page.addInitScript(withoutPickers);
    await use(problems);
    expect(problems.filter((p) => !allowedErrors.some((a) => a.test(p))), 'errors, policy violations and requests elsewhere').toEqual([]);
  }, { auto: true }],
  editor: async ({ page }, use) => {
    const editor = new Editor(page);
    await editor.open();
    await use(editor);
  },
});

export { expect };
