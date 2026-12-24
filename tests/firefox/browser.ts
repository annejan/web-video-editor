import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * The installed Firefox, driven through WebDriver BiDi. Playwright can only drive a Firefox that it has patched and
 * downloaded itself.
 */

/** Everything else keeps the defaults of a new profile, so that the tests see what users see. */
const PREFERENCES: Record<string, string | number | boolean> = {
  // Presses of keys and buttons by BiDi count as the user's, but playback is also started from scripts.
  'media.autoplay.default': 0,
  // The sound goes to the device as silence.
  'media.volume_scale': '0.0',
  // A microphone that hums, and is there without a question.
  'media.navigator.streams.fake': true,
  'media.navigator.permission.disabled': true,
  // Machines without a graphics card.
  'webgl.force-enabled': true,
  // A page that is not on top would otherwise be slowed down, which matters to the test with two tabs.
  'dom.min_background_timeout_value': 4,
  'browser.shell.checkDefaultBrowser': false,
  'browser.aboutwelcome.enabled': false,
  'browser.download.folderList': 2,
  'browser.download.always_ask_before_handling_new_types': false,
  'browser.startup.page': 0,
  'app.update.enabled': false,
  'app.normandy.enabled': false,
  'datareporting.policy.dataSubmissionEnabled': false,
  'toolkit.telemetry.reportingpolicy.firstRun': false,
  'browser.safebrowsing.downloads.enabled': false,
};

const START_TIMEOUT = 30_000;

type Params = Record<string, unknown>;
type Listener = (params: Params) => void;

export class Firefox {
  private readonly answers = new Map<number, { resolve(result: Params): void; reject(error: Error): void }>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private commands = 0;
  private readonly process: ChildProcess;
  private readonly socket: WebSocket;
  private readonly folder: string;
  readonly downloads: string;

  private constructor(process: ChildProcess, socket: WebSocket, folder: string, downloads: string) {
    this.process = process;
    this.socket = socket;
    this.folder = folder;
    this.downloads = downloads;
    socket.onmessage = ({ data }) => this.receive(JSON.parse(String(data)) as Params);
    socket.onclose = () => {
      for (const { reject } of this.answers.values()) reject(new Error('Firefox closed the connection.'));
      this.answers.clear();
    };
  }

  /** Starts Firefox without windows and with a new profile, which close() removes. */
  static async launch(executable = process.env['FIREFOX'] ?? 'firefox'): Promise<Firefox> {
    const folder = await mkdtemp(path.join(tmpdir(), 'vidr-firefox-'));
    const downloads = path.join(folder, 'downloads');
    const lines = Object.entries({ ...PREFERENCES, 'browser.download.dir': downloads })
      .map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`);
    await writeFile(path.join(folder, 'user.js'), lines.join('\n'));
    const child = spawn(executable, ['--headless', '--no-remote', '--profile', folder, '--remote-debugging-port', '0', 'about:blank'], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    try {
      const socket = await connect(await address(child));
      const firefox = new Firefox(child, socket, folder, downloads);
      // The tests answer file windows themselves.
      await firefox.send('session.new', { capabilities: { alwaysMatch: { unhandledPromptBehavior: { default: 'ignore' } } } });
      return firefox;
    } catch (error) {
      child.kill();
      await rm(folder, { recursive: true, force: true });
      throw error;
    }
  }

  send(method: string, params: Params = {}): Promise<Params> {
    return new Promise((resolve, reject) => {
      const id = ++this.commands;
      this.answers.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  on(event: string, listener: Listener): () => void {
    const known = this.listeners.get(event) ?? new Set();
    this.listeners.set(event, known.add(listener));
    return () => void known.delete(listener);
  }

  /** The next event that passes `test`. Call it before what causes the event. */
  next(event: string, test: (params: Params) => boolean = () => true, timeout = 15_000): Promise<Params> {
    return new Promise((resolve, reject) => {
      const stop = this.on(event, (params) => {
        if (!test(params)) return;
        clearTimeout(timer);
        stop();
        resolve(params);
      });
      const timer = setTimeout(() => {
        stop();
        reject(new Error(`No ${event} within ${timeout / 1000} seconds.`));
      }, timeout);
    });
  }

  async close(): Promise<void> {
    const gone = new Promise<void>((resolve) => { this.process.once('exit', () => resolve()); });
    this.socket.close();
    if (this.process.exitCode === null && this.process.signalCode === null) {
      this.process.kill();
      const timer = setTimeout(() => this.process.kill('SIGKILL'), 5000);
      await gone;
      clearTimeout(timer);
    }
    await rm(this.folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  private receive(message: Params): void {
    if (message['type'] === 'event') {
      for (const listener of [...this.listeners.get(message['method'] as string) ?? []]) listener(message['params'] as Params);
      return;
    }
    const answer = this.answers.get(message['id'] as number);
    this.answers.delete(message['id'] as number);
    if (message['type'] === 'error') answer?.reject(new Error(`${message['error']}: ${message['message']}`));
    else answer?.resolve(message['result'] as Params);
  }
}

/** Firefox chooses a free port itself and names it on its error output. */
function address(child: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(new Error(`Firefox did not start: ${text}`)), START_TIMEOUT);
    const fail = (reason: string): void => {
      clearTimeout(timer);
      reject(new Error(`Firefox did not start: ${reason} ${text}`));
    };
    child.once('error', (error) => fail(error.message));
    child.once('exit', (code) => fail(`it stopped with code ${code}.`));
    // Read to the end of its life: a full pipe would make Firefox wait.
    child.stderr!.on('data', (data: Buffer) => {
      text = (text + data.toString()).slice(-4000);
      const found = /WebDriver BiDi listening on (ws:\/\/\S+)/.exec(text);
      if (!found) return;
      clearTimeout(timer);
      resolve(`${found[1]}/session`);
    });
  });
}

function connect(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.onopen = () => resolve(socket);
    socket.onerror = () => reject(new Error(`No connection to Firefox at ${url}.`));
  });
}
