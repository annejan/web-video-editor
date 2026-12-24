#!/bin/sh
# Ubuntu packages for GitHub's machines. Their mirror can be so slow that a download takes ten minutes, so one job
# fetches the packages and the others get them from GitHub's cache.
#   scripts/ci-packages.sh fetch FOLDER PACKAGE...    puts the packages and what they need in FOLDER
#   scripts/ci-packages.sh install FOLDER PACKAGE...  installs them from there, or from the mirror if that fails
set -eu
action=$1 folder=$2
shift 2
apt() { sudo apt-get -o Acquire::http::Timeout=20 -o Acquire::Retries=5 "$@"; }

case $action in
  fetch)
    if ls "$folder"/*.deb > /dev/null 2>&1; then echo "Already there."; exit 0; fi
    mkdir -p "$folder/partial"
    apt update
    apt install -y --no-install-recommends --download-only -o Dir::Cache::Archives="$(realpath "$folder")" "$@"
    sudo rm -rf "$folder/partial" "$folder/lock"
    sudo chown -R "$(id -u)" "$folder"
    ;;
  install)
    if ls "$folder"/*.deb > /dev/null 2>&1 && sudo dpkg --install "$folder"/*.deb; then exit 0; fi
    echo "Not from the cache, so from the mirror." >&2
    apt update
    apt install -y --fix-broken --no-install-recommends "$@"
    ;;
  *) echo "fetch or install?" >&2; exit 1 ;;
esac
