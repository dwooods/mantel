# Photo job on the Pi

The frame's photos live in a folder on the NAS. The Pi mounts that folder read-only and keeps a local cache of
screen-sized JPEGs, which the screensaver serves. The NAS is optional: a home without one gets its photos from phones
and USB sticks only (see "A home with no NAS"), and the cloud backup keeps an off-site copy of those either way. The cache is why the frame still works from 23:00 to 06:00 when
the NAS is off. Photos that live on the NAS never pass through Cloudflare; only photos the family adds on a phone, at
the wall or from a stick do (see "Cloud backup", "Photos added on a phone" and "Full-size photos").

Placeholders only in this file. The NAS address, account password and any family photo names stay out of the repo.

**Status (2026-11-14):** running on a real Pi 5 (8 GB, Debian 13, ImageMagick 7.1.1, Node 22) against a real NAS.
Checked there, by hand and through the systemd unit: first run converted 6 photos (portrait HEIC and JPEG, all
upright, 1440x1920) in 8 s; a second run did nothing (`unchanged 6`); a photo deleted in the Photos app left the
cache; a landscape HEIC came out 1920x1440 and upright; with the NAS unreachable the run waited about 10 s, logged
`source unavailable`, exited 0 and left the cache alone; an unmounted (empty) share was refused with exit 2 and the
cache survived. The hourly timer is enabled.
The screensaver shows the cache on the real monitor (a smooth crossfade, portrait photos centered on a blurred fill),
and a reboot with nobody touching the Pi came back to the slideshow. One memory reading with the desktop browser
running: 1339 MB used, 6722 MB available of 8062 MB.
Not yet checked: a run unattended across the 23:00 to 06:00 NAS power-off, browser memory growth over hours, Live
Photo clips, very large panoramas, and screen blanking.

## What the job does (`src/photo-sync.ts`)

Each run (hourly, by a timer):

- Reads the mounted share and lists the photos: `.jpg .jpeg .png .webp .heic .heif`. Videos (a Live Photo's `.MOV`
  clip), hidden files, symlinks, and the NAS's own folders (`@eaDir`, `#recycle`, `#snapshot`) are ignored.
- Converts each new or changed photo to a JPEG, longest side at most 1920 px (never enlarged), camera rotation
  applied once, all metadata (including location) removed, written to a hidden temp name and renamed into place,
  so the screensaver never sees a half-written file.
- Names the cached copy after the original plus `.jpg` (`IMG_0001.HEIC` becomes `IMG_0001.HEIC.jpg`), so a HEIC
  and a JPEG with the same name cannot collide. The cached copy carries the source's modified time; a different
  time (newer or older) means convert again.
- **Owns only what it made (2026-11-29).** Other writers share the cache folder: phone uploads (`upload-…`) and USB
  imports (`usb-…`), top-level files. The job never deletes them or their thumbnails, never counts them as strays,
  and never treats them as "the cache has photos" for the empty-share guard below. A NAS photo at the top level whose
  cache name would start with `upload-` or `usb-` is not mirrored (it is logged and skipped), so it can neither
  overwrite one of theirs nor leave a copy that could never be removed. Only the top level counts: a NAS folder named
  `upload-trip` is mirrored as usual.
- Deletes cached copies whose source is gone, and empty folders.
- **Phone uploads (2026-11-29)** are written into the same folder by the screensaver server (`src/upload.ts`, see
  "Photos from a phone" in the README), as `upload-…jpg` with a thumbnail in `.thumbs/`. The server's unit needs
  `ReadWritePaths=/var/lib/mantel/photos` for that; the job and the server both run as `mantel`. This is how a photo deleted in the Synology Photos
  app leaves the frame.
