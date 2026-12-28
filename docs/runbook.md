# Runbook: things you will need to do

Placeholders only in this file. Real values (Worker address, ids, addresses, names) live in `wrangler.local.jsonc`
and `scripts/family.local.json`, both gitignored, and nowhere else. Commands run in your clone of the repo on a
machine with Node 22.12 or newer. Deeper detail: [deploy.md](deploy.md) and [family-access.md](family-access.md).

## Rules that are easy to forget

- **Before you add anyone to the Cloudflare account** (a contractor, a helper), detach the Access policy
  "Cloudflare account members" from the `mantel-worker` application. It admits every account member through the
  Cloudflare login button, whether or not they are on the Family list. While you are the only member it is harmless.
- **A token or key is never pasted into a chat, a file or the repo.** It goes into the macOS Keychain or a Worker
  secret, straight from the page that shows it.
- **Deploy only from `main`** after CI is green, with `-c wrangler.local.jsonc` (Wrangler does not merge config files).
- **Workers Logs are off.** The audit lines (`calendar-write`) are only visible while `npx wrangler tail -c wrangler.local.jsonc`
  is running; nobody is recording them. Decide before more than one person writes.

## Deploy a change

```sh
git checkout main && git pull
npm ci && npm run typecheck && npm test && npm run build
npx wrangler deploy -c wrangler.local.jsonc
```

Then open `/app/week` signed in and check `sources.skylight` and `sources.google` both read `ok`. Not everything
merged needs a deploy: the Mac scripts (`npm run family`), tests and docs do not.

On a phone, check in this order: Home opens, Calendar shows today, a note sent from Notes says "Mantel has it" within
half a minute (that proves the phone, the Worker and the wall together), and Settings > Manage shows nothing red.

### Go back to the Worker before this one

On the Mac, in the repo. It takes seconds and needs no build:

```sh
npx wrangler rollback -c wrangler.local.jsonc -m "why"
```

With no version named it goes to the one before; `npx wrangler deployments list -c wrangler.local.jsonc` lists the
others, and a version's id can follow `rollback`.

- **Only the code goes back.** Events, meals, notes, polls, countdowns and sign-ins stay as they are now.
- **It can't cross a new kind of storage.** Cloudflare refuses to go back past a deploy that added a Durable Object
  (a new line under `migrations` in `wrangler.jsonc`; the last is `v6`, phone notifications). Fix forward instead.
- **`main` still holds the change**, so the next deploy brings it back. Revert the merge on GitHub before deploying again.
- Phones need nothing: pages come from the Worker each time. A Home Screen app left open shows the old page until a tab
  is tapped.
- The wall is separate: a Worker going back doesn't touch the Pi.

### Deploy to the Pi
```sh
npm run deploy:pi
```
Run it on the Mac. It builds, checks the build is Mantel's, copies it, replaces `/opt/mantel/dist` and `/opt/mantel/public`
whole, restarts the server and prints `service: active`. It asks for the Pi's sudo password once. It works from any
folder because it always uses the repo it lives in. The Pi is the ssh host `pi`; set `MANTEL_PI_HOST` to use another
name. The kiosk page reloads itself within about a minute once its files have changed (it checks `/api/version`), but not while a sheet is open or someone touched the screen in the last 30 seconds; Ctrl+R still works if you do not want to wait. It does not deploy the Worker, the service file or the
kiosk launcher.

Last it runs the **smoke check** on the Pi (`dist/smoke.js`) and prints one line each for `version`, `week` and
`calendars`, then `smoke: passed` or `smoke: FAILED`. A failure fails the deploy (the script exits non-zero and does
not print `done`). It only reads, with GET, from the Pi's own server: the build fingerprint, the settings and the week
come from the Pi's memory, and the calendar list is one read through the Worker, the same read a person makes by
opening Add. It never writes anywhere. During the Sleep hours it asks nothing that would reach Skylight and reports
`week` and `calendars` as `not checked` (never as a pass). It prints counts only, no calendar names. To run it again
by hand, on the Pi: `node /opt/mantel/dist/smoke.js` (set `SCREENSAVER_PORT` if the server is not on 8787).

Do not copy `dist` and `public` by hand. On 2026-11-16 a hand copy run from another project's folder put that
project's files over Mantel's and took the panel down until the folders were replaced.

## Record a live write test (the write trace)
**Off unless a live test is running, and it switches itself off.** `LOG_WRITE_RESULTS` holds the time the trace
ends, in UTC (`20261125T0300Z`), at most 24 hours ahead. The Worker logs only before that time; after it the trace
is off with no second deploy. Anything else is off: not set (the normal state in `wrangler.local.jsonc`), `off`,
`on` (the old switch, no longer accepted), a time already past or more than 24 hours ahead. A plain
`npx wrangler deploy` also turns it off, because `--var` applies only to the deploy it is given with.

**When to use it:** only for a live test of an event write (create, edit or delete through Mantel against real
Skylight) that David has said yes to, when the Skylight MCP chat needs the raw returns: the first real result of a
new kind of write, or a test they ask for. Not for normal use, not for meals (meal writes are not traced). Set the
end to cover the test and no more: two hours is the default below.

**What it logs:** one `write-trace` line per library call (`previewCreate`, `create`, `previewUpdate`, `update`,
`previewDelete`, `delete`) with what was sent (id, date, version, changes) and what came back, or the error code.
Calendar ids show as `<calendar id>` and address-shaped text as `<address>`. Event titles and times are logged, so
use test titles only ("ZZ ...").

**Steps, on the Mac, inside the repo, in this order:**
```sh
END=$(date -u -v+2H +%Y%m%dT%H%MZ); echo "write trace on until $END UTC"          # 1. two hours from now
npx wrangler deploy -c wrangler.local.jsonc --var LOG_WRITE_RESULTS:$END          # 2. on, right before the test
npx wrangler tail -c wrangler.local.jsonc --format pretty | tee ~/Desktop/mantel-trace.txt   # 3. during the test; Ctrl+C after
npx wrangler deploy -c wrangler.local.jsonc                                      # 4. off now, without waiting for the end
```
Step 4 is still part of the test: it turns the trace off at once instead of at the end time, even if the test failed
or stopped early. If it is forgotten, the trace stops by itself at `$END`. Use `--format pretty`, not `json`: the
JSON form carries request headers, and the Pi's requests hold its Access token. Paste only the `write-trace` lines
(they hold no credentials), then delete `~/Desktop/mantel-trace.txt` once the results are recorded.

**Checking it is off:** in the Cloudflare dashboard, Workers & Pages, `mantel-worker`, Settings, Variables and
Secrets: `LOG_WRITE_RESULTS` is missing, `off`, or a time already past. Or make an event preview on the wall while
`wrangler tail` runs: no `write-trace` line means off.

## Add or remove a person

```sh
npm run family -- list
npm run family -- add someone@example.com
npm run family -- remove someone@example.com
```

Anything but `y` at the prompt cancels. Use the exact spelling the person will type at sign-in (Gmail ignores dots,
Access does not; add both if unsure). `remove` also ends their current sessions; the phone goes back to the Access
login within about a minute. The person's first sign-in is a one-time PIN by email, then they can save a passkey.
If the script says it cannot revoke, revoke by hand: Zero Trust, Team & Resources, Users, select, Revoke.
A lost phone: `remove` that person now, `add` them again when they have a new one.

## Mantel shows "signed out" for Skylight

`/app/week` reports `sources.skylight: "signed_out"`, or the display shows signed out. Mantel has its own Skylight
sign-in, separate from the Mac server's and Duet's.

1. Open `/app/setup/skylight` (signed in through Access) in a **desktop** browser and press Start sign-in.
2. Sign in to Skylight in the tab it opens, in the same browser.
3. Skylight bounces to its home page too fast to copy the address. Take it from the browser history: search for
   `welcome?code`, newest entry from today, copy that address.
4. Paste it into the password-type field on the setup page and submit. It says Signed in.
5. Reload `/app/week`: `sources.skylight` should read `ok`.

Never share or copy this sign-in with the Mac or Duet. Refresh tokens rotate, so a shared one breaks the other holder.
Check the Mac server on its own with `npx -y @davidwoods/skylight-mcp doctor`.

## Switch where events are written (Google or Skylight)

Set `"WRITE_BACKEND"` in `wrangler.local.jsonc` to `"google"` or `"skylight"` and redeploy (`npx wrangler deploy -c wrangler.local.jsonc`).
Any other value refuses every write on purpose. For `"skylight"`, the calendar is picked on each add form, and the default it opens on is saved on
`/app/setup/skylight` (`SKYLIGHT_WRITE_CALENDAR` is retired; it is read once to carry an old choice over). Switching changes only new events; nothing is moved.
The audit line shows which backend took each write: `npx wrangler tail -c wrangler.local.jsonc`. On Skylight, edit and
delete are refused (`unsupported`) until the edit screens exist; switch back to `google` to edit or delete Mantel's own events.

## Skylight stops working: run without it

First check it is Skylight, not the sign-in: if Manage says signed out, sign in again (above). Use this only when
signing in doesn't help or Skylight's API has changed.

Get ready before an outage, once:

