export interface QuietHours {
  /** Minutes after midnight, local time. */
  from: number;
  to: number;
  /** CSS brightness multiplier while quiet, 0.05 to 1. */
  brightness: number;
}

export interface Config {
  mediaDir: string;
  host: string;
  port: number;
  /** Extra Host header values accepted besides localhost, for LAN previews. */
  allowedHosts: string[];
  /** Where on-screen settings are kept. Null keeps them in memory until the next restart. */
  settingsFile: string | null;
  /** The folder of measurement flags and results (see src/measure.ts). Null: measuring is off for good. */
  measureDir: string | null;
  photoSeconds: number;
  videoMaxSeconds: number;
  rescanSeconds: number;
  quiet: QuietHours | null;
  /** Where to read the weather for. Null leaves the weather off. */
  weather: { lat: number; lon: number } | null;
  /** Mantel's Worker and the Access service token used to read the week. Null leaves the panel's calendar off. */
  week: WorkerAccess | null;
  /** The home-network port for phone uploads (src/upload.ts). Null: no upload listener at all. */
  uploadPort: number | null;
  /** Where USB sticks are mounted (`/media` on the Pi, src/usb.ts). Null: no USB import. */
  usbRoot: string | null;
  /** The wall's link allowlist file (src/link-sites.ts). Null: no link in family text opens. */
  linkSitesFile: string | null;
  /** Apps > YouTube's picks (src/apps.ts). Null: the Apps screen says there are none. */
  appsFile: string | null;
  /** Wi-Fi settings on the wall (src/wifi.ts): on only with `MANTEL_WIFI=on`, once the polkit rule is installed. */
  wifi: boolean;
  /** A second Mantel beside the kitchen's (src/kitchen-jobs.ts): it leaves the jobs only one may do alone. */
  testSystem: boolean;
}

function num(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new Error(`${name} must be a number between ${min} and ${max}`);
  }
  return n;
}

/** Parse "HH:MM" into minutes after midnight. */
export function parseClock(value: string, name: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  const h = m ? Number(m[1]) : NaN;
  const min = m ? Number(m[2]) : NaN;
  if (!m || h > 23 || min > 59) throw new Error(`${name} must be HH:MM (24-hour)`);
  return h * 60 + min;
}

/** Only `on` or nothing. A misspelt value stops the start: ignored, it would quietly hide a kitchen outage again. */
function testSystem(value: string | undefined): boolean {
  if (!value) return false;
  if (value !== "on") throw new Error("MANTEL_TEST_SYSTEM must be on, or not set");
  return true;
}

/** Worker address: https, a bare host, nothing else. The value is never echoed in an error. */
function workerUrl(value: string): string {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new Error("MANTEL_WORKER_URL must be an https address");
  }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash || u.pathname !== "/") {
    throw new Error("MANTEL_WORKER_URL must be https://host with no path, query or credentials");
  }
  return u.origin;
}

/** Header-safe token text: printable ASCII, no spaces. The value is never echoed in an error. */
function tokenPart(value: string, name: string): string {
  if (!/^[\x21-\x7e]{1,256}$/.test(value)) throw new Error(`${name} must be printable text with no spaces`);
  return value;
}

function usbRoot(value: string | undefined): string | null {
  if (!value) return null;
  if (!value.startsWith("/") || value.split("/").includes("..") || value === "/") throw new Error("MANTEL_USB_ROOT must be an absolute folder, not /");
  return value.replace(/\/+$/, "");
}

function measureDir(value: string | undefined): string | null {
  if (!value) return null;
  if (!value.startsWith("/") || value.split("/").includes("..")) throw new Error("MANTEL_MEASURE_DIR must be an absolute path");
  return value;
}

import { appsFile } from "./apps.js";

function linkSitesFile(value: string | undefined): string | null {
  if (!value) return null;
  if (!value.startsWith("/") || !value.endsWith(".json") || value.split("/").includes("..")) {
    throw new Error("MANTEL_LINK_SITES must be an absolute path ending in .json");
  }
  return value;
}

function settingsFile(value: string | undefined): string | null {
  if (!value) return null;
  if (!value.startsWith("/") || !value.endsWith(".json")) {
    throw new Error("MANTEL_SETTINGS_FILE must be an absolute path ending in .json");
  }
  return value;
}

export interface WorkerAccess {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
}

