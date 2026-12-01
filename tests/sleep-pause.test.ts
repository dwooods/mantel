import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";
import { readsPaused, WAKE_LEAD_MS } from "../src/settings.js";
// @ts-expect-error the page's own module has no types
import * as R from "../public/panel-render.mjs";

const at = (h: number, m: number) => new Date(2026, 10, 23, h, m, 0);

describe("the Pi server's sleep check matches the page's", () => {
  const configs = [
    { enabled: true, from: 1200, to: 420 },
    { enabled: true, from: 60, to: 300 },
    { enabled: true, from: 0, to: 1439 },
    { enabled: false, from: 1200, to: 420 },
  ];

  it.each(configs.map((c) => [JSON.stringify(c), c] as const))(
    "%s: paused exactly when the screen is dark now and still dark two minutes from now",
    (_name, c) => {
      for (let minute = 0; minute < 1440; minute++) {
        const now = at(Math.floor(minute / 60), minute % 60);
        const later = new Date(now.getTime() + WAKE_LEAD_MS);
        expect(readsPaused(c, now)).toBe(Boolean(R.asleep(c, now) && R.asleep(c, later)));
      }
    },
  );

  it("resumes two minutes before the screen wakes, and pauses the moment it goes dark", () => {
    const c = { enabled: true, from: 1200, to: 420 };
    expect(readsPaused(c, at(19, 59))).toBe(false);
    expect(readsPaused(c, at(20, 0))).toBe(true);
    expect(readsPaused(c, at(3, 0))).toBe(true);
    expect(readsPaused(c, at(6, 57))).toBe(true);
    expect(readsPaused(c, at(6, 58))).toBe(false);
    expect(readsPaused(c, at(7, 0))).toBe(false);
  });

  it("never pauses when sleep is turned off", () => {
    expect(readsPaused({ enabled: false, from: 1200, to: 420 }, at(3, 0))).toBe(false);
  });
});

describe("a touch that wakes the wall asks for a read", () => {
  it("leaving sleep for the panel or the slideshow asks; nothing else does", () => {
    expect(R.needsWakeRead("sleep", "panel")).toBe(true);
    expect(R.needsWakeRead("sleep", "show")).toBe(true);
    expect(R.needsWakeRead("sleep", "sleep")).toBe(false);
    expect(R.needsWakeRead("panel", "show")).toBe(false);
    expect(R.needsWakeRead("show", "sleep")).toBe(false);
    expect(R.needsWakeRead("panel", "panel")).toBe(false);
  });
});

describe("POST /api/week/wake", () => {
  let dir: string;
  let server: http.Server;
  let port: number;
  let wakes: number;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "fd-wake-"));
    wakes = 0;
    const library = new MediaLibrary(dir);
    await library.refresh();
    const week = {
      current: () => ({ state: "ok" as const, fetchedAt: null, data: null }),
      wake: async () => {
        wakes++;
      },
    };
    server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir, SCREENSAVER_PORT: "0" }), library, undefined, week);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterEach(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  function send(method: string, headers: Record<string, string>): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/api/week/wake", method, headers }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      });
      req.on("error", reject);
      req.end(method === "POST" ? "{}" : undefined);
    });
  }
  const same = { Origin: "http://127.0.0.1", Host: "127.0.0.1", "Content-Type": "application/json" };

  it("asks the week service to wake and answers 204", async () => {
    expect(await send("POST", { ...same, Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` })).toBe(204);
    expect(wakes).toBe(1);
  });

  it("refuses a request that did not come from the wall's own page, and reads nothing", async () => {
    expect(await send("POST", { "Content-Type": "application/json" })).toBe(403);
    expect(await send("POST", { ...same, Host: `127.0.0.1:${port}`, Origin: "http://evil.example.com" })).toBe(403);
    expect(wakes).toBe(0);
  });

  it("allows only POST", async () => {
    expect(await send("GET", {})).toBe(405);
    expect(wakes).toBe(0);
  });
});