1. In Google Calendar, share each family calendar with the service account's address, "See all event details" is enough.
   The Mantel calendar already has more than that.
2. Put their Calendar IDs in `GOOGLE_READ_CALENDARS` in `wrangler.local.jsonc`, separated by commas, and deploy.
3. Manage, Skylight tab: under "If Skylight stops working" it should say Google Calendar answers.
4. Open Mantel's calendar and meals once after the deploy, with Skylight working, so the names and colours are kept. That
   also starts the hourly copy of meals; a few minutes later the same tab says when the last copy was made.

In an outage: Manage, Skylight tab, turn on **Run without Skylight**. Meals start from the last
copy of Skylight's (a week back, eight weeks ahead), so a change made in Skylight in the last hour can be missing. Repeating events are added or
changed in Google Calendar.

When Skylight works again: turn the switch off. Events added to the Mantel calendar reach Skylight only if that calendar
is linked there. Meals added in the meantime are not copied, so retype the ones you want.

## The Google key leaks or is lost

1. Cut it off: delete the key in the Google Cloud console (service accounts, Keys), or unshare the Mantel calendar
   from the service account. Either stops all writes at once.
2. Make a new key (JSON) in the same place.
3. `npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_KEY -c wrangler.local.jsonc < path/to/your-key-file.json`
4. Delete the downloaded file, or move it outside any synced folder. Check `/app/week`: `sources.google: ok`.

## The family-admin token expires (one year after it was made)

The Cloudflare API token behind `npm run family` expires. When `npm run family -- list` fails with an
authentication error, or a year has passed:

1. Make a new token with the same permissions (see `family-access.md`, one account, one-year expiry).
2. Replace the Keychain entry:
   ```sh
   security delete-generic-password -s mantel-family-admin
   security add-generic-password -s mantel-family-admin -a cloudflare -w
   ```
3. Delete the old token in the dashboard (My Profile, API Tokens). Run `npm run family -- list` to check.

## Checks to repeat now and then

- **Billing:** Cloudflare dashboard, Billing, Subscriptions. Zero Trust should read Free, $0.
- **Who has signed in:** Zero Trust, Team & Resources, Users. Anyone you do not recognise: `remove` and investigate.
- **All three Skylight holders work:** the Mac server (`doctor`), Mantel (`/app/week`) and Duet. One account, separate
  sign-ins; check after any Skylight sign-in change.
- **After a skylight-mcp release:** read its README ("Use as a library") and SECURITY.md before bumping. Mantel pins
  an exact version; bump it with a change that touches Skylight and re-check the three holders.

## NAS photos

How photos reach the frame: a person adds them in the Synology Photos app to the `Mantel` folder (Shared Space); the
NAS task `mantel-frame sync` copies the image files into the shared folder `mantel-frame` every hour from 07:30 to
22:30; the Pi reads `mantel-frame` over SMB as the account `mantel-pi` and keeps its own cache (see "The Pi photo
frame"). The NAS is switched off from 23:00 to 06:00 (power schedule since 2026-12-18; it was 07:00). The full setup is in [photo-job.md](photo-job.md).

- **Add a person who may add photos:** Photos web, folder view, `Mantel` menu, Folder Permissions: Privacy "Private -
  Only invitees can access"; Invitee List: the person's account, role Manager if they should delete photos, Uploader
  if not; press **+**, then Save, then reopen to check one row for that person. Then deny the apps they do not need
  (DSM Control Panel, User & Group, the user, Applications: Deny for SMB, AFP, FTP, SFTP, File Station, Synology
  Drive, Cloud Sync, rsync; leave Synology Photos on Allow). The `users` group may already have Manager on older
  folders; limit it in Synology Photos > Settings > Shared Space > Access Permissions.
- **A photo does not show up on the frame:** see "A photo does not appear" under the Pi section, which walks the path
  from the NAS to the screen. Only .jpg, .jpeg and .heic are copied; videos never.
- **The mirror looks stale:** the task only runs between 07:30 and 22:30, and only when the NAS is on. Check Task
  Scheduler (task Enabled, last run time, Next Run Time) and the NAS's power schedule (Control Panel, Hardware & Power).
- **Change the `mantel-pi` password:** User & Group, edit `mantel-pi`, set a new random password, store it in your
  password manager, then update `/etc/mantel-nas.cred` on the Pi with `sudoedit` (never on a command line, in a chat
  or in the repo) and `sudo systemctl restart remote-fs.target`.
- **Check the Pi's account is still boxed in:** open `mantel-pi` in User & Group; the Permissions tab Preview must
  show only `mantel-frame` as Read Only (everything else, including `photo`, No Access) and the Applications tab only
  SMB as Allow. From a Mac, `smb://NAS_NAME/photo` as `mantel-pi` must fail and a write to `mantel-frame` must be
  refused.
- **Off-site photo backup (cloud):** an hourly copy of phone uploads and USB imports in the Worker's R2 bucket, with
  or without a NAS. Check it on the phone: Manage, Photos tab (photos stored, newest, when the wall last checked in;
  Off/On for new copies). On the Pi: `journalctl -u mantel-photos.service -n 20` shows `cloud backup: sent N, ...`
  each run. First-time setup (turn on R2, make the bucket, bind it in `wrangler.local.jsonc`, deploy, install the
  unit) and restore after a rebuilt Pi are in [photo-job.md](photo-job.md), "Cloud backup". While the bucket is
  bound in `wrangler.local.jsonc` but missing, every Worker deploy fails (code 10085).
- **Full-size photos added on phones** go to `Mantel/Added on phones`, one to two hours after they are added. If they
  stop: `originals-ready` in `mantel-requests` must be fresh (the NAS script touches it hourly; after three days phones
  stop sending full sizes), then `originals-log.txt` beside it (filed, refused), then the Pi job's log. Waiting photos are
  shown on Manage, Photos tab, and are never dropped. After a DSM update check that
  `/usr/local/bin/mantel-file-originals.sh` is still there. Setup: [photo-job.md](photo-job.md), "Full-size photos".
- **The NAS address, hardware address, QuickConnect id and folder links are personal config:** not in the repo or any
  doc. Pin the NAS's address with a DHCP reservation so the Pi's mount does not break.

## The Pi photo frame

Running on a real Pi 5 since 2026-11-14. Setup and checks: [photo-job.md](photo-job.md) and the README's "Kiosk"
section. `PI` below is your SSH name for the Pi; `PI_USER` is its desktop user. Commands that change the Pi run on the
Pi (or through `ssh PI '...'`), never on the Mac: put `hostname` first if unsure.

**What starts by itself at boot:** the screensaver server (`mantel-screensaver.service`), the NAS mount (automount),
the hourly photo job (`mantel-photos.timer`, at :45 and 3 minutes after boot), and, after the Pi logs itself in, the
full-screen browser (`~/.config/autostart/mantel-kiosk.desktop`, which runs `~/bin/mantel-kiosk.sh`).

### Check it after a reboot or power cut
```sh
ssh PI 'systemctl is-active mantel-screensaver.service mantel-photos.timer "mnt-mantel\x2dframe.automount"'
```
Three `active` lines, and the slideshow on the monitor. A reboot with nobody touching the Pi came back to the slideshow
on 2026-11-14. A hard power cut (a "restore pages" bubble) is not tested.

### Leave the kiosk (get back to the desktop)
- From the Mac's Terminal: `ssh PI 'pkill chromium'`. This does not depend on a keyboard. (Expected to work; not
  separately confirmed on this Pi.)
- Through Raspberry Pi Connect from a Mac, **Alt+F4 did not work** (a Mac keyboard sends F-keys as media keys, and
  Connect may not pass the combination). Ctrl+W and Fn+Option+F4 are untested. Use SSH.
- On a keyboard attached to the Pi, Alt+F4.

### Start the kiosk by hand
- Double-click the desktop icon (optional: copy `deploy/pi/mantel-kiosk-icon.desktop` to `~/Desktop/mantel-kiosk.desktop`,
  `chmod +x` it, set the user in its `Exec`). The first time, the file manager asks "Execute File?": choose
  **Execute** (not "Open", which opens a text editor). The prompt was seen on 2026-11-14; a launch from the icon was
  not yet confirmed.
- Or, in a terminal on the Pi's desktop: `~/bin/mantel-kiosk.sh`. It needs the desktop session, so it is not for plain SSH.
- If the kiosk is already running, a second start opens another window in the same browser; Alt+F4 or `pkill chromium`
  closes it.

### Boot to the plain desktop instead (and back)
```sh
mv ~/.config/autostart/mantel-kiosk.desktop ~/mantel-kiosk.desktop.off     # then reboot
mv ~/mantel-kiosk.desktop.off ~/.config/autostart/mantel-kiosk.desktop     # to turn it back on
```
The server keeps running either way. Stop it too with `sudo systemctl disable --now mantel-screensaver.service`.
Do not create `~/.config/labwc/autostart`: it can replace the system file that starts the panel and wallpaper.
The Pi must log in by itself, or autostart never runs: `sudo raspi-config nonint get_autologin` should print `0`.

### A photo does not appear, or a deleted one stays
Work back along the path; each hop has its own check.
1. **NAS mirror (runs at :30, 07:30 to 22:30):** run the Task Scheduler job `mantel-frame sync` by hand, then read the
   file as the Pi's account (a listing is not enough; see lesson 57).
