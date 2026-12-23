import type { ExportContainer } from '../core/contracts';
import type { Project } from '../core/types';

const UNSAFE = /[\\/:*?"<>|\p{Cc}]+/gu;

/**
 * A file name for the export, after the project. Never the name of a file that the project uses: browsers empty a
 * file as soon as the user has agreed to replace it, before the page hears of it.
 */
export function exportName(project: Project, container: ExportContainer): string {
  const used = new Set(Object.values(project.assets).map((asset) => asset.name.toLowerCase()));
  const base = project.name.replace(UNSAFE, ' ').trim() || 'video';
  for (let i = 0; ; i++) {
    const name = `${base}${i === 0 ? '' : i === 1 ? ' export' : ` export ${i}`}.${container}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}
