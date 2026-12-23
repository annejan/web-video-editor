import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

/** What a build says about itself. The version in package.json is the only place where it is kept. */

const root = path.resolve(import.meta.dirname, '..');

const git = (...args: string[]): string => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};

const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };

export const releaseInfo = {
  version,
  /** Empty when the source did not come from git. */
  commit: git('rev-parse', '--short=7', 'HEAD'),
  /** The day of that commit, so that the same source always gives the same build. */
  date: git('log', '-1', '--format=%cs'),
};

/** The folder of the package that a module belongs to; null for our own source. */
function packageFolder(id: string): string | null {
  const parts = id.replaceAll('\\', '/').split('/node_modules/');
  if (parts.length < 2) return null;
  const names = parts.at(-1)!.split('/');
  const name = names.slice(0, names[0]!.startsWith('@') ? 2 : 1).join('/');
  return [...parts.slice(0, -1), name].join('/node_modules/').replace(/^\0/, '');
}

function licenceOf(folder: string): string {
  const info = JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8')) as {
    name: string; version: string; license?: string; homepage?: string; repository?: string | { url: string };
  };
  const file = readdirSync(folder).find((name) => /^licen[cs]e/i.test(name));
  if (!file) throw new Error(`${info.name} has no licence file. Its licence must be in the build.`);
  const source = (typeof info.repository === 'string' ? info.repository : info.repository?.url)?.replace(/^git\+/, '');
  return [
    `${info.name} ${info.version} (${info.license ?? 'see below'})`,
    `Source: ${source ?? info.homepage ?? `https://www.npmjs.com/package/${info.name}`}`,
    '',
    readFileSync(path.join(folder, file), 'utf8').trim(),
  ].join('\n');
}

/** Adds version.json, licences.txt and the version in the page. */
export function releaseInfoPlugin(): Plugin {
  return {
    name: 'release-info',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { name: 'version', content: releaseInfo.version }, injectTo: 'head' }],
    generateBundle(_options, bundle) {
      const folders = new Set<string>();
      for (const file of Object.values(bundle)) {
        const ids = file.type === 'chunk' ? file.moduleIds : file.originalFileNames.map((name) => path.resolve(root, name));
        for (const id of ids) {
          const folder = packageFolder(id);
          if (folder && existsSync(path.join(folder, 'package.json'))) folders.add(folder);
        }
      }
      const line = `\n\n${'-'.repeat(78)}\n\n`;
      const own = readFileSync(path.join(root, 'LICENSE'), 'utf8').trim();
      this.emitFile({
        type: 'asset', fileName: 'licences.txt',
        source: `${[`vidr editor ${releaseInfo.version}\n\n${own}`, ...[...folders].sort().map(licenceOf)].join(line)}\n`,
      });
      this.emitFile({ type: 'asset', fileName: 'version.json', source: `${JSON.stringify(releaseInfo)}\n` });
    },
  };
}