2. **Pi job:** `ssh PI 'sudo systemctl start mantel-photos.service; journalctl -u mantel-photos.service -n 6 --no-pager'`.
   Exit 0 with `source unavailable` is the NAS being off (normal 23:00 to 06:00). Exit 2 means the share looked empty
   while the cache has photos (usually the mount is down): check `ls /mnt/mantel-frame`; the cache is left alone.
   Exit 1 means one photo failed to convert; the old copy stays. Never `umount` the folder by hand (it kills the
   automount); stop the mount unit instead (photo-job.md).
3. **Screen:** the page re-reads the list every 10 minutes, so allow that after the job has run for a new photo to
   appear. A removed or renamed photo no longer waits for that: the first one that fails to load makes the page
   re-read the list at once (2026-12-18). "Media files are not loading." means 5 more failed after that re-read: check
   the Pi job and the cache.

### Skylight photos stop arriving (the weekly NAS export)
The NAS runs `photos export` once a week (docs/setup.md, "Running it weekly on the NAS"). Read
`.skylight-export.json` in `mantel-frame` for the last run, or the run log in the export's own folder on the NAS. A
failed sign-in means Skylight signed the NAS out: run the sign-in stack again in Portainer, then run the weekly task
by hand (Task Scheduler, Run). Never copy the Mac's Skylight sign-in to the NAS.

### Turn the weather on, or change where it reads for
This is also how you move the Pi: change the two numbers and the weather *and the clock's time zone* follow them (the
zone comes from the weather reply). To find a place's numbers, look it up on a map and take two decimals. The Pi's own
time zone (`sudo raspi-config`, Localisation) only matters before the first weather read and for quiet hours.

The corner shows the weather only when the service has `WEATHER_LAT` and `WEATHER_LON`. They are personal config: keep
them in a file on the Pi, never in the repo. Two decimals is enough (a city centre is fine).
```sh
sudo install -m 644 /dev/null /etc/mantel-screensaver.env
sudoedit /etc/mantel-screensaver.env      # two lines: WEATHER_LAT=NN.NN  and  WEATHER_LON=-NNN.NN
sudo systemctl restart mantel-screensaver.service
curl -s http://127.0.0.1:8787/api/weather
```
The last line should print a temperature within a few seconds; `{"weather":null}` means it is off, still reading, or the
Pi cannot reach `api.open-meteo.com`. The service file needs the `EnvironmentFile=-/etc/mantel-screensaver.env` line
(`deploy/pi/mantel-screensaver.service`): copy the updated file to `/etc/systemd/system/` and `daemon-reload` first.
After a move, the clock changes at the next weather read (up to 15 minutes) unless you restart the service and reload
the page. If the coordinates are wrong the clock is wrong with them; `curl` the endpoint and check `tz`.

### After a change to the server's service file
`deploy/pi/mantel-screensaver.service` is installed by hand, not by `npm run deploy:pi`. Since 2026-12-02 it waits for
the network at boot (`Wants=` and `After=network-online.target`). To install it, on the Mac:
```sh
scp deploy/pi/mantel-screensaver.service pi:/tmp/ && ssh -t pi 'sudo install -m 644 /tmp/mantel-screensaver.service /etc/systemd/system/ && sudo systemctl daemon-reload && systemctl show -p After -p Wants mantel-screensaver.service'
```
Both lines should name `network-online.target`. The new order takes effect at the next boot; nothing restarts now.

### Keep the Pi's log across reboots
Raspberry Pi OS keeps the journal in memory, so a reboot loses everything before it (2026-12-01: the 7:42 PM read
failure was gone after the 8:46 PM reboot). `deploy/pi/journald-mantel.conf` makes it persistent, capped at 50 MB and
a month. On the Mac:
```sh
scp deploy/pi/journald-mantel.conf pi:/tmp/ && ssh -t pi 'sudo mkdir -p /etc/systemd/journald.conf.d && sudo install -m 644 /tmp/journald-mantel.conf /etc/systemd/journald.conf.d/mantel.conf && sudo systemctl restart systemd-journald && sudo journalctl --flush && ls /var/log/journal'
```
The last line should list one folder (the machine's id). To undo: remove the file and restart `systemd-journald`.

### Make the text bigger or smaller
On the screen: Settings, Display, Text size (small, medium, large). It scales the panel and the slideshow's corner
together. `OVERLAY_SCALE` is gone; a leftover line in `/etc/mantel-screensaver.env` is ignored and can be deleted.

### Give the Pi its calendar (the Access service token)
The panel's calendar needs a service token. Make it in the Cloudflare dashboard as in `docs/deploy.md` step 6, then on
the Pi, typing the values into the editor and never into a chat:
```sh
sudo install -m 600 -o root -g root /dev/null /etc/mantel-access.env
sudoedit /etc/mantel-access.env
#   MANTEL_WORKER_URL=https://your-worker-host        (no path after the host)
#   MANTEL_ACCESS_CLIENT_ID=your_client_id.access
#   MANTEL_ACCESS_CLIENT_SECRET=your_client_secret
sudo systemctl restart mantel-screensaver.service
curl -s http://127.0.0.1:8787/api/week | head -c 200
```
The last line should start `{"state":"ok"`. Other states: `not_configured` (the file is missing, or the service file
lacks its `EnvironmentFile=-/etc/mantel-access.env` line), `access_denied` (the token or its Access policy is wrong:
check the Service Auth policy on the Worker's Access application), `signed_out` (Skylight and Google both need signing
in on the Worker), `unavailable` (the Worker cannot be reached, or it answered something that is not a week). Right after a restart it says `starting` until the first read finishes (a few seconds; up to 15 if the Worker is slow). Failed reads are logged as one line each kind: `journalctl -u mantel-screensaver --since today --no-pager | grep 'week:'`.
`/api/week` never prints the token or the Worker address. If the service does not start, `journalctl -u
mantel-screensaver.service -n 5` names the setting that is wrong, without its value.
To revoke: delete the service token in Zero Trust. The panel then shows "access was refused".

### Let the display add events (the + button)
The + button works only when the Worker knows which service token is the display. In `wrangler.local.jsonc` (never the
repo) add under `vars`: `"DISPLAY_CLIENT_ID": "<the mantel-pi token's Client ID, ending .access>"`, then deploy the
Worker. The Client ID is personal config, so it stays out of the repo. That token can then add events and nothing else;
edit and delete stay people-only. To switch it off, remove the line and deploy: the + button then says the display
isn't allowed to add events. If it says that with the line set, the Client ID does not match what Access puts in the
token (`common_name`); compare the two.

### On-screen settings: where they live, and resetting them
`/var/lib/mantel-screensaver/settings.json`, made by the service (`StateDirectory=`). To go back to defaults:
```sh
sudo systemctl stop mantel-screensaver.service
sudo rm /var/lib/mantel-screensaver/settings.json
sudo systemctl start mantel-screensaver.service
```
If Settings, Status says "Not saved", the service file is missing its `MANTEL_SETTINGS_FILE` line.

### The Photos grid is slow or shows full-size photos
The small copies are made by the photo job, in `.thumbs` inside the photo cache. After this version is installed, one
run of the job makes them for every photo already cached: `sudo systemctl start mantel-photos.service`, then
`ls /var/lib/mantel/photos/.thumbs | wc -l` should match the photo count.

### The browser asks to "Unlock Keyring"
That is the desktop's password keyring, asked by an ordinary desktop Chromium. The kiosk never shows it (it runs with
`--password-store=basic` and its own profile). For the desktop browser: Passwords and Keys, give the Login keyring an
empty password, or move `~/.local/share/keyrings` aside and log in again (it forgets stored secrets).

### The NAS changed address
The mount uses the NAS's address (reserved in the router). If it changes, the job reports `source unavailable` for
good. Fix the address in `/etc/fstab`, then `sudo systemctl daemon-reload && sudo systemctl restart remote-fs.target`.

