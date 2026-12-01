#!/bin/sh
# Runs on the NAS, as root, from the same Task Scheduler task as the hourly copy, BEFORE the rsync line.
# Deletes the original of a photo that was deleted on the wall (see docs/photo-job.md, "Deleting from the wall").
#
# The Pi writes a list into the share "mantel-requests": one line per photo, "<path under the photo folder><TAB><mtime seconds>".
# This script removes a listed photo only when ALL of these hold:
#   - the marker file is in the share (so the list is really from that share),
#   - the path is plain: no "..", no leading "/", no hidden or empty part, no control characters,
#   - the file is a regular file (not a link) that really sits inside the photo folder,
#   - its extension is an image extension the wall shows,
#   - its modification time still equals the one in the line (a different photo with the same name survives),
#   - fewer than MAX_PER_RUN photos have been deleted in this run (a damaged list cannot empty the folder).
# The removal is permanent: a plain rm does not go to the Synology recycle bin. Every decision is logged.
# Nothing here is ever sent anywhere. Set DRY_RUN=1 to log what would be deleted and delete nothing.

PHOTOS="${PHOTOS:-/volume1/photo/Mantel}"
REQUESTS="${REQUESTS:-/volume1/mantel-requests}"
LOG="${LOG:-/volume1/mantel-requests/delete-log.txt}"
MAX_PER_RUN="${MAX_PER_RUN:-20}"
DRY_RUN="${DRY_RUN:-0}"

log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$LOG" 2>/dev/null; }

[ -f "$REQUESTS/.mantel-requests" ] || exit 0
[ -f "$REQUESTS/delete-requests.txt" ] || exit 0
[ -d "$PHOTOS" ] || { log "photo folder missing; nothing done"; exit 0; }

REAL_PHOTOS=$(cd "$PHOTOS" && pwd -P) || exit 0
TAB=$(printf '\t')
done_count=0
head -n 1 "$REQUESTS/delete-requests.txt" | grep -q '^# mantel delete requests v1$' || { log "unknown request file; nothing done"; exit 0; }

tail -n +2 "$REQUESTS/delete-requests.txt" | while IFS="$TAB" read -r rel want; do
  [ -n "$rel" ] || continue
  if [ "$done_count" -ge "$MAX_PER_RUN" ]; then log "limit of $MAX_PER_RUN reached; the rest wait for the next run"; break; fi
  case "$rel" in
    /*|*..*|.*|*/.*|*//*|*/) log "refused $rel: not a plain path"; continue ;;
  esac
  if printf '%s' "$rel" | LC_ALL=C grep -q '[[:cntrl:]\\]'; then log "refused a path with control characters"; continue; fi
  case "$want" in ''|*[!0-9]*) log "refused $rel: bad time"; continue ;; esac
  lower=$(printf '%s' "$rel" | tr 'A-Z' 'a-z')
  case "$lower" in
    *.jpg|*.jpeg|*.png|*.webp|*.heic|*.heif) ;;
    *) log "refused $rel: not an image"; continue ;;
  esac
  file="$PHOTOS/$rel"
  [ -e "$file" ] || [ -L "$file" ] || continue            # already gone: the normal end of a request
  if [ -L "$file" ] || [ ! -f "$file" ]; then log "refused $rel: not a regular file"; continue; fi
  dir=$(cd "$(dirname "$file")" 2>/dev/null && pwd -P) || { log "refused $rel: folder unreadable"; continue; }
  case "$dir/" in "$REAL_PHOTOS"/*) ;; *) log "refused $rel: outside the photo folder"; continue ;; esac
  have=$(stat -c %Y "$file" 2>/dev/null)
  if [ "$have" != "$want" ]; then log "kept $rel: changed since it was hidden ($have, not $want)"; continue; fi
  if [ "$DRY_RUN" = "1" ]; then log "would delete $rel"; continue; fi
  if rm -f -- "$file"; then
    log "deleted $rel"
    command -v synoindex >/dev/null 2>&1 && synoindex -d "$file" >/dev/null 2>&1
    done_count=$((done_count + 1))
  else
    log "could not delete $rel"
  fi
done
exit 0
