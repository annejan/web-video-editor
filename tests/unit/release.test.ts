import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ops } from '../../src/core/ops';
import { fromFile, toFile } from '../../src/persist';
import { RELEASE, versionText } from '../../src/version';

const read = (name: string): string => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8');
const { version } = JSON.parse(read('package.json')) as { version: string };

it('has one version everywhere', () => {
  expect(RELEASE.version).toBe(version);
  expect(versionText.startsWith(version)).toBe(true);
  expect((JSON.parse(read('package-lock.json')) as { version: string }).version).toBe(version);
  const newest = read('CHANGELOG.md').match(/^## \[(\d+\.\d+\.\d+)\] - \d{4}-\d\d-\d\d$/m)?.[1];
  expect(newest).toBe(version);
});

it('finds the notes of a release', () => {
  const notes = execFileSync('node', ['scripts/changelog.mjs', 'notes', '0.1.0'], { encoding: 'utf8' });
  expect(notes).toMatch(/^The first public version\./);
  expect(notes).not.toContain('## [');
  expect(notes).not.toContain('https://github.com');
});

it('writes the version into project files, and drops it on opening', async () => {
  const project = ops.createProject();
  const file = toFile(project);
  expect(JSON.parse(await file.text())).toMatchObject({ savedWith: `vidr editor ${version}` });
  expect(await fromFile(file)).toEqual(project);
});

it('names the version that made a project it cannot open', async () => {
  const file = new File([JSON.stringify({ version: 2, savedWith: 'vidr editor 9.1.0' })], 'later.vidr.json');
  await expect(fromFile(file)).rejects.toThrow('newer version of the editor (vidr editor 9.1.0)');
});
