# Build your own Mantel

This is the whole path from a box of parts to a working wall, in the order you will need it. Every step that happens
on someone else's site links to the page you need. Steps that are already written up in this repo link to that
section instead of repeating it.

Read this first:

- **Mantel has been built once, for one family.** Every step below has run on our wall, but nobody else has followed
  this guide end to end yet. Expect a rough edge or two, and please
  [open an issue](https://github.com/dwooods/mantel/issues) when you hit one.
- **You don't need Skylight.** `npm run setup` (step 4) asks whether you have it and sets Mantel up for Skylight or for
  Google Calendar. What differs: [With or without Skylight](../README.md#with-or-without-skylight).
- **Skylight is unofficial here.** With Skylight, Mantel talks to Skylight through
  [`@davidwoods/skylight-mcp`](https://github.com/dwooods/skylight-mcp), a reverse-engineered client for Skylight's
  private API. It can break whenever Skylight changes that API, and using it may break Skylight's terms. The
  [README](../README.md) has the full warning. Read it before you start.
- **Some things are still fixed to our house.** They are listed in
  [What you will have to change](#what-you-will-have-to-change) at the bottom. Read that list before you buy parts.
- **Values in this guide are placeholders.** `your-worker-host`, `your_frame_id` and the like stand for your own
  values. Your real values go only in `wrangler.local.jsonc` (gitignored), in files on the Pi, and in the setup pages.
  Never commit them.

## Contents

1. [Parts](#1-parts)
2. [Accounts](#2-accounts)
3. [Your computer](#3-your-computer)
4. [The Worker (Cloudflare)](#4-the-worker-cloudflare)
5. [Skylight or Google Calendar](#5-skylight-or-google-calendar)
6. [Who can sign in](#6-who-can-sign-in)
7. [The Pi](#7-the-pi)
8. [The phone site](#8-the-phone-site)
9. [Optional features](#9-optional-features)
10. [Check it works](#10-check-it-works)
11. [Keeping it up to date](#keeping-it-up-to-date)
12. [What you will have to change](#what-you-will-have-to-change)

## 1. Parts

All plug-in. No soldering.

| Part | What it does | Notes |
|---|---|---|
| Raspberry Pi 5, 8 GB | Runs the wall | The only board Mantel has run on. Calendar, meals and slideshow alone peaked near 1 GB; 4 GB is likely enough for the full wall but untested. On a smaller board, turn off Apps and the doorbell |
| [Raspberry Pi Active Cooler](https://www.raspberrypi.com/products/active-cooler/) | Keeps the Pi cool under a browser that never closes | |
| 15.6 in 1920x1080 HDMI touchscreen, 12 V, VESA 75x75 | The wall | Mantel's layout is built and measured for 1920x1080 |
| 12 V 5 A (60 W) desktop power supply, 5.5 x 2.1 mm plug | One supply for everything | |
| 5.5 x 2.1 mm DC splitter, 1 female to 2 male | Splits 12 V to the screen and the converter | |
| 12 V (9-36 V) to 5 V 5 A USB-C buck converter | Powers the Pi from the same supply | The Pi 5 wants 5 V 5 A |
| Storage: a microSD card, or an M.2 HAT plus a 2230 NVMe SSD | Holds the OS, photos and the photo cache | Ours boots from NVMe. microSD should work but is untried |
| 3D-printed cradle | Holds the screen, with the Pi, converter and wires on its back | Print files aren't published yet (the designs are still being test-printed). Any VESA 75 mount works in the meantime |

The wiring diagram is on the [Mantel Hardware and setup page](https://thewoodshed.dev/mantel/setup/).

## 2. Accounts

Make the required ones before step 4. The optional ones only matter for the feature beside them.

| Account | Needed for | Required? | Where |
|---|---|---|---|
| Skylight | The calendar and meals | Only if you use Skylight | [ourskylight.com](https://ourskylight.com/) |
| Cloudflare (free plan) | The Worker, Access sign-in, the phone site | Yes | [Sign up](https://dash.cloudflare.com/sign-up) |
| Cloudflare Zero Trust (free plan) | Access: who can open the phone site, and the Pi's service token | Yes | [Get started](https://developers.cloudflare.com/cloudflare-one/setup/) |
| GitHub | Cloning the repo (any Git host works if you copy it) | Yes | [github.com](https://github.com/signup) |
| Raspberry Pi ID | Reaching the Pi's screen from your computer with Raspberry Pi Connect | Optional, handy | [Connect docs](https://www.raspberrypi.com/documentation/services/connect.html) |
| A domain on Cloudflare | Texts to the wall (Email Routing needs a domain) | Only for texts | [Register a domain](https://developers.cloudflare.com/registrar/get-started/register-domain/) |
| Google Voice + Gmail | Texts to the wall | Only for texts (US only) | [voice.google.com](https://voice.google.com/) |
| Google Cloud project | The calendar, if you have no Skylight. Also address search (Places API) and Nest thermostats | Yes without Skylight; otherwise only for those | [console.cloud.google.com](https://console.cloud.google.com/) |
| Google Device Access | Nest thermostats. One-time registration fee | Only for Nest | [Register](https://developers.google.com/nest/device-access/registration) |
| Tuya Developer (Tuya IoT Platform) | Smart Life lights and plugs. Free IoT Core trial that you extend by hand every 6 months; Tuya reviews each extension, so apply weeks early ([how](runbook.md#home-control-set-up-thermostats-and-lights), step 5) | Only for Smart Life | [Tuya Developer Platform](https://developer.tuya.com/en/) |
| Ring | Doorbell popup on the wall | Only for a Ring doorbell | [ring.com](https://ring.com/) |
| Cloudflare R2 | Off-site copy of photos added on the wall | Optional | [R2 get started](https://developers.cloudflare.com/r2/get-started/) |

## 3. Your computer

The Worker is deployed from your computer, and so is the Pi's code. Our setup is a Mac; Linux should work the same.
The `npm run family` script (step 6) uses the macOS Keychain, so it is Mac-only today.

1. Install Node.js 22.12 or newer ([nodejs.org](https://nodejs.org/en/download), or `brew install node` with
   [Homebrew](https://brew.sh/)) and Git.
2. Clone and check the build:
   ```sh
   git clone https://github.com/dwooods/mantel.git
   cd mantel
   npm ci
   npm run typecheck && npm test && npm run build
   ```
3. Optional, to see what you are building before touching any account: `npm run demo:wall` opens the real wall with a
   made-up family at <http://127.0.0.1:8787/>. See [demo.md](demo.md).

## 4. The Worker (Cloudflare)

The Worker is the only thing that holds your Skylight sign-in and other keys. The Pi and the phones reach it through
Cloudflare Access. The detailed steps, with the checks after each one, are in [deploy.md](deploy.md). In order:

1. **Sign Wrangler in to Cloudflare:** `npx wrangler login`
   ([Wrangler docs](https://developers.cloudflare.com/workers/wrangler/commands/general/#login)).
2. **Make your config:** `npm run setup`. It asks whether you have Skylight, your
   [time zone](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones), and then your Skylight frame ID, or your
   family's names and Google Calendar ID. It writes `wrangler.local.jsonc` and lists your next steps. An ID you don't have
   yet can wait: press Return and add it in step 5. Leave the other placeholders for now. `git status` must never list
   `wrangler.local.jsonc`.
3. **First deploy:** `npx wrangler deploy -c wrangler.local.jsonc`. It prints the Worker's address
   (`https://mantel-worker.<your-subdomain>.workers.dev`). With Access not yet set, the Worker refuses everything,
   which is what you want. Check it: [deploy.md step 3](deploy.md#3-first-deploy).
4. **Turn Access on** for the Worker's `workers.dev` address, allow only your family's email addresses, then copy
   the Application Audience (AUD) tag and your team domain into `wrangler.local.jsonc` and deploy again.
   Steps: [deploy.md step 5](deploy.md#5-turn-access-on). Cloudflare's pages:
   [Access on workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/#manage-access-to-workersdev),
   [Get your AUD tag](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/#get-your-aud-tag).
5. **Make the Pi's service token** in Zero Trust and add a Service Auth policy for it to the same Access application.
   Copy the Client Secret when it is shown; Cloudflare never shows it again. Steps:
   [deploy.md step 6](deploy.md#6-the-pis-service-token-later-not-needed-for-the-first-test).
   Cloudflare's page:
   [Service tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/).
6. **Tell the Worker which token is the wall:** put the token's Client ID (it ends in `.access`) in
   `DISPLAY_CLIENT_ID` and deploy. Two things need it: the wall's + button (without it the wall can read but not add),
   and the wall's health reports, so without it the Manage page's Mantel tile stays grey and the Worker refuses the
   Pi's reports.
   See [the runbook](runbook.md#let-the-display-add-events-the--button).

## 5. Skylight or Google Calendar

Follow the one you picked in `npm run setup`.

### With Skylight

1. **Find your frame ID:** sign in to the Skylight web app; it lands on
   `https://ourskylight.com/my-skylight/<number>`. That number is the frame ID
   ([skylight-mcp: Finding your Frame ID](https://github.com/dwooods/skylight-mcp#finding-your-frame-id)). Treat it
   as a secret.
2. Put it in `SKYLIGHT_FRAME_ID` in `wrangler.local.jsonc` and deploy.
3. **Sign the Worker in to Skylight:** open `https://your-worker-host/app/setup/skylight` in a desktop browser and
   follow [Skylight sign-in](deploy.md#skylight-sign-in). Mantel keeps its own sign-in. Never copy a Skylight token
   from another app: the first one to refresh signs the other out.
4. Open `https://your-worker-host/app/week`. `sources.skylight` should read `ok`.

Google is optional here. Setting it up as below, but leaving `SKYLIGHT_FRAME_ID` and `WRITE_BACKEND` as they are, makes the
"Run without Skylight" switch usable for the day Skylight breaks. See
[the runbook](runbook.md#skylight-stops-working-run-without-it).

### Without Skylight: Google Calendar

1. **Pick the calendar** new events go to. A new one for the family is best: Google Calendar on a computer, Other
   calendars, +, Create new calendar.
2. **Make a service account.** In a Google Cloud project, turn on the
   [Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com), then make a
   [service account](https://cloud.google.com/iam/docs/service-accounts-create) and a
   [JSON key](https://cloud.google.com/iam/docs/keys-create-delete) for it. It needs no role in the project.
3. **Share the calendars** [with the service account's email address](https://support.google.com/calendar/answer/37082):
   "Make changes and see event details" for the calendar in step 1, "See event details" for any others you want shown.
4. **Check the IDs** in `wrangler.local.jsonc`: `GOOGLE_CALENDAR_ID` is the calendar from step 1, and
   `GOOGLE_READ_CALENDARS` the others, with commas between. The Calendar ID is in the calendar's settings, under Integrate
   calendar. Deploy again if you changed them.
5. **Save the key in the Worker:** [deploy.md step 4](deploy.md#4-set-the-google-key).
6. Open `https://your-worker-host/app/setup`. Google Calendar should be green. If it is red, one of the calendars isn't
   shared, or its ID is wrong: every calendar must be readable, or none is shown.

Meals live only in Mantel on this path, and there is no copy anywhere else.

## 6. Who can sign in

Access lets in only the people on your Zero Trust email list (ours is named Family). Mantel keeps no list of its own. People sign in with a one-time code by email, then can save a passkey. You can edit that list in the Zero Trust dashboard, or
from your Mac with `npm run family -- add someone@example.com` once the one-time setup in
[family-access.md](family-access.md#one-time-setup) is done (it needs a Cloudflare
[API token](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/) kept in the Keychain).

Before you add anyone else to your Cloudflare *account* (not the family list), read the first rule in
[the runbook](runbook.md#rules-that-are-easy-to-forget).

## 7. The Pi

On a PC instead of a Pi (Debian beside Windows): [linux-pc.md](linux-pc.md) lists what differs from this section.

Commands marked **Pi** run on the Pi (over SSH is fine unless it says the desktop). Commands marked **computer** run
in your clone of the repo.

### 7.1 Flash and first boot

1. Put the Pi together: Active Cooler, and the M.2 HAT and SSD if you use one
   ([M.2 HAT+ guide](https://www.raspberrypi.com/documentation/accessories/m2-hat-plus.html)).
2. Flash **Raspberry Pi OS (64-bit) with desktop** with
   [Raspberry Pi Imager](https://www.raspberrypi.com/software/). Mantel runs on the Debian 13 release with the labwc
   desktop. In Imager's settings, set a user name and password, your Wi-Fi, your time zone, and turn on SSH. Steps:
   [Install an OS](https://www.raspberrypi.com/documentation/computers/getting-started.html#install).
   - **Booting from NVMe:** flash the SSD instead (in a USB enclosure, or flash a microSD first and copy across), then
     see [NVMe SSD boot](https://www.raspberrypi.com/documentation/computers/raspberry-pi.html#nvme-ssd-boot).
3. Boot it on the touchscreen and let it finish its first-boot setup and updates.
4. **Log in by itself at boot.** **Pi:** `sudo raspi-config`, System Options, Boot / Auto Login, Desktop Autologin.
   Check: `sudo raspi-config nonint get_autologin` prints `0`. Without this the kiosk never starts.
5. **SSH name.** **computer:** add the Pi to `~/.ssh/config` as the host `pi` (or set `MANTEL_PI_HOST` to the name
   you use). The deploy script uses that name. [Remote access docs](https://www.raspberrypi.com/documentation/computers/remote-access.html).
6. Optional: [Raspberry Pi Connect](https://www.raspberrypi.com/documentation/services/connect.html) to see and use
   the Pi's screen from your computer.

### 7.2 Packages, users and folders

1. **Node.js on the Pi.** Our Pi runs Node 24 LTS (24.24.0, since 2026-12-11) from [NodeSource](https://github.com/nodesource/distributions),
   installed system-wide so the services find it at `/usr/bin/node`. **Pi:**
   ```sh
   curl -fsSL https://deb.nodesource.com/setup_24.x -o nodesource_setup.sh
   sudo bash nodesource_setup.sh
   sudo apt install -y nodejs
   /usr/bin/node --version
   ```
   CI runs the tests on Node 22 and 24. Node 20 is past its end of life (April 2026); don't use it. NodeSource is not
   on unattended-upgrades' list, so Node updates come only when you run `sudo apt upgrade`. Don't use nvm for the services: it installs under your home folder, and the services run
   `/usr/bin/node`. (Your computer still needs Node 22.12 or newer, for Wrangler.)
2. **Other packages. Pi:**
   ```sh
   sudo apt install -y imagemagick fonts-noto-color-emoji wlopm wlrctl
   magick -list format | grep -i heic
   ```
   `HEIC` must be listed for iPhone photos. `wlrctl` lets a music app keep playing behind the wall. Add `cifs-utils` if you have a NAS, `ffmpeg` if you have a Ring doorbell.
3. **The `mantel` user and the photo folder. Pi:**
   ```sh
   sudo useradd --system --create-home --home-dir /var/lib/mantel mantel
   sudo install -d -o mantel -g mantel /var/lib/mantel/photos
   sudo chmod 755 /var/lib/mantel
   ```
   Why 755: [photo-job.md, Set up on the Pi](photo-job.md#set-up-on-the-pi), step 2.
4. **The program folder. Pi:**
   ```sh
   sudo mkdir -p /opt/mantel
   printf '{"type":"module"}\n' | sudo tee /opt/mantel/package.json
   ```
5. **The touchscreen.** **Pi**, as the desktop user: `sudo usermod -aG input $USER`, then log out and in.
   `groups` must list `input` (the screen service reads touches to wake the wall).

### 7.3 Put Mantel on the Pi

1. **The server service.** **computer:**
   `scp deploy/pi/mantel-screensaver.service pi:/tmp/`, then **Pi:**
   ```sh
   sudo install -m 644 /tmp/mantel-screensaver.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable mantel-screensaver.service
   ```
   `enable` without `--now`: there is nothing to run until the first deploy.
2. **The Worker address and service token. Pi:** type the values into the editor, never on a command line.
   ```sh
   sudo install -m 600 -o root -g root /dev/null /etc/mantel-access.env
   sudoedit /etc/mantel-access.env
   #   MANTEL_WORKER_URL=https://your-worker-host
   #   MANTEL_ACCESS_CLIENT_ID=your_client_id.access
   #   MANTEL_ACCESS_CLIENT_SECRET=your_client_secret
   ```
3. **First deploy. computer:** `npm run deploy:pi`. It builds, copies `dist` and `public` to `/opt/mantel`, asks for
   the Pi's sudo password once, starts the server and ends with a read-only smoke check. Expect
   `service: active` and `smoke: passed`. "screen service: not installed" is fine until 7.4.
   [What the deploy does](runbook.md#deploy-to-the-pi).
   Then **Pi:** `curl -s http://127.0.0.1:8787/api/week | head -c 200` should start `{"state":"ok"`. Other answers:
   [Give the Pi its calendar](runbook.md#give-the-pi-its-calendar-the-access-service-token).
4. **Weather, until you pick a town on the wall. Pi:** put `WEATHER_LAT=` and `WEATHER_LON=` (two decimals, a town
   centre is fine) in `/etc/mantel-screensaver.env`. Steps:
   [Turn the weather on](runbook.md#turn-the-weather-on-or-change-where-it-reads-for). Weather comes from
   [Open-Meteo](https://open-meteo.com/), no account needed.

### 7.4 The kiosk

1. **The browser at login.** **computer:**
   `scp deploy/pi/mantel-kiosk.sh deploy/pi/mantel-kiosk.desktop pi:/tmp/`, then **Pi**, as the desktop user:
   ```sh
   mkdir -p ~/bin ~/.config/autostart
   install -m 755 /tmp/mantel-kiosk.sh ~/bin/mantel-kiosk.sh
   sed "s#/home/PI_USER#$HOME#" /tmp/mantel-kiosk.desktop > ~/.config/autostart/mantel-kiosk.desktop
   ```
   Do not create `~/.config/labwc/autostart`. Details: [README, Kiosk](../README.md#kiosk-raspberry-pi-os).
2. **Screen off at night, and wake on touch:**
   [Screen off at night](runbook.md#screen-off-at-night-the-screen-service).
3. **Restart the browser if the page dies:**
   [The browser watchdog](runbook.md#the-wall-is-white-or-its-page-is-gone-the-browser-watchdog).
4. **The window rule** (needed for Apps, links in meals and Ring alerts): **computer:**
   `scp deploy/pi/labwc-rc.xml deploy/pi/labwc-install.sh pi:/tmp/ && ssh pi 'sh /tmp/labwc-install.sh'`. It fills in
   the screen's output name, keeps the old file and reloads labwc. Without it the viewer covers its own Close
   bar, the Ring browser is not minimised, and a screen turned to portrait takes taps in the wrong places. Keep the file's root element as it is, or swipes turn into mouse drags:
   [The viewer's window rule](runbook.md#the-viewers-window-rule).
5. **Keep the log across reboots** (recommended):
   [Keep the Pi's log](runbook.md#keep-the-pis-log-across-reboots).
6. **Reboot. Pi:** `sudo reboot`. The wall should come up on its own, on the calendar or the slideshow.

Things we did *not* change, so you don't need to either: screen blanking (Mantel turns the HDMI output off and on
itself), display rotation and touch calibration (the screen is native landscape and touch worked as it came; for
portrait, Mantel turns both itself, see the Portrait row in [9. Optional features](#9-optional-features)), and the
audio output (raise the Pi's master volume to 100% and set the level on the monitor; see
[README, Apps](../README.md#apps-youtube-plex-and-music-optional), Volume). **Don't overclock:** we removed an
overclock after the screen stopped waking from sleep.

### 7.5 Photos

The slideshow shows whatever is in `/var/lib/mantel/photos`. The hourly photo job keeps it tidy and makes the small
copies the Photos grid uses. Pick one:

- **No NAS** (simplest): photos come from phones and USB sticks (section 9). Install the job with the NAS lines
  removed: [A home with no NAS](photo-job.md#a-home-with-no-nas-2026-12-06).
- **A Synology NAS:** [Set up the NAS side](photo-job.md#set-up-the-nas-side-synology-dsm-7), then
  [Set up on the Pi](photo-job.md#set-up-on-the-pi).

Either way, install `deploy/pi/mantel-photos.service` and `mantel-photos.timer` and run the job once by hand before
enabling the timer: [Check it on the Pi](photo-job.md#check-it-on-the-pi).

#### Bring your existing Skylight photos (optional)

Mantel never shows Skylight's photos live. You copy them out with the `photos export` command of
[`@davidwoods/skylight-mcp`](https://www.npmjs.com/package/@davidwoods/skylight-mcp) (1.34.0 or newer), and from
then on the wall shows them like any other photos, with no Skylight Plus needed for photos. What to know first:

- **You get Skylight's copies, not your originals.** Skylight keeps display copies, about 1200x1600 JPEG. That is
  enough for a 1080p wall: in Fit, a portrait shows at about 810x1080 with a blurred fill at the sides and a 4:3
  landscape at 1440x1080, both scaled down. Fill crops them instead, which enlarges a portrait about 1.6 times. Keep
  your phone's originals as the archive.
- **The rotation is already applied.** The copies come upright, with no camera rotation tag.
- **Videos are skipped.** They come out as MP4, but the NAS copy takes only `.jpg`, `.jpeg` and `.heic`.
- **Dates are when each photo was added to Skylight**, not when it was taken. Photos added in one batch share a day.
- **It is a command, not an AI tool, on purpose.** It only reads, signs in with your own Skylight account on your
  computer (no Mantel credential), and sends that sign-in only to Skylight's API. The library is unofficial and may
  break when Skylight changes.
- **Skylight's photo links are never kept.** Each is a signed link to one file that expires in about a week, and
  every read issues new ones. The export downloads the files and saves no links.

Steps, on your computer (not the Pi), with a NAS:

1. Export straight into the album folder the wall syncs from, mounted on your computer (on a Mac, for example
   `/Volumes/photo/Mantel`):
   ```sh
   npx -y @davidwoods/skylight-mcp@1.34.0 photos export --out /Volumes/photo/Mantel
   ```
   The photos land in `files/` inside the album, next to the export's `manifest.json` and `index.html`. The NAS copy
   and the photo job ignore those two and the videos; your Photos app will list the videos.
2. Date the files. The export writes every file with today's date, and the wall's Chronological order and the
   Photos screen's days go by a file's date. In this repo:
   ```sh
   node scripts/skylight-photo-dates.mjs /Volumes/photo/Mantel
   ```
   Add `--dry-run` first to see the counts. It changes only the files' dates.
3. The hourly NAS copy and photo job bring them to the wall. The first run converts them all; ours took 679 photos
   in one run.
4. Run steps 1 and 2 again whenever you like: the export fetches only photos added to Skylight since, so it works
   as a sync while the family moves off Skylight.

**Running it weekly on the NAS (optional; how ours runs since 2026-12-18).** Instead of re-running steps 1 and 2 from
your computer, a Synology NAS can run them on a schedule:

- A Portainer stack with a `node:22-alpine` container runs the same `photos export` (pinned version) into the album
  and then the dating script, from a folder of its own on the NAS (for example `/volume1/skylight-sync`, holding the
  script, its config and the run log).
- DSM Task Scheduler runs that once a week as root (ours: Sundays at 09:00, inside the NAS's power-on hours). New
  photos then reach the wall by the usual hourly copy.
- The NAS has **its own Skylight sign-in**, made once with a separate sign-in stack. Never copy your computer's
  sign-in to it: refresh tokens rotate, so two holders of one sign-in break each other. If Skylight signs the NAS
  out, the weekly run fails; run the sign-in stack again.
- Each run writes a small status file (`.skylight-export.json`) in the frame's sync folder (`mantel-frame`): when it ran, how many it
  downloaded, kept and failed. Nothing on the wall reads it yet.

These NAS scripts are not in this repo; the steps above are the whole of what they do. Check a first run by hand in
Task Scheduler (Run) and its log: a re-run should say "0 downloaded, N already here, 0 failed".

If you already copied photos into the album by hand, don't also export into it, or the wall shows each photo twice.

**No NAS:** export to a folder of its own (leave out `--out` for `~/Pictures/skylight-export`), date it with the
script, and add `files/*.jpg` from a USB stick on the wall. A USB import is dated the day it is added, so
Chronological order follows the order you add them in.

## 8. The phone site

Every phone uses the Worker's own site: `https://your-worker-host/app/`. It installs from the browser as a Home
Screen app; nothing comes from an app store.

1. Open it on the phone, in Safari on an iPhone or Chrome on Android. Access asks for an email on your family list and
   sends a one-time code. **Sign in before step 2**, and wait until Calendar shows: a phone that adds the sign-in page
   gets an icon for the sign-in page.
2. Add it to the Home Screen:
   - iPhone: Share (on iOS 26, the three dots beside the address, then Share), Add to Home Screen, leave **Open as Web
     App** on, Add.
   - Android: Chrome's menu, Add to Home screen, Install.
   The icon is a white mantelpiece on blue, named Mantel, and opens full screen on Calendar. An iPhone older than iOS 26
   shows a letter instead of the picture; the rest works.
3. Optional: on each phone, open the Home Screen app, tap the person at the top right, Notifications, turn on what to hear about, then Allow.
   A first notification, "Notifications are on", arrives within a few seconds. This needs the `PUSH` binding and the `v6` migration in `wrangler.local.jsonc`.
4. Check Calendar matches Skylight or Google Calendar, and that Manage shows the wall as green once the Pi has checked in.

## 9. Optional features

Each one is off until you set it up, and the wall hides what is not set up. Turn whole sections off on the wall in
Settings, Display, Sections.

| Feature | What it needs | Steps |
|---|---|---|
| Photos from a phone (home Wi-Fi only) | `MANTEL_UPLOAD_PORT` on the Pi | [README, Photos from a phone](../README.md#photos-from-a-phone-optional-home-network-only) |
| Photos from a USB stick | `MANTEL_USB_ROOT`, the udev rule and the udisks2 mount options (both in `deploy/pi/`) | [README, Photos from a USB stick](../README.md#photos-from-a-usb-stick-optional) |
| Off-site photo copy | Cloudflare R2 bucket | [photo-job.md, Cloud backup](photo-job.md#cloud-backup-off-site-2026-12-06) |
| Texts to the wall | A domain on Cloudflare, Google Voice, Gmail, [Email Routing](https://developers.cloudflare.com/email-routing/get-started/) | [texts.md](texts.md) |
| Nest thermostats | Google Cloud project with the [Smart Device Management API](https://console.cloud.google.com/apis/library/smartdevicemanagement.googleapis.com), an [OAuth client](https://console.cloud.google.com/apis/credentials), [Device Access](https://developers.google.com/nest/device-access/get-started) project | [Home control: set up](runbook.md#home-control-set-up-thermostats-and-lights) |
| Smart Life (Tuya) lights and plugs | A Tuya cloud project with your [Smart Life account linked](https://developer.tuya.com/en/docs/iot/link-devices?id=Ka471nu1sfmkl) | [Home control: set up](runbook.md#home-control-set-up-thermostats-and-lights). Americas data centre only today (see below). The free plan is a trial: extend it well before it ends (step 5 there) |
| Address search when adding an event | A Google Places API key | [Address search (Places)](#address-search-places) below. The only part of Mantel that can cost money |
| Apps: Plex, YouTube, Spotify, Pandora | `/etc/mantel/apps.json` on the Pi, the window rule (7.4), and `wlrctl` for music behind the wall | [README, Apps](../README.md#apps-youtube-plex-and-music-optional) |
| Links in meals (recipes and cooking videos) | `/etc/mantel/link-sites.json` on the Pi and the window rule (7.4) | [README, Links in meals](../README.md#links-in-meals-optional) |
| Ring doorbell popup | A Ring account, `ffmpeg` on the Pi, the window rule (7.4) | [Doorbell: set up](runbook.md#doorbell-set-up-the-ring-popup), then [ring alerts](runbook.md#doorbell-ring-alerts-the-ring-browser) |
| Change Wi-Fi from the wall | `MANTEL_WIFI=on` and the polkit rule | [README, Wi-Fi on Mantel](../README.md#wi-fi-on-mantel) |
| Portrait (a screen turned on its mount) | A mount that turns, the screen service and the window rule (7.4); then Settings, Display, "Which way the screen stands" | [Turning the screen to portrait](runbook.md#turning-the-screen-to-portrait). A switch, not a sensor |
| Backup Wi-Fi | A second saved Wi-Fi network on the Pi | No Mantel setting: the OS picks between saved networks by their priority. It does not switch back to the main network by itself. See [The Pi's Wi-Fi profiles](runbook.md#the-pis-wi-fi-profiles-and-dns) |
| Slow Wi-Fi watchdog | `MANTEL_WIFI=on` and its timer | [Slow Wi-Fi: the throughput watchdog](runbook.md#slow-wi-fi-the-throughput-watchdog) |

### Address search (Places)

"Find address" on the add-event forms, and the wall's type-ahead in Where, ask Google Places Autocomplete. It is
optional, and it is the only part of Mantel that can cost money: Google bills past a free monthly allowance, and
offers no simple hard cap. Set it up so a runaway can't happen:

1. **Use a separate Google Cloud project** just for Places, not the one that holds Nest Device Access, so its billing
   and quotas stand alone. Billing must be turned on for Places to work.
2. **Turn on Places API (New)** and make a key, then **restrict the key to Places API (New)** only:
   [Set up the Places API (New)](https://developers.google.com/maps/documentation/places/web-service/get-api-key).
3. **Cap the quota** in the Cloud console (Google Maps Platform, Quotas): Autocomplete requests per day to about 300
   and per minute to about 30; set every other Places method to 0, since Mantel calls only Autocomplete.
   [Manage costs and quotas](https://developers.google.com/maps/billing-and-pricing/manage-costs#quotas).
4. **Add a budget alert** on the project. An alert only emails you; it does not stop charges, which is why step 3
   matters. [Budgets and budget alerts](https://docs.cloud.google.com/billing/docs/how-to/budgets).
5. **Give the key to the Worker** as a secret, pasted at the prompt, never in a file:
   `npx wrangler secret put PLACES_API_KEY -c wrangler.local.jsonc`.
   Mantel adds its own cap on top (`PLACES_DAILY_LIMIT`, 250 a day by default). Details:
   [README, Address search](../README.md#address-search-for-where-optional).

Without the key, Find address does not show and nothing is ever sent to Google.

### The house guide as a Google Doc

Optional. Mantel and a Google Doc keep each other up to date with the house guide, to edit on a computer or share with a sitter. It uses the same service account
as Google Calendar ([deploy.md step 4](deploy.md#4-set-the-google-key)), and `GOOGLE_CALENDAR_ID` must be set.

1. In the service account's Google Cloud project, turn on the
   [Google Docs API](https://console.cloud.google.com/apis/library/docs.googleapis.com).
2. Make a blank document at [docs.new](https://docs.new). Service accounts can't own files, so it has to be yours.
3. Share it with the service account's address (it ends in `gserviceaccount.com`) as an **Editor**. Share nothing else with it.
4. On a phone: Family, House guide, Google Doc. Paste the document's link and save. It fills in at once, or says what is wrong.
5. Share the document with a sitter by name, as a **Viewer**. Your contacts are in it, so don't use "Anyone with the link". Whoever can edit it changes what Mantel shows.
6. For the guest Wi-Fi, the document sends people to the code on House. If you put something of your own under **Guest Wi-Fi QR code**, such as a picture of the code, Mantel leaves that part alone.
7. To change the guide in the document, type under its headings. In **To do**, put one thing on each line with its days, such as
   `Trash out (Thursday)` or `Feed the dog (every day at 7:30 AM)`. Mantel looks every two minutes; **Update Now** on the phone looks at once.

## 10. Check it works

- **computer:** `npm run deploy:pi` ends with `smoke: passed`.
- **Pi:** `systemctl is-active mantel-screensaver.service mantel-photos.timer` prints two `active` lines.
- The wall shows this week from Skylight or Google Calendar, with dinner on each day that has one.
- Add a test event from the wall's + button, see it in Skylight or Google Calendar, then delete it from the wall.
- Leave the wall alone for 5 minutes: the slideshow starts.
- On a phone, Manage shows the wall as green. That needs `DISPLAY_CLIENT_ID` set (step 4.6), Skylight signed in or
  Google Calendar green (step 5), and a report from the wall in the last 3 minutes with every call under 5 seconds.

## Keeping it up to date

Neither half updates itself. After you pull a change:

- **The wall:** `npm run deploy:pi` from your computer. It builds, copies, restarts and runs the smoke check, and the
  page reloads itself within about a minute.
- **The Worker:** `npx wrangler deploy -c wrangler.local.jsonc`, after the tests pass.
  [Deploy a change](runbook.md#deploy-a-change).

Day-to-day care, from adding a person to a Skylight sign-out: [runbook.md](runbook.md).

## What you will have to change

Mantel was built for one house. These are fixed in the code today. Changing them is code work, not configuration.

| What | Where | Effect |
|---|---|---|
| Fahrenheit and mph | `src/weather.ts` (the Open-Meteo request) | Celsius households see Fahrenheit |
| 12-hour times and English words | `public/panel-render.mjs` and the pages (`en-US` formats) | No 24-hour clock, no other language |
| Which meal shows as "next" today | `public/panel-render.mjs`, `MEAL_UNTIL`: breakfast until 10:00, lunch until 2:00, snack until 4:30 | Separate from the Meal times setting on the wall |
| Meal kinds | `public/panel-render.mjs` (`MEAL_KINDS`) and `worker/meals-page.ts`: Skylight's Breakfast, Lunch, Dinner and Snack, in English | A renamed or extra Skylight meal category shows as a grey "Meal" and cannot be picked when adding |
| Holiday themes | `public/panel-render.mjs`: Thanksgiving, Christmas, New Year, Valentine's, St. Patrick's, Easter, July 4th, Halloween, on US dates | Turn them off in Settings if they do not fit |
| Tuya data centre | `worker/home-tuya.ts`, `TUYA_HOST`: Western America | A Tuya project in another region needs that host changed |
| Google Voice for texts | `worker/texts-mail.ts` reads Google Voice's email format | Google Voice is US-only |
| US phone numbers for texts | `worker/texts-mail.ts`, `worker/texts-people.ts`: any 10-digit number is read as `+1` | Numbers outside the US and Canada need a code change |
| Address search language | `worker/places.ts` asks Google for results in English (`languageCode: "en"`) | |
| Ring alerts in English | `src/ring-alerts.ts` matches Ring's English alert text ("Ding Alert", "at your") | A Ring account in another language won't pop up on the wall |
| The family-list script | `scripts/family.mjs` reads its token from the macOS Keychain | Use the Zero Trust dashboard on other systems |
| Screen size | The layout is measured on a 1920x1080 screen; the viewer window is fixed at 1920x960 from y=120 in `deploy/pi/labwc-rc.xml`; phone and USB uploads are resized to a 1920 px long edge (`src/upload.ts`, `src/usb.ts`) | Other sizes are untested |
| Raspberry Pi OS | `chromium`, the labwc desktop, `wlopm`, `wlrctl` and the on-screen keyboard | Another OS or desktop needs the kiosk, screen and window parts redone |

These are defaults or conventions you can keep or change without code:

- **On-screen settings** start with our family's rhythm (sleep 8:00 PM to 6:30 AM, meal times, calendar times during
  sleep). Change them in Settings on the wall.
- **The photo job's service file** names the NAS mount paths and turns the cloud copy on. Edit it for your setup
  ([A home with no NAS](photo-job.md#a-home-with-no-nas-2026-12-06)).
- **Names and paths on the Pi:** the `mantel` and `mantel-ring` users, `/opt/mantel`, `/var/lib/mantel/photos`, the
  SSH host `pi` and ports 8787 to 8789. The service files and scripts expect them.
- **Docs are written from our setup:** some steps in [runbook.md](runbook.md) and [photo-job.md](photo-job.md) say
  "the Mac" or name a Synology NAS. They are examples, not requirements.
