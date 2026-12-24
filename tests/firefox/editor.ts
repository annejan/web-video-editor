import { copyFile, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import type { Project } from '../../src/core/types';
import { type Colour, colourName } from '../e2e/fixture';
import { decodePng, mediaPath, type Rgb } from '../e2e/media';
import type { Box, Point, Tab } from './tab';

/** Something on the page, by its role and name. A text stands for the whole name. */
export interface Target {
  role: keyof typeof ROLES;
  name: string | RegExp;
  /** Name of the region or dialog around it. */
  within?: string;
}

const ROLES = {
  button: 'button',
  checkbox: 'input[type=checkbox]',
  combobox: 'select',
  dialog: 'dialog[open]',
  listitem: 'li',
  menuitem: '[role=menu] [role^=menuitem]',
  menu: '[role=menubar] [role=menuitem]',
  option: '[role=option]',
  radio: 'input[type=radio], [role=radio]',
  region: '[role=region], section, main, aside',
  slider: 'input[type=range], [role=slider]',
  textbox: 'input[type=text], input[type=search], textarea',
} as const;

/** The editor in Firefox as a person uses it: mouse, keys and what is on the screen. */
export class Editor {
  constructor(readonly tab: Tab, private readonly url: string) {}

  async open(): Promise<void> {
    await this.tab.goto(this.url);
    await this.ready();
  }

  async ready(): Promise<void> {
    await expect.poll(() => this.tab.evaluate(() => document.querySelector('[data-testid=timeline]') !== null)).toBe(true);
  }

  /** Where the thing is, once it can be used and stands still. */
  async place({ role, name, within }: Target): Promise<Box> {
    const wanted = typeof name === 'string' ? { text: name } : { source: name.source };
    let box: Box | null = null;
    await expect.poll(async () => {
      const before = box;
      box = await this.tab.evaluate(findOnPage, ROLES[role], wanted, within ?? null, true);
      return box !== null && before !== null && box.x === before.x && box.y === before.y;
    }, { intervals: [30, 30, 50, 100], message: `${role} ${String(name)}${within ? ` in ${within}` : ''}` }).toBe(true);
    return box!;
  }

  async shows(target: Target): Promise<boolean> {
    const { role, name, within } = target;
    const wanted = typeof name === 'string' ? { text: name } : { source: name.source };
    return (await this.tab.evaluate(findOnPage, ROLES[role], wanted, within ?? null, false)) !== null;
  }

  async click(target: Target): Promise<void> {
    await this.tab.click(middle(await this.place(target)));
  }

  button(name: string | RegExp, within?: string): Promise<void> {
    return this.click({ role: 'button', name, ...(within !== undefined && { within }) });
  }

  async menu(name: string, entry: string | RegExp): Promise<void> {
    await this.click({ role: 'menu', name });
    await this.click({ role: 'menuitem', name: entry });
  }

  /** Types over what is in a field. */
  async fill(name: string, value: string, within = 'Properties'): Promise<void> {
    await this.click({ role: 'textbox', name, within });
    await this.tab.press('Control+a');
    await this.tab.type(value);
    if (name !== 'Text') await this.tab.press('Enter');
  }

  /** Chooses from a list with the keyboard, by the first letters. */
  async choose(name: string, option: string, within: string): Promise<void> {
    await this.place({ role: 'combobox', name, within });
    await this.tab.evaluate((label) => document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!.focus(), name);
    await this.tab.type(option);
    await expect.poll(() => this.tab.evaluate((label) => document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!.selectedOptions[0]!.label, name))
      .toBe(option);
    // Without the focus the letters after the first one would have been shortcuts.
    expect(await this.tab.evaluate((label) => document.activeElement?.getAttribute('aria-label') === label, name)).toBe(true);
    await this.tab.press('Enter');
  }

  text(region: string): Promise<string> {
    return this.tab.evaluate((label) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)?.innerText ?? '', region);
  }

  async import(...names: string[]): Promise<void> {
    await this.tab.chooseFiles(() => this.button('Import', 'Project bin'), names.map(mediaPath));
  }

  /** Imports rgb.mp4 and gives the project its size and frame rate: 640 × 360 at 30. */
  async importRgb(): Promise<void> {
    await this.import('rgb.mp4');
    await this.button(/^Use 640 × 360, 30 fps/);
    await expect.poll(async () => (await this.project()).settings.fps.num).toBe(30);
  }

  /** Where a frame is on the screen, on a lane counted from the top: V2, V1, A1, A2. */
  async at(lane: number, frame: number): Promise<Point> {
    const { x, y, height } = await this.byTestId(`track-${lane}`);
    const zoom = await this.tab.evaluate(() => window.__vidr.store.getState().zoom);
    return { x: x + frame * zoom, y: y + height * 0.6 };
  }

  async fit(): Promise<void> {
    await this.tab.click(middle(await this.byTestId('zoom-fit')));
  }

  async byTestId(id: string): Promise<Box> {
    return (await this.tab.evaluate((testId) => {
      const { x, y, width, height } = document.querySelector(`[data-testid="${testId}"]`)!.getBoundingClientRect();
      return { x, y, width, height };
    }, id));
  }

  /** Puts a file from the bin at the playhead, on V1. */
  async insert(name: string): Promise<void> {
    const { x, y, width, height } = await this.place({ role: 'option', name: new RegExp(name), within: 'Project bin' });
    await this.tab.click({ x: x + width / 2, y: y + height / 2 }, 2);
    await expect.poll(() => this.text('Clip monitor')).toContain(name);
    await this.tab.press('b');
  }

  async select(lane: number, frame: number): Promise<void> {
    await this.fit();
    await this.tab.click(await this.at(lane, frame));
    await expect.poll(() => this.tab.evaluate(() => window.__vidr.store.getState().selection.length)).toBeGreaterThan(0);
  }

  async seek(frame: number): Promise<void> {
    await this.fill('Position', String(frame), 'Project monitor');
    await expect.poll(() => this.playhead()).toBe(frame);
  }

  playhead(): Promise<number> {
    return this.tab.evaluate(() => window.__vidr.store.getState().playhead);
  }

  project(): Promise<Project> {
    return this.tab.evaluate(() => window.__vidr.store.getState().project);
  }

  /** Track, start and duration of every clip. */
  async layout(): Promise<[string, number, number][]> {
    const { tracks } = await this.project();
    return tracks.flatMap((t) => t.clips.map((c): [string, number, number] => [t.name, c.start, c.duration]));
  }

  /** The colour on the screen in the project monitor, at shares of its width and height. */
  async colour(x = 0.05, y = 0.1): Promise<Rgb> {
    return (await this.colours([[x, y]]))[0]!;
  }

  async colours(points: readonly (readonly [x: number, y: number])[]): Promise<Rgb[]> {
    const box = await this.tab.evaluate(() => {
      const b = document.querySelector('[aria-label="Project monitor"] canvas[role=img]')!.getBoundingClientRect();
      return { x: Math.ceil(b.x), y: Math.ceil(b.y), width: Math.floor(b.width) - 1, height: Math.floor(b.height) - 1 };
    });
    const at = await decodePng(await this.tab.screenshot(box), box.width, box.height);
    return points.map(([x, y]) => at(x, y));
  }

  async expectColour(name: Colour, x?: number, y?: number): Promise<void> {
    await expect.poll(async () => colourName(await this.colour(x, y)), { message: `colour at frame ${await this.playhead()}` }).toBe(name);
  }

  /** The file that `start` makes Firefox save, moved to `to`. */
  async download(start: () => Promise<unknown>, to: (name: string) => string): Promise<string> {
    const { downloads } = this.tab.firefox;
    const list = async (): Promise<string[]> => readdir(downloads).catch(() => []);
    const before = new Set(await list());
    await start();
    let name = '';
    await expect.poll(async () => {
      const files = (await list()).filter((file) => !before.has(file));
      // An empty file holds the place until the partial one is complete.
      name = files.find((file) => !file.endsWith('.part')) ?? '';
      return name !== '' && files.length === 1 && (await stat(path.join(downloads, name))).size > 0;
    }, { message: 'a finished download' }).toBe(true);
    const target = to(name);
    await copyFile(path.join(downloads, name), target);
    await rm(path.join(downloads, name));
    return target;
  }
}

