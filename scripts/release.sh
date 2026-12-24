#!/bin/sh
# Makes a release: sets the version everywhere, commits, tags and pushes. GitHub then tests the tag and publishes it.
#   scripts/release.sh 0.2.0
# Write the changes under "Unreleased" in CHANGELOG.md first.
set -eu
version=${1:?"Usage: scripts/release.sh VERSION, for example 0.2.0"}
cd "$(dirname "$0")/.."
stop() { echo "$1" >&2; exit 1; }

echo "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || stop "The version must look like 1.2.3"
[ "$(git branch --show-current)" = main ] || stop "Releases are made from main"
[ -z "$(git status --porcelain)" ] || stop "Commit or remove your changes first"
git fetch --quiet --tags origin
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || stop "main is not the same as on GitHub"
if git rev-parse --quiet --verify "refs/tags/v$version" > /dev/null; then stop "v$version exists already"; fi

node scripts/changelog.mjs release "$version" "$(date +%F)"
npm version --no-git-tag-version "$version" > /dev/null
npm test
npm run build
git commit --quiet --message "Release $version" CHANGELOG.md package.json package-lock.json
git tag --annotate "v$version" --message "vidr editor $version"
git push --quiet --atomic origin main "v$version"
echo "Released $version. GitHub publishes it when its tests pass."
