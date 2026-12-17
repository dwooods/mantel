# The wall on a PC: Debian beside Windows

The wall can run on an ordinary x86 PC, such as an all-in-one touchscreen, in place of the Raspberry Pi
(David, 2026-12-17). The PC runs **Debian 13 with the labwc desktop**: the same base and desktop as Raspberry Pi OS. So
Mantel's code, its services and `npm run deploy:pi` work unchanged. This page covers only what differs from the Pi
setup in [setup.md, section 7](setup.md#7-the-pi). Windows stays on the disk as a second choice in the boot menu, and
Debian starts by default, so a power cut brings the wall back by itself.

**Status:** not yet done on a real PC. The steps are from the Debian and labwc docs and the Pi setup. The checks at
the end are what to confirm on the PC.

Commands marked **PC** run on the PC, over SSH unless it says otherwise. Commands marked **Windows** run in Windows on
the PC. Commands marked **computer** run in your clone of the repo. The examples call the PC's desktop user `wall`
and its SSH host `wallpc`.

## What is different from the Pi

| Pi | PC |
| --- | --- |
| Raspberry Pi OS, flashed with Imager | Debian 13 installer from a USB stick, beside Windows |
| `raspi-config` Desktop Autologin | greetd starts labwc for `wall` at boot |
| `~/.config/autostart/mantel-kiosk.desktop` | `~/.config/labwc/autostart` (plain labwc does not run the autostart folder) |
| Chromium with Widevine (DRM video) | Google Chrome, through a small `chromium` launcher, because Debian's Chromium has no Widevine on x86 |
| The desktop mounts USB sticks | `udiskie` mounts them (same read-only rules) |
| The desktop starts squeekboard | the labwc autostart starts it |
| Raspberry Pi Connect | none on x86. Mantel already copes when it is missing. |
| Wi-Fi throughput watchdog, CPU log | not needed: both are for the Pi's own Wi-Fi chip and CPU |

## 1. Make room in Windows

All in **Windows**, signed in as an administrator:

1. **Note the disk:** Settings > System > Storage, or Disk Management. Debian needs 64 GB or more free. A spinning
   disk works but boots slowly.
2. **Turn off Fast Startup.** Control Panel > Power Options > Choose what the power buttons do > Change settings that
   are currently unavailable > untick **Turn on fast startup**. Fast Startup leaves the Windows disk half-asleep, and
   Debian then can't safely read it.
3. **Check for BitLocker or Device encryption** in Settings > Update & Security. If it is on, save the recovery key
   first. Changing the boot menu can make Windows ask for it.
4. **Shrink Windows:** Disk Management > right-click **C:** > Shrink Volume. Leave the freed space unallocated.

## 2. Install Debian 13

1. Write the **Debian 13 netinst** image from [debian.org](https://www.debian.org/distrib/netinst) to a USB stick,
   with Raspberry Pi Imager ("Use custom") or balenaEtcher on your computer.
2. Boot the PC from the stick: press the one-time boot menu key at power-on (F12 on most Lenovo PCs). Leave Secure
   Boot on, because Debian supports it.
3. In the installer:
   - user name `wall`;
   - partitioning: **Guided - use the largest continuous free space**, which leaves Windows alone;
   - software selection: untick **Debian desktop environment** and **GNOME**, and tick **SSH server** and **standard
     system utilities**. labwc comes in step 3 below, without a full desktop.
   - It installs GRUB with both Debian and Windows in the menu.
4. **Keep Windows in the menu after updates. PC:**
   ```sh
   echo 'GRUB_DISABLE_OS_PROBER=false' | sudo tee /etc/default/grub.d/mantel-windows.cfg
   echo 'GRUB_TIMEOUT=5' | sudo tee -a /etc/default/grub.d/mantel-windows.cfg
   sudo update-grub
   ```
   `update-grub` must list "Windows Boot Manager".
5. **One clock for both systems. PC:** `sudo timedatectl set-local-rtc 1 --adjust-system-clock`. Windows keeps
   the hardware clock in local time. Without this the time jumps by hours after each switch.
6. **SSH name. computer:** add the PC to `~/.ssh/config` as the host `wallpc`.

If the PC later starts straight into Windows, a Windows update has put Windows Boot Manager first. Put **debian**
back first in the BIOS boot order (F1 at power-on on most Lenovo PCs).

## 3. The desktop and the packages

**PC:**

```sh
sudo apt install -y labwc greetd dbus-user-session pipewire-audio wireplumber squeekboard udiskie \
  network-manager imagemagick fonts-noto-color-emoji wlopm wlrctl curl
```

Then do [setup.md 7.2](setup.md#72-packages-users-and-folders) as written: Node from NodeSource, the `mantel` user, the
program folder, and the `input` group for `wall`.

**Log in by itself at boot. PC:** replace `/etc/greetd/config.toml` with:

```toml
[terminal]
vt = 7

[default_session]
command = "agreety --cmd labwc"
user = "_greetd"

[initial_session]
command = "labwc"
user = "wall"
```

Then `sudo systemctl enable greetd`. `initial_session` signs `wall` in once at boot. After a log out, it falls back to a
text sign-in prompt.

**Google Chrome for DRM video** (Spotify, Pandora, Prime Video, YouTube TV). **PC:**

```sh
curl -fsSLo /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
sudo apt install -y /tmp/chrome.deb
printf '#!/bin/sh\nexec /usr/bin/google-chrome-stable "$@"\n' | sudo tee /usr/local/bin/chromium
sudo chmod 755 /usr/local/bin/chromium
command -v chromium
```

`command -v chromium` must print `/usr/local/bin/chromium`. Mantel starts `chromium` by name, so the kiosk, the viewer
and the Ring browser all get Chrome. Chrome adds its own apt source, so `sudo apt upgrade` keeps it current. In the
Apps file, try Prime Video without `"chromebook": true` first: Chrome on x86 Linux is a supported browser, and the
Chromebook disguise was only needed on the Pi's ARM processor.

## 4. Mantel

Do [setup.md 7.3](setup.md#73-put-mantel-on-the-pi) as written, with `wallpc` in place of `pi` in each `scp`. For the
deploy, in **computer**:

```sh
MANTEL_PI_HOST=wallpc npm run deploy:pi
```

Then [setup.md 7.4](setup.md#74-the-kiosk), with one change to step 1: **start the kiosk from the labwc autostart, not
the autostart folder.** **computer:** `scp deploy/pi/mantel-kiosk.sh wallpc:/tmp/`, then **PC**, as `wall`:

```sh
mkdir -p ~/bin ~/.config/labwc
install -m 755 /tmp/mantel-kiosk.sh ~/bin/mantel-kiosk.sh
cat > ~/.config/labwc/autostart <<'AUTOSTART'
dbus-update-activation-environment --systemd WAYLAND_DISPLAY XDG_CURRENT_DESKTOP=labwc
udiskie --no-notify --no-tray &
squeekboard &
~/bin/mantel-kiosk.sh &
AUTOSTART
```

On Raspberry Pi OS this file would replace the system one that starts the panel. On plain Debian there is no panel,
so this file is the whole session. The window rule (7.4 step 4) is the same file. labwc on Debian is not started with
`-m`, so the rule file is the whole labwc config there: labwc's built-in key bindings are lost, which a wall doesn't
need.

The rest is the same as the Pi: the screen service, the browser watchdog, the logs, the photo job, USB sticks (the
udev rule and the read-only mount options from the README apply as they are) and the doorbell.

## 5. Move over from the Pi

Copy these from the Pi to the same paths on the PC, keeping their owners and modes:

- `/etc/mantel-access.env` and `/etc/mantel-screensaver.env`
- `/etc/mantel/` (the link allowlist and the Apps file)
- `/var/lib/mantel/photos/` and `/var/lib/mantel-screensaver/settings.json`
- the Ring token and profile, if the doorbell is set up ([runbook, Doorbell](runbook.md#doorbell-set-up-the-ring-popup))

The PC uses the same Access service token as the Pi, so nothing changes in the Worker. Run only one wall at a time
with it, or both walls answer the same doorbell and timers.

## 6. Check at the wall

1. **Power cut:** pull the plug, plug it back in. It should go to Debian by itself and show the wall.
2. **Windows still starts** from the boot menu, and the clock is right in both.
3. **Screen off and on:** Sleep in the side rail darkens the built-in screen, including the backlight. A touch
   lights it again.
4. **USB stick:** it shows in the Photos picker, and nothing can write to it.
5. **Sound** comes from the built-in speakers. `wpctl status` shows them as the default output.
6. **DRM video:** Spotify and Prime Video play.
7. **Plex** plays smoothly at original quality. If it doesn't, keep the Pi's 720p setting, and tell Claude.
8. **Phone upload** works from a phone on the home Wi-Fi.
