/**
 * USB sticks on Windows (David, 2026-12-09). Windows gives each stick a drive letter of its own (`E:\`) instead of a
 * folder under one root like the Pi's `/media`, so the stick list comes from the removable drives Windows reports.
 * Everything else about the picker (src/usb.ts) is the same: a stick is read, never written.
 *
 * Unlike the Pi, Windows mounts a stick read-write; Mantel still only lists folders and reads files.
 */
import { execFile } from "node:child_process";

/** The one value MANTEL_USB_ROOT takes on Windows. */
export const USB_REMOVABLE = "removable";

export interface StickPoint {
  /** The drive's root, `E:\`. */
  point: string;
  /** The stick's own label (display text, escaped by the page), or the drive letter when it has none. */
  label: string;
}

/**
 * Parses the helper's output: one `E:<TAB>label` line per removable drive that holds a volume. Anything that is not a
 * single drive letter is dropped, so nothing else can be handed to the picker as a stick.
 */
export function parseRemovable(out: string): StickPoint[] {
  const found: StickPoint[] = [];
  for (const raw of out.split(/\r?\n/)) {
    const [id = "", ...rest] = raw.split("\t");
    const m = /^([A-Za-z]):$/.exec(id.trim());
    if (!m) continue;
    const letter = (m[1] as string).toUpperCase();
    const name = rest.join("\t").trim();
    const label = name && name.length <= 32 && !/[\u0000-\u001f\u007f]/.test(name) ? name : `${letter}:`;
    if (!found.some((f) => f.point === `${letter}:\\`)) found.push({ point: `${letter}:\\`, label });
  }
  return found.sort((a, b) => a.point.localeCompare(b.point));
}

// DriveType 2 is a removable disk; a card reader slot with no card has no file system and is left out.
const LIST = "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=2' | Where-Object { $_.FileSystem } | ForEach-Object { \"$($_.DeviceID)`t$($_.VolumeName)\" }";

export type RunPs = (script: string) => Promise<string>;

export const runPowerShell: RunPs = (script) =>
  new Promise((resolve, reject) =>
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 15_000, maxBuffer: 64 * 1024, windowsHide: true }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout)),
    ),
  );

/**
 * The removable drives now, kept for a few seconds: PowerShell takes about a second to start on the wall's PC, and
 * the picker asks for the list on every thumbnail and import.
 */
export function removableDrives(run: RunPs = runPowerShell, now: () => number = Date.now, keepMs = 5000): () => Promise<StickPoint[]> {
  let cached: { at: number; points: StickPoint[] } | null = null;
  return async () => {
    if (cached && now() - cached.at < keepMs) return cached.points;
    let points: StickPoint[] = [];
    try {
      points = parseRemovable(await run(LIST));
    } catch {
      points = [];
    }
    cached = { at: now(), points };
    return points;
  };
}