### Turning the screen to portrait
Settings > Display > Screen and text > "Which way the screen stands" has three choices: **Landscape**, **Top left**
(portrait, the screen's top turned to the left) and **Top right** (its top turned to the right). Turn the screen on
its mount first, then tap the choice. There is no sensor: the setting is the only thing that turns the picture.

What happens: the page asks the screen service (`POST 127.0.0.1:8788/orientation?to=landscape|left|right`), which
turns every enabled output with `wlr-randr --transform normal|90|270`, reads it back, and puts it back every minute
if something reset it. labwc never turns a touch with the screen, so the service also rewrites the touch calibration
matrix in `~/.config/labwc/rc.xml` and reloads labwc (see [The viewer's window rule](#the-viewers-window-rule)). The
layout itself follows the screen's real shape through CSS, not the setting. Code: `src/orientation.ts`.

Needs, once: a deploy that includes the screen service's `/orientation` route, then `labwc-install.sh` (the file
must hold the `<calibrationMatrix>` element, or the picture turns and taps still land where landscape had them).
Seen on the wall 2026-12-18: transform 90 is "Top left".

The link viewer's window: the same rewrite sets the `chrome-*` rule's `ResizeTo` to 1080x1800 in portrait (1920x960
in landscape, as installed). labwc applies a window rule when a window opens, so a viewer open during a turn keeps
its old size until it is closed and opened again. No reinstall is needed: the rule is already in the Pi's rc.xml.

**Back to landscape when touch is wrong.** Taps land in the wrong place, so Settings cannot be reached. On the Pi
(`ssh pi`), save the setting first, or the page turns the screen back on its next load:

```sh
curl -s -X PUT -H 'Origin: http://127.0.0.1:8787' -H 'Content-Type: application/json' -d '{"orientation":"landscape"}' http://127.0.0.1:8787/api/settings
curl -s -X POST -H 'Origin: http://127.0.0.1:8787' 'http://127.0.0.1:8788/orientation?to=landscape'
```

**A tilt sensor (not built).** The picture, the touch and the layout would already follow a turn made through the
screen service's route. What a sensor needs in code: a reader on the Pi that waits for the screen to be still for a
second or two before asking, and saves the setting too; the page re-reading the setting (today it reads it only on
load and remembers the last turn it asked for, so after a sensor's turn the Settings switch would show the old value
and tapping it could do nothing); and an "Automatic" choice so the switch and the sensor do not fight.

### Screen off at night (the screen service)
The wall turns the monitor off in sleep hours and from the Sleep button, through a small user service in the desktop
session. Once, on the Pi, as the desktop user (not root), after a deploy that includes `dist/screen-cli.js`:

```sh
groups | grep -qw input && echo "input: ok"          # must print "input: ok" (to read the touchscreen)
command -v wlopm || sudo apt install -y wlopm
mkdir -p ~/.config/systemd/user
```
Then on the Mac, inside the repo:
```sh
scp deploy/pi/mantel-screen.service pi:.config/systemd/user/
```
Then on the Pi:
```sh
systemctl --user daemon-reload
systemctl --user enable --now mantel-screen.service
systemctl --user status mantel-screen.service --no-pager | head -5
journalctl --user-unit mantel-screen.service -n 20 --no-pager
```
The log should show `screen: watching ...-event-...` for the touchscreen and `listening on 127.0.0.1:8788; the screen
reads on`. `npm run deploy:pi` restarts it after each deploy and prints `screen service: active`.

Check, by hand (the wall awake): tap **Sleep** at the bottom of the side rail. The monitor shows "No signal" briefly,
then goes dark with the backlight off. Touch it: within about a second it lights and shows the calendar. Then
`journalctl --user-unit mantel-screen.service -n 5 --no-pager` shows `screen: off` and `screen: on (touch)`.

The service reads the screen again every 5 seconds; `screen: reads on (was off)` (or the reverse) means the screen changed without it, or its last reading was wrong. Seen once on 2026-11-28 just after a deploy restart: a lit screen read "off", and until this re-read the wall stayed lit through sleep hours.

If the screen stays dark: from ssh, `export XDG_RUNTIME_DIR=/run/user/$(id -u) WAYLAND_DISPLAY=wayland-0; wlopm --on '*'`.

If the log says `screen: asked on, still reads off` (or off, still reads on) while the wall is lit: a Raspberry Pi Connect screen-sharing session probably holds the screen. Close it (Disconnect); the service tries again at most once a minute, so the screen comes right within about two minutes. Connect shows the desktop whether or not the monitor is on, so ask what the wall itself shows.

**Going dark ends a Connect screen-sharing session (2026-12-03).** When the wall goes to sleep while `rpi-connect status` reports a screen-sharing session (checked after every off: on the Pi, `wlopm --off` exits cleanly and the lit screen reads off while a session holds it, seen 2026-12-03), the service restarts `rpi-connect-wayvnc.service` (the desktop user's unit) and tries once more. The viewer's Connect window drops; connecting again works and shows the dark desktop. The nightly 3 AM page reload starts the page dark, which counts as going to sleep, so a session open at that moment drops too. A session opened while the wall is already dark is left alone (the page asks for off once per sleep). The log shows:
- `screen: going dark with 1 Connect screen-sharing session(s) open; restarting wayvnc`, then `screen: off after wayvnc restarted` (it worked), or `screen: asked off after wayvnc restarted, reads ...` (it did not);
- `screen: could not read rpi-connect status at sleep, so wayvnc is left alone`: `rpi-connect status` failed or printed no `Screen sharing: ... (N sessions active)` line. Run `rpi-connect status` as the desktop user and compare;
- `screen: restarting wayvnc failed: ...`: try `systemctl --user restart rpi-connect-wayvnc.service` by hand and read its error.
To go back to the black page: `systemctl --user disable --now mantel-screen.service` (the page carries on without it).
If the page stops asking for two minutes while the screen is off, the service turns the screen on by itself.

### The wall flashes blue in sleep (the HDMI hold)
Found 2026-12-14: about 8 seconds after the screen goes off, the monitor drops off HDMI and comes back within a second.
The desktop takes it for a new screen and lights it, Mantel turns it off again, and so on every 10 seconds. The blue is
probably the monitor's own "no signal" page. The log shows `screen: reads on (was off)` then `screen: off`, over and
over, with `rpi-connect-wayvnc` crashing each time (`Selected output ... went away`): that crash is a result, not the
cause. Why the monitor drops off is not known: the Pi's port, the cable and the monitor's input search are all possible.

The fix keeps the port marked as connected. A small root service does it at every boot, for whichever HDMI port has the
monitor. A deploy does not install or change it. Install or update it from the Mac, in the repo folder:
```sh
scp deploy/pi/mantel-hdmi-hold.sh deploy/pi/mantel-hdmi-hold.service pi:/tmp/
ssh -t pi 'sudo install -m 755 /tmp/mantel-hdmi-hold.sh /usr/local/sbin/mantel-hdmi-hold && sudo install -m 644 /tmp/mantel-hdmi-hold.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable mantel-hdmi-hold.service && sudo systemctl restart mantel-hdmi-hold.service && rm /tmp/mantel-hdmi-hold.*'
```
- **Check:** `ssh pi 'journalctl -b -u mantel-hdmi-hold --no-pager'` shows `holding card1-HDMI-A-... as connected`. Then
  tap Sleep: the wall stays dark for a minute, and a touch wakes it.
- **The trade-off:** the Pi no longer notices the monitor being unplugged. After moving the cable, restart the Pi.
- **`no monitor found on any HDMI port`:** the monitor was off or unplugged for the first minute after boot. Turn it on,
  then `ssh -t pi 'sudo systemctl restart mantel-hdmi-hold'`.
- **Off:** `ssh -t pi 'sudo systemctl disable --now mantel-hdmi-hold'` puts the port back to normal at once.

### The wall is white, or its page is gone (the browser watchdog)
Found 2026-12-01: the wall page's renderer died and Chromium showed a white window for hours. The screen service
notices that the page has stopped asking about the screen (it asks every few seconds, lit or dark) and, when a restart
command is set, restarts the browser after two minutes of silence. Without the command it only logs
`kiosk: the wall page has been silent for ... s; no restart command is set`.

Set it up once. On the Mac, inside the repo:
```sh
scp deploy/pi/mantel-kiosk-restart.sh pi:bin/ && scp deploy/pi/mantel-screen.service pi:.config/systemd/user/
```
Try the restart by hand first, on the Pi (over ssh is fine): the wall should close and come back within about 15 seconds.
```sh
chmod +x ~/bin/mantel-kiosk-restart.sh && WAYLAND_DISPLAY=wayland-0 ~/bin/mantel-kiosk-restart.sh
```
Only when that works, turn the watchdog on, on the Pi: remove the `#` from the `MANTEL_KIOSK_RESTART` line, then reload.
```sh
sed -i 's/^#Environment=MANTEL_KIOSK_RESTART/Environment=MANTEL_KIOSK_RESTART/' ~/.config/systemd/user/mantel-screen.service
systemctl --user daemon-reload && systemctl --user restart mantel-screen.service
```
After a restart the log shows `kiosk: ... restarting the browser (try 1)` and, once the new page is up,
`kiosk: the wall page is asking again`. A page that does not come back is tried again after 10, 20, 40 and then every
60 minutes, never in a tight loop. The script turns the screen on before it starts the browser (started with the screen off, Chromium comes up as a window with tabs, not full screen), so at night the wall lights for a few seconds; the page then turns it off again. To turn it off, put the `#` back and reload. The restarted browser runs in its own
unit (`systemctl --user list-units 'mantel-kiosk-*'`), so a deploy's restart of the screen service does not close it.

**Why it died, 2026-12-21.** The page ran out of open files (Chromium allows a page 1,024). Each reply the page never read
kept one open, and the volume ask added one a minute. Every request in `public/panel.mjs` now goes through `fetchWhole`
(`public/panel-render.mjs`), which reads the reply to its end. If the wall goes white again, look here first, on the Pi.
Chromium's own messages (the desktop's error file; after a watchdog restart, the journal):
```sh
grep -a ':ERROR:' ~/.xsession-errors | cut -c1-200 | uniq -c -s 40 | tail -20; journalctl --user -u 'mantel-kiosk-*' --no-pager | tail -20
```
Many `Shared memory region is not valid` lines together mean the page ran out of open files. The page's open files now (the
largest number is the wall page; it should stay about level from one hour to the next):
```sh
for p in $(pgrep -f -- '--type=renderer.*mantel-kiosk'); do ls /proc/$p/fd | wc -l; done
```

**The warning before it happens (2026-12-22).** The screen service counts the wall page's open files once a minute
(`src/open-files.ts`) and logs the lowest and highest every hour. It warns when the hour's lowest has risen by 30 or more three
hours in a row, or at once at three quarters of the limit. The warning is in the log and on the wall (Settings > General
> Status, "Restart: Needed today"), and it goes away once the page has reloaded. On the Pi:
```sh
journalctl --user -u mantel-screen --since yesterday --no-pager | grep 'page files:'
```
A warning means something in the page is not letting go of files: restart the wall to buy a day, then find what was added.

### After a Chromium update (the browser restart)
An apt upgrade replaces Chromium's files, but a browser that is already running keeps the old program until it
restarts, and the wall's browsers otherwise restart only at a reboot. Since 2026-12-11 the screen service checks once
a minute whether the kiosk or the ring.com window runs a replaced program (`/proc/<pid>/exe` ends in ` (deleted)`).
If one does, it restarts it between 3:00 and 5:00 AM by the Pi's clock, only while the screen reads off and the link
viewer is closed, and at most once a night per browser (`src/browser-update.ts`). The kiosk restarts through the
watchdog's command above, so the screen lights for a few seconds; with no command set it only logs. The ring.com window
is asked to quit, and the ring-alerts service starts it again. The log shows `browser update: Chromium was updated;
...`. Check after an update, on the Pi:
```sh
for p in $(pgrep -f -- '--user-data-dir=.*mantel-(kiosk|ring-browser)'); do readlink /proc/$p/exe; done | sort | uniq -c
```
Any line ending in `(deleted)` is still the old program. Ring a test ring the next morning after a Chromium update:
the ring alerts depend on how Chromium hands notifications to the desktop.

### Emoji show as empty boxes
Chromium on the Pi needs a colour emoji font, or an event title like "Birthday 🎂" ends in a box. Once, on the Pi:
```sh
sudo apt install -y fonts-noto-color-emoji
```
Chromium loads fonts when it starts: the emoji appear after the 3 AM reload, or at once after `sudo reboot`.

### Read the calendar now
Settings, Display, Status: **Check now** beside the calendar's status ("Up to date, read at 7:06 AM") asks the Pi to read the calendar at once (the regular
read is every five minutes). The Pi reads at most once in 30 seconds however often it is tapped; a read already under
way is waited for. If the read fails the wall says so and keeps the last week it read.

