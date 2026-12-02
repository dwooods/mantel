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
frame"). The NAS is switched off from 23:00 to 07:00. The full setup is in [photo-job.md](photo-job.md).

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
   Exit 0 with `source unavailable` is the NAS being off (normal 23:00 to 07:00). Exit 2 means the share looked empty
   while the cache has photos (usually the mount is down): check `ls /mnt/mantel-frame`; the cache is left alone.
   Exit 1 means one photo failed to convert; the old copy stays. Never `umount` the folder by hand (it kills the
   automount); stop the mount unit instead (photo-job.md).
3. **Screen:** the page re-reads the list every 10 minutes, so allow that after the job has run.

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
To go back to the black page: `systemctl --user disable --now mantel-screen.service` (the page carries on without it).
If the page stops asking for two minutes while the screen is off, the service turns the screen on by itself.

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

### Not yet checked on the Pi
Seen working on the Pi on 2026-11-15: the calendar with the real service token, the settings file under systemd,
thumbnails from the real photo job, a reboot. Still unchecked: adding an event with the + button (fakes only so far,
and it needs `DISPLAY_CLIENT_ID` on the Worker), sleep at night, touch (there is no touch screen yet), and the two
kiosk flags that stop pinch-zoom and swipe-back.
Screen blanking on the monitor; browser memory growth over hours (a nightly restart is the fix if it grows); the first
run across the 23:00 to 07:00 NAS power-off; video; a hard power cut. The memory ceiling and restart plan are in
`display-app-design.md` (Project doc) until built.

## Not covered here

Real values and the Cloudflare account's contents are not in the repo. If you lose `wrangler.local.jsonc`, rebuild
it from `wrangler.example.jsonc`: the Calendar ID, frame id, time zone, Access team host and AUD tag come from the
Google and Cloudflare dashboards.
