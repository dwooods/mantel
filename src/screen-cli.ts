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
 *   MANTEL_RING_PROFILE     default ~/.config/mantel-ring-browser: the ring.com window's profile, so a Chromium update can
 *                           restart that window too (src/browser-update.ts). The ring-alerts service reads the same variable.
 *   MANTEL_VOLUME_SCOPE     where the wall's volume control acts (src/volume.ts): "wall" (default) sets the wall's sound
 *                           output, so everything it plays follows; "music" sets only the music app's own sound.
 *   MANTEL_VIEWER_ADBLOCK   an unpacked ad blocker folder for the viewer only (deploy/pi/viewer-adblock.sh installs a
 *                           pinned, checksummed release). Unset or missing: the viewer runs without one.
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserUpdate, findWallBrowsers } from "./browser-update.js";
import { KioskWatchdog } from "./kiosk-watchdog.js";
import { OpenFilesWatch, readPageFiles } from "./open-files.js";
import os from "node:os";
import { appsFile, loadApps } from "./apps.js";
import { loadLinkSites, parseLinkSites, type LinkSite } from "./link-sites.js";
import { createScreenServer, rpiConnectShare, ScreenService, watchInputs, wlopmSwitch } from "./screen.js";
import fs from "node:fs";
import { desktopMusic, FULL } from "./viewer-window.js";
import { isVolumeScope, REASSERT_VOLUME_MS, sinkTarget, VolumeService, type VolumeTarget } from "./volume.js";
import { Viewer } from "./viewer.js";
import { guardOrigin, writeGuard } from "./viewer-guard.js";
import { squeekboard } from "./os-keyboard.js";
import { OrientationService, REASSERT_MS, labwcTouch, wlrRandr } from "./orientation.js";

