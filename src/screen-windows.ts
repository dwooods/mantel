/**
 * The screen service's Windows parts (David, 2026-12-09: the wall moves to a Windows 10 PC). The Pi's versions stay in
 * src/screen.ts and src/os-keyboard.ts; these do the same jobs through one long-lived PowerShell helper
 * (deploy/windows/mantel-display.ps1) that holds a hidden window in the wall user's session:
 *
 * - the screen switch: off and on by Windows' own monitor-power message, and the state read back from Windows' console
 *   display notification (in place of `wlopm`);
 * - touches: Windows' last-input time, polled (in place of reading /dev/input);
 * - the touch keyboard: found and put away (in place of squeekboard).
 *
 * Properties kept:
 * - One helper, one question at a time: each line sent gets exactly one line back, in order.
 * - A helper that does not answer in time is ended and the call fails; the next call starts a fresh one. A helper
 *   that keeps dying is not restarted more than once every `respawnMs`.
 * - Failing closed: a read that cannot be answered is "unknown", which the screen service treats as not yet switched
 *   and retries (src/screen.ts). Nothing a page sends reaches the helper: commands are fixed words.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { OsKeyboard } from "./os-keyboard.js";
import type { Power, ScreenSwitch } from "./screen.js";

export type HelperCommand = "ping" | "read" | "on" | "off" | "input" | "osk" | "osk-hide";

/** What a started helper must offer. Faked in tests. */
export interface HelperProcess {
  write(line: string): void;
  /** Each line the helper prints. */
  onLine(listener: (line: string) => void): void;
  onExit(listener: () => void): void;
  kill(): void;
}

export interface DisplayHelperOptions {
  start?: () => HelperProcess;
  /** Longest wait for one answer. Default 10 s (PowerShell compiles the helper on its first start). */
  timeoutMs?: number;
  /** Least time between two starts of the helper. Default 5 s. */
  respawnMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

/** deploy/windows/mantel-display.ps1 in the checkout this file was built from (dist/ sits beside deploy/). */
export function helperScript(): string {
  return process.env.MANTEL_DISPLAY_HELPER || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "deploy", "windows", "mantel-display.ps1");
}

function startPowerShell(script: string): HelperProcess {
  const child: ChildProcessWithoutNullStreams = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], { windowsHide: true });
  child.on("error", () => undefined);
  child.stdin.on("error", () => undefined);
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  return {
    write: (line) => void child.stdin.write(`${line}\n`),
    onLine: (listener) => void lines.on("line", listener),
    onExit: (listener) => void child.once("exit", listener),
    kill: () => void child.kill(),
  };
}

interface Pending {
  resolve: (line: string) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class DisplayHelper {
  private proc: HelperProcess | null = null;
  private pending: Pending[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private startedAt = -Infinity;
  private readonly start: () => HelperProcess;
  private readonly timeoutMs: number;
  private readonly respawnMs: number;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(opts: DisplayHelperOptions = {}) {
    this.start = opts.start ?? (() => startPowerShell(helperScript()));
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.respawnMs = opts.respawnMs ?? 5000;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => undefined);
  }

  /** Sends one fixed command and resolves with the helper's one-line answer. Rejects if there is none in time. */
  ask(cmd: HelperCommand): Promise<string> {
    const run = this.queue.then(() => this.send(cmd));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private ensure(): HelperProcess {
    if (this.proc) return this.proc;
    if (this.now() - this.startedAt < this.respawnMs) throw new Error("display helper restarting");
    this.startedAt = this.now();
    const proc = this.start();
    this.proc = proc;
    proc.onLine((line) => {
      const p = this.pending.shift();
      if (!p) return; // A line nobody asked for (a startup message) is dropped.
      clearTimeout(p.timer);
      p.resolve(line.trim());
    });
    proc.onExit(() => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.log("screen: the display helper stopped");
      for (const p of this.pending.splice(0)) {
        clearTimeout(p.timer);
        p.reject(new Error("display helper stopped"));
      }
    });
    this.log("screen: display helper started");
    return proc;
  }

  private send(cmd: HelperCommand): Promise<string> {
    let proc: HelperProcess;
    try {
      proc = this.ensure();
    } catch (err) {
      return Promise.reject(err as Error);
    }
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        // No answer: this helper is stuck. End it; every waiting call fails and the next one starts a fresh helper.
        this.log(`screen: the display helper did not answer "${cmd}"; ending it`);
        const waiting = this.pending.splice(0);
        if (this.proc === proc) this.proc = null;
        proc.kill();
        for (const p of waiting) {
          clearTimeout(p.timer);
          p.reject(new Error("display helper timed out"));
        }
      }, this.timeoutMs);
      timer.unref?.();
      this.pending.push({ resolve, reject, timer });
      proc.write(cmd);
    });
  }

  stop(): void {
    const proc = this.proc;
    this.proc = null;
    proc?.kill();
  }
}

/** The helper's answer to `read`. Dimmed is lit. Anything else is not an answer. */
export function parseDisplayState(line: string): Power {
  if (line === "on" || line === "dimmed") return "on";
  if (line === "off") return "off";
  return "unknown";
}

/** The screen switch on Windows, in place of src/screen.ts wlopmSwitch. */
export function windowsSwitch(helper: DisplayHelper): ScreenSwitch {
  return {
    async read() {
      try {
        return parseDisplayState(await helper.ask("read"));
      } catch {
        return "unknown";
      }
    },
    async set(target) {
      const reply = await helper.ask(target);
      if (reply !== "ok") throw new Error(`display helper: ${reply}`);
    },
  };
}

export interface IdleWatchOptions {
  helper: DisplayHelper;
  onInput: () => void;
  /** How often to ask. Default 1 s. */
  pollMs?: number;
}

/**
 * Touches on Windows, in place of src/screen.ts watchInputs: the helper counts each change of Windows' last-input
 * time (its own wake is not counted), and a count that went up is a touch. The first answer only sets the baseline.
 * Same shape as watchInputs, so the screen service wires either.
 */
export function watchIdle(opts: IdleWatchOptions): { scan: () => Promise<void>; stop: () => void } {
  let seen: number | null = null;
  let busy = false;
  const scan = async () => {
    if (busy) return;
    busy = true;
    try {
      const reply = await opts.helper.ask("input");
      const n = /^\d+$/.test(reply) ? Number(reply) : null;
      if (n === null) return;
      // A fresh helper starts again from 0: take its count as the new baseline, not as a touch.
      if (seen !== null && n > seen) opts.onInput();
      seen = n;
    } catch {
      // The helper is restarting; the next poll asks again.
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void scan(), opts.pollMs ?? 1000);
  timer.unref?.();
  return { scan, stop: () => clearInterval(timer) };
}

/** The Windows touch keyboard, in place of src/os-keyboard.ts squeekboard. Same contract: null when it cannot be asked. */
export function windowsTouchKeyboard(helper: DisplayHelper): OsKeyboard {
  return {
    async visible() {
      try {
        const reply = await helper.ask("osk");
        return reply === "visible" ? true : reply === "hidden" || reply === "none" ? false : null;
      } catch {
        return null;
      }
    },
    async setVisible(on) {
      // Windows brings the keyboard up itself when a text box is touched; Mantel only ever puts it away.
      if (on) return false;
      try {
        const reply = await helper.ask("osk-hide");
        return reply === "ok" || reply === "none";
      } catch {
        return false;
      }
    },
  };
}