### The USB picker says there is no stick, or a photo will not add
1. **Is it mounted, read-only, where the server looks?** `ssh pi 'findmnt -l -o TARGET,FSTYPE,OPTIONS | grep /media/'`.
   Expect one line per stick at `/media/<id>` with `ro`. A stick at `/media/<desktop user>/<id>` means the udev rule
   or udisks reload did not take (README, "Photos from a USB stick"); NTFS sticks are not covered.
2. **Is USB import on?** `ssh pi 'journalctl -u mantel-screensaver.service -b --no-pager | grep usb:'` should show
   `usb: photos from sticks under /media`. If not, `MANTEL_USB_ROOT=/media` is missing from `/etc/mantel-screensaver.env`.
3. **Can the service see it?** `ssh pi 'sudo -u mantel ls /media'`. A stick mounted after the service started should
   show in the open picker within a few seconds (it watches while it says "Waiting for a stick"); if it only shows after `sudo systemctl restart mantel-screensaver.service`,
   the mount is not reaching the service's namespace (note it in the build log).
4. **One photo marked with a cross:** the photo's bytes are not a JPEG, PNG or HEIC, or ImageMagick could not read it.
   "Out of room" is the 2 GB free-space floor, the same as phone uploads.

### A link in a meal does not open, or is plain text
1. **Is the allowlist loaded?** `ssh pi 'journalctl -u mantel-screensaver.service -b --no-pager | grep links:'` should
   show `links: N sites allowed`, and `ssh pi 'journalctl --user -u mantel-screen.service -b --no-pager | grep -e links: -e viewer:'`
   the same for the screen service. No line: `MANTEL_LINK_SITES` is missing (from `/etc/mantel-screensaver.env`, or
   commented out in the screen service). A "cannot be read" line on the screen service: `sudo chmod 644 /etc/mantel/link-sites.json`.
   Fix the file (README, "Links in meals"), restart both services, and reload the wall (or wait for the 3 AM reload).
2. **"Can't open ... yet" on the meal:** its site is not on the list; tap **Add site**. **Plain text:** the link is not
   https, or has a port, an IP address or a home-network name, or adding is off (`MANTEL_SETTINGS_FILE` is not set).
3. **"Couldn't open …" on the Close bar:** the screen service refused it or is down. `grep viewer:` in its log.
4. **The window opens but shows "blocked":** the page sent the viewer to a host not on the list (a redirect to
   another domain). Add that host only if the household trusts it.
5. **The window stays open after Close:** `ssh pi 'pkill -f "[m]antel-viewer"'` closes it; then check the screen
   service's log.
6. **The window has a title bar, or covers the Close bar:** the window rule is missing. See "The viewer's window rule".

### The viewer's window rule
labwc keeps the viewer above the wall with no title bar, at 1920x960 from 120 px down, so the wall's 120 px Close
bar along the top stays visible, out of reach of the Pi's own keyboard (moved from the bottom 2026-12-03; reinstall
the file after that change) (`deploy/pi/labwc-rc.xml`). Raspberry Pi OS starts labwc with `-m`, so the user file is merged with
`/etc/xdg/labwc/rc.xml`, not used instead of it. The rule matches `chrome-*`: on Wayland Chromium names an app
window `chrome-<host>__-<profile>` and ignores `--class`. The kiosk runs with `--kiosk`, not `--app`, so the rule does
not reach it; `tests/viewer.test.ts` fails if either changes. Install, from the Mac in the repo (it keeps a backup):

```
scp deploy/pi/labwc-rc.xml deploy/pi/labwc-install.sh pi:/tmp/
ssh pi 'sh /tmp/labwc-install.sh'
```

The same file maps touch to the screen's output (`<touch mapToOutput>`) and holds the touch calibration matrix
(`<libinput><device category="touch">`). labwc never turns a touch with the screen, so the screen service rewrites that
matrix and reloads labwc whenever the screen turns (2026-12-18); without the matrix element, a turned screen takes taps
where landscape had them. `labwc-install.sh` reads the output's name with `wlr-randr` and writes it
in, checks the XML, keeps the old file and reloads labwc. Undo:
`ssh pi 'cp -a ~/.config/labwc/rc.xml.before-install ~/.config/labwc/rc.xml && pkill -HUP -x labwc'`. A rule applies
when a window opens, so a running kiosk is never moved by a reload.

Raspberry Pi OS runs `/usr/bin/autotouch` at each login. It copies `rc.xml` to `rc.bak` and pipes it through
`xmlstarlet` to add a `<touch>` element under `openbox_config`. Our file's root is `labwc_config`, so nothing is added
and the rule comes back unchanged, only reformatted (seen after the 2026-12-02 9:52 PM reboot). An empty or broken
`rc.xml` comes back empty, which is why the file was 0 bytes before. Do not rename the root to `openbox_config`:
`autotouch` would then add touch mouse emulation, which turns a finger swipe into a mouse drag and stops scrolling.

### The viewer's ad blocker
uBlock Origin Lite, in the viewer's profile only, from a pinned release checked against its SHA-256
(`deploy/pi/viewer-adblock.sh`, which says where it comes from). Install or update, from the Mac in the repo:

```
scp deploy/pi/viewer-adblock.sh pi:/tmp/viewer-adblock.sh
ssh pi 'bash /tmp/viewer-adblock.sh'
```

Then, once: uncomment the `MANTEL_VIEWER_ADBLOCK` line in `~/.config/systemd/user/mantel-screen.service` on the Pi and
`systemctl --user daemon-reload && systemctl --user restart mantel-screen.service`. A hash mismatch stops the script
and leaves the installed copy as it was. To update: pick a release on github.com/uBlockOrigin/uBOL-home, put its
version and the `sha256sum` of its `.chromium.zip` in the script, commit, and run the two lines above again. To turn it
off, comment the line out again and restart the service.

### The wall is too quiet (volume and the loudness stage)
First check the Pi's master volume, which every app goes through. WirePlumber starts a new output at 0.40, about
24 dB below full, and that is what made the wall quiet on 2026-12-08:

```
ssh pi wpctl get-volume @DEFAULT_AUDIO_SINK@
ssh pi wpctl set-volume @DEFAULT_AUDIO_SINK@ 1.0
```

Since 2026-12-20 Mantel sets this itself: the wall's volume setting (music bar, the Playing sheet, or Wall volume
on the phone's Lights and heat page) is the master volume, and the screen service puts it back every 10 seconds if anything
moves it. So `get-volume` reads the family's level (0.50 for 50%), not 1.0. If the wall is quiet, raise the wall's
volume first. Set the monitor's own level once, loud enough at 100%. Above 1.0 is software gain and loud scenes
clip, so Mantel never goes above it. To limit the control to music only (videos, chimes and the doorbell stay at
full), add `Environment=MANTEL_VOLUME_SCOPE=music` in a drop-in for the screen service and restart it:

```
ssh pi 'mkdir -p ~/.config/systemd/user/mantel-screen.service.d && printf "[Service]\nEnvironment=MANTEL_VOLUME_SCOPE=music\n" > ~/.config/systemd/user/mantel-screen.service.d/volume-scope.conf && systemctl --user daemon-reload && systemctl --user restart mantel-screen'
```

A new output appears whenever the monitor reconnects as a different device (a new cable or monitor: on 2026-12-12 an
HDMI extension cable brought the 0.40 back). `deploy/pi/wireplumber-mantel-volume.conf` makes WirePlumber start every
new output at 1.0 instead. Outputs it has seen before keep their saved volume. Install it once, from the Mac in the
repo; the `wpctl settings` line applies it now, so WirePlumber is not restarted and no sound is cut:

```
ssh pi 'mkdir -p ~/.config/wireplumber/wireplumber.conf.d'
scp deploy/pi/wireplumber-mantel-volume.conf pi:.config/wireplumber/wireplumber.conf.d/51-mantel-volume.conf
ssh pi 'wpctl settings device.routes.default-sink-volume 1.0 && wpctl settings device.routes.default-sink-volume'
```

The last command should print 1.0. Remove: `ssh pi 'rm ~/.config/wireplumber/wireplumber.conf.d/51-mantel-volume.conf'`
(takes effect at the next boot).

For more than that, the loudness stage (`deploy/pi/mantel-loudness.sh`): a compressor (quiet sound such as film
dialogue comes up, loud sound is held back), makeup gain, and a limiter at -1 dB so nothing crackles. It is a
WirePlumber 0.5 smart filter: its own small PipeWire process (`mantel-loudness.service`, a user unit), which
WirePlumber puts between every app and the default output by itself. HDMI stays the default output and PipeWire is
never restarted, so turning it on or off doesn't cut a browser's sound; a playing app moves through it, or back, at
once. It needs the Debian package `swh-plugins`. On, from the Mac in the repo:

```
ssh -t pi 'sudo apt install -y swh-plugins'
scp deploy/pi/mantel-loudness.sh pi:/tmp/mantel-loudness.sh
ssh pi 'bash /tmp/mantel-loudness.sh on'
```

Off (apps play straight to HDMI again, master volume unchanged):

```
scp deploy/pi/mantel-loudness.sh pi:/tmp/mantel-loudness.sh
ssh pi 'bash /tmp/mantel-loudness.sh off'
```

`status` in place of `on` says whether it runs and which apps play through it. Tune by running `on` again with any of
`THRESHOLD_DB` (default -20), `RATIO` (4), `MAKEUP_DB` (8) or `LIMIT_DB` (-1), for example
`ssh pi 'MAKEUP_DB=12 bash /tmp/mantel-loudness.sh on'`. More makeup is louder overall; the defaults lift quiet sound
by 8 dB and bring the loudest sound down by about 2 dB. Files on the Pi: `~/.config/pipewire/mantel-loudness.conf`
and `~/.config/systemd/user/mantel-loudness.service`; it starts with PipeWire at boot. The first version (PR 16)
loaded into PipeWire itself from `~/.config/pipewire/pipewire.conf.d/mantel-loudness.conf`; `on` and `off` remove that
file if it is there (that once restarts PipeWire). With the first version on, Plex video stuttered on the wall
(2026-12-08), so test the stage with a video playing.

### Apps shows no tiles, or a tile does not open
1. **Is the file loaded?** `ssh pi 'journalctl -u mantel-screensaver.service -b --no-pager | grep apps:'` should show
   `apps: N YouTube picks, M web apps`, and `ssh pi 'journalctl --user -u mantel-screen.service -b --no-pager | grep apps:'` the
   same for the screen service. No line: `MANTEL_APPS` is missing (from `/etc/mantel-screensaver.env`, or commented out
   in the screen service). "cannot be read" on the screen service: `ssh pi 'sudo chmod 644 /etc/mantel/apps.json'`.
   A "dropped" line names the entry by its number and says what is wrong with it.
2. **The two services disagree** (tiles show, but a tap says "Couldn't open YouTube"): one of them was not restarted
   after the file changed. Restart both (README, "Apps: YouTube").
3. **The window opens but shows "blocked":** the guard was written before the file existed. Restart the screen service.
4. **A web app (Plex) shows "blocked":** its sign-in or a page moved to a host not in its `hosts`. Add that host to
   the entry only if you trust it, then restart the screen service.
5. **A web app asks to sign in again:** the viewer's profile was reset (`~/.config/mantel-viewer`). Sign in over Pi
   Connect with email and password.
6. **YouTube's own "unavailable" in the player:** the owner turned off playing on other sites, or the playlist is
   private. Pick another, or the channel's own playlist.

### Change the Wi-Fi from the wall
Off until these steps are done (README, "Wi-Fi on Mantel"). Do the first test at the wall with a phone hotspot,
not the home network, and with Pi Connect open in case the wall drops off.

1. **NetworkManager runs the Wi-Fi** (on the Pi): `nmcli -t -f DEVICE,TYPE,STATE device status` should show a line
   like `wlan0:wifi:connected`. If there is no `wifi` line, stop: the wall cannot use this.
2. **Install the polkit rule** (on the Mac, in the repo):
   ```sh
   scp deploy/pi/50-mantel-wifi.rules pi:/tmp/
   ssh -t pi 'sudo install -m 644 -o root -g root /tmp/50-mantel-wifi.rules /etc/polkit-1/rules.d/50-mantel-wifi.rules && rm /tmp/50-mantel-wifi.rules'
   ```
3. **Check the rule took, without joining anything** (on the Pi): `sudo -u mantel nmcli -t -f SSID,SIGNAL device wifi list --rescan yes | head -3`
   should list networks. "Not authorized" means polkit did not load the rule: `journalctl -u polkit -n 20 --no-pager`.
4. **Turn it on** (on the Pi):
   ```sh
   echo 'MANTEL_WIFI=on' | sudo tee -a /etc/mantel-screensaver.env
   sudo systemctl restart mantel-screensaver.service
   journalctl -u mantel-screensaver.service -n 5 --no-pager
   ```
   The journal should say `wifi: settings on the wall`.
5. **First test at the wall**, with a phone hotspot on: Settings > General > Wi-Fi. Pick the hotspot, type a wrong
   password, Join. Expect "Mantel couldn't join" and "Mantel is back on" the home network within about two and a
   half minutes ("still getting back on" means NetworkManager had not finished; the Settings line shows when it has). Then join the hotspot with the right password; then join the home network again from the wall.
6. **The new profile keeps its password:** while the wall is on the hotspot (joined from the sheet), reboot the Pi
   (`sudo reboot`) with the hotspot still on, then check what it came back on:
   `nmcli -t -f NAME,DEVICE connection show --active`. On the hotspot or the home network is fine. If it comes back
   with no Wi-Fi and asks for nothing, NetworkManager did not save the password with the profile: note it in the build
   log, and do not use this for a real change until it is fixed. Then join the home network again from the wall.
7. **If Pi Connect stays offline after a switch** (ssh works): `ssh pi 'rpi-connect status'`; "Subscribed to events:
   no" clears with `ssh pi 'systemctl --user restart rpi-connect'`.
8. **The log:** `journalctl -u mantel-screensaver.service --since today --no-pager | grep wifi:` shows only
   `joined a new network` or `join failed (reason)`, never a name or password.

**Turn it off:** remove the `MANTEL_WIFI=on` line from `/etc/mantel-screensaver.env` and restart the service. To take
the permission away too: `sudo rm /etc/polkit-1/rules.d/50-mantel-wifi.rules`.

### The Pi's Wi-Fi profiles and DNS
These live in NetworkManager on the Pi, not in the repo, and a deploy does not touch them (set 2026-12-03).

- **DNS:** each Wi-Fi profile the wall uses has a public resolver (Cloudflare: 1.1.1.1 and 1.0.0.1, IPv6
  2606:4700:4700::1111) with the router's DNS ignored. Why: some routers' DNS rebind protection refuses names that
  point at a home address, such as Plex's `*.plex.direct` name for a NAS, so Plex on the wall said "unable to connect
  securely" while it worked on other computers. The setting belongs to the profile: on a new network, set it again.
- **Priorities:** the main network's profile has `connection.autoconnect-priority` 10 (and stays pinned to the main
  router's access point); a backup network has 0, so NetworkManager prefers the main one and falls back when it is gone.
  Failover has not been tested at the wall.
- **A network joined from the wall** gets a bare profile: priority 0 and the router's DNS. After such a join, while the
  wall is on that network, set its DNS on the Pi (`ssh -t pi`, then run these on the Pi):
  ```sh
  u=$(nmcli -g UUID,TYPE connection show --active | grep ':802-11-wireless$' | cut -d: -f1)
  sudo nmcli connection modify "$u" ipv4.dns "1.1.1.1,1.0.0.1" ipv4.ignore-auto-dns yes ipv6.dns "2606:4700:4700::1111" ipv6.ignore-auto-dns yes
  sudo nmcli device reapply wlan0
  ```
  If this network is the new main one, also `sudo nmcli connection modify "$u" connection.autoconnect-priority 10`, and
  set the old main one to 0. Check: `nmcli -f NAME,AUTOCONNECT-PRIORITY connection show` and
  `resolvectl status wlan0 2>/dev/null || cat /etc/resolv.conf`.

