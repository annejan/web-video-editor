import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('every worker is kept from being dropped by Firefox', () => {
  const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((name) => /\.tsx?$/.test(name));
  const lines = files.filter((name) => name !== 'core/keep-worker.ts').flatMap((name) =>
    readFileSync(`src/${name}`, 'utf8').split('\n').map((text) => ({ name, text: text.trim() })));
  const started = lines.filter(({ text }) => text.includes('new Worker('));
  expect(started.length).toBeGreaterThan(4);
  expect(started.filter(({ text }) => !text.includes('keepWorker(new Worker('))).toEqual([]);
  expect(lines.filter(({ text }) => /worker\??\.terminate\(/i.test(text))).toEqual([]);
});
