import { describe, expect, it } from 'vitest';
import type { Damage } from '../../src/core/contracts';
import { ops } from '../../src/core/ops';
import type { Project } from '../../src/core/types';
import { damagedParts, describeDamage } from '../../src/export/damage';
import { exportName } from '../../src/export/names';
import { clipAt, newProject, put } from './helpers';

const both = { video: { codec: 'avc', width: 2, height: 2, bitrate: 1 }, audio: { codec: 'opus', bitrate: 1 } } as const;
const parts = (p: Project, damage: Damage[], from = 0, to = 1000): string[] =>
  damagedParts(p, from, to, both, { damage: (id) => (id === 'film' ? damage : []) }).map((d) => `${d.stream} ${d.from}-${d.to}`);

describe('damaged parts of the timeline', () => {
  const picture: Damage[] = [{ stream: 'picture', from: 4.01, to: 6 }];

  it('are those that a clip in the export uses', () => {
    // 25 frames per second; the clip begins 2 s into the file, at frame 50.
    const p = put(newProject(), 'film', 'V1', 50, 200, 50);
    expect(p.settings.fps).toEqual({ num: 25, den: 1 });
    expect(parts(p, picture)).toEqual(['picture 100-150']);
    expect(parts(p, picture, 0, 100)).toEqual([]);
    expect(parts(p, picture, 120, 130)).toEqual(['picture 120-130']);
    expect(parts(p, [{ stream: 'sound', from: 9, to: Infinity }])).toEqual(['sound 225-250']);
  });

  it('are gone once the user has cut out what the message says', () => {
    let p = put(newProject(), 'film', 'V1', 0, 250);
    const [part] = damagedParts(p, 0, 250, both, { damage: () => picture });
    expect(describeDamage(p, [part!])).toContain('“film.mp4” from 00:00:04:00 to 00:00:06:00');
    p = ops.splitAt(p, { frame: part!.from });
    p = ops.splitAt(p, { frame: part!.to });
    p = ops.deleteClips(p, { ids: [clipAt(p, 'V1', 1).id], ripple: true });
    expect(parts(p, picture)).toEqual([]);
    expect(describeDamage(p, [])).toBeNull();
  });
});

describe('exportName', () => {
  it('never gives the name of a file in the project', () => {
    const p = newProject();
    expect(exportName(ops.rename(p, 'My/film?'), 'mp4')).toBe('My film.mp4');
    expect(exportName(ops.rename(p, 'Film'), 'mp4')).toBe('Film export.mp4');
    expect(exportName(ops.rename(p, 'film'), 'webm')).toBe('film.webm');
  });
});
