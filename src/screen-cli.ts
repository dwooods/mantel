/**
 * The `mantel-screen` service: run in the desktop user's session (see deploy/pi/mantel-screen.service).
 *
 *   MANTEL_SCREEN_PORT      default 8788 (on 127.0.0.1 only)
 *   MANTEL_SCREEN_ORIGIN    default http://127.0.0.1:8787 (the wall page)
 *   MANTEL_SCREEN_INPUTS    default /dev/input/by-id (the touchscreen's event files)
 *   MANTEL_SCREEN_FAILSAFE_SECONDS  default 120
 *   MANTEL_KIOSK_RESTART    a command that restarts the wall's browser (deploy/pi/mantel-kiosk-restart.sh).
 *                           Unset: a silent wall page is only logged.
 *   MANTEL_KIOSK_SILENT_SECONDS     default 120: this long with no question from the wall page restarts it
 *   MANTEL_LINK_SITES       the link allowlist (src/link-sites.ts), the same file the server reads. Unset: no link opens.
 *   MANTEL_APPS             Apps: YouTube's picks and the web apps (src/apps.ts), the same file the server reads. Unset: none.
 *   MANTEL_VIEWER_IDLE_MINUTES      default 30: the link viewer closes after this long with no touch
 *   On Windows (src/screen-windows.ts) the screen, touches and the touch keyboard go through one PowerShell helper
 *   (deploy/windows/mantel-display.ps1; MANTEL_DISPLAY_HELPER overrides its path); MANTEL_SCREEN_INPUTS is not used,
 *   MANTEL_KIOSK_RESTART may be a .ps1 file, and the viewer's folders sit under %LOCALAPPDATA%\Mantel.
 *   MANTEL_VIEWER_ADBLOCK   an unpacked ad blocker folder for the viewer only (deploy/pi/viewer-adblock.sh installs a
 *                           pinned, checksummed release). Unset or missing: the viewer runs without one.
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { KioskWatchdog } from "./kiosk-watchdog.js";
import os from "node:os";
import { appsFile, loadApps } from "./apps.js";
import { loadLinkSites } from "./link-sites.js";
import { createScreenServer, rpiConnectShare, ScreenService, watchInputs, wlopmSwitch } from "./screen.js";
import fs from "node:fs";
import { desktopMusic } from "./viewer-window.js";
import { Viewer } from "./viewer.js";
import { writeGuard } from "./viewer-guard.js";
import { squeekboard } from "./os-keyboard.js";
import { currentPlatform, isSafeAbsolute } from "./platform.js";
import { DisplayHelper, watchIdle, windowsSwitch, windowsTouchKeyboard } from "./screen-windows.js";

function int(value: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number between ${min} and ${max}`);
  return n;
}

async function main() {
  const port = int(process.env.MANTEL_SCREEN_PORT, 8788, 1024, 65535, "MANTEL_SCREEN_PORT");
  const origin = process.env.MANTEL_SCREEN_ORIGIN || "http://127.0.0.1:8787";
  const inputs = process.env.MANTEL_SCREEN_INPUTS || "/dev/input/by-id";
  const failSafeMs = int(process.env.MANTEL_SCREEN_FAILSAFE_SECONDS, 120, 30, 3600, "MANTEL_SCREEN_FAILSAFE_SECONDS") * 1000;
  const log = (line: string) => console.log(line);
  // The Pi's parts, or the Windows ones (src/screen-windows.ts) through one display helper.
  const windows = currentPlatform() === "windows";
  const helper = windows ? new DisplayHelper({ log }) : null;
  const service = new ScreenService(helper ? { screen: windowsSwitch(helper), failSafeMs, log } : { screen: wlopmSwitch(), share: rpiConnectShare(), failSafeMs, log });
  await service.start();
  const linkFile = process.env.MANTEL_LINK_SITES || null;
  if (linkFile && (!(windows ? isSafeAbsolute(linkFile, "windows") : linkFile.startsWith("/")) || !linkFile.endsWith(".json"))) throw new Error("MANTEL_LINK_SITES must be an absolute path ending in .json");
  const sites = loadLinkSites(linkFile, log);
  const idleMs = int(process.env.MANTEL_VIEWER_IDLE_MINUTES, 30, 5, 240, "MANTEL_VIEWER_IDLE_MINUTES") * 60_000;
  // The guard is written fresh from the allowlist; it goes into the viewer's profile only, never the kiosk's.
  // YouTube videos open in the wall's own player page, served by the Pi server at the wall's origin.
  const playerPage = new URL("/player.html", origin).href;
  const apps = loadApps(appsFile(process.env.MANTEL_APPS), log);
  const home = windows ? path.join(process.env.LOCALAPPDATA || os.homedir(), "Mantel") : path.join(os.homedir(), ".config");
  const guardDir = writeGuard(path.join(home, "mantel-viewer-guard"), sites, playerPage, apps.youtube.length > 0, apps.web.flatMap((w) => w.hosts));
  const adblock = process.env.MANTEL_VIEWER_ADBLOCK || "";
  if (adblock && (!(windows ? isSafeAbsolute(adblock, "windows") : adblock.startsWith("/")) || adblock.includes(","))) throw new Error("MANTEL_VIEWER_ADBLOCK must be an absolute folder path with no comma");
  const extensions = () => (adblock && fs.existsSync(path.join(adblock, "manifest.json")) ? [guardDir, adblock] : [guardDir]);
  if (adblock && extensions().length === 1) log("viewer: the ad blocker folder has no manifest.json; the viewer runs without it");
  // Music behind the wall (David, 2026-12-07): an Apps web app still playing drops behind the wall instead of closing.
  const viewer = new Viewer({ sites: () => sites, youtube: () => apps.youtube, web: () => apps.web, profileDir: path.join(home, "mantel-viewer"), extensions, playerPage, idleMs, music: windows ? undefined : desktopMusic(log), log });
  setInterval(() => void viewer.tick().catch(() => undefined), 15_000);
  const onInput = () => { viewer.touched(); void service.touched(); };
  const watch = helper ? watchIdle({ helper, onInput }) : watchInputs({ dir: inputs, onInput, log });
  await watch.scan();
  setInterval(() => void service.check(), 5_000);
  const restartCmd = process.env.MANTEL_KIOSK_RESTART || "";
  const silentMs = int(process.env.MANTEL_KIOSK_SILENT_SECONDS, 120, 60, 3600, "MANTEL_KIOSK_SILENT_SECONDS") * 1000;
  const watchdog = new KioskWatchdog({
    silentMs,
    backoffMs: 10 * 60_000,
    maxBackoffMs: 60 * 60_000,
    restart: restartCmd
      ? () => {
          // On Windows the restart is a PowerShell script (deploy/windows/mantel-kiosk-restart.ps1).
          const [file, args] = windows && restartCmd.toLowerCase().endsWith(".ps1") ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", restartCmd]] : [restartCmd, []];
          return new Promise<void>((resolve, reject) => execFile(file, args, { timeout: 60_000, windowsHide: true }, (err) => (err ? reject(err) : resolve())));
        }
      : null,
    log,
  });
  setInterval(() => void watchdog.tick(service.lastAskedAt()), 5_000);
  createScreenServer(service, { origin, port, viewer, keyboard: helper ? windowsTouchKeyboard(helper) : squeekboard() }).listen(port, "127.0.0.1", () => {
    console.log(`screen: listening on 127.0.0.1:${port}; the screen reads ${service.status().power}`);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
