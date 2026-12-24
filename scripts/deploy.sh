#!/bin/sh
# Builds the editor and copies it to a web server.
#   scripts/deploy.sh user@host:/path/to/site/editor/ [https://site/editor/]
# With the address it also checks that the site serves the new build.
# Files that are no longer part of the build are removed, so the target must be the editor's own folder.
set -eu
url=${2:-}
target=${1:?"Usage: scripts/deploy.sh user@host:/path/to/site/editor/"}
case $target in
  */editor/) ;;
  *) echo "The target must end in /editor/" >&2; exit 1 ;;
esac
cd "$(dirname "$0")/.."
# What is online must be findable again from its version and commit.
[ -z "$(git status --porcelain)" ] || { echo "Commit or remove your changes first" >&2; exit 1; }
npm ci
npm test
npm run build
echo "Deploying $(cat dist/version.json)"
# Pages first point at the new files once those are there.
rsync -rtv --chmod=D755,F644 --exclude=index.html dist/ "$target"
rsync -rtv --chmod=D755,F644 --delete-after dist/ "$target"
if [ -n "$url" ]; then
  curl -fsS "${url%/}/version.json" | cmp - dist/version.json
  curl -fsS "${url%/}/" | cmp - dist/index.html
  echo "$url now serves this build"
fi
