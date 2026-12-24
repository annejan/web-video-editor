import type { Firefox } from './browser';

type Params = Record<string, unknown>;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** The keys that have no character of their own, as WebDriver numbers them. */
const KEYS: Record<string, string> = {
  Shift: '\uE008', Control: '\uE009', Alt: '\uE00A', Enter: '\uE007', Escape: '\uE00C', Tab: '\uE004', Delete: '\uE017',
  Backspace: '\uE003', ArrowLeft: '\uE012', ArrowRight: '\uE014', ArrowUp: '\uE013', ArrowDown: '\uE015', Home: '\uE011', End: '\uE010',
  F1: '\uE031', F10: '\uE03A', Space: ' ',
};
const keyOf = (name: string): string => KEYS[name] ?? name;

/** One tab. Mouse and keys take the way that a person's do; nothing is clicked by script. */
export class Tab {
  readonly firefox: Firefox;
  readonly context: string;

  private constructor(firefox: Firefox, context: string) {
    this.firefox = firefox;
    this.context = context;
  }

  /** Tabs with the same `user` share storage, those with another one do not. */
  static async open(firefox: Firefox, user = 'default', width = 1600, height = 950): Promise<Tab> {
    const { context } = await firefox.send('browsingContext.create', { type: 'tab', userContext: user });
    const tab = new Tab(firefox, context as string);
    await firefox.send('browsingContext.setViewport', { context, viewport: { width, height } });
    return tab;
  }

  private send(method: string, params: Params = {}): Promise<Params> {
    return this.firefox.send(method, { context: this.context, ...params });
  }

  async goto(url: string): Promise<void> {
    await this.send('browsingContext.navigate', { url, wait: 'complete' });
  }

  async reload(): Promise<void> {
    await this.send('browsingContext.reload', { wait: 'complete' });
  }

  async activate(): Promise<void> {
    await this.send('browsingContext.activate');
  }

  async close(): Promise<void> {
    await this.send('browsingContext.close');
  }

  /** Runs a function in the page. Arguments and result go as JSON; the function cannot see anything outside itself. */
  async evaluate<A extends unknown[], R>(fn: (...args: A) => R | Promise<R>, ...args: A): Promise<R> {
    const answer = await this.firefox.send('script.callFunction', {
      functionDeclaration: `async (args) => JSON.stringify(await (${fn.toString()})(...JSON.parse(args)))`,
      arguments: [{ type: 'string', value: JSON.stringify(args) }],
      target: { context: this.context }, awaitPromise: true,
    }) as { type: string; result: { value?: string }; exceptionDetails: { text: string } };
    if (answer.type === 'exception') throw new Error(answer.exceptionDetails.text);
    return (answer.result.value === undefined ? undefined : JSON.parse(answer.result.value)) as R;
  }

  async click({ x, y }: Point, count = 1): Promise<void> {
    await this.mouse([this.move({ x, y }), ...Array.from({ length: count }, () => [press, release]).flat()]);
  }

  /** Presses at the first point, goes to the last one by way of the others, and lets go. */
  async drag(points: Point[], held: string[] = []): Promise<void> {
    const [first, ...rest] = points;
    const steps = rest.flatMap((to, i) => {
      const from = points[i]!;
      return [1, 2, 3, 4].map((n) => this.move({ x: from.x + ((to.x - from.x) * n) / 4, y: from.y + ((to.y - from.y) * n) / 4 }, 16));
    });
    await this.hold(held, () => this.mouse([this.move(first!), press, ...steps, release]));
  }

  async wheel({ x, y }: Point, deltaX: number, deltaY: number, held: string[] = []): Promise<void> {
    const scroll = { type: 'scroll', x: Math.round(x), y: Math.round(y), deltaX, deltaY };
    await this.hold(held, () => this.send('input.performActions', { actions: [{ type: 'wheel', id: 'wheel', actions: [scroll] }] }));
  }

  /** Presses keys together, such as `Control+z`. */
  async press(keys: string): Promise<void> {
    const values = keys.split('+').map(keyOf);
    await this.keys([
      ...values.map((value) => ({ type: 'keyDown', value })), ...values.toReversed().map((value) => ({ type: 'keyUp', value })),
    ]);
  }

  async type(text: string): Promise<void> {
    await this.keys([...text].flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]));
  }

  /** Answers the file window that `open` brings up. */
  async chooseFiles(open: () => Promise<unknown>, files: string[]): Promise<void> {
    const dialog = this.firefox.next('input.fileDialogOpened', (p) => p['context'] === this.context);
    await open();
    const { element, multiple } = await dialog as { element: { sharedId: string }; multiple: boolean };
    if (files.length > 1 && !multiple) throw new Error('This file window takes one file only.');
    await this.send('input.setFiles', { element, files });
  }

  /** What is on the screen, as a PNG. */
  async screenshot(clip?: Box): Promise<Buffer> {
    const { data } = await this.send('browsingContext.captureScreenshot', clip ? { clip: { type: 'box', ...clip } } : {});
    return Buffer.from(data as string, 'base64');
  }

  private move({ x, y }: Point, duration = 0): Params {
    return { type: 'pointerMove', x: Math.round(x), y: Math.round(y), duration };
  }

  private async mouse(actions: Params[]): Promise<void> {
    await this.send('input.performActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }] });
  }

  private async keys(actions: Params[]): Promise<void> {
    await this.send('input.performActions', { actions: [{ type: 'key', id: 'keys', actions }] });
  }

  private async hold(keys: string[], work: () => Promise<unknown>): Promise<void> {
    if (keys.length > 0) await this.keys(keys.map((key) => ({ type: 'keyDown', value: keyOf(key) })));
    await work();
    if (keys.length > 0) await this.keys(keys.map((key) => ({ type: 'keyUp', value: keyOf(key) })));
  }
}

const press: Params = { type: 'pointerDown', button: 0 };
const release: Params = { type: 'pointerUp', button: 0 };
