/**
 * The `mantel-ring-alerts` user service (deploy/pi/mantel-ring-alerts.service): keeps the Ring browser open and passes
 * each ring it gets to the doorbell service (src/ring-cli.ts) on 127.0.0.1. It runs as the desktop user, because the
 * browser window and the notification bus live in that user's session.
 *
 *   MANTEL_RING_PROFILE   default ~/.config/mantel-ring-browser (the Chromium profile signed in to ring.com)
 *   MANTEL_RING_PORT      default 8790 (the doorbell service, on 127.0.0.1)
 *
 * It holds no Ring credential itself: the sign-in lives in the browser profile, which never leaves the Pi.
 * Every minute, while both the browser and the bus reader run, it tells the doorbell service it is listening, so the
 * wall's Status can say when ring alerts are off.
 */
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { browserArgs, MONITOR_ARGS, NotifyReader, ringFrom } from "./ring-alerts.js";

/** Sends one small JSON POST to the doorbell service; never throws. No Origin header: the service takes posts only without one. */
export function post(port: number, pathname: string, body: unknown): Promise<number> {
  return new Promise((resolve) => {
    const data = JSON.stringify(body);
    const req = http.request(
      { host: "127.0.0.1", port, path: pathname, method: "POST", headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) }, timeout: 5_000 },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(0));
    req.end(data);
  });
}

/** Keeps one child running: started again after it exits, waiting longer each time it dies quickly (10 s up to 5 min). */
export function keepRunning(name: string, start: () => ChildProcess, log: (l: string) => void, onUp: (child: ChildProcess | null) => void): void {
  let wait = 10_000;
  const go = () => {
    const startedAt = Date.now();
    const child = start();
    onUp(child);
    child.on("error", (e) => log(`ring alerts: ${name} could not start: ${e.message}`));
    child.on("exit", (code) => {
      onUp(null);
      wait = Date.now() - startedAt > 10 * 60_000 ? 10_000 : Math.min(wait * 2, 5 * 60_000);
      log(`ring alerts: ${name} stopped (${code ?? "signal"}); starting it again in ${Math.round(wait / 1000)} s`);
      setTimeout(go, wait);
    });
  };
  go();
}

async function main() {
  const profile = process.env.MANTEL_RING_PROFILE || path.join(os.homedir(), ".config", "mantel-ring-browser");
  if (!profile.startsWith("/")) throw new Error("MANTEL_RING_PROFILE must be an absolute path");
  const portRaw = process.env.MANTEL_RING_PORT || "8790";
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("MANTEL_RING_PORT must be a whole number between 1024 and 65535");
  const log = (line: string) => console.log(line);

  let browser: ChildProcess | null = null;
  let monitor: ChildProcess | null = null;

  keepRunning("the Ring browser", () => spawn("chromium", browserArgs(profile), { stdio: "ignore" }), log, (c) => (browser = c));

  const reader = new NotifyReader((n) => {
    const name = ringFrom(n);
    if (name === null) return;
    log("ring alerts: a ring from ring.com");
    void post(port, "/alert", { name }).then((code) => {
      if (code !== 200) log(`ring alerts: the doorbell service did not take the ring (${code || "no answer"})`);
    });
  });
  keepRunning(
    "the notification reader",
    () => {
      const child = spawn("dbus-monitor", MONITOR_ARGS, { stdio: ["ignore", "pipe", "ignore"] });
      const lines = createInterface({ input: child.stdout! });
      lines.on("line", (l) => reader.line(l));
      lines.on("close", () => reader.end());
      return child;
    },
    log,
    (c) => (monitor = c),
  );

  const alive = () => {
    if (browser && monitor) void post(port, "/alive", {});
  };
  setTimeout(alive, 5_000);
  setInterval(alive, 60_000);
  log(`ring alerts: watching for rings; Ring browser profile ${profile}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((e: unknown) => {
    console.error(`ring alerts: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
