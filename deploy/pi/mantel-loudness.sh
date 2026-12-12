#!/usr/bin/env bash
# The wall's loudness stage (David, 2026-12-08: "is there a way to amplify the sound for all apps"). A compressor
# (quiet sound such as film dialogue comes up, loud sound is held back), then makeup gain, then a limiter that never
# lets the result past full scale, in front of the wall's sound output, so the wall gets louder without crackling.
#
# How it attaches (second version, 2026-12-08): a WirePlumber 0.5 "smart filter". The filter runs as its own small
# PipeWire process (user service mantel-loudness.service, `pipewire -c mantel-loudness.conf`, as PipeWire's own
# filter-chain.service does), and WirePlumber links every app that plays to the default output through it. The
# default output stays the HDMI output and PipeWire itself is never restarted, so turning it on or off never pulls
# the sound out from under a browser that is playing. The first version restarted PipeWire and made the filter the
# default output; on the Pi WirePlumber dropped the filter after startup and Plex's video stuttered.
#
# Run it on the Pi as the desktop user (the one that runs mantel-screen.service). Needs the Debian package
# swh-plugins (the SC4 compressor and the Fast Lookahead limiter, LADSPA): sudo apt install swh-plugins
#
# Usage: bash mantel-loudness.sh on       install and start the filter (again, with new settings, when it runs)
#        bash mantel-loudness.sh off      stop and remove it; apps play straight to the output again
#        bash mantel-loudness.sh status   say whether it runs, what plays through it, and the volume
#
# Tuning: set any of these on the command line, e.g. MAKEUP_DB=10 bash mantel-loudness.sh on. THRESHOLD_DB: where the
# compressor starts (-30 to 0). RATIO: how hard it holds back loud sound above that (1 to 20). MAKEUP_DB: how much
# everything comes up afterwards (0 to 24). LIMIT_DB: the ceiling (-20 to 0). Nothing here needs sudo.
set -euo pipefail

THRESHOLD_DB="${THRESHOLD_DB:--20}"
RATIO="${RATIO:-4}"
MAKEUP_DB="${MAKEUP_DB:-8}"
LIMIT_DB="${LIMIT_DB:--1}"

NAME="mantel_loudness"
CONF="$HOME/.config/pipewire/mantel-loudness.conf"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT="$UNIT_DIR/mantel-loudness.service"
# The first version's file: loaded into PipeWire itself, so removing it needs a PipeWire restart.
OLD_CONF="$HOME/.config/pipewire/pipewire.conf.d/mantel-loudness.conf"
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

# From PipeWire's own list (pw-dump), one "kind<TAB>id<TAB>name" per line: "sink" for the filter's sink half,
# "from" for each app linked into it, "to" for each output its other half is linked to.
graph() {
  pw-dump 2>/dev/null | python3 -I -c 'import json, sys
name = sys.argv[1]
objs = json.loads(sys.stdin.read() or "[]")
nodes = {}
for o in objs:
    p = ((o.get("info") or {}).get("props") or {})
    if o.get("type") == "PipeWire:Interface:Node" and isinstance(p.get("node.name"), str):
        nodes[o["id"]] = p
links = set()
for o in objs:
    if o.get("type") == "PipeWire:Interface:Link":
        i = o.get("info") or {}
        links.add((i.get("output-node-id"), i.get("input-node-id")))
for i, p in nodes.items():
    if p["node.name"] == name:
        print("sink", i, name, sep="\t")
        for a, b in sorted(links, key=str):
            if b == i and a in nodes:
                print("from", a, nodes[a].get("application.name") or nodes[a]["node.name"], sep="\t")
    if p["node.name"] == name + ".output":
        for a, b in sorted(links, key=str):
            if a == i and b in nodes:
                print("to", b, nodes[b]["node.name"], sep="\t")' "$NAME"
}

sink_id() { graph | awk -F'\t' '$1 == "sink" { print $2; exit }'; }

wait_for_sink() { # its id once PipeWire lists it (up to 15 s), or stop
  local id=""
  for _ in $(seq 1 30); do id="$(sink_id)"; [ -n "$id" ] && { echo "$id"; return 0; }; sleep 0.5; done
  die "the filter did not start (journalctl --user -u mantel-loudness.service); run: bash $0 off"
}

# The first version, if it is still there: take it out (this one time PipeWire restarts).
drop_old() {
  if [ -f "$OLD_CONF" ]; then
    rm -f "$OLD_CONF"
    systemctl --user restart pipewire pipewire-pulse wireplumber
    say "removed the first version's filter (sound restarted once)"
    sleep 2
  fi
}

