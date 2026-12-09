#!/usr/bin/env bash
# The wall's loudness stage (David, 2026-12-08: "is there a way to amplify the sound for all apps"). It puts a
# PipeWire filter between every app and the monitor's HDMI output: a compressor (quiet sound such as film dialogue
# comes up, loud sound is held back), then makeup gain, then a limiter that never lets the result past full scale,
# so the wall gets louder without crackling. Every app goes through it: Plex, YouTube TV, Spotify, the chimes.
#
# Run it on the Pi as the desktop user (the one that runs mantel-screen.service). Needs the Debian package
# swh-plugins (the SC4 compressor and the Fast Lookahead limiter, LADSPA): sudo apt install swh-plugins
#
# Usage: bash mantel-loudness.sh on       write the filter, restart sound, make it the default output, both at 100%
#        bash mantel-loudness.sh off      remove the filter, restart sound; the wall plays straight to HDMI again
#        bash mantel-loudness.sh status   say whether it is on, and the volumes
#
# Tuning: set any of these on the command line, e.g. MAKEUP_DB=10 bash mantel-loudness.sh on (running on again
# replaces the filter). THRESHOLD_DB: where the compressor starts (-30 to 0). RATIO: how hard it holds back loud sound
# above that (1 to 20). MAKEUP_DB: how much everything comes up afterwards (0 to 24). LIMIT_DB: the ceiling (-20 to 0).
#
# Sound stops for a second or two while PipeWire restarts. Nothing here needs sudo.
set -euo pipefail

THRESHOLD_DB="${THRESHOLD_DB:--20}"
RATIO="${RATIO:-4}"
MAKEUP_DB="${MAKEUP_DB:-8}"
LIMIT_DB="${LIMIT_DB:--1}"

NAME="mantel_loudness"
DIR="$HOME/.config/pipewire/pipewire.conf.d"
CONF="$DIR/mantel-loudness.conf"
LADSPA="/usr/lib/ladspa"
COMP="$LADSPA/sc4_1882.so"
LIMITER="$LADSPA/fast_lookahead_limiter_1913.so"

say() { echo "loudness: $*"; }
die() { echo "loudness: $*" >&2; exit 1; }

num() { # name value min max: a plain number inside the plugin's range, or stop
  python3 -I -c 'import sys
v = float(sys.argv[2])
if not (float(sys.argv[3]) <= v <= float(sys.argv[4])): raise SystemExit(1)' "$@" 2>/dev/null \
    || die "$1 must be a number from $3 to $4 (got '$2')"
}

# PipeWire's own list of audio sinks, one "id<TAB>node.name" per line.
sinks() {
  pw-dump 2>/dev/null | python3 -I -c 'import json, sys
for o in json.load(sys.stdin):
    p = ((o.get("info") or {}).get("props") or {})
    if p.get("media.class") == "Audio/Sink" and isinstance(p.get("node.name"), str):
        print(o["id"], p["node.name"], sep="\t")'
}

id_of() { sinks | awk -F'\t' -v n="$1" '$2 == n { print $1; exit }'; }

default_sink() { wpctl inspect @DEFAULT_AUDIO_SINK@ 2>/dev/null | sed -n 's/^[ *]*node\.name = "\(.*\)"$/\1/p' | head -n1; }

# The real output the filter feeds: the one it already feeds when it is on, else today's default (the HDMI output).
hardware_sink() {
  if [ -f "$CONF" ]; then
    sed -n 's/^ *target\.object = "\(.*\)"$/\1/p' "$CONF" | head -n1
  else
    local d; d="$(default_sink)"
    if [ "$d" != "$NAME" ]; then echo "$d"; fi
  fi
  return 0
}

restart_sound() { systemctl --user restart pipewire pipewire-pulse wireplumber; }

wait_for() { # node.name: its id once PipeWire lists it (up to 15 s), or stop
  local id=""
  for _ in $(seq 1 30); do id="$(id_of "$1")"; [ -n "$id" ] && { echo "$id"; return 0; }; sleep 0.5; done
  die "$1 did not appear after restarting sound; run: bash $0 off"
}