function int(value: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number between ${min} and ${max}`);
  return n;
}

/** The Pi server's list of sites a meal's link may open, checked as strictly as the file, or null. */
export async function fetchSites(url: string): Promise<LinkSite[] | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
    const j = r.ok ? ((await r.json()) as { sites?: unknown } | null) : null;
    return j && Array.isArray(j.sites) ? parseLinkSites(JSON.stringify(j.sites)).sites : null;
  } catch {
    return null;
  }
}

async function main() {
  const port = int(process.env.MANTEL_SCREEN_PORT, 8788, 1024, 65535, "MANTEL_SCREEN_PORT");
  const origin = process.env.MANTEL_SCREEN_ORIGIN || "http://127.0.0.1:8787";
  const inputs = process.env.MANTEL_SCREEN_INPUTS || "/dev/input/by-id";
  const failSafeMs = int(process.env.MANTEL_SCREEN_FAILSAFE_SECONDS, 120, 30, 3600, "MANTEL_SCREEN_FAILSAFE_SECONDS") * 1000;
  const log = (line: string) => console.log(line);
  const service = new ScreenService({ screen: wlopmSwitch(), share: rpiConnectShare(), failSafeMs, log });
  await service.start();
  const linkFile = process.env.MANTEL_LINK_SITES || null;
  if (linkFile && (!linkFile.startsWith("/") || !linkFile.endsWith(".json"))) throw new Error("MANTEL_LINK_SITES must be an absolute path ending in .json");
  const sites = loadLinkSites(linkFile, log);
  const idleMs = int(process.env.MANTEL_VIEWER_IDLE_MINUTES, 30, 5, 240, "MANTEL_VIEWER_IDLE_MINUTES") * 60_000;
  // The guard is written fresh from the allowlist; it goes into the viewer's profile only, never the kiosk's.
  // YouTube videos open in the wall's own player page, served by the Pi server at the wall's origin.
  const playerPage = new URL("/player.html", origin).href;
  const apps = loadApps(appsFile(process.env.MANTEL_APPS), log);
  const guard = (all: readonly LinkSite[]) => writeGuard(path.join(os.homedir(), ".config", "mantel-viewer-guard"), all, playerPage, apps.youtube.length > 0, apps.web.flatMap((w) => w.hosts), `http://127.0.0.1:${port}`);
  const guardDir = guard(sites);
  // Sites added on a meal (David, 2026-12-24): the Pi server keeps them; this asks it for the whole list and writes the
  // guard again before the next window opens. Links not set up here: never asked.
  let allSites: readonly LinkSite[] = sites;
  const readSites = linkFile
    ? async () => {
        const next = await fetchSites(new URL("/api/links", origin).href);
        if (!next) return;
        const all = [...sites, ...next.filter((n) => !sites.some((s) => s.host === n.host))];
        guard(all);
        allSites = all;
      }
    : undefined;
  const adblock = process.env.MANTEL_VIEWER_ADBLOCK || "";
  if (adblock && (!adblock.startsWith("/") || adblock.includes(","))) throw new Error("MANTEL_VIEWER_ADBLOCK must be an absolute folder path with no comma");
  const extensions = () => (adblock && fs.existsSync(path.join(adblock, "manifest.json")) ? [guardDir, adblock] : [guardDir]);
  if (adblock && extensions().length === 1) log("viewer: the ad blocker folder has no manifest.json; the viewer runs without it");
  // Music behind the wall (David, 2026-12-07): an Apps web app still playing drops behind the wall instead of closing.
  // The wall's volume (David, 2026-12-20). Scope "music": the level is the music app's own, and the door chime's dip
  // comes back up to it rather than to full.
  const scopeRaw = process.env.MANTEL_VOLUME_SCOPE || "wall";
  if (!isVolumeScope(scopeRaw)) throw new Error('MANTEL_VOLUME_SCOPE must be "wall" or "music"');
  let volume: VolumeService | null = null;
  const music = desktopMusic(log, undefined, undefined, () => {
    const want = scopeRaw === "music" && volume ? volume.status().want : null;
    return want === null ? FULL : want / 100;
  });
  const viewer = new Viewer({ sites: () => allSites, youtube: () => apps.youtube, web: () => apps.web, profileDir: path.join(os.homedir(), ".config", "mantel-viewer"), extensions, playerPage, idleMs, music, log });
  const musicTarget: VolumeTarget = {
    read: async () => { const pid = viewer.musicPid(); return pid === null ? null : music.streamLevel(pid); },
    set: async (v) => { const pid = viewer.musicPid(); return pid !== null && music.setStreamLevel(pid, v); },
    held: () => music.ducked(),
  };
  volume = new VolumeService({ scope: scopeRaw, target: scopeRaw === "music" ? musicTarget : sinkTarget(), log });
  setInterval(() => void volume?.check().catch(() => undefined), REASSERT_VOLUME_MS);
  setInterval(() => void viewer.tick().catch(() => undefined), 15_000);
  const watch = watchInputs({ dir: inputs, onInput: () => { viewer.touched(); void service.touched(); }, log });
  await watch.scan();
  setInterval(() => void service.check(), 5_000);
  const restartCmd = process.env.MANTEL_KIOSK_RESTART || "";
  const silentMs = int(process.env.MANTEL_KIOSK_SILENT_SECONDS, 120, 60, 3600, "MANTEL_KIOSK_SILENT_SECONDS") * 1000;
  const watchdog = new KioskWatchdog({
    silentMs,
    backoffMs: 10 * 60_000,
    maxBackoffMs: 60 * 60_000,
    restart: restartCmd
      ? () => new Promise<void>((resolve, reject) => execFile(restartCmd, [], { timeout: 60_000 }, (err) => (err ? reject(err) : resolve())))
      : null,
    log,
  });
  setInterval(() => void watchdog.tick(service.lastAskedAt()), 5_000);
  // After a Chromium update, restart the wall's browsers in the quiet hours so they stop running the old program.
  const profiles = {
    kiosk: path.join(os.homedir(), ".config", "mantel-kiosk"),
    ring: process.env.MANTEL_RING_PROFILE || path.join(os.homedir(), ".config", "mantel-ring-browser"),
  };
  const update = new BrowserUpdate({
    browsers: () => findWallBrowsers("/proc", profiles),
    dark: () => service.status().power === "off",
    viewerOpen: () => viewer.status().open,
    restartKiosk: restartCmd
      ? () => new Promise<void>((resolve, reject) => execFile(restartCmd, [], { timeout: 60_000 }, (err) => (err ? reject(err) : resolve())))
      : null,
    stop: (pid) => process.kill(pid, "SIGTERM"),
    log,
  });
  setInterval(() => void update.tick().catch(() => undefined), 60_000);
  // A page that runs out of open files dies and leaves the wall white: count them, and warn hours before.
  const openFiles = new OpenFilesWatch({ read: () => readPageFiles("/proc", profiles.kiosk), log });
  setInterval(() => openFiles.tick(), 60_000);
  // Portrait or landscape: the page asks; this puts it back every minute if something reset the output.
  // labwc's settings for the desktop user (deploy/pi/labwc-rc.xml): the touch calibration lives there.
  const labwcRc = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "labwc", "rc.xml");
  const orientation = new OrientationService({ control: wlrRandr(), touch: labwcTouch(labwcRc), log });
  setInterval(() => void orientation.check().catch(() => undefined), REASSERT_MS);
  createScreenServer(service, { origin, port, viewer, readSites, keyboard: squeekboard(), orientation, volume, guardOrigin: guardOrigin(guardDir), pageWarning: () => openFiles.warning() }).listen(port, "127.0.0.1", () => {
    console.log(`screen: listening on 127.0.0.1:${port}; the screen reads ${service.status().power}`);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