cmd="${1:-status}"
# It only works where PipeWire runs: on the Pi, not on the Mac it is copied from (2026-12-12, run on the Mac by
# mistake, it printed a Python traceback and "output volume: unknown").
command -v pw-dump >/dev/null 2>&1 && command -v wpctl >/dev/null 2>&1 \
  || die "no PipeWire here; run it on the Pi: scp deploy/pi/mantel-loudness.sh pi:/tmp/ && ssh pi 'bash /tmp/mantel-loudness.sh ${1:-status}'"
case "$cmd" in
  on)
    num THRESHOLD_DB "$THRESHOLD_DB" -30 0
    num RATIO "$RATIO" 1 20
    num MAKEUP_DB "$MAKEUP_DB" 0 24
    num LIMIT_DB "$LIMIT_DB" -20 0
    [ -f "$COMP" ] && [ -f "$LIMITER" ] || die "the plugins are missing; first run: sudo apt install swh-plugins"
    wpctl status 2>/dev/null | grep -q "Filters:" \
      || die "this WirePlumber has no smart filters (needs 0.5 or newer: wireplumber --version)"
    drop_old
    mkdir -p "$(dirname "$CONF")" "$UNIT_DIR"
    tmp="$(mktemp "$(dirname "$CONF")/.mantel-loudness.XXXXXX")"
    cat > "$tmp" <<EOF
# Written by Mantel's deploy/pi/mantel-loudness.sh; run by mantel-loudness.service. Remove with: mantel-loudness.sh off
context.properties = {
  log.level = 0
}
context.spa-libs = {
  audio.convert.* = audioconvert/libspa-audioconvert
  support.*       = support/libspa-support
}
context.modules = [
  { name = libpipewire-module-rt args = { } flags = [ ifexists nofail ] }
  { name = libpipewire-module-protocol-native }
  { name = libpipewire-module-client-node }
  { name = libpipewire-module-adapter }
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
        # WirePlumber 0.5 puts it between every app and the default output by itself.
        filter.smart = true
        filter.smart.name = "$NAME"
      }
      playback.props = {
        node.name = "$NAME.output"
        node.passive = true
        audio.channels = 2
        audio.position = [ FL FR ]
      }
    }
  }
]
EOF
    mv -f "$tmp" "$CONF"
    cat > "$UNIT" <<'EOF'
# Written by Mantel's deploy/pi/mantel-loudness.sh. Remove with: mantel-loudness.sh off
[Unit]
Description=Mantel loudness (compressor and limiter in front of the wall's sound)
After=pipewire.service wireplumber.service
BindsTo=pipewire.service

[Service]
Type=simple
ExecStart=/usr/bin/pipewire -c mantel-loudness.conf
Restart=on-failure
Slice=session.slice

[Install]
WantedBy=pipewire.service
EOF
    systemctl --user daemon-reload
    systemctl --user enable mantel-loudness.service >/dev/null 2>&1
    systemctl --user restart mantel-loudness.service
    say "threshold $THRESHOLD_DB dB, ratio $RATIO, makeup $MAKEUP_DB dB, limit $LIMIT_DB dB"
    id="$(wait_for_sink)"
    wpctl set-volume "$id" 1.0
    sleep 1
    to="$(graph | awk -F'\t' '$1 == "to" { print $3 }' | sort -u | paste -sd, -)"
    say "on; plays into ${to:-nothing yet (it links once something plays)}"
    ;;
  off)
    drop_old
    if [ -f "$UNIT" ] || [ -f "$CONF" ]; then
      systemctl --user disable --now mantel-loudness.service >/dev/null 2>&1 || true
      rm -f "$UNIT" "$CONF"
      systemctl --user daemon-reload
      say "off"
    else
      say "already off"
    fi
    ;;
  status)
    if [ -n "$(sink_id)" ]; then
      say "on"
      graph | awk -F'\t' '$1 == "from" { print "loudness:   from " $3 } $1 == "to" { print "loudness:   to " $3 }'
    elif [ -f "$UNIT" ]; then say "installed but not running (journalctl --user -u mantel-loudness.service)"
    else say "off"; fi
    if [ -f "$OLD_CONF" ]; then say "the first version's file is still there; run: bash $0 off"; fi
    say "output volume: $(wpctl get-volume @DEFAULT_AUDIO_SINK@ 2>/dev/null || echo unknown)"
    ;;
  *) die "usage: bash $0 on|off|status" ;;
esac
