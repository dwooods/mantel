/**
 * Chrome on the Windows wall (David, 2026-12-09), for the windows the screen service opens (the link viewer). The
 * wall's own kiosk window is started by deploy/windows/mantel-kiosk.ps1, not from here.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** Where Chrome is: MANTEL_CHROME when set, else the usual install folders, else plain `chrome.exe` on the PATH. */
export function chromeBinary(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = fs.existsSync): string {
  if (env.MANTEL_CHROME) return env.MANTEL_CHROME;
  const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter((r): r is string => !!r);
  for (const root of roots) {
    const candidate = path.win32.join(root, "Google", "Chrome", "Application", "chrome.exe");
    if (exists(candidate)) return candidate;
  }
  return "chrome.exe";
}

/** The taskkill arguments that end `pid` and everything it started; `force` for a window that ignored the polite ask. */
export function taskkillArgs(pid: number, force: boolean): string[] {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error("not a process id");
  return ["/PID", String(pid), "/T", ...(force ? ["/F"] : [])];
}

/** Ends a process tree on Windows. Throws at once for a bad id; the kill itself runs in the background. */
export function endTree(pid: number, force: boolean): void {
  execFile("taskkill", taskkillArgs(pid, force), { timeout: 10_000, windowsHide: true }, () => undefined);
}