- **Hidden photos (2026-11-30).** Deleting a NAS photo on the wall (a long press on it) cannot just remove the cached
  copy: the job would copy it back within the hour. The server adds the photo's cache name (the path under the folder
  plus `.jpg`, `/` separated) to `.hidden-photos.json` in the cache folder, and the job does not mirror a listed
  name and removes any copy and small copy it finds. A name is dropped from the list when the source no longer lists
  that photo (so a photo deleted on the NAS, then added again, shows), but never on a run whose listing was empty or
  unreadable. A list the job cannot read as a list of names counts as empty. To bring a hidden photo back before
  anything deletes it on the NAS, remove its name from the file as the `mantel` user and run
  `sudo systemctl start mantel-photos.service`. The original stays on the NAS until the NAS deletes it (next item).
- **Deleting the original on the NAS (2026-11-30).** For a hidden NAS photo the job also writes `delete-requests.txt`
  into the share `mantel-requests` (`PHOTO_REQUESTS_DIR`): a header line, then one line per hidden photo still on
  the NAS, `<path under the folder><TAB><modification time in seconds>`. The job writes only if the share holds the
  marker file `.mantel-requests` (an unmounted share is an empty folder on the Pi's own disk), only on a run whose
  listing was real, and rewrites the whole file each run, so a request ends when the original is gone. A failed
  write is logged and never fails the run. `deploy/nas/mantel-delete-requests.sh` on the NAS does the deleting, see
  "Deleting from the wall" below. The time is the guard: a different photo that later takes the same name has a
  different time and is kept.
- **Refuses to delete on a bad listing:** if the share is missing or any folder cannot be read, nothing changes
  (exit 0: the NAS being off is normal). If the share lists no photos while the cache has some, nothing is deleted
  and the job exits 2; an unmounted share looks exactly like that. `--allow-empty` overrides it for the day
  someone really deletes everything.
- A photo that fails to convert keeps its previous cached copy; the job carries on and exits 1.

The decoder is chosen from the file's extension (`heic:` and so on), never from the file's contents.

## Set up the NAS side (Synology DSM 7)

The Pi only reads a mirror. The NAS keeps that mirror current, so the family's phones never touch the Pi.

1. **The photo folder.** A Synology Photos Shared Space folder (`Mantel` here), private, with the family member who
   uploads invited as Manager. Its files live under `/volume1/photo/Mantel`. To keep that person to this one folder,
   open Synology Photos > Settings > Shared Space > Access Permissions, and for the `users` group clear every role
   on the other folders (leave this folder ticked). Deny File Station, SMB and the other DSM apps for her account so
   the Photos app is her only route.
2. **The mirror folder.** Create a shared folder `mantel-frame`. Create a DSM account `mantel-pi` with No Access on
   every share except Read Only on `mantel-frame`, and only SMB allowed under Applications. Every account is in
   `users`, which has Read/Write on `photo`; DSM's rule is No Access beats Read/Write beats Read Only, so set No
   Access on `photo` for the account explicitly.
3. **The copy.** Task Scheduler > Create > User-defined script, as `root`, repeating hourly at :30 (the NAS is only
   on part of the day; match the schedule to when it is). Run command:
   ```sh
   SRC=/volume1/photo/Mantel/
   DST=/volume1/mantel-frame/
   [ -d "$SRC" ] && [ -d "$DST" ] || exit 1
   /usr/bin/rsync -rt --no-perms --no-owner --no-group --chmod=D755,F644 --prune-empty-dirs --delete \
     --exclude='@eaDir/' --exclude='#recycle/' \
     --include='*/' \
     --include='*.[jJ][pP][gG]' --include='*.[jJ][pP][eE][gG]' --include='*.[hH][eE][iI][cC]' \
     --exclude='*' "$SRC" "$DST"
   /usr/syno/bin/synoacltool -enforce-inherit "$DST"
   find "$DST" -mindepth 1 -exec /usr/syno/bin/synoacltool -enforce-inherit {} \;
   ```
   Only images are copied (the job ignores everything else anyway). `--delete` is how a photo removed in the app
   leaves the frame. The guard line stops the copy when either folder is missing.
4. **Why the last two lines exist.** Share-level Read Only is not enough on Synology. A file rsync creates carries an
   ACL with only the admin account on it, so `mantel-pi` listed the folder but got `Permission denied` opening each
   file. Setting the share's permission did not reach existing or new files. `synoacltool -enforce-inherit` on the
   folder alone exited 0 and changed no file; it has to run on the folder and on every file and folder inside it.
5. **Check with a read, not a listing.** A listing passed while every read failed. From any machine, mount the share
   as `mantel-pi` and read every file:
   ```sh
   for f in /path/to/mount/*; do printf '%s ' "$f"; cat "$f" | wc -c; done
   ```
   Each line must end in a byte count. Do this after the first copy and again after a new photo arrives.
6. **Reserve the NAS's address in your router.** The Pi's mount uses it; a changed address silently breaks the
   mount.

## Deleting from the wall (NAS side, 2026-11-30)

A photo deleted on the wall is hidden at once. To make the NAS delete the original (so the same photo can be added
again later and show up), the Pi writes a request list and a script on the NAS acts on it. Do the NAS steps before the
Pi steps. Nothing here gives the Pi write access to the photo folder.

1. **A share for the list.** Create a shared folder `mantel-requests` (no Recycle Bin needed, no encryption). Give
   `mantel-pi` Read/Write on it, and keep No Access on `photo`. Create an empty file `.mantel-requests` in it (the
   marker the Pi checks for): from DSM File Station upload an empty text file and rename it, or from the NAS shell
   `touch /volume1/mantel-requests/.mantel-requests`.
2. **The script.** Copy `deploy/nas/mantel-delete-requests.sh` to a folder only admins can write, such as
   `/usr/local/bin/mantel-delete-requests.sh` (where it was installed on the household's NAS; DSM warns that files
   outside shared folders can be removed by a DSM update, so check it is still there after one), owned by root, mode 700. Not into the share: the Pi can write
   the share, and must never be able to edit a script that root runs.
3. **Run it before the copy.** Edit the hourly :30 task so its Run command starts with a line that calls the script,
   then keeps the lines of step 3 above unchanged:
   ```sh
   /bin/sh /usr/local/bin/mantel-delete-requests.sh
   ```
   Do a dry run first: `DRY_RUN=1 /bin/sh /usr/local/bin/mantel-delete-requests.sh` as root, then read
   `/volume1/mantel-requests/delete-log.txt`.
4. **What it will and will not delete.** A listed photo is deleted only when the marker file is present, the path is
   plain (no `..`, no leading `/`, no hidden part), the file is a regular image file inside the `Mantel` folder, its
   time matches the one the Pi wrote, and fewer than 20 have been deleted in this run. The delete is permanent: it
   does not go to the Synology recycle bin. Every decision is appended to `delete-log.txt` in the share.
5. **Timing.** The Pi job runs at :45 and writes the list. The NAS deletes at :30 the next hour, just before its copy,
   and the copy then removes the photo from the mirror, so a deleted photo is gone from the NAS within about 45
   minutes (the wall hides it at once). The Pi job at :45 then drops the hidden name, and the same file name can be
   added again.

## Backing up uploads (NAS side and Pi side, 2026-11-30)

NAS photos are safe: the Pi mirrors them again if its storage is lost. Phone uploads (`upload-…`) and USB imports
(`usb-…`) exist only on the Pi, as the resized copies. Once an hour, in the same job, the Pi copies them to a share on
the NAS. While the NAS is off (23:00 to 06:00) nothing is copied and the next run catches up.

1. **A share.** Create a shared folder `mantel-backup` (turn the Recycle Bin on, no encryption). Give `mantel-pi`
   Read/Write on it, and keep No Access on `photo`. Create an empty file `.mantel-backup` in it (the marker the job
   checks for), for example from a Mac with the share mounted: `touch /Volumes/mantel-backup/.mantel-backup`.
2. **Mount it on the Pi** with the third line in `deploy/pi/fstab.example`, then
   `sudo mkdir -p /mnt/mantel-backup`, `sudo systemctl daemon-reload`, and `ls -a /mnt/mantel-backup` (the marker
   must show). Install the repo's `mantel-photos.service` again (it sets `PHOTO_BACKUP_DIR=/mnt/mantel-backup` and
   adds the folder to `ReadWritePaths`), then `sudo systemctl daemon-reload`. A deploy does not touch unit files.
