/**
 * Raspberry Pi OS's own on-screen keyboard (squeekboard), as the viewer window sees it (David, 2026-12-03). It comes
 * up when a page in the viewer has a text box focused (YouTube's search, a sign-in), covers the bottom of the
 * screen and has no key to put itself away. Close puts it away with the window, through squeekboard's own D-Bus
 * switch on the desktop user's session bus (seen on the Pi 2026-12-03: hiding works with the search box still
 * focused). The bar's keyboard button that also used this was removed at David's word the same day.
 *
 * The screen service runs as the desktop user (a systemd user service), so `busctl --user` reaches the session
 * bus. Fixed arguments only; nothing from a page reaches the command line except the true/false below.
 */
import { execFile } from "node:child_process";

export interface OsKeyboard {
  /** Whether the keyboard is on screen; null when it cannot be asked (not installed, no session bus). */
  visible(): Promise<boolean | null>;
  /** Shows or hides it; false when the call failed. */
  setVisible(on: boolean): Promise<boolean>;
}

export type Run = (file: string, args: readonly string[]) => Promise<string>;

const runBusctl: Run = (file, args) =>
  new Promise((resolve, reject) =>
    execFile(file, [...args], { timeout: 2000, maxBuffer: 4096 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout)))),
  );

const OSK = ["sm.puri.OSK0", "/sm/puri/OSK0", "sm.puri.OSK0"] as const;

/** busctl prints a boolean property as "b true" or "b false". Anything else is not an answer. */
export function parseVisible(out: string): boolean | null {
  const m = /^b (true|false)\s*$/.exec(out);
  return m ? m[1] === "true" : null;
}

export function squeekboard(run: Run = runBusctl): OsKeyboard {
  return {
    async visible() {
      try {
        return parseVisible(await run("busctl", ["--user", "get-property", ...OSK, "Visible"]));
      } catch {
        return null;
      }
    },
    async setVisible(on) {
      try {
        await run("busctl", ["--user", "call", ...OSK, "SetVisible", "b", on ? "true" : "false"]);
        return true;
      } catch {
        return false;
      }
    },
  };
}
