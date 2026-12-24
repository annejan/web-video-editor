import { describe, expect, it } from 'vitest';
import { readBundle, withAssetIds } from '../../src/bundle/open';
import { safeName, safeNames } from '../../src/bundle/names';
import { usedAssets, withoutUnused } from '../../src/bundle/save';
import type { Project } from '../../src/core/types';
import { toFile } from '../../src/persist/files';
import { validateProject } from '../../src/persist/validate';
import { ASSETS, newProject, put } from './helpers';
import { made, type MadeEntry, zipped } from './zip-files';

const bytes = (text: string): number => new TextEncoder().encode(text).length;

describe('names of files in a bundle', () => {
  it('leaves ordinary names alone', () => {
    for (const name of ['clip.mp4', 'Vakantie 2026 (2).MOV', 'Café 東京 🎬.webm', 'no extension', 'a.b.c', 'console.mp4', '-x.wav']) expect(safeName(name)).toBe(name);
  });

  it('makes others fit for every system', () => {
    const cases: [string, string][] = [
      ['a/b\\c:d.mp4', 'a_b_c_d.mp4'], ['../../etc/passwd', '_.._etc_passwd'], ['line\nbreak\0.wav', 'line_break_.wav'], ['what?*.png', 'what_.png'],
      ['CON', '_CON'], ['nul.mp4', '_nul.mp4'], ['com1.tar.gz', '_com1.tar.gz'], ['LPT¹.txt', '_LPT¹.txt'], ['.hidden', 'hidden'], ['dots...', 'dots'], ['  ', 'file'],
      ['', 'file'], ['gpj\u202e4pm.exe', 'gpj_4pm.exe'], ['half \ud83d.mp4', 'half \ufffd.mp4'],
    ];
    for (const [name, safe] of cases) expect(safeName(name)).toBe(safe);
  });

  it('shortens at whole characters and keeps the extension', () => {
    const long = safeName(`${'👩‍👩‍👧‍👦'.repeat(100)}.mp4`);
    expect(bytes(long)).toBeLessThanOrEqual(140);
    expect(long).toMatch(/^(👩‍👩‍👧‍👦)+\.mp4$/u);
    expect(bytes(safeName('x'.repeat(5000)))).toBe(140);
    expect(bytes(safeName(`x.${'y'.repeat(500)}`))).toBe(140);
  });

  it('gives every file a name of its own, whatever the system thinks is the same', () => {
    expect(safeNames(['a.mp4', 'A.MP4', 'a.mp4', 'a (2).mp4', 'é.png', 'e\u0301.png', 'x/y', 'x:y']))
      .toEqual(['a.mp4', 'A (2).MP4', 'a (3).mp4', 'a (2) (2).mp4', 'é.png', 'e\u0301 (2).png', 'x_y', 'x_y (2)']);
    const same = safeNames(Array.from({ length: 5000 }, () => `${'w'.repeat(300)}.mp4`));
    expect(new Set(same).size).toBe(5000);
    expect(Math.max(...same.map(bytes))).toBeLessThanOrEqual(140);
  });
});

const small = (): Project => {
  const p = put(newProject(), 'film', 'V1', 0, 50);
  return { ...p, assets: { film: { ...ASSETS.film, size: 4 }, music: { ...ASSETS.music, size: 5 } } };
};
const json = async (p: Project, files?: Record<string, { path: string; size: number }>): Promise<string> => toFile(p, files).text();
const FILES = { film: { path: 'media/film.mp4', size: 4 }, music: { path: 'media/music.mp3', size: 5 } };
const open = (archive: Uint8Array<ArrayBuffer>) => readBundle(new Blob([archive]));
const found = async (archive: Uint8Array<ArrayBuffer>) => Object.fromEntries([...(await open(archive)).members].map(([id, e]) => [id, e.name]));