3. **What it does.** For each top-level `upload-…` or `usb-….jpg` in the photo folder, it copies the file into the
   share if that name is not there yet (to a hidden temporary name, then renamed; the share replaces the file's date with the time of the copy, so a restore reads the date from the name, step 5). It
   copies nothing else and never deletes, renames over or changes anything in the share. The marker is required: an
   unmounted share is an empty folder on the Pi's own disk. A failed copy is logged and makes the run exit 1; a
   share that is not mounted is logged and exits 0 (a NAS that is off is normal).
4. **A photo deleted on the wall stays in the backup.** That is deliberate: a backup that follows deletes is not
   one. The backup folder is a pile of everything ever added, so restoring all of it brings back photos that were
   deleted; copy back only the ones wanted, or delete the unwanted ones from the share first.
5. **Restoring after a rebuilt Pi.** Deploy as usual (`npm run deploy:pi`), mount the share as above, then on the Pi
   list what would come back, and copy it:
   ```sh
   sudo -u mantel node /opt/mantel/dist/photo-restore-cli.js
   sudo -u mantel node /opt/mantel/dist/photo-restore-cli.js --copy
   ```
   It copies each top-level `upload-…` or `usb-…` JPEG the photo folder does not already have, and never overwrites
   or deletes anything on either side. The share does not keep a file's time (found 2026-12-01: the NAS stamps a
   copied file with the time of the copy, even after a flush), so each restored photo takes its time from its name,
   which the Pi wrote in its own local time when the photo arrived (`upload-20261129-135620-…` is Nov 29, 1:56:20 PM);
   the wall dates and groups photos by that time. Photos deleted on the wall are still in the backup and come back
   too: read the list first, and delete the unwanted ones on the wall afterwards (or from the share before). The grid
   shows them at once (it falls back to the full picture until a small copy exists). The next backup run finds each
   name already in the share and copies nothing.
