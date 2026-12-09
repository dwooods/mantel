/**
 * Which machine the wall runs on (David, 2026-12-09: the wall moves from the Raspberry Pi to a Windows 10 PC).
 * Everything that touches the operating system picks its Pi or Windows version through here; the Pi's code paths
 * are unchanged. Windows versions live in their own `*-windows.ts` files.
 */
import path from "node:path";

export type Platform = "pi" | "windows";

/** The machine this process runs on. Anything that is not Windows is treated as the Pi (Linux), as before. */
export function currentPlatform(p: NodeJS.Platform = process.platform): Platform {
  return p === "win32" ? "windows" : "pi";
}

/**
 * An absolute path with no ".." part, for a path from the environment. On the Pi this is exactly the old check
 * (starts with "/", no "/../"); on Windows it also takes `C:\…` and refuses ".." between backslashes.
 */
export function isSafeAbsolute(value: string, platform: Platform = currentPlatform()): boolean {
  if (platform === "pi") return value.startsWith("/") && !value.split("/").includes("..");
  return path.win32.isAbsolute(value) && /^[A-Za-z]:[\\/]/.test(value) && !value.split(/[\\/]/).includes("..");
}
