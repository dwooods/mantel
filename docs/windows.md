# Running the wall on a Windows 10 PC

Mantel's wall also runs on a Windows 10 all-in-one touchscreen PC. The Worker, the phone site, the wall page and the
local Node server are the same as on the Raspberry Pi. Only the plumbing around them differs. Each Pi-only part has a
Windows version beside it, picked at run time (`src/platform.ts`), so the Pi behaves exactly as before.

| Job | Raspberry Pi | Windows |
| --- | --- | --- |
| Sign in at boot | desktop autologin | Sysinternals Autologon |
| Start the server and screen service | systemd units | logon tasks (`deploy/windows/install-mantel.ps1`) running `run-logged.ps1`, which restarts Node and rolls its logs |
| Settings and secrets | `/etc/mantel-*.env` | `C:\ProgramData\Mantel\mantel.env` (Node `--env-file`), readable only by the wall's account, SYSTEM and Administrators |
| Full-screen browser | `mantel-kiosk.sh` (Chromium) | `mantel-kiosk.ps1` (Chrome), started by the "Mantel Kiosk" task |
| Browser watchdog restart | `mantel-kiosk-restart.sh` | `mantel-kiosk-restart.ps1` |
| Screen off and on, read back | `wlopm` | `mantel-display.ps1`: Windows' monitor-power message, read back from Windows' console display state |
| Touches | `/dev/input` | Windows' last-input time, from the same helper |
| On-screen keyboard | squeekboard | Windows touch keyboard (put away by the same helper) |
| USB photo sticks | `/media/<id>` | any removable drive letter (`MANTEL_USB_ROOT=removable`) |
| Photo conversion | ImageMagick `convert` | ImageMagick `magick` (`convert` on Windows is a disk tool) |
| Wi-Fi name for the upload sheet | `nmcli` | `netsh wlan show interfaces` |
| Sound | PipeWire loudness filter | the speakers as default output, Loudness Equalization or Equalizer APO |

## Not on Windows yet

- **The link and Apps viewer.** It opens, but as an ordinary Chrome app window. It may open behind the wall or at the
  wrong size until the placement and always-on-top work lands (Phase 2).
- **The Ring doorbell popup and alerts, NAS photo sync, remote access, music behind the wall, Wi-Fi settings on the
  wall.** Phase 2 and 3.
- **Measuring the wall** (`npm run measure`). Not planned.

## Set up

Steps 1 to 4 are done once. Everything after that is repeated after a change. Every command runs **on the Windows PC**.

### 1. Windows itself

1. Check the version: press Windows+R, type `winver`. Consumer Extended Security Updates need **Windows 10 22H2**.
2. Enroll in consumer ESU: Settings > Update & Security > Windows Update > **Enroll now** (needs a Microsoft
   account signed in as an administrator).
3. Make a **standard (not administrator) local account for the wall**. The examples below call it `wall`.
4. Set up automatic sign-in with **Sysinternals Autologon** from Microsoft's Sysinternals site. Run it, enter the
   wall account and its password, and click Enable. Autologon keeps the password encrypted, not in plain text.

### 2. Programs

In an administrator PowerShell:

```powershell
winget install --id Google.Chrome -e
winget install --id OpenJS.NodeJS.LTS -e
winget install --id Git.Git -e
winget install --id ImageMagick.ImageMagick -e
```

Close and reopen PowerShell so `node`, `git` and `magick` are on the PATH, then check:

```powershell
node -v
magick -version
```

`node -v` must print 22.12 or newer.

### 3. The checkout

In an administrator PowerShell:

```powershell
git clone https://github.com/dwooods/mantel C:\mantel
cd C:\mantel
npm ci
npm run build
```

Give the wall account read access to the checkout (it runs the scripts in `C:\mantel\deploy\windows`):

```powershell
icacls C:\mantel /grant "wall:(OI)(CI)RX"
```

### 4. Tasks, folders, firewall and power

Look first. This prints every change and makes none:

