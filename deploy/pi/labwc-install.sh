#!/bin/sh
# Installs the wall's labwc settings (deploy/pi/labwc-rc.xml, copied to /tmp/labwc-rc.xml first) for the desktop user,
# with the touch mapped to the screen's own output, and reloads labwc. Runs ON the Pi, as the desktop user:
#   scp deploy/pi/labwc-rc.xml deploy/pi/labwc-install.sh pi:/tmp/ && ssh pi 'sh /tmp/labwc-install.sh'
# Keeps the file it replaces as ~/.config/labwc/rc.xml.before-install. Undo:
#   ssh pi 'cp -a ~/.config/labwc/rc.xml.before-install ~/.config/labwc/rc.xml && pkill -HUP -x labwc'
set -eu
src=/tmp/labwc-rc.xml
dest="$HOME/.config/labwc/rc.xml"
[ -s "$src" ] || { echo "labwc-install: $src is missing or empty" >&2; exit 1; }
# The first enabled output, as wlr-randr names it (the wall has one screen). Needs the desktop session's Wayland.
export WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-0}" XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
out=$(wlr-randr | awk '/^[^ \t]/ { name = $1 } /^[ \t]+Enabled: yes/ { print name; exit }')
case "$out" in
  ""|*[!A-Za-z0-9_-]*) echo "labwc-install: could not read the screen's output name (got '$out')" >&2; exit 1 ;;
esac
sed -i "s/mapToOutput=\"[^\"]*\"/mapToOutput=\"$out\"/" "$src"
python3 -c 'import sys, xml.etree.ElementTree as E; E.parse(sys.argv[1])' "$src"
mkdir -p "$(dirname "$dest")"
[ -e "$dest" ] && cp -a "$dest" "$dest.before-install"
mv "$src" "$dest"
pkill -HUP -x labwc
echo "labwc-install: installed, touch mapped to $out, labwc reloaded"