- **No duplicate-address check (2026-12-05):** `deploy/pi/networkmanager-mantel.conf` turns off NetworkManager's
  IPv4 duplicate-address detection for every profile. Why: it reported a conflict with no real device behind it
  (`conflict detected for IP address ... with host 00:00:00:00:00:00` in the journal) and deleted the route for the home
  network, so the Pi reached its neighbours through the router: ping from the Mac came back with TTL 63 now and then,
  and `ssh pi` failed with `kex_exchange_identification: ... Connection reset` about 1 time in 25. Install from the Mac,
  in the repo folder (the reboot applies it):
  ```sh
  scp deploy/pi/networkmanager-mantel.conf pi:/tmp/ && ssh -t pi 'sudo install -m 644 /tmp/networkmanager-mantel.conf /etc/NetworkManager/conf.d/mantel.conf && sudo reboot'
  ```
  Check after the reboot: `ssh pi '/usr/sbin/NetworkManager --print-config | grep dad; ip -4 route'` shows
  `ipv4.dad-timeout=0` and a `192.168.1.0/24 dev wlan0` line (your home network's range in place of 192.168.1.0/24). If that line is ever missing,
  `ip route get` to a neighbour says `via` the router, and `journalctl | grep "conflict detected"` shows what removed it.
  Undo: delete `/etc/NetworkManager/conf.d/mantel.conf` and reboot.

### Slow Wi-Fi: the throughput watchdog
For the stalls where the Pi stays joined to Wi-Fi but downloads crawl, or nothing gets through at all, not even to the
router (README, "Throughput watchdog"). It runs every minute (mostly a router ping; a 2 MB download every 15 minutes). It is a
root timer, separate from the server, and a deploy does not install or change it. Install or update it from the Mac,
in the repo folder:
```sh
scp deploy/pi/mantel-wifi-throughput.sh deploy/pi/mantel-wifi-throughput.service deploy/pi/mantel-wifi-throughput.timer pi:/tmp/
ssh -t pi 'sudo install -m 755 /tmp/mantel-wifi-throughput.sh /usr/local/sbin/mantel-wifi-throughput && sudo install -m 644 /tmp/mantel-wifi-throughput.service /tmp/mantel-wifi-throughput.timer /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable mantel-wifi-throughput.timer && sudo systemctl restart mantel-wifi-throughput.timer && rm /tmp/mantel-wifi-throughput.*'
```
- **Check it:** `ssh pi 'systemctl list-timers mantel-wifi-throughput.timer --no-pager; journalctl -u mantel-wifi-throughput --since today --no-pager | grep wifi-throughput'`.
  A fast probe or an answering router logs nothing; every bad check and every action logs a `wifi-throughput:` line. Actions and their
  times (which the daily caps count) are in `/var/lib/mantel-wifi-throughput/actions`.
- **Only log, act on nothing:** `ssh -t pi "echo WT_MODE=watch | sudo tee /etc/mantel-wifi-throughput.env"`.
  **Off:** the same with `WT_MODE=off`, or `ssh -t pi 'sudo systemctl disable --now mantel-wifi-throughput.timer'`.
  Back to acting: `ssh -t pi 'sudo rm /etc/mantel-wifi-throughput.env'`. The file is read at each run; no restart.
- **Other settings** go in the same file, one `NAME=value` a line: `WT_BYTES` (probe size), `WT_MAX_SECONDS`,
  `WT_MAX_RELOADS`, `WT_MAX_REBOOTS` (a day each), `WT_CONFIRM_GAP` (seconds between confirming probes, 60),
  `WT_PROBE_EVERY` (seconds between downloads, 900), `WT_IFACE` (watch only that device, such as a USB adapter's).
- **Never reload the Wi-Fi driver over ssh by hand:** `modprobe -r` cuts the ssh session's own link before the reload
  finishes and leaves the Pi off Wi-Fi until a power cycle (2026-12-08). The watchdog runs it inside its own service.
- **With a USB adapter:** nothing to change; it probes whichever Wi-Fi device is connected and reloads that device's
  driver. Turn it off as above if the adapter never stalls and the data is not wanted.

### Is the Pi busy? The CPU log
A small service that writes one line every 30 seconds to `/var/log/mantel-cpu/cpu.log`: the machine's CPU busy share,
load, temperature, clock, throttle flags, free memory, wayvnc's share (a Pi Connect screen share; near 0 % means nobody
is watching) and the five busiest processes, with Chromium named by process type and profile (the viewer's renderer is
`chromium[renderer,mantel-viewer]`). It only reads `/proc` and `/sys`, runs as its own user at the lowest priority with
no network, and rotates at 5 MB keeping 4 old files (about three weeks). A deploy does not install or change it.
Install or update it from the Mac, in the repo folder:
```sh
scp deploy/pi/mantel-cpu-log.sh deploy/pi/mantel-cpu-log.service pi:/tmp/
ssh -t pi 'sudo install -m 755 /tmp/mantel-cpu-log.sh /usr/local/sbin/mantel-cpu-log && sudo install -m 644 /tmp/mantel-cpu-log.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now mantel-cpu-log.service && sudo systemctl restart mantel-cpu-log.service && rm /tmp/mantel-cpu-log.*'
```
- **Report:** `ssh -t pi 'sudo mantel-cpu-log summary 24'` (any number of hours): average and peak CPU, minutes at
  80 % or more, peak load, hottest, any throttling, minutes of screen share, and the busiest processes.
- **Around a moment:** `ssh -t pi 'sudo grep T19:1 /var/log/mantel-cpu/cpu.log'` (lines from 7:10 to 7:19 PM).
  `sudo` because the log sits in systemd's private log folder.
- **Settings** in `/etc/mantel-cpu-log.env`, one `NAME=value` a line: `CL_INTERVAL` (seconds), `CL_TOP` (processes a
  line), `CL_MAX_BYTES`, `CL_KEEP`. Then `ssh -t pi 'sudo systemctl restart mantel-cpu-log'`.
- **Off:** `ssh -t pi 'sudo systemctl disable --now mantel-cpu-log'`. The log stays until removed.

### Family polls: set up

Once, before deploying the change that adds polls. `wrangler.local.jsonc` is a full copy of `wrangler.jsonc`: add the
`ROOM` binding (`{ "name": "ROOM", "class_name": "FamilyRoom" }`) and the `v5` migration (`{ "tag": "v5",
"new_sqlite_classes": ["FamilyRoom"] }`) exactly as `wrangler.example.jsonc` has them, then deploy the Worker as
usual. Without them the Worker still deploys and `/app/polls` says "Polls are not set up yet". Then deploy the Pi
(`npm run deploy:pi`). Each phone picks who it is on its first visit to Polls (under Family), or in Settings.

### Phone notifications: set up

Once, before deploying the change that adds them. In `wrangler.local.jsonc` add the `PUSH` binding (`{ "name": "PUSH",
"class_name": "PushBox" }`) and the `v6` migration (`{ "tag": "v6", "new_sqlite_classes": ["PushBox"] }`) exactly as
`wrangler.example.jsonc` has them, then deploy the Worker as usual. There is no key to make or paste: the Worker makes
its own. Without the binding, Notifications says "not set up" and nothing is sent. Then each phone turns them on under
Settings (the person at the top right), Notifications: the first switch turned on sends one, "Notifications are on". If the
push service doesn't take it the switch goes back off and the page says so; the Worker's log has
`{"push":"refused","status":...}`. If a phone that was working gets nothing, turn its switches off and on again.

### Speak: set up

Once, before deploying the change that adds it. `wrangler.local.jsonc` is a full copy of `wrangler.jsonc`: add
`"ai": { "binding": "AI" }` exactly as `wrangler.example.jsonc` has it, then deploy the Worker as usual. There is nothing to
create and no key to make; Cloudflare gives every account 10,000 free units a day, and a sentence uses about 10. Without the
binding, or without Ask Mantel's key, the kitchen has no Speak button and the phone has no switch for it. Then let the
kitchen's browser use its mic ([linux-pc.md](linux-pc.md), section 3) and deploy the kitchen.

### Home control: set up (thermostats and lights)

Once, after the change that adds it is deployed. Every key goes into the setup page, never a chat, a file or a
Wrangler var.

1. **Config first.** `wrangler.local.jsonc` is a full copy of `wrangler.jsonc`: add the `HOME` binding
   (`{ "name": "HOME", "class_name": "HomeSession" }`) and the `v3` migration (`{ "tag": "v3", "new_sqlite_classes":
   ["HomeSession"] }`) exactly as `wrangler.example.jsonc` has them, then deploy the Worker as usual.
2. **Google.** On the Google web client, add the redirect URI the setup page shows
   (`https://<your-worker-host>/app/setup/home/nest/done`). Open `/app/setup/home`, fill in the client ID, the
   client secret and the Device Access project ID, **Save Google keys**, then **Connect Nest**, follow the link, sign
   in with the account the thermostats are in, pick the home and turn on each thermostat. The page should say
   **Connected**; the wall's rail shows **Home** within 30 minutes (or open Home after a reload).
3. **Google's 7-day limit.** A client whose consent screen is in Testing loses its sign-in after 7 days (the wall
   then says the thermostats are signed out). Either make a Personal-mode client (Google Auth Platform, Personal;
   only the account that made it can sign in; no 7-day limit, no verification), put its ID in the Device Access
   project and on this page, and connect again; or publish the app.