6. **Not covered:** the NAS itself (the backup is one more copy on the same box; a disk or NAS failure takes it with
   the originals; the cloud backup below covers that for uploads), and a Pi that fails between an upload and the next
   :45 run (up to an hour).
7. **Any folder works, not only a NAS share.** The job writes to whatever `PHOTO_BACKUP_DIR` names, as long as the
   marker `.mantel-backup` is in it: a USB drive on the Pi, or a share on a Mac. A USB drive must be mounted by an
   fstab line by its UUID somewhere other than `/media` (the USB import watches `/media` and would offer it as a
   stick), for example `/mnt/mantel-backup`, and add its folder to `ReadWritePaths` if it is not that one. It sits in
   the same house on the same power as the Pi, so it is not off-site.

## A home with no NAS (2026-12-06)

Photos work with no NAS: phone uploads and USB imports go straight into the photo folder, with their own small
copies, and the wall shows, groups and deletes them as before. On the Pi:

- Skip the NAS steps (the shares, the fstab lines, the credentials file).
- In `mantel-photos.service`, remove the `PHOTO_SOURCE_DIR` and `PHOTO_REQUESTS_DIR` lines. With no
  `PHOTO_SOURCE_DIR` the mirror is off: the job leaves the photo folder exactly as it is and logs nothing about a NAS.
  Keep or remove `PHOTO_BACKUP_DIR` (a USB drive works, step 7 above).
- Keep the timer: the job still runs the backups each hour.

**Adding a NAS later** needs no code. Do "Set up the NAS side", add the fstab lines, put `PHOTO_SOURCE_DIR` (and,
for deletes, `PHOTO_REQUESTS_DIR`) back in the unit, `sudo systemctl daemon-reload`. NAS photos flow one way, NAS to
Pi; uploads flow one way, Pi to the backup share, add only; delete requests flow Pi to NAS. The job never touches the
Pi's own `upload-…` and `usb-…` photos, so the photos already there stay, and the first backup run copies all of them
to the new share.

## Cloud backup (off-site, 2026-12-06)