describe('finding a project and its files', () => {
  it('reads what was saved, and the project file in it is an ordinary one', async () => {
    const p = small();
    const { project, members } = await open(await zipped({ 'Film.vidr.json': await json(p, FILES), 'media/film.mp4': 'film', 'media/music.mp3': 'music' }));
    expect(project).toEqual(p);
    expect([...members].map(([id, e]) => [id, e.name, e.size])).toEqual([['film', 'media/film.mp4', 4], ['music', 'media/music.mp3', 5]]);
    expect(validateProject(JSON.parse(await json(p, FILES)))).toEqual(p);
  });

  it('finds them in a folder, beside what macOS adds', async () => {
    const content = await json(small(), FILES);
    const archive = made([
      { name: '__MACOSX/Film/._Film.vidr.json', content: 'x' }, { name: 'Film/.DS_Store', content: 'x' }, { name: 'Film/' },
      { name: 'Film/Film.vidr.json', content, method: 8 }, { name: 'Film/media/film.mp4', content: 'film' }, { name: 'Film/media/music.mp3', content: 'music', method: 8 },
    ]);
    expect(await found(archive)).toEqual({ film: 'Film/media/film.mp4', music: 'Film/media/music.mp3' });
  });

  it('finds names with accents after programs that write them in another way', async () => {
    const content = await json(small(), { film: { path: 'media/café.mp4', size: 4 }, music: { path: 'media/Zoë 東.mp3', size: 5 } });
    const old = Buffer.concat([Buffer.from('media/caf'), Buffer.from([0x82]), Buffer.from('.mp4')]);
    const project: MadeEntry = { name: 'p.vidr.json', content };
    expect(Object.keys(await found(made([project, { name: old, content: 'film' }, { name: 'media/Zoe\u0308 東.mp3', content: 'music' }])))).toEqual(['film', 'music']);
    // Two that could be meant: better none than the wrong one.
    const other = Buffer.concat([Buffer.from('media/caf'), Buffer.from([0x8a]), Buffer.from('.mp4')]);
    expect(await found(made([project, { name: old, content: 'film' }, { name: other, content: 'fils' }]))).toEqual({});
  });

  it('takes a project file and media that were put together by hand', async () => {
    const archive = await zipped({ 'p.vidr.json': await json(small()), 'media/film.mp4': 'film' });
    expect(await found(archive)).toEqual({ film: 'media/film.mp4' });
  });

  it('opens without a file that was taken out', async () => {
    expect(await found(await zipped({ 'p.vidr.json': await json(small(), FILES), 'media/music.mp3': 'music' }))).toEqual({ music: 'media/music.mp3' });
  });

  it('refuses what is no project, or more than one', async () => {
    await expect(open(await zipped({ 'readme.txt': 'hello' }))).rejects.toThrow('There is no project in this ZIP file.');
    await expect(open(await zipped({ 'a.vidr.json': '{}', 'b.vidr.json': '{}' }))).rejects.toThrow('more than one project');
    await expect(open(await zipped({ 'a.vidr.json': 'nonsense' }))).rejects.toThrow('readable JSON');
    await expect(open(await zipped({ 'a.vidr.json': '{"version":1}' }))).rejects.toThrow('not a valid project file');
    await expect(open(await zipped({ 'a.vidr.json': '{"version":7,"savedWith":"vidr editor 9.0.0"}' }))).rejects.toThrow('newer version of the editor (vidr editor 9.0.0)');
    for (const files of ['x', [], { film: 'media/film.mp4' }, { film: { path: 1, size: 1 } }, { film: { path: 'a', size: -1 } }]) {
      const content = JSON.stringify({ ...small(), files });
      await expect(open(await zipped({ 'a.vidr.json': content }))).rejects.toThrow('files');
    }
  });
});

describe('the project in a bundle', () => {
  it('has only the files on the timeline when asked', () => {
    const p = small();
    expect([...usedAssets(p)]).toEqual(['film']);
    expect(Object.keys(withoutUnused(p).assets)).toEqual(['film']);
    expect(withoutUnused(withoutUnused(p)).tracks).toBe(p.tracks);
  });

  it('can get other ids for its assets', () => {
    const p = small();
    const q = withAssetIds(p, new Map([['film', 'other']]));
    expect(Object.keys(q.assets)).toEqual(['other', 'music']);
    expect(validateProject(q)).toEqual(q);
    expect([...usedAssets(q)]).toEqual(['other']);
    expect(withAssetIds(p, new Map())).toBe(p);
  });
});
