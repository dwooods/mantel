# The wall on a PC: Debian beside Windows

The wall can run on an ordinary x86 PC, such as an all-in-one touchscreen, in place of the Raspberry Pi
(David, 2026-12-17). The PC runs **Debian 13 with the labwc desktop**: the same base and desktop as Raspberry Pi OS. So
Mantel's code, its services and `npm run deploy:pi` work unchanged. This page covers only what differs from the Pi
setup in [setup.md, section 7](setup.md#7-the-pi). Windows stays on the disk as a second choice in the boot menu, and
Debian starts by default, so a power cut brings the wall back by itself.

**Status:** done on a real PC on 2026-12-28, a 2015 Lenovo all-in-one (IdeaCentre AIO 700-22ISH: two-core Pentium,
8 GB, built-in touch screen, a spinning disk). Done again on 2027-01-01 on an SSD in the same PC, with Debian alone.
Section 6 says what was seen there and what is still to check.

**Debian alone, no Windows:** skip section 1 and, in section 2, steps 4 and 5 and the boot order part below them. In the
installer choose **Guided - use entire disk**, which erases that disk. The rest is the same.

**A second Mantel beside the Pi** (a test PC, for example): do sections 2 to 4 and the settings and first photo copy of
section 5, then [5a](#5a-a-second-mantel-beside-the-pi) instead of moving the photo job and the doorbell.

Commands marked **PC** run on the PC, over SSH unless it says otherwise. Commands marked **Windows** run in Windows on
the PC. Commands marked **computer** run in your clone of the repo. The examples call the PC's desktop user `wall`
and its SSH host `wallpc`.

## What is different from the Pi

| Pi | PC |
| --- | --- |
| Raspberry Pi OS, flashed with Imager | Debian 13 installer from a USB stick, beside Windows |
| `raspi-config` Desktop Autologin | greetd starts labwc for `wall` at boot |
| `~/.config/autostart/mantel-kiosk.desktop` | `~/.config/labwc/autostart` (plain labwc does not run the autostart folder) |
| Chromium with Widevine (DRM video) | Debian's Chromium, with the Widevine part borrowed from Google Chrome (Debian's has none on x86) |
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
   - **leave the root password empty.** With one set, Debian leaves `sudo` out, and every step below needs it. If you set
     one: `su -`, `apt install -y sudo`, `usermod -aG sudo wall`, then log out and in;
   - user name `wall`. Any name works: use yours wherever this page says `wall`;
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

**If the PC starts straight into Windows** (after the install, or later after a Windows update), first put **debian** back
first in the BIOS boot order (F1 at power-on on most Lenovo PCs). Until that holds, F12 at power-on starts Debian by hand.

On the Lenovo neither the BIOS list nor `efibootmgr -o` held, and switching the Windows entry off (`-A`) failed. What
worked was deleting the Windows *startup entry*. It deletes no files, and Windows still has its line in Debian's menu.
**PC:**

```sh
sudo apt install -y efibootmgr
sudo efibootmgr                    # find the number of "Windows Boot Manager", for example Boot0000
sudo efibootmgr -b 0000 -B         # that number
```

The BIOS added the entry back by itself, below debian, where it does no harm. To put it back by hand (here Windows' EFI
partition is the disk's first): `sudo efibootmgr -c -d /dev/sda -p 1 -L "Windows Boot Manager" -l '\EFI\Microsoft\Boot\bootmgfw.efi'`.

## 3. The desktop and the packages

**PC:**

```sh
sudo apt install -y labwc greetd dbus-user-session pipewire-audio wireplumber squeekboard udiskie \
  network-manager imagemagick fonts-noto-color-emoji wlopm wlrctl wlr-randr curl chromium
```

Then do [setup.md 7.2](setup.md#72-packages-users-and-folders) as written: Node from NodeSource, the `mantel` user, the
program folder, and the `input` group for `wall`.

**Log in by itself at boot. PC:** replace `/etc/greetd/config.toml` with:

```toml
[terminal]
vt = 7

[default_session]
command = "/usr/sbin/agreety --cmd labwc"
user = "_greetd"

[initial_session]
command = "labwc"
user = "wall"
```

Then `sudo systemctl enable greetd`. `initial_session` signs `wall` in once at boot. After a log out, it falls back to a
text sign-in prompt. `agreety` needs its full path: greetd does not find it by name.

Until the kiosk runs, a tap on the empty desktop opens labwc's menu, and its **Exit** closes the desktop. Restart the PC
to get it back.

**DRM video and music** (Spotify, Pandora, Prime Video, YouTube TV). Mantel runs in Debian's `chromium`. That one has no
Widevine, so install Google Chrome beside it and link to its copy. **PC:**

```sh
curl -fsSLo /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
sudo apt install -y /tmp/chrome.deb
sudo ln -sfn /opt/google/chrome/WidevineCdm /usr/lib/chromium/WidevineCdm
command -v chromium
```

`command -v chromium` must print `/usr/bin/chromium`. Chrome adds its own apt source, so `sudo apt upgrade` keeps the
Widevine copy current.

**Don't run Mantel in Google Chrome itself.** Since version 137 Chrome ignores `--load-extension`
([announcement](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/1-g8EFx2BBY/m/S0ET5wPjCAAJ)), so the
viewer would open with no guard and no ad blocker, and nothing would say so. Chrome also asks for a Google sign-in on
its first start; signing in brought that account's extensions along, and one opened its own page over the calendar.

**No browser sign-in or sync. PC:** signing in to a site, such as YouTube, still works.

```sh
sudo mkdir -p /etc/chromium/policies/managed
echo '{"BrowserSignin":0,"SyncDisabled":true,"PromotionsEnabled":false,"DefaultBrowserSettingEnabled":false}' |
  sudo tee /etc/chromium/policies/managed/mantel.json
```

**The mic, for Speak on Add event.** Skip this on a PC without one. It lets Mantel's own page use the mic without asking, and
no other site. **PC:**

```sh
echo '{"BrowserSignin":0,"SyncDisabled":true,"PromotionsEnabled":false,"DefaultBrowserSettingEnabled":false,"AudioCaptureAllowedUrls":["http://127.0.0.1:8787"]}' |
  sudo tee /etc/chromium/policies/managed/mantel.json
wpctl set-volume @DEFAULT_AUDIO_SOURCE@ 0.3
```

The second command turns the mic down: at 100% a built-in mic can hiss. Run it as the user Mantel runs as, then restart the
PC. Speak shows on **Add event** once the Worker has it ([runbook](runbook.md#speak-set-up)).

In the Apps file, try Prime Video without `"chromebook": true` first: the Chromebook disguise was only needed on the
Pi's ARM processor.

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

**Settings and the access key**, to the same paths with their owners and modes. `/etc/mantel-access.env` is a secret:
never print it. The copy goes through your computer without being saved there. **computer:**

```sh
ssh -t pi 'umask 077; sudo tar -C / -cf ~/mantel-move.tar etc/mantel-access.env etc/mantel-screensaver.env etc/mantel var/lib/mantel-screensaver/settings.json && sudo chown $USER ~/mantel-move.tar' &&
scp -3 pi:mantel-move.tar wallpc:mantel-move.tar &&
ssh -t wallpc 'sudo tar -C / -xpf ~/mantel-move.tar && sudo ls -l /etc/mantel-access.env'
ssh pi 'rm -f ~/mantel-move.tar'; ssh wallpc 'rm -f ~/mantel-move.tar'
```

The last line shown must start with `-rw-------`. Do this before the first deploy in section 4, so its check can read
the calendar.

**Photos.** `cp -a` matters: the slideshow orders photos by file date, and a plain `cp -r` dates them all today.
**computer:**

```sh
ssh wallpc 'mkdir -p ~/photos-in' &&
ssh pi 'tar -C /var/lib/mantel/photos -cf - .' | ssh wallpc 'tar -C ~/photos-in -xf -'
ssh -t wallpc 'sudo cp -a ~/photos-in/. /var/lib/mantel/photos/ && sudo chown -R mantel:mantel /var/lib/mantel/photos && rm -rf ~/photos-in && sudo systemctl restart mantel-screensaver.service'
for h in pi wallpc; do echo "$h: $(ssh $h 'find /var/lib/mantel/photos -type f | wc -l')"; done
```

The two counts must match. Without the restart, new photos show within 10 minutes.

**The photo job** (NAS, phone uploads, cloud backup) should run on one machine only: turn its timer off on the Pi when
you turn it on here.

**The doorbell:** sign in to Ring again on the PC ([runbook, Doorbell](runbook.md#doorbell-set-up-the-ring-popup)).
Don't copy the Pi's Ring token.

The PC uses the same Access service token as the Pi, so nothing changes in the Worker. For two at
once, on purpose, do 5a first.

## 5a. A second Mantel beside the Pi

The Pi stays the main one (David, 2027-01-01): it keeps the photo job, the doorbell and the USB sticks. What to know
with both on:

- **The PC uses the real calendar.** A change made on it reaches the whole family.
- **Tell the PC that it is the test system**, below. Without that the phone can't tell the two apart: Manage can look fine
  because of the PC while the Pi is down, a volume tap on a phone reaches both, and the PC can take a photo added on a
  phone before the Pi does, so the kitchen never gets it.
- **Kitchen timers stay on the screen they were started on.**

**The test system setting. PC:**

```sh
echo 'MANTEL_TEST_SYSTEM=on' | sudo tee -a /etc/mantel-screensaver.env
sudo systemctl restart mantel-screensaver.service
sudo journalctl -u mantel-screensaver.service -n 20 --no-pager | grep 'test system'
```

The last command must print `test system: no health report, no phone volume, no phone photos`. Never set it on the Pi: the
phone would then say that Mantel needs attention. Copying the Pi's settings to the PC again (section 5) removes the line, so
add it again after that.

**Photos: the PC copies the Pi's, once an hour.** It signs in to the Pi with a key of its own that can only read the
photo folder (`rrsync -ro`, no shell). The copy is exact: a photo deleted on the Pi goes from the PC, and one added only on
the PC is removed at the next copy. Never run the photo job itself on both.

**PC:** make the key, and show its public half.

```sh
sudo apt install -y rsync
sudo install -d -m 700 -o mantel -g mantel /var/lib/mantel/.ssh
sudo runuser -u mantel -- ssh-keygen -q -t ed25519 -N "" -C mantel-photos-copy -f /var/lib/mantel/.ssh/id_ed25519
sudo cat /var/lib/mantel/.ssh/id_ed25519.pub
```

**Pi:** `sudo apt install -y rsync`, then add one line to the desktop user's `~/.ssh/authorized_keys`, ending with that
public key:

```
restrict,command="/usr/bin/rrsync -ro /var/lib/mantel/photos" ssh-ed25519 AAAA... mantel-photos-copy
```

**PC:** put the Pi's host key in `/var/lib/mantel/.ssh/known_hosts` (owned by `mantel`): the Pi's address, a space, then
the first two fields of the Pi's `/etc/ssh/ssh_host_ed25519_key.pub`. Then the two units, with your Pi's user and address:

```ini
# /etc/systemd/system/mantel-photos-copy.service
[Unit]
Description=Copy Mantel photos from the kitchen Pi
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
User=mantel
Nice=10
ExecStart=/usr/bin/rsync -rt --delete --max-delete=300 --stats -e "ssh -o BatchMode=yes -o ConnectTimeout=10" PI_USER@192.168.1.50:./ /var/lib/mantel/photos/
SuccessExitStatus=24
TimeoutStartSec=30min
```

```ini
# /etc/systemd/system/mantel-photos-copy.timer
[Unit]
Description=Hourly photo copy from the kitchen Pi

[Timer]
OnBootSec=5min
OnCalendar=*:55

[Install]
WantedBy=timers.target
```

```sh
sudo systemctl daemon-reload
sudo systemctl start mantel-photos-copy.service && sudo systemctl enable --now mantel-photos-copy.timer
sudo journalctl -u mantel-photos-copy.service -n 30 --no-pager
```

:55 is ten minutes after the Pi's photo job. If the Pi's address changes, the copy fails and the PC keeps what it has:
reserve the address in your router. To undo: disable the timer and remove the line from the Pi's `authorized_keys`.

## 6. Check at the wall

Seen on the Lenovo on 2026-12-28: a restart comes back to the calendar by itself; Sleep turns the backlight fully off
and a touch lights it; timers and video sound from the built-in speakers; YouTube, Plex and Spotify play; the guard and
the ad blocker load. Mantel and the browser use about 1.1 GB of memory. On the SSD on 2027-01-01, David checked touch,
sleep, YouTube, Plex, Spotify, Prime Video and YouTube TV: "all good". The hourly photo copy (5a) ran once by hand with
matching counts. Not yet checked: a power cut, Windows from the menu, a USB stick, a phone upload, a night of sleep hours,
the doorbell, and a new photo arriving by the hourly copy.

1. **Power cut:** pull the plug, plug it back in. It should go to Debian by itself and show the wall.
2. **Windows still starts** from the boot menu, and the clock is right in both.
3. **Screen off and on:** Sleep in the side rail darkens the built-in screen, including the backlight. A touch
   lights it again.
4. **USB stick:** it shows in the Photos picker, and nothing can write to it.
5. **Sound** comes from the built-in speakers. `wpctl status` shows them as the default output.
6. **DRM video:** Spotify and Prime Video play.
7. **Plex** plays smoothly at original quality. If it doesn't, keep the Pi's 720p setting, and tell Claude.
8. **Phone upload** works from a phone on the home Wi-Fi.
