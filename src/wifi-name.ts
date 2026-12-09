import { execFile } from "node:child_process";
import { NMCLI_ENV } from "./wifi.js";
import { currentPlatform } from "./platform.js";

/**
 * The name of the Wi-Fi network the Pi is on, for the "Add photos from a phone" sheet ("On a phone on the X
 * Wi-Fi"), so a guest knows which network to join. Read-only from NetworkManager, without asking it
 * to scan; never a password, never logged or stored. Null when it cannot be read (no nmcli, wired only,
 * not allowed): the sheet then says "the home Wi-Fi". Kept for a minute.
 */

/** Parses `nmcli -t -f ACTIVE,SSID dev wifi list --rescan no`: `yes:Name` for the active one; `\:` is a colon. */
export function parseActiveSsid(out: string): string | null {
  for (const line of out.split("\n")) {
    if (!line.startsWith("yes:")) continue;
    const name = line.slice(4).replace(/\\:/g, ":").replace(/\\\\/g, "\\").trim();
    // Shown on the wall: printable text only, at most 32 characters (the most an SSID can be).
    if (!name || name.length > 32 || /[\u0000-\u001f\u007f]/.test(name)) return null;
    return name;
  }
  return null;
}

type Run = () => Promise<string>;

/** Exported for the locale test. */
export const runNmcli: Run = () =>
  new Promise((resolve, reject) => {
    execFile("nmcli", ["-t", "-f", "ACTIVE,SSID", "dev", "wifi", "list", "--rescan", "no"], { timeout: 2000, maxBuffer: 64 * 1024, env: { ...process.env, ...NMCLI_ENV } }, (err, stdout) =>
      err ? reject(err) : resolve(stdout),
    );
  });

/**
 * Windows (David, 2026-12-09): `netsh wlan show interfaces` prints `    SSID                   : Name` for the
 * connected network (and a `BSSID` line, which is not it). Same limits as the Pi's.
 */
export function parseNetshSsid(out: string): string | null {
  const m = /^\s*SSID\s*:[ \t]?(.*)$/m.exec(out);
  const name = m ? (m[1] as string).replace(/\r$/, "").trim() : "";
  if (!name || name.length > 32 || /[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}

export const runNetsh: Run = () =>
  new Promise((resolve, reject) => {
    execFile("netsh", ["wlan", "show", "interfaces"], { timeout: 2000, maxBuffer: 64 * 1024, windowsHide: true }, (err, stdout) => {
      if (err) return reject(err);
      // Handed on in nmcli's form, so one parser reads both.
      const name = parseNetshSsid(String(stdout));
      resolve(name === null ? "" : `yes:${name.replace(/\\/g, "\\\\").replace(/:/g, "\\:")}`);
    });
  });

export function wifiNameReader(run: Run = currentPlatform() === "windows" ? runNetsh : runNmcli, now: () => number = Date.now, keepMs = 60_000): () => Promise<string | null> {
  let cached: { at: number; name: string | null } | null = null;
  return async () => {
    if (cached && now() - cached.at < keepMs) return cached.name;
    let name: string | null = null;
    try {
      name = parseActiveSsid(await run());
    } catch {
      name = null;
    }
    cached = { at: now(), name };
    return name;
  };
}
