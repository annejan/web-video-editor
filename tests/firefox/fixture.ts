import { writeFile } from 'node:fs/promises';
import { expect, test as base } from '@playwright/test';
import { Firefox } from './browser';
import { Editor } from './editor';
import { Tab } from './tab';

interface Fixtures {
  editor: Editor;
  /** Opens the editor in another tab, with the same storage. */
  another: () => Promise<Editor>;
  /** Opens the editor with storage of its own, as on another computer. */
  elsewhere: () => Promise<Editor>;
  /** Console errors that a test expects. Anything else fails it. */
  allowedErrors: RegExp[];
}

export const test = base.extend<Fixtures & { open: (user?: string) => Promise<Editor> }, { firefox: Firefox }>({
  firefox: [async ({}, use) => {
    const firefox = await Firefox.launch();
    await firefox.send('session.subscribe', {
      events: ['log.entryAdded', 'input.fileDialogOpened', 'network.beforeRequestSent', 'network.responseCompleted'],
    });
    await firefox.send('script.addPreloadScript', {
      functionDeclaration: `() => document.addEventListener('securitypolicyviolation', (e) =>
        console.error('Content Security Policy: ' + e.violatedDirective + ' ' + e.blockedURI))`,
    });
    await use(firefox);
    await firefox.close();
  }, { scope: 'worker', timeout: 60_000 }],

  allowedErrors: async ({}, use) => { await use([]); },

  /** Every test has storage of its own, and none of its tabs may report an error or ask for anything elsewhere. */
  open: async ({ firefox, baseURL, allowedErrors }, use, info) => {
    const { userContext } = await firefox.send('browser.createUserContext') as { userContext: string };
    const { origin } = new URL(baseURL!);
    const tabs: Tab[] = [];
    const problems: string[] = [];
    const stop = [
      firefox.on('log.entryAdded', ({ level, text }) => { if (level === 'error') problems.push(`console: ${String(text)}`); }),
      firefox.on('network.beforeRequestSent', ({ context, request }) => {
        const { url } = request as { url: string };
        // What Firefox itself asks for has no tab.
        if (context && !url.startsWith(origin) && !/^(blob|about):/.test(url)) problems.push(`request to ${url}`);
      }),
      firefox.on('network.responseCompleted', ({ context, response }) => {
        const { status, url } = response as { status: number; url: string };
        if (context && status >= 400) problems.push(`${status} for ${url}`);
      }),
    ];
    await use(async (user = userContext) => {
      const tab = await Tab.open(firefox, user);
      tabs.push(tab);
      const editor = new Editor(tab, baseURL!);
      await editor.open();
      return editor;
    });
    if (info.status !== info.expectedStatus) {
      for (const [i, tab] of tabs.entries()) {
        await tab.screenshot().then((png) => writeFile(info.outputPath(`screen-${i + 1}.png`), png)).catch(() => {});
      }
    }
    for (const fn of stop) fn();
    await firefox.send('browser.removeUserContext', { userContext });
    expect(problems.filter((p) => !allowedErrors.some((a) => a.test(p))), 'errors, policy violations and requests elsewhere').toEqual([]);
  },
  editor: async ({ open }, use) => { await use(await open()); },
  another: async ({ open }, use) => { await use(() => open()); },
  elsewhere: async ({ firefox, open }, use) => {
    const users: string[] = [];
    await use(async () => {
      const { userContext } = await firefox.send('browser.createUserContext') as { userContext: string };
      users.push(userContext);
      return open(userContext);
    });
    for (const userContext of users) await firefox.send('browser.removeUserContext', { userContext });
  },
});

export { expect };