export const middle = ({ x, y, width, height }: Box): Point => ({ x: x + width / 2, y: y + height / 2 });

/**
 * Runs in the page. Null while there is no such element or, for `usable`, while something else lies over its middle.
 */
function findOnPage(selector: string, wanted: { text: string } | { source: string }, within: string | null, usable: boolean): Box | null {
  const clean = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim();
  const nameOf = (e: Element): string => {
    const labelledBy = e.getAttribute('aria-labelledby');
    const labels = (e as HTMLInputElement).labels;
    return clean(e.getAttribute('aria-label') ?? (labelledBy && document.getElementById(labelledBy)?.textContent)
      ?? (labels?.length ? labels[0]!.textContent : e.querySelector('.menu-label')?.textContent ?? e.textContent));
  };
  const fits = (name: string): boolean => ('text' in wanted ? name === wanted.text : new RegExp(wanted.source).test(name));
  const root = within === null ? document : [...document.querySelectorAll('[aria-label], [aria-labelledby]')].find((e) => nameOf(e) === within);
  for (const e of root?.querySelectorAll(selector) ?? []) {
    if (!fits(nameOf(e)) || (e as HTMLButtonElement).disabled) continue;
    if (usable) e.scrollIntoView({ block: 'nearest' });
    const { x, y, width, height } = e.getBoundingClientRect();
    if (width === 0 || height === 0) continue;
    const top = document.elementFromPoint(x + width / 2, y + height / 2);
    if (!usable || (top && (e.contains(top) || top.contains(e) || top.closest('label')?.contains(e)))) return { x, y, width, height };
  }
  return null;
}