An off-site copy of the same photos the folder backup takes (top-level `upload-…` and `usb-…` JPEGs), kept by
Mantel's Worker in a Cloudflare R2 bucket (`worker/photo-backup.ts`, `src/photo-cloud-backup.ts`). It works with or
without a NAS and survives losing the NAS. Same rules as the folder backup: add only from both ends (the Worker has
no delete and never replaces a stored photo, so a photo deleted on the wall keeps its copy), only names the Pi makes,
only JPEG bytes. Only the wall's service token may use it.

**It stops before R2's free 10 GB (2026-12-23).** The Worker keeps count of what the bucket holds
(`worker/photo-storage.ts`, recounted hourly): at 8.5 GB it takes no new photos of any kind (507 `full`), and at 6 GB no
more full-size ones. It refuses and never deletes to make room. Manage > Photos shows the storage used and says when it
is nearly full. 8.5 GB is room for roughly 16,000 resized photos.

Each hourly run lists what the Worker holds and sends what it lacks, at most 300 photos a run (a first backup of a big
folder spreads over a few hours). The Worker address and token come from `/etc/mantel-access.env`, the same root-only
file the screensaver uses; the token goes only in the two Access headers. A Worker with no bucket, out of reach, or
refusing the token is logged in one line and changes nothing; the run still exits 0 for those, and the next run tries
again. A wrong cloud setting is logged and makes the run exit 1, but never stops the mirror or the folder backup.

1. **The bucket** (on the Mac, in the repo). R2 must first be turned on for the Cloudflare account: dashboard, R2,
   "Add R2 subscription" ($0; billed only past the free tier, which Mantel stays far under). Without it the create
   fails with code 10042. Then `npx wrangler r2 bucket create your-photo-bucket`. Wrangler then offers to add the
   binding for you: answer **No**. A yes rewrites the tracked `wrangler.jsonc` (reformatted, with its own binding
   name); if that happened, `git restore wrangler.jsonc`.
2. **Bind it** in `wrangler.local.jsonc` (gitignored), beside `version_metadata`:
   `"r2_buckets": [{ "binding": "PHOTO_BACKUP", "bucket_name": "your-photo-bucket" }],`
   and deploy the Worker. The line is not in `wrangler.jsonc` because a deploy fails when a bound bucket does not
   exist. Without it every backup request gets 503 `not_set_up`.
3. **The Pi** (a deploy does not touch unit files): install the repo's `mantel-photos.service` again (it sets
   `PHOTO_CLOUD_BACKUP=on` and reads `/etc/mantel-access.env`), `sudo systemctl daemon-reload`, then
   `sudo systemctl start mantel-photos.service` and `journalctl -u mantel-photos.service -n 20` should show
   `cloud backup: sent N, …`.
4. **Restoring after a rebuilt Pi**, from the cloud copy. The token file is root-only, so the restore runs through
   systemd as the photo user. List first, then copy:
   ```sh
   sudo systemd-run --pipe --wait --quiet --uid=mantel -p EnvironmentFile=/etc/mantel-access.env /usr/bin/node /opt/mantel/dist/photo-restore-cli.js --cloud
   sudo systemd-run --pipe --wait --quiet --uid=mantel -p EnvironmentFile=/etc/mantel-access.env /usr/bin/node /opt/mantel/dist/photo-restore-cli.js --cloud --copy
   ```
   It writes only names the photo folder lacks, checks each is a whole JPEG, dates it from its name, and changes
   nothing in the bucket. Photos deleted on the wall come back too, as with the folder restore.
5. **On the phone** (Manage, Photos tab, 2026-12-06): whether storage is connected, how many photos are stored, the
   newest one's day and when the wall last checked in, with a switch for new copies and one Save. Off stops new copies
   (the Worker refuses them with 409 `off` and the Pi logs "turned off in Set up"); what is stored stays, and a
   restore still works. The switch lives in the bucket (`settings/backup.json`), on until turned off. The wall lists
   every run, photos to send or not, so the tab can say "Needs attention" once the wall has not checked in for three
   hours. Making the bucket stays a deploy step: doing it from the phone would need an account key that can make and
   delete buckets.