4. **Tuya.** Fill in the Access ID and Access secret from the Tuya Cloud project's overview, **Save Tuya keys** (it
   checks them with Tuya first). Then save the date the free plan ends (Tuya site: Cloud, Cloud Services, IoT Core,
   My Subscriptions). Two weeks before it, phones that turned on **Smart Life plan ending** in Settings,
   Notifications get one notification; one week before it, Manage and the wall's House screen warn in yellow.
5. **Extending Tuya's free plan (do it early).** IoT Core's free tier is a *trial*, not a standing free plan: it ends
   on its date unless you extend it by hand, and Tuya reviews each extension before it applies. On
   [platform.tuya.com](https://platform.tuya.com/): **Cloud**, **Cloud Services**, **IoT Core**, **My Subscriptions**,
   **Extend Trial Period**. Choose **6 Months**, **Individual Developer** and **Less than 50 devices**, and give a short
   overview of personal use (for example "Personal home use: a family wall calendar that switches my own Smart Life
   lights and plugs"). The request then shows as "being reviewed" until Tuya approves it; others report anything
   from minutes to days, so apply weeks before the end date, not in its last days. Mantel's notification comes two weeks before, so
   act on it that day; the yellow warning a week later may leave too little time for the review. If the plan lapses, the lights stop working on the wall
   (it says the free plan has ended). Once approved, save the new end date on Manage, Home. Repeat every 6 months.

### Doorbell: set up (the Ring popup)
A ring shows "Someone's at the door" on the wall with one frame from the doorbell's live view (README, "Doorbell").
The `mantel-ring` service runs as its own user; the Ring token is on the Pi only and never leaves it. Once, on the Pi:

```
sudo apt install -y ffmpeg
sudo useradd --system --no-create-home --shell /usr/sbin/nologin mantel-ring
sudo mkdir -p /opt/mantel/ring
```

Then on the Mac, inside the repo (the deploy installs ring-client-api into `/opt/mantel/ring` from the lockfile,
because that folder now exists; it needs `npm` on the Pi):

```
git switch main && git pull && npm run deploy:pi && scp deploy/pi/mantel-ring.service pi:/tmp/
```

Then on the Pi:

```
sudo cp /tmp/mantel-ring.service /etc/systemd/system/ && sudo systemctl daemon-reload
sudo systemctl enable --now mantel-ring.service
sudo -u mantel-ring node /opt/mantel/dist/ring-signin.js
```

The last step asks for the Ring email, the password (not shown as typed) and the code Ring sends, and prints
"Signed in." The service picks the token up within a minute. Check: Settings > General > Status shows
Doorbell: Working, and `journalctl -u mantel-ring -n 20` shows `ring: listening to 1 doorbell`. The Ring app lists
"Mantel wall" under Control Center > Authorized Client Devices; removing it there signs the wall out.

**Signed out** (Status says "Signed out: sign in again on the Pi"): run the `ring-signin.js` line again. Never copy the
token file to another machine: Ring rotates it, and two holders break each other.
**A ring shows nothing on the wall** (the Ring phone app does get it): see "Doorbell: ring alerts" below; rings come
from the Ring browser, not from this service. This service only takes the picture; its own push alerts no longer
arrive (2026-12-07), and `Register request has failed with Error=PHONE_REGISTRATION_ERROR` in its journal is harmless.
**No picture, and the journal shows `ICE connection failed`**: the unit in /etc/systemd/system is older than
deploy/pi/mantel-ring.service (it lacks `AF_NETLINK`). Copy the new file over it as in the set-up steps above,
`sudo systemctl daemon-reload`, then `sudo systemctl restart mantel-ring.service`.
**No picture** on a ring: `journalctl -u mantel-ring` says `no ffmpeg` (install it) or `no picture`. Live view can
fail on a battery doorbell with a weak Wi-Fi signal or a low battery; the ring still shows.
**No chime** on a ring (the popup shows): Settings > General > Doorbell sound is On; the monitor's volume is up; the
kiosk was started with `--autoplay-policy=no-user-gesture-required` (deploy/pi/mantel-kiosk.sh, copied to
~/bin/mantel-kiosk.sh, then the wall's browser restarted). Without that flag the chime plays only after someone has
touched the wall since the page last loaded.
**Turn it off:** Settings > General > Doorbell Off (the wall stops asking), or
`sudo systemctl disable --now mantel-ring.service` (the Doorbell lines leave Settings).

### Doorbell: ring alerts (the Ring browser)
Rings reach the wall from ring.com's own browser alerts (README, "Doorbell"). A Chromium window on the Pi, signed in to
ring.com with alerts on, stays open and minimised; `mantel-ring-alerts` reads its alerts and tells `mantel-ring`.
Set up once, after the deploy that brings `dist/ring-alerts-cli.js`. On the Mac, inside the repo:

```
scp deploy/pi/mantel-ring-alerts.service deploy/pi/labwc-rc.xml pi:/tmp/
```

Then on the Pi, as the desktop user (not sudo). The first line reuses the profile from the 2026-12-07 test, which is
already signed in with alerts on; skip it on a Pi that never had that test, and sign in as below instead.

```
mv ~/.config/ring-push-test ~/.config/mantel-ring-browser
cp /tmp/labwc-rc.xml ~/.config/labwc/rc.xml && labwc --reconfigure
mkdir -p ~/.config/systemd/user && cp /tmp/mantel-ring-alerts.service ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now mantel-ring-alerts.service
```

Check: the Ring window does not show over the wall; `journalctl --user -u mantel-ring-alerts -n 20` says
`ring alerts: watching for rings`; within a minute Settings > General > Status no longer says "Not getting rings". Press the
doorbell: the journal says `ring alerts: a ring from ring.com` and the popup opens.

**Sign in to ring.com** (first time without the test profile, or when rings stop and the Ring window shows Ring's sign-in
page). On the Pi, as the desktop user; the window opens over the wall:

```
systemctl --user stop mantel-ring-alerts.service
systemd-run --user --unit=ring-signin-window --setenv=WAYLAND_DISPLAY=wayland-0 chromium --user-data-dir=$HOME/.config/mantel-ring-browser https://account.ring.com
```

Sign in (password and the code Ring sends), then in ring.com's Notification settings turn on Web Push for the doorbell
and press Enable when the browser asks. Close the window, then `systemctl --user start mantel-ring-alerts.service`.
ring.com lists this browser under Control Center > Authorized Client Devices; removing it there stops the rings.

**Rings stop** with Status still "Working": ring.com may have signed the browser out (sign in as above), or changed the
alert's wording. Watch for the alert while ringing:
`export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u)/bus; timeout 60 dbus-monitor --session "interface=org.freedesktop.Notifications,member=Notify"`.
A Notify from Chromium whose title is not "Ding Alert", or whose text does not start with account.ring.com, means the
wording changed (src/ring-alerts.ts). No Notify at all means the browser got nothing.
**Turn it off:** `systemctl --user disable --now mantel-ring-alerts.service` (the Ring window closes with it).

### Not yet checked on the Pi
Seen working on the Pi on 2026-11-15: the calendar with the real service token, the settings file under systemd,
thumbnails from the real photo job, a reboot. Still unchecked: adding an event with the + button (fakes only so far,
and it needs `DISPLAY_CLIENT_ID` on the Worker), sleep at night, touch (there is no touch screen yet), and the two
kiosk flags that stop pinch-zoom and swipe-back.
Screen blanking on the monitor; browser memory growth over hours (a nightly restart is the fix if it grows); the first
run across the 23:00 to 06:00 NAS power-off; video; a hard power cut. The memory ceiling and restart plan are in
`display-app-design.md` (Project doc) until built.

## Texts stop reaching the wall

Setup and the outcome codes are in `docs/texts.md`. On the Mac, in the repo: `npx wrangler tail -c wrangler.local.jsonc`, then text the number from a listed phone.
- No line at all: the email never reached the Worker. Check Gmail (is the text there? did the filter forward it?) and Cloudflare Email Routing's activity log.
- `not_voice` or `no_words` for a real text: Google changed its email. Get a new sample ("Show original", personal parts replaced) and update `worker/texts-mail.ts` and its fixture.
- `not_listed`: the number is missing from `TEXTS_SENDERS`, or written differently (+1 and ten digits).

## Not covered here

Real values and the Cloudflare account's contents are not in the repo. If you lose `wrangler.local.jsonc`, rebuild
it from `wrangler.example.jsonc`: the Calendar ID, frame id, time zone, Access team host and AUD tag come from the
Google and Cloudflare dashboards.