cmd="${1:-status}"
case "$cmd" in
  on)
    num THRESHOLD_DB "$THRESHOLD_DB" -30 0
    num RATIO "$RATIO" 1 20
    num MAKEUP_DB "$MAKEUP_DB" 0 24
    num LIMIT_DB "$LIMIT_DB" -20 0
    [ -f "$COMP" ] && [ -f "$LIMITER" ] || die "the plugins are missing; first run: sudo apt install swh-plugins"
    target="$(hardware_sink)"
    [ -n "$target" ] || die "can't find the output to feed (wpctl status lists the sinks)"
    case "$target" in *'"'*|*'\'*) die "unexpected output name: $target" ;; esac
    mkdir -p "$DIR"
    tmp="$(mktemp "$DIR/.mantel-loudness.XXXXXX")"
    cat > "$tmp" <<EOF
# Written by Mantel's deploy/pi/mantel-loudness.sh; remove with: bash mantel-loudness.sh off
context.modules = [
  { name = libpipewire-module-filter-chain
    args = {
      node.description = "Mantel loudness"
      media.name = "Mantel loudness"
      filter.graph = {
        nodes = [
          { type = ladspa name = comp plugin = "$COMP" label = sc4
            control = { "RMS/peak" = 0 "Attack time (ms)" = 10 "Release time (ms)" = 300
                        "Threshold level (dB)" = $THRESHOLD_DB "Ratio (1:n)" = $RATIO "Knee radius (dB)" = 6
                        "Makeup gain (dB)" = $MAKEUP_DB } }
          { type = ladspa name = limit plugin = "$LIMITER" label = fastLookaheadLimiter
            control = { "Input gain (dB)" = 0 "Limit (dB)" = $LIMIT_DB "Release time (s)" = 0.1 } }
        ]
        links = [
          { output = "comp:Left output" input = "limit:Input 1" }
          { output = "comp:Right output" input = "limit:Input 2" }
        ]
        inputs = [ "comp:Left input" "comp:Right input" ]
        outputs = [ "limit:Output 1" "limit:Output 2" ]
      }
      capture.props = {
        node.name = "$NAME"
        media.class = Audio/Sink
        audio.channels = 2
        audio.position = [ FL FR ]
      }
      playback.props = {
        node.name = "$NAME.output"
        node.passive = true
        audio.channels = 2
        audio.position = [ FL FR ]
        target.object = "$target"
        node.dont-fallback = true
      }
    }
  }
]
EOF
    mv -f "$tmp" "$CONF"
    say "feeding $target; threshold $THRESHOLD_DB dB, ratio $RATIO, makeup $MAKEUP_DB dB, limit $LIMIT_DB dB"
    restart_sound
    id="$(wait_for "$NAME")"
    hw="$(wait_for "$target")"
    wpctl set-default "$id"
    # A new output starts at WirePlumber's default volume (0.40, about -24 dB): both go to 100%.
    wpctl set-volume "$id" 1.0
    wpctl set-volume "$hw" 1.0
    say "on (default output is now Mantel loudness)"
    ;;
  off)
    target="$(hardware_sink)"
    if [ ! -f "$CONF" ]; then say "already off"; exit 0; fi
    rm -f "$CONF"
    restart_sound
    if [ -n "$target" ]; then
      hw="$(wait_for "$target")"
      wpctl set-default "$hw"
      say "off (default output is $target again)"
    else
      say "off"
    fi
    ;;
  status)
    if [ -f "$CONF" ] && [ -n "$(id_of "$NAME")" ]; then say "on, feeding $(hardware_sink)"
    elif [ -f "$CONF" ]; then say "file present but not running; restart sound or run: bash $0 off"
    else say "off"; fi
    say "default output $(default_sink): $(wpctl get-volume @DEFAULT_AUDIO_SINK@ 2>/dev/null || echo unknown)"
    ;;
  *) die "usage: bash $0 on|off|status" ;;
esac