6. **Not covered:** deleting a resized photo from the cloud copy (there is no route for it; delete in the Cloudflare dashboard), the
   NAS's own originals (a Synology job, Hyper Backup, not Mantel's), and a Pi that fails before the next :45 run.

## Photos added on a phone, from anywhere (2026-12-23)

Not part of the hourly job: the wall's own server collects them (`src/phone-photos.ts`), once a minute, from the same
private bucket. Nothing to set up beyond the bucket above and the wall's Worker access; deploy the Worker first, then the
Pi. An older Pi simply never asks, and the photos wait.

| Key in the bucket | What it is |
|---|---|
| `photos/<name>`, `thumbs/<name>` | the photo and its small copy; add only, shared with the hourly backup |
| `inbox/<name>` | the wall hasn't got this one yet; cleared when the wall says it has |
| `seen/<print>` | which photo a file became, so the same file isn't added twice |
| `originals/<name>` | a full-size photo on its way to the NAS; the only thing the Worker ever deletes (next section) |
| `settings/usage.json` | how much the bucket holds, recounted hourly |
| `settings/on-wall.json` | the added photos on the wall now, as the wall last said |

- A photo deleted on the wall leaves the phones' page within a minute and doesn't come back. Its copy in the bucket stays.
- The wall remembers what it has taken in `.phone-photos-taken.json` in the photo folder until the Worker has cleared it.
- The hourly job also sends the small copies of photos added at home, so the phones' grid stays quick.
- A photo that can't be downloaded whole is tried five times, then left until the server restarts:
  `journalctl -u mantel-screensaver | grep "phone photos"` on the Pi says so.

## Full-size photos (2026-12-23)

David: full-size photos added on a phone end up in the NAS's `Mantel` folder, and Cloudflare holds each one only until
the NAS has it. The resized copies stay in the bucket. It needs a NAS, and does nothing until the script below runs.

| Added from | The full-size photo |
|---|---|
| The phone app, home or away | phone, private bucket, wall, NAS; then deleted from the bucket |
| The wall's QR page | phone, wall, NAS; never in the bucket |
| Synology Photos | already in the folder |
| The weekly Skylight export | Skylight gives out only its own version, about 1200x1600 |
| A USB stick | stays on the stick; only the resized copy is kept |

How one gets there (`src/photo-originals.ts`, in the hourly job, before the mirror):

1. The phone sends the resized copy first, then the full size (`worker/photo-originals.ts`): JPEG or HEIC, at most 30 MB,
   and only the very file the photo was made from. The QR page's full size waits on the Pi in `.originals/`.
2. At :45 the job puts it in `originals` in the share `mantel-requests`. The Pi has no access to the photo folder.
3. At :30 the NAS script files it in `Mantel/Added on phones`, and the copy after it refreshes the mirror.
4. At the next :45 the job reads the photo back through the read-only mirror. Only when size and checksum match does it
   delete the waiting one, in the bucket or on the Pi. Anything else leaves it waiting and is logged.

So a full-size photo takes one to two hours, or until morning when added while the NAS is off.

- The wall goes on showing its own resized copy and skips the full-size file, so nothing shows twice.
- **Location:** a full-size photo keeps its date, place and camera details. The resized copies don't.
- **Deleting on the wall** deletes the full size too: before it is filed it is dropped, and after that it goes on the
  delete list like any NAS photo. Deleting it in Synology Photos leaves the wall's resized copy showing.
- **Not kept:** a PNG (the mirror copies only JPEG and HEIC), a photo over 30 MB, and any photo added while the script
  has not run for three days or the bucket holds 6 GB. The resized copy is still added, and the phone says so.
- An iPhone may hand a web page a JPEG made from a HEIC; what is filed is what the phone gave.

**Turning it on.** Deploy the Worker, then the Pi; both do nothing new until the script runs. "Deleting from the wall"
must be set up already (same share, same task). On the NAS:

1. Copy `deploy/nas/mantel-file-originals.sh` to `/usr/local/bin/mantel-file-originals.sh`, owned by root, mode 700, for
   the same reason as the delete script: never in a share the Pi can write.
