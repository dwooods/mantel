#!/usr/bin/env bash
# Copy this repo's build to the Pi and restart the panel's server.
#
#   npm run deploy:pi
#
# Rules kept here:
# - It always works from this repo, wherever it is started from.
# - It refuses to copy anything that is not Mantel's own build.
# - On the Pi it replaces the two folders whole. Copying over the old ones leaves stray files behind.
# - It ends by printing whether the service is running, then runs the read-only smoke check on the Pi
#   (dist/smoke.js: GET only, to the Pi's own server; see that file). A failed check fails the deploy.
#
# The Pi is reached as the ssh host "pi" (set it in ~/.ssh/config), or MANTEL_PI_HOST.
set -euo pipefail

host="${MANTEL_PI_HOST:-pi}"
case "$host" in
  -* | *[!A-Za-z0-9._@-]*) echo "deploy-pi: MANTEL_PI_HOST is not a host name" >&2; exit 64 ;;
esac

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

grep -q '"name": "mantel"' package.json || { echo "deploy-pi: $root is not the Mantel repo; nothing copied" >&2; exit 1; }

npm run build

for f in dist/server.js dist/photo-sync-cli.js dist/week.js dist/smoke.js public/index.html public/panel.mjs ring/package.json ring/package-lock.json; do
  [ -f "$f" ] || { echo "deploy-pi: $f is missing, so this is not Mantel's build; nothing copied" >&2; exit 1; }
done
grep -q "MediaLibrary" dist/server.js || { echo "deploy-pi: dist/server.js is not Mantel's server; nothing copied" >&2; exit 1; }

echo "deploy-pi: copying $root to $host"
ssh "$host" 'rm -rf /tmp/mantel-new && mkdir -p /tmp/mantel-new/ring'
scp -q -r dist public "$host:/tmp/mantel-new/"
# The doorbell service's one dependency, by its lockfile only (installed on the Pi below, where the doorbell is set up).
scp -q ring/package.json ring/package-lock.json "$host:/tmp/mantel-new/ring/"
# One sudo prompt. Every step must succeed before the next; the old folders go only once the new ones are on the Pi.
ssh -t "$host" 'set -e
  test -f /tmp/mantel-new/dist/photo-sync-cli.js && test -f /tmp/mantel-new/public/panel.mjs
  sudo rm -rf /opt/mantel/dist /opt/mantel/public
  sudo cp -r /tmp/mantel-new/dist /tmp/mantel-new/public /opt/mantel/
  # The doorbell (docs/runbook.md, "Doorbell: set up"): only on a Pi where /opt/mantel/ring exists. ring-client-api is
  # installed from the lockfile (checksums) with no install scripts, and only when the lockfile changed.
  if [ -d /opt/mantel/ring ]; then
    if ! cmp -s /tmp/mantel-new/ring/package-lock.json /opt/mantel/ring/package-lock.json; then
      sudo cp /tmp/mantel-new/ring/package.json /tmp/mantel-new/ring/package-lock.json /opt/mantel/ring/
      sudo npm ci --prefix /opt/mantel/ring --omit=dev --ignore-scripts --no-audit --no-fund
    fi
    if systemctl is-enabled --quiet mantel-ring.service 2>/dev/null; then
      sudo systemctl restart mantel-ring.service
      echo "doorbell service: $(systemctl is-active mantel-ring.service)"
    fi
  else
    echo "doorbell: not set up"
  fi
  rm -rf /tmp/mantel-new
  sudo systemctl restart mantel-screensaver.service
  sleep 3
  echo "service: $(systemctl is-active mantel-screensaver.service)"
  echo "files in dist: $(ls /opt/mantel/dist | wc -l)"
  # The screen service runs in the desktop session (docs/runbook.md, "Screen off at night"); new code needs a restart.
  if systemctl --user is-enabled --quiet mantel-screen.service 2>/dev/null; then
    systemctl --user restart mantel-screen.service; sleep 1
    echo "screen service: $(systemctl --user is-active mantel-screen.service)"
  else
    echo "screen service: not installed (the dark screen stays a black page)"
  fi
  # Ring alerts (docs/runbook.md, "Doorbell: ring alerts"): a desktop-user service; restarting it reopens the Ring browser.
  if systemctl --user is-enabled --quiet mantel-ring-alerts.service 2>/dev/null; then
    systemctl --user restart mantel-ring-alerts.service; sleep 1
    echo "ring alerts: $(systemctl --user is-active mantel-ring-alerts.service)"
  fi
  port=$(sudo sed -n "s/^SCREENSAVER_PORT=\([0-9][0-9]*\)$/\1/p" /etc/mantel-screensaver.env 2>/dev/null | tail -n 1)
  SCREENSAVER_PORT="${port:-8787}" node /opt/mantel/dist/smoke.js'
echo "deploy-pi: done. The wall reloads itself within about a minute (not while a sheet is open)."