```powershell
cd C:\mantel
powershell -ExecutionPolicy Bypass -File deploy\windows\install-mantel.ps1 -WallUser wall -DryRun
```

Then run it without `-DryRun`. It makes `C:\ProgramData\Mantel` (photos, logs, settings), copies
`mantel.env.example` there as `mantel.env`, registers the three logon tasks, opens the upload port to private
networks only, and stops Windows turning the screen off or sleeping on its own (Mantel switches the screen).

The home network must be **Private** for phones to reach the upload page: Settings > Network & Internet > the
network > Network profile > Private. The script warns if it is not.

Then the Windows settings, machine part, in an administrator PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File C:\mantel\deploy\windows\windows-settings.ps1 -Scope Machine -DryRun
```

and the account part, **signed in as the wall account**, in an ordinary PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File C:\mantel\deploy\windows\windows-settings.ps1 -Scope User -DryRun
```

Each prints what it would change and the value now. Run each again without `-DryRun`. To undo one setting, delete
that registry value or set it back to the value the dry run printed.

### 5. Settings and photos

Open `C:\ProgramData\Mantel\mantel.env` in Notepad (as administrator) and fill it in from the Pi's
`/etc/mantel-screensaver.env` and `/etc/mantel-access.env`. Type the Access service token in by hand on the PC. Never
paste it into a chat or a file anywhere else.

Copy over from the Pi:

- the photos, `/var/lib/mantel/photos`, into `C:\ProgramData\Mantel\photos`;
- the on-screen settings, `/var/lib/mantel-screensaver/settings.json`, to `C:\ProgramData\Mantel\settings.json`;
- the link allowlist and Apps list, `/etc/mantel/link-sites.json` and `/etc/mantel/apps.json`, into
  `C:\ProgramData\Mantel\`, and uncomment their two lines in `mantel.env`.

### 6. Sound

Settings > System > Sound > Output: pick the built-in speakers (the JBL bar). In the Sound Control Panel, open
Speakers > Properties > Enhancements and tick **Loudness Equalization** if the Realtek driver offers it. If it does
not, Equalizer APO does the same job as the Pi's loudness filter.

### 7. Start

Restart the PC. It signs in as the wall account, and the wall comes up about 10 seconds later.

## After a change

In an administrator PowerShell:

```powershell
cd C:\mantel
git pull
npm ci
npm run build
```

Then restart the PC, or sign the wall account out and back in.

## Logs

`C:\ProgramData\Mantel\logs\server.log` and `screen.log`, rolled at 10 MB with 5 old copies kept. To follow one:

```powershell
Get-Content C:\ProgramData\Mantel\logs\screen.log -Wait -Tail 50
```

## Check at the wall

These have only run against fakes. Each needs to be seen on the PC:

1. **Screen off and on.** Set sleep hours a few minutes ahead. `screen.log` should say `screen: off` and the screen
   should go dark, then `screen: on` at the end. A line saying it reads `on` after an off, or `unknown`, means
   Windows did not report the switch. Note it and tell Claude.
2. **Touch wakes it.** Touch the dark screen. It should light, and `screen.log` should say `screen: on (touch)`.
3. **Browser restart.** Run `C:\mantel\deploy\windows\mantel-kiosk-restart.ps1` as the wall account. Chrome
   should close and the wall should come back full screen within about 15 seconds.
4. **USB stick.** Put one in. No AutoPlay window should appear, and Photos > Add from USB should list it by its label.
5. **Phone upload.** From a phone on the home Wi-Fi, open the address the wall's upload sheet shows. The sheet
   should name the Wi-Fi.
6. **Prime Video.** Try it with `"chromebook": true` taken out of its entry in `apps.json`. Chrome on Windows should
   play it without pretending to be a Chromebook.
7. **Plex.** Try Plex Web at its original quality. The PC's Intel graphics decodes H.264 in hardware, so it may not
   need the Pi's 720p 3 Mbps cap.
8. **Touch keyboard.** In the viewer, touch a text box. The keyboard should come up, and Close should put it away.
