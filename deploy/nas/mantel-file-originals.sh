#!/bin/sh
# Runs on the NAS, as root, from the same Task Scheduler task as the hourly copy: after mantel-delete-requests.sh and
# BEFORE the rsync line. Files the full-size photos the family added on a phone (docs/photo-job.md, "Full-size photos").
#
# The Pi puts each one into "originals" in the share "mantel-requests". This script moves it into the photo folder, in a
# folder of its own. The Pi has no access to the photo folder; it sees the photo is there through the hourly copy, reads
# it back whole, and only then does anything delete the copy it came from.
#   - Only names the wall makes (upload-YYYYMMDD-HHMMSS-hhhhhh.jpg or .heic), only regular files, only up to MAX_BYTES,
#     only bytes that start like a JPEG or a HEIC.
#   - Never overwrites: the same photo already there is dropped from the share, a different one is left and logged.
#   - A photo is never half there: it is copied to a hidden name, compared, then renamed.
#   - It deletes nothing from the photo folder.
# "originals-ready" in the share tells the Pi this script is running; without a fresh one no full-size photo is sent.
# Set DRY_RUN=1 to log what would be filed and change nothing.

PHOTOS="${PHOTOS:-/volume1/photo/Mantel}"
REQUESTS="${REQUESTS:-/volume1/mantel-requests}"
LOG="${LOG:-/volume1/mantel-requests/originals-log.txt}"
FOLDER="${FOLDER:-Added on phones}"
MAX_PER_RUN="${MAX_PER_RUN:-300}"
MAX_BYTES="${MAX_BYTES:-31457280}"
DRY_RUN="${DRY_RUN:-0}"
SYNOACL="${SYNOACL:-/usr/syno/bin/synoacltool}"

log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$LOG" 2>/dev/null; }
sum() { sha256sum < "$1" 2>/dev/null; }

[ -f "$REQUESTS/.mantel-requests" ] || exit 0
[ -d "$PHOTOS" ] || { log "photo folder missing; nothing done"; exit 0; }
command -v sha256sum >/dev/null 2>&1 || { log "sha256sum missing; nothing done"; exit 0; }
[ "$DRY_RUN" = "1" ] || touch "$REQUESTS/originals-ready"

IN="$REQUESTS/originals"
OUT="$PHOTOS/$FOLDER"
[ -d "$IN" ] && [ ! -L "$IN" ] || exit 0
if [ -L "$OUT" ] || { [ -e "$OUT" ] && [ ! -d "$OUT" ]; }; then log "$FOLDER is not a plain folder; nothing done"; exit 0; fi

temp=""
trap '[ -z "$temp" ] || rm -f -- "$temp"' EXIT
trap 'exit 1' HUP INT TERM

count=0
for from in "$IN"/upload-*; do
  name=${from##*/}
  printf '%s\n' "$name" | LC_ALL=C grep -Eqx 'upload-[0-9]{8}-[0-9]{6}-[0-9a-f]{6}\.(jpg|heic)' || continue
  if [ -L "$from" ] || [ ! -f "$from" ]; then log "refused $name: not a regular file"; continue; fi
  if [ "$count" -ge "$MAX_PER_RUN" ]; then log "limit of $MAX_PER_RUN reached; the rest wait for the next run"; break; fi
  if [ "$DRY_RUN" = "1" ]; then log "would file $name"; continue; fi

  if [ ! -d "$OUT" ]; then
    mkdir "$OUT" || { log "could not make $FOLDER"; exit 0; }
    chown --reference="$PHOTOS" "$OUT" 2>/dev/null
    [ -x "$SYNOACL" ] && "$SYNOACL" -enforce-inherit "$OUT" >/dev/null 2>&1
  fi
  to="$OUT/$name"
  # Copied first and judged after: what is checked is what is filed, whatever happens to the share meanwhile.
  temp="$OUT/.tmp-original-$$"
  rm -f -- "$temp"
  if ! cp -P -- "$from" "$temp" || [ -L "$temp" ] || [ ! -f "$temp" ]; then log "could not copy $name"; rm -f -- "$temp"; continue; fi
  size=$(stat -c %s "$temp")
  if [ "$size" -lt 16 ] || [ "$size" -gt "$MAX_BYTES" ]; then log "refused $name: $size bytes"; rm -f -- "$temp"; continue; fi
  head=$(od -An -tx1 -N8 "$temp" | tr -d ' \n')
  case "$name:$head" in
    *.jpg:ffd8ff*|*.heic:????????66747970) ;;
    *) log "refused $name: not a photo"; rm -f -- "$temp"; continue ;;
  esac
  if [ -e "$to" ] || [ -L "$to" ]; then
    if [ -f "$to" ] && [ ! -L "$to" ] && [ "$(sum "$to")" = "$(sum "$temp")" ]; then rm -f -- "$from"; log "already had $name"
    else log "kept the $name that was there; the new one waits in the share"; fi
    rm -f -- "$temp"
    continue
  fi
  if [ "$(sum "$from")" != "$(sum "$temp")" ]; then log "could not copy $name whole"; rm -f -- "$temp"; continue; fi
  chown --reference="$PHOTOS" "$temp" 2>/dev/null
  chmod 644 "$temp"
  mv -n -- "$temp" "$to"
  if [ -e "$temp" ] || [ ! -f "$to" ]; then log "could not file $name"; rm -f -- "$temp"; continue; fi
  [ -x "$SYNOACL" ] && "$SYNOACL" -enforce-inherit "$to" >/dev/null 2>&1
  command -v synoindex >/dev/null 2>&1 && synoindex -a "$to" >/dev/null 2>&1
  rm -f -- "$from"
  log "filed $name"
  count=$((count + 1))
done
temp=""
exit 0
