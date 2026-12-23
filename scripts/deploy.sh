#!/bin/sh
# Builds the editor and copies it to a web server.
#   scripts/deploy.sh user@host:/path/to/site/editor/
# Files that are no longer part of the build are removed, so the target must be the editor's own folder.
set -eu
target=${1:?"Usage: scripts/deploy.sh user@host:/path/to/site/editor/"}
case $target in
  */editor/) ;;
  *) echo "The target must end in /editor/" >&2; exit 1 ;;
esac
cd "$(dirname "$0")/.."
npm ci
npm test
npm run build
# Pages first point at the new files once those are there.
rsync -rtv --chmod=D755,F644 --exclude=index.html dist/ "$target"
rsync -rtv --chmod=D755,F644 --delete-after dist/ "$target"
