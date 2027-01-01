/**
 * A second Mantel beside the kitchen's must never stand in for it (src/kitchen-jobs.ts). The Worker here is a fake that
 * keeps one health report, one volume and one photo inbox, as the real one does, and answers after a delay.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { startKitchenJobs } from "../src/kitchen-jobs.js";
import { PhotoAdder } from "../src/upload.js";
import { WallHealth } from "../src/wall-health.js";
import { parseReport, wallFromReport, type StoredHealth } from "../worker/wall-health";

const AT = { baseUrl: "https://mantel.example.com", clientId: "id", clientSecret: "secret" };
const MINUTE = 60_000;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "mantel-kitchen-"));
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

function fakeWorker() {
  const state = { health: null as StoredHealth | null, calls: [] as string[] };
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    await new Promise((r) => setTimeout(r, 2));
    const { pathname } = new URL(String(url));
    state.calls.push(`${init.method ?? "GET"} ${pathname}`);
    if (pathname === "/app/wall-health") {
      state.health = parseReport(JSON.parse(String(init.body)), Date.now());
      return new Response(null, { status: 204 });
    }
    if (pathname === "/app/wall-volume") return init.method === "POST" ? new Response(null, { status: 204 }) : new Response(JSON.stringify({ level: 50, ask: { level: 30, seq: 1 } }));
    if (pathname === "/app/photo-inbox") return new Response(JSON.stringify({ waiting: [] }));
    return new Response("{}");
  }) as unknown as typeof fetch;
  return { state, fetchFn };
}

function mantel(fetchFn: typeof fetch, testSystem: boolean) {
  const health = new WallHealth({ fetchFn });
  const m = { level: 50, log: [] as string[] };
  const link = startKitchenJobs({
    testSystem,
    worker: { ...AT, fetchFn: health.fetch },
    health,
    mediaDir: dir,
    adder: new PhotoAdder({ dir }),
    onPhotos: () => undefined,
    level: () => m.level,
    setLevel: async (l) => { m.level = l; return true; },
    log: (line) => m.log.push(line),
  });
  return { m, link };
}

/** Time passes five seconds at a time, with real time in between so no call is still out when the clock moves. */
async function pass(minutes: number): Promise<void> {
  for (let i = 0; i < minutes * 12; i++) {
    await new Promise((r) => setTimeout(r, 15));
    vi.advanceTimersByTime(MINUTE / 12);
  }
  await new Promise((r) => setTimeout(r, 40));
}

describe("the jobs only the kitchen's Mantel does", () => {
  it("the kitchen's Mantel reports its health, takes the phone's volume and asks for phone photos", async () => {
    const w = fakeWorker();
    const { m, link } = mantel(w.fetchFn, false);
    await pass(2);
    expect(link).toBeDefined();
    expect(wallFromReport(w.state.health!, Date.now()).level).toBe("ok");
    expect(m.level).toBe(30);
    expect(w.state.calls).toContain("GET /app/photo-inbox");
  });

  it("a kitchen that went quiet shows as needing attention while a test system runs on", async () => {
    const w = fakeWorker();
    // The kitchen's last report, then silence.
    w.state.health = parseReport({ v: 1, reads: { calls: 5, failed: 0, slowestMs: 300, okAgoMs: 1000, failAgoMs: null, lastFail: null }, photos: null }, Date.now());
    expect(wallFromReport(w.state.health!, Date.now()).level).toBe("ok");
    const { m, link } = mantel(w.fetchFn, true);
    await pass(4);
    expect(wallFromReport(w.state.health!, Date.now()).level).toBe("bad");
    expect(w.state.calls).toEqual([]);
    expect(link).toBeUndefined();
    expect(m.level).toBe(50);
    expect(m.log).toEqual(["test system: no health report, no phone volume, no phone photos"]);
  });
});

describe("MANTEL_TEST_SYSTEM", () => {
  const at = (v?: string) => loadConfig({ SCREENSAVER_MEDIA_DIR: "/tmp", ...(v === undefined ? {} : { MANTEL_TEST_SYSTEM: v }) }).testSystem;
  it("is off unless set to on, and a misspelt value stops the start", () => {
    expect([at(), at(""), at("on")]).toEqual([false, false, true]);
    for (const v of ["yes", "1", "ON", "off"]) expect(() => at(v), v).toThrow("MANTEL_TEST_SYSTEM");
  });
});
