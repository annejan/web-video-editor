// node scripts/changelog.mjs release VERSION DATE   turns "Unreleased" into that version
// node scripts/changelog.mjs notes VERSION          prints the text of one version
import { readFileSync, writeFileSync } from 'node:fs';

const file = new URL('../CHANGELOG.md', import.meta.url);
const text = readFileSync(file, 'utf8');
const [command, version, date] = process.argv.slice(2);

const stop = (message) => {
  console.error(message);
  process.exit(1);
};

/** What stands between the heading of `name` and the next one or the links. */
function section(name) {
  const start = text.indexOf(`## [${name}]`);
  if (start < 0) stop(`CHANGELOG.md has no section for ${name}`);
  const body = text.slice(text.indexOf('\n', start) + 1);
  const end = body.search(/^(## \[|\[[^\]]+\]: )/m);
  return (end < 0 ? body : body.slice(0, end)).trim();
}

if (command === 'notes') {
  console.log(section(version));
} else if (command === 'release') {
  if (!section('Unreleased')) stop('CHANGELOG.md says nothing under "Unreleased"');
  const link = /^\[Unreleased\]: (.*)\/compare\/(v[^.]+\.[^.]+\.[^.]+)\.\.\.HEAD$/m;
  const [, repository, previous] = text.match(link) ?? stop('CHANGELOG.md has no link for "Unreleased"');
  writeFileSync(file, text
    .replace('## [Unreleased]\n', `## [Unreleased]\n\n## [${version}] - ${date}\n`)
    .replace(link, `[Unreleased]: ${repository}/compare/v${version}...HEAD\n[${version}]: ${repository}/compare/${previous}...v${version}`));
} else {
  stop('Use "release VERSION DATE" or "notes VERSION"');
}
