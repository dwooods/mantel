#!/usr/bin/env bash
# Installs the link viewer's ad blocker, uBlock Origin Lite, into the viewer's own extension folder. Run it on the
# Pi as the desktop user (the one that runs mantel-screen.service); it never touches the kiosk's browser.
#
# Where it comes from: the release zip that uBlock Origin publishes on GitHub (github.com/uBlockOrigin/uBOL-home,
# releases), pinned to one version and checked against the SHA-256 below before anything is unpacked. Never "latest":
# a new release is a change in this repo, reviewed like any other.
#
# How to update it: pick a release on that page, download its .chromium.zip, run sha256sum on it, put the version and
# the hash below, commit, then run this script on the Pi again and restart the screen service (docs/runbook.md,
# "The viewer's ad blocker").
#
# Usage: bash viewer-adblock.sh [folder]     (default ~/.config/mantel-viewer-adblock)
# Then set MANTEL_VIEWER_ADBLOCK to that folder in mantel-screen.service.
set -euo pipefail

VERSION="2026.1127.1828"
SHA256="bb9a7ef1babbd981259ef59bd12015462edc32161e6caf05b3c35b42a33108ff"
URL="https://github.com/uBlockOrigin/uBOL-home/releases/download/${VERSION}/uBOLite_${VERSION}.chromium.zip"
DEST="${1:-$HOME/.config/mantel-viewer-adblock}"

case "$DEST" in /*) ;; *) echo "viewer-adblock: the folder must be an absolute path" >&2; exit 2 ;; esac
case "$DEST" in *,*) echo "viewer-adblock: the folder may not contain a comma" >&2; exit 2 ;; esac

if [ -f "$DEST/manifest.json" ] && [ "$(cat "$DEST/.mantel-version" 2>/dev/null)" = "$VERSION" ]; then
  echo "viewer-adblock: $VERSION already installed in $DEST"
  exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL --proto '=https' --tlsv1.2 -o "$tmp/ubol.zip" "$URL"
# Checked before it is unpacked: a different file stops here and the installed one is left as it was.
echo "$SHA256  $tmp/ubol.zip" | sha256sum --check --quiet --strict -
mkdir "$tmp/new"
python3 -I -m zipfile -e "$tmp/ubol.zip" "$tmp/new"
[ -f "$tmp/new/manifest.json" ] || { echo "viewer-adblock: no manifest.json in the release" >&2; exit 1; }
echo "$VERSION" > "$tmp/new/.mantel-version"
chmod -R go-w "$tmp/new"

mkdir -p "$(dirname "$DEST")"
rm -rf "$DEST.new" "$DEST.old"
mv "$tmp/new" "$DEST.new"
[ -e "$DEST" ] && mv "$DEST" "$DEST.old"
mv "$DEST.new" "$DEST"
rm -rf "$DEST.old"
echo "viewer-adblock: installed $VERSION in $DEST; restart the screen service to load it"