2. Dry run, as root: `DRY_RUN=1 /bin/sh /usr/local/bin/mantel-file-originals.sh`. It changes nothing, and with nothing
   waiting it logs nothing. No error is the pass.
3. Add one line to the hourly :30 task, after the delete script and **before** the rsync lines:
   ```sh
   /bin/sh /usr/local/bin/mantel-delete-requests.sh
   /bin/sh /usr/local/bin/mantel-file-originals.sh
   ```
   Run the task once by hand. `originals-ready` must appear in `mantel-requests`; that file is what turns the feature on,
   at the wall's next :45 run.

**Checking it.** `originals-log.txt` in `mantel-requests` has a line for each photo filed or refused. On the Pi,
`journalctl -u mantel-photos.service -n 20`. On the phone, Manage > Photos shows how many are waiting.

**Turning it off.** Take the line out of the task and delete `originals-ready`. Photos already waiting stay where they
are and go over if it is turned on again.

**Checked so far:** the whole path in tests, with the Worker in its real runtime, the real job and the real script on
ordinary folders. On 2026-12-23 one iPhone photo went all the way on the real bucket, Pi and NAS, with the jobs started
by hand: Synology Photos showed it on its own, and the waiting copy was deleted after the read-back. Not yet
seen with a real photo: the QR page's full size and deleting one on the wall.

## Set up on the Pi

Steps are in the order they are needed. Commands run on the Pi, as a sudo user.

1. **Packages and HEIC support.**
   ```sh
   sudo apt install imagemagick cifs-utils
   magick -list format | grep -i heic
   ```
   `HEIC` must be listed. If it is missing, or a HEIC later fails with "Unsupported codec", install the libheif
   decoder plugin for your OS release (on Ubuntu 24.04 this was `libheif-plugin-libde265`).
2. **A user and a cache folder.**
   ```sh
   sudo useradd --system --create-home --home-dir /var/lib/mantel mantel
   sudo install -d -o mantel -g mantel /var/lib/mantel/photos
   sudo chmod 755 /var/lib/mantel
   ```
   `useradd --create-home` makes the home folder private (700). The screensaver runs as another user and could not
   reach the cache inside it, so the folder is opened up (755). On a single-purpose kiosk that exposes only
   screen-sized copies with location data removed. To keep it private instead, use mode 750 and add the kiosk user
   to the `mantel` group.
3. **The NAS account's password**, in a root-only file. Type it in the editor; do not put it on a command line,
   in shell history, in this repo or in a chat.
   ```sh
   sudo install -m 600 /dev/null /etc/mantel-nas.cred
   sudoedit /etc/mantel-nas.cred
   ```
   Two lines: `username=` the frame's NAS account, `password=` its password (from your password manager).
4. **Mount the share** with the line in `deploy/pi/fstab.example`, using your NAS's name or a reserved address
   (reserve it in your router; a NAS address that changes breaks the mount).
   ```sh
   sudo mkdir -p /mnt/mantel-frame
   sudoedit /etc/fstab
   sudo systemctl daemon-reload
   sudo systemctl restart remote-fs.target
   ls /mnt/mantel-frame
   sudo -u mantel cat /mnt/mantel-frame/ONE_OF_THE_PHOTOS | wc -c
   ```
   `daemon-reload` creates the automount but does not start it; the `restart` does (it starts on its own at boot).
   Read a real file, as the `mantel` user: a listing proves little. Never run `umount` on the folder by hand.
   That kills the automount (`failed with result 'unmounted'`) and the folder stays empty until you reset it. To
   test "not mounted", stop the mount unit instead: `sudo systemctl stop 'mnt-mantel\x2dframe.mount'`.
4a. **The requests share** (after the NAS steps above): add the second line of `deploy/pi/fstab.example`, then
   ```sh
   sudo mkdir -p /mnt/mantel-requests
   sudoedit /etc/fstab
   sudo systemctl daemon-reload
   sudo systemctl restart remote-fs.target
   sudo -u mantel ls -a /mnt/mantel-requests
   ```
   The listing must show `.mantel-requests`. Without it the job writes nothing and logs
   `delete requests not written`.