/**
 * Mantel's Worker and the wall's Access service token, from MANTEL_WORKER_URL, MANTEL_ACCESS_CLIENT_ID and
 * MANTEL_ACCESS_CLIENT_SECRET: all three or none (null). Shared by the server (the week) and the photo job (the cloud
 * backup). No value is ever echoed in an error.
 */
export function workerAccess(env: NodeJS.ProcessEnv = process.env): WorkerAccess | null {
  const wUrl = env.MANTEL_WORKER_URL;
  const wId = env.MANTEL_ACCESS_CLIENT_ID;
  const wSecret = env.MANTEL_ACCESS_CLIENT_SECRET;
  const wSet = [wUrl, wId, wSecret].filter(Boolean).length;
  if (wSet !== 0 && wSet !== 3) {
    throw new Error("MANTEL_WORKER_URL, MANTEL_ACCESS_CLIENT_ID and MANTEL_ACCESS_CLIENT_SECRET must be set together");
  }
  if (!wUrl || !wId || !wSecret) return null;
  return {
    baseUrl: workerUrl(wUrl),
    clientId: tokenPart(wId, "MANTEL_ACCESS_CLIENT_ID"),
    clientSecret: tokenPart(wSecret, "MANTEL_ACCESS_CLIENT_SECRET"),
  };
}

/**
 * Settings come from environment variables only, so nothing personal is ever
 * committed. The server binds to loopback unless SCREENSAVER_HOST says otherwise.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mediaDir = env.SCREENSAVER_MEDIA_DIR;
  if (!mediaDir) {
    throw new Error("SCREENSAVER_MEDIA_DIR is required (folder of photos and videos)");
  }
  const from = env.SCREENSAVER_QUIET_FROM;
  const to = env.SCREENSAVER_QUIET_TO;
  if ((from && !to) || (!from && to)) {
    throw new Error("SCREENSAVER_QUIET_FROM and SCREENSAVER_QUIET_TO must be set together");
  }
  const lat = env.WEATHER_LAT;
  const lon = env.WEATHER_LON;
  if ((lat && !lon) || (!lat && lon)) {
    throw new Error("WEATHER_LAT and WEATHER_LON must be set together");
  }
  return {
    mediaDir,
    host: env.SCREENSAVER_HOST || "127.0.0.1",
    port: num(env.SCREENSAVER_PORT, 8787, 0, 65535, "SCREENSAVER_PORT"),
    allowedHosts: (env.SCREENSAVER_ALLOWED_HOSTS || "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
    settingsFile: settingsFile(env.MANTEL_SETTINGS_FILE),
    measureDir: measureDir(env.MANTEL_MEASURE_DIR),
    photoSeconds: num(env.SCREENSAVER_PHOTO_SECONDS, 12, 3, 600, "SCREENSAVER_PHOTO_SECONDS"),
    videoMaxSeconds: num(env.SCREENSAVER_VIDEO_MAX_SECONDS, 60, 5, 600, "SCREENSAVER_VIDEO_MAX_SECONDS"),
    rescanSeconds: num(env.SCREENSAVER_RESCAN_SECONDS, 600, 10, 86400, "SCREENSAVER_RESCAN_SECONDS"),
    quiet:
      from && to
        ? {
            from: parseClock(from, "SCREENSAVER_QUIET_FROM"),
            to: parseClock(to, "SCREENSAVER_QUIET_TO"),
            brightness: num(env.SCREENSAVER_QUIET_BRIGHTNESS, 0.25, 0.05, 1, "SCREENSAVER_QUIET_BRIGHTNESS"),
          }
        : null,
    weather:
      lat && lon
        ? {
            lat: num(lat, 0, -90, 90, "WEATHER_LAT"),
            lon: num(lon, 0, -180, 180, "WEATHER_LON"),
          }
        : null,
    usbRoot: usbRoot(env.MANTEL_USB_ROOT),
    linkSitesFile: linkSitesFile(env.MANTEL_LINK_SITES),
    appsFile: appsFile(env.MANTEL_APPS),
    wifi: env.MANTEL_WIFI === "on",
    testSystem: testSystem(env.MANTEL_TEST_SYSTEM),
    uploadPort: env.MANTEL_UPLOAD_PORT ? num(env.MANTEL_UPLOAD_PORT, 0, 1024, 65535, "MANTEL_UPLOAD_PORT") : null,
    week: workerAccess(env),
  };
}
