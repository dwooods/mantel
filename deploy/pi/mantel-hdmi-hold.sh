#!/bin/bash
# Tells the Pi to treat the wall's monitor as always plugged in (docs/runbook.md, "The wall flashes blue in sleep").
#
# Found 2026-12-14: about 8 seconds after the screen goes off, the monitor drops off HDMI and comes straight back. The
# desktop takes it for a new screen and lights it, Mantel turns it off again, and the wall flashes every 10 seconds
# all night. Writing "on" to the port's status makes the kernel keep the port connected, so nothing comes back as new.
#
#   mantel-hdmi-hold hold      hold every HDMI port that has a monitor now (waits a while for one at boot)
#   mantel-hdmi-hold release   back to normal: the Pi notices the monitor come and go
#
# The trade-off: while held, the Pi does not notice the cable being unplugged or moved. Restart the Pi after moving it.
# The hold does not survive a restart, so mantel-hdmi-hold.service runs this at every boot.
set -u

DRM="${HH_DRM:-/sys/class/drm}"
TRIES="${HH_TRIES:-30}"
PAUSE="${HH_PAUSE:-2}"

hold() {
  local try file port held=0 failed=0
  for ((try = 1; try <= TRIES; try++)); do
    for file in "$DRM"/card*-HDMI-A-*/status; do
      [ -e "$file" ] || continue
      [ "$(cat "$file" 2>/dev/null)" = connected ] || continue
      port=$(basename "$(dirname "$file")")
      if echo on 2>/dev/null >"$file"; then
        echo "hdmi-hold: holding $port as connected"
        held=1
      else
        echo "hdmi-hold: could not hold $port" >&2
        failed=1
      fi
    done
    [ "$failed" = 0 ] || return 1
    [ "$held" = 0 ] || return 0
    [ "$try" = "$TRIES" ] || sleep "$PAUSE"
  done
  echo "hdmi-hold: no monitor found on any HDMI port; nothing held" >&2
  return 1
}

release() {
  local file failed=0
  for file in "$DRM"/card*-HDMI-A-*/status; do
    [ -e "$file" ] || continue
    echo detect 2>/dev/null >"$file" || failed=1
  done
  [ "$failed" = 0 ] || { echo "hdmi-hold: could not release every port" >&2; return 1; }
  echo "hdmi-hold: released"
}

case "${1:-}" in
  hold) hold ;;
  release) release ;;
  *) echo "usage: mantel-hdmi-hold hold|release" >&2; exit 2 ;;
esac
