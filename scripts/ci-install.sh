#!/bin/sh
# Installs Ubuntu packages on GitHub's machines. Their mirror sometimes stops answering, so it gets a time limit and more
# than one chance.
#   scripts/ci-install.sh ffmpeg
set -eu
for attempt in 1 2 3 4; do
  if sudo timeout --kill-after=10 60 apt-get -o Acquire::http::Timeout=15 -o Acquire::Retries=2 update \
    && sudo timeout --kill-after=10 150 apt-get -o Acquire::http::Timeout=15 -o Acquire::Retries=2 install -y --no-install-recommends "$@"; then
    exit 0
  fi
  echo "Attempt $attempt failed." >&2
  sudo dpkg --configure -a || true
  sleep 5
done
exit 1