5. **Install the job and the timer.** The Pi needs only the compiled files and a one-line `package.json`, since
   the job uses Node's built-in modules only. (`npm run deploy:pi` ships them all; this is the by-hand way.) Check the repo path in the service file first.
   On the machine where you built the repo (`npm run build`), copy the files over:
   ```sh
   ssh PI 'mkdir -p ~/mantel-job/dist'
   scp dist/*.js PI:~/mantel-job/dist/
   scp deploy/pi/mantel-photos.service deploy/pi/mantel-photos.timer PI:~/mantel-job/
   printf '{"type":"module"}\n' | ssh PI 'cat > ~/mantel-job/package.json'
   ```
   Then on the Pi (run `sudo -v` first, so a pasted block cannot be swallowed by the password prompt):
   ```sh
   sudo mkdir -p /opt/mantel/dist
   sudo cp ~/mantel-job/dist/*.js /opt/mantel/dist/
   sudo cp ~/mantel-job/package.json /opt/mantel/
   sudo cp ~/mantel-job/mantel-photos.service ~/mantel-job/mantel-photos.timer /etc/systemd/system/
   sudo systemctl daemon-reload
   ```
   Run the job once by hand (next section) before enabling the timer with
   `sudo systemctl enable --now mantel-photos.timer`. Enabling it also runs the job at once, because the timer is
   `Persistent`.
6. **Point the screensaver at the cache** and start the kiosk: see "Kiosk (Raspberry Pi OS)" in the README.
   The server service sets `SCREENSAVER_MEDIA_DIR=/var/lib/mantel/photos`.

## Check it on the Pi

All of these passed on 2026-11-14 except the last. Run them again after any change to the job or the mount.

1. Run once by hand and read the output:
   ```sh
   time sudo systemctl start mantel-photos.service
   journalctl -u mantel-photos.service -n 6 --no-pager
   ```
   Expect `converted N, unchanged 0, removed 0, failed 0`. The first run did six iPhone photos in 8 s on a Pi 5.
   Run it again: `converted 0, unchanged N`.
2. **Rotation, with real photos.** Image size alone cannot tell upright from sideways: copy a portrait and a
   landscape result to another machine and look at them.
   ```sh
   magick identify -format '%f %wx%h\n' /var/lib/mantel/photos/*.jpg
   ```
   Portrait photos must come out taller than wide, landscape wider, and both must look upright.
3. **Deletion:** delete one photo in the Synology Photos app, run the NAS task, then the job, and confirm it is gone
   from the cache (`removed 1`).
4. **NAS off.** Stop the mount unit (not `umount`, see above) and drop the packets, which is what a powered-off NAS
   looks like to the Pi:
   ```sh
   sudo systemctl stop 'mnt-mantel\x2dframe.mount'
   sudo nft add table inet mtest
   sudo nft add chain inet mtest out '{ type filter hook output priority 0; }'
   sudo nft add rule inet mtest out ip daddr NAS_ADDRESS drop
   time sudo systemctl start mantel-photos.service
   sudo nft delete table inet mtest
   ```
   Expect about 10 to 15 s, `source unavailable; cache left as it is`, a successful unit, and the cache unchanged.
5. **Unmounted share (empty folder):** with nothing mounted, the job exits 2 and logs `source lists no photos but
   the cache has some; nothing deleted`. The cache must survive. That is the guard working, and the unit shows as
   failed until the mount is back.
6. **Memory (one reading, not a trend):** with the desktop browser running there were 6722 MB available of 8062 MB,
   so the 384 MiB converter limit is far from a problem on an 8 GB board. Growth of the browser over hours is
   unmeasured; sample `free -m` and the browser's resident size every 10 minutes and look for a steady climb.

## Not built

- Pre-rendered blurred backdrops (the screensaver still blurs live).
- Video. The frame shows photos only.
- Failure notification. A failed or refused run shows in `systemctl status mantel-photos.service` and nothing else.
