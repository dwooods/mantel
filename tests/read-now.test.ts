import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";
import { DEFAULTS } from "../src/settings.js";
import { READ_NOW_MIN_GAP_MS, WeekService, type WeekReading } from "../src/week.js";
// @ts-expect-error the page's own module has no types
import * as R from "../public/panel-render.mjs";

const GOOD = {
  generatedAt: "2026-11-27T18:00:00.000Z",
  timezone: "America/Los_Angeles",
  today: "2026-11-27",
  range: { from: "2026-11-22", to: "2026-12-05" },
  sources: { skylight: "ok", google: "ok" },
  profiles: { status: "ok", items: [] },
  events: { status: "ok", items: [] },
  meals: { status: "ok", items: [] },
  chores: { status: "ok", items: [] },
};

function setup() {
  let calls = 0;
  const flag = { fail: false, hold: null as null | Promise<void> };
  const w = new WeekService({
    baseUrl: "https://mantel.example.com",
    clientId: "your_client_id.access",
    clientSecret: "your_client_secret",
    log: () => undefined,
    fetchFn: async () => {
      calls++;
      if (flag.hold) await flag.hold;
      if (flag.fail) throw new Error("offline");
      return new Response(JSON.stringify(GOOD), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  return { w, flag, calls: () => calls };
}

describe("Read now on the week service", () => {
  afterEach(() => vi.useRealTimers());

  it("reads, and answers with the fresh reading", async () => {
    vi.useFakeTimers();
    const s = setup();
    const r = await s.w.readNow();
    expect(s.calls()).toBe(1);
    expect(r.state).toBe("ok");
    expect(r.fetchedAt).not.toBeNull();
  });

  it("cannot hammer Skylight: taps within 30 s of the last read start none, then one is allowed", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.w.readNow();
    await s.w.readNow();
    await s.w.readNow();
    await vi.advanceTimersByTimeAsync(READ_NOW_MIN_GAP_MS - 1000);
    await s.w.readNow();
    expect(s.calls()).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    await s.w.readNow();
    expect(s.calls()).toBe(2);
  });

  it("the regular five-minute read counts too: Read now just after it reads nothing", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.w.refresh();
    await vi.advanceTimersByTimeAsync(10_000);
    await s.w.readNow();
    expect(s.calls()).toBe(1);
  });

  it("waits for a read already under way, and starts no second one", async () => {
    vi.useFakeTimers();
    const s = setup();
    let release!: () => void;
    s.flag.hold = new Promise<void>((r) => { release = r; });
    const regular = s.w.refresh();
    await vi.advanceTimersByTimeAsync(0);
    let answer: WeekReading | null = null;
    const tapped = s.w.readNow().then((r) => { answer = r; });
    await vi.advanceTimersByTimeAsync(0);
    expect(answer).toBeNull();
    release();
    await regular;
    await tapped;
    expect(s.calls()).toBe(1);
    expect(answer!.state).toBe("ok");
    expect(answer!.fetchedAt).not.toBeNull();
  });

  it("a failed read keeps the last good week and says it is not current", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.w.readNow();
    await vi.advanceTimersByTimeAsync(READ_NOW_MIN_GAP_MS);
    s.flag.fail = true;
    const r = await s.w.readNow();
    expect(s.calls()).toBe(2);
    expect(r.state).toBe("unavailable");
    expect(r.data).not.toBeNull();
  });
});

describe("POST /api/week/read-now", () => {
  let dir: string;
  let server: http.Server;
  let port: number;
  let reads: number;
  let answer: WeekReading;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "fd-readnow-"));
    reads = 0;
    answer = { state: "ok", fetchedAt: "2026-11-27T18:00:00.000Z", data: GOOD as unknown as WeekReading["data"] };
    const library = new MediaLibrary(dir);
    await library.refresh();
    const week = {
      current: () => answer,
      readNow: async () => {
        reads++;
        return answer;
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

  function send(method: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/api/week/read-now", method, headers }, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on("error", reject);
      req.end(method === "POST" ? "{}" : undefined);
    });
  }
  const same = () => ({ Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json" });

  it("reads and says how it went, without sending the week itself", async () => {
    const r = await send("POST", same());
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: true, state: "ok", fetchedAt: "2026-11-27T18:00:00.000Z" });
    expect(reads).toBe(1);
  });

  it("says when the read failed", async () => {
    answer = { state: "unavailable", fetchedAt: null, data: null };
    expect(JSON.parse((await send("POST", same())).body)).toEqual({ ok: false, state: "unavailable", fetchedAt: null });
  });

  it("refuses a request that did not come from the wall's own page, and reads nothing", async () => {
    expect((await send("POST", { "Content-Type": "application/json" })).status).toBe(403);
    expect((await send("POST", { ...same(), Origin: "http://evil.example.com" })).status).toBe(403);
    expect(reads).toBe(0);
  });

  it("allows only POST", async () => {
    expect((await send("GET", {})).status).toBe(405);
    expect(reads).toBe(0);
  });
});

describe("the Read now button", () => {
  const html = (readingNow: boolean) => R.renderSettings(DEFAULTS, { week: { state: "ok", fetchedAt: null }, photos: 0, persistent: true, readingNow }, "display");

  it("sits next to the calendar's status on the Display tab, in plain words (rubric tracker row 7)", () => {
    const h = html(false);
    expect(h).toMatch(/Calendar[\s\S]*?Up to date<\/span><button type="button" class="btn set-readnow" data-read-now>Check now<\/button>/);
    expect(R.renderSettings(DEFAULTS, { week: {}, photos: 0, persistent: true }, "calendar")).not.toContain("data-read-now");
  });

  it("shows Reading… and cannot be tapped again while a read is under way", () => {
    expect(html(true)).toContain('data-read-now disabled>Checking…</button>');
  });

  it("the page posts, then drops kept weeks and reloads the week, and only one at a time", async () => {
    const src = await readFile(path.join(__dirname, "../public/panel.mjs"), "utf8");
    const fn = src.slice(src.indexOf("async function readNow()"), src.indexOf("/** This week's reading as the wall shows it"));
    expect(fn).toMatch(/if \(readNow\.busy\) return;/);
    expect(fn).toMatch(/postJson\("\/api\/week\/read-now"/);
    expect(fn.indexOf("postJson")).toBeLessThan(fn.indexOf("forgetWeeks()"));
    expect(fn.indexOf("forgetWeeks()")).toBeLessThan(fn.indexOf("await loadWeek()"));
    expect(fn).toMatch(/toast\(/);
    expect(src).toMatch(/if \(d\.readNow !== undefined\) \{ void readNow\(\); return; \}/);
    expect(src).toMatch(/readingNow: readNow\.busy === true/);
  });
});

describe("the calendar's status in plain words (rubric tracker row 7)", () => {
  const at = "2026-12-01T15:06:00Z"; // 7:06 AM in Los Angeles
  const tz = { timezone: "America/Los_Angeles" };
  it("says up to date and when, or what is wrong, never a technical word", () => {
    expect(R.calendarStatus({ state: "ok", fetchedAt: at, data: tz })).toBe("Up to date, read at 7:06 AM");
    expect(R.calendarStatus({ state: "unavailable", fetchedAt: at, data: tz })).toBe("Can't reach it now; last read at 7:06 AM");
    expect(R.calendarStatus({ state: "unavailable", fetchedAt: null, data: null })).toBe("Can't reach it now");
    expect(R.calendarStatus({ state: "starting" })).toBe("Starting up…");
    expect(R.calendarStatus({ state: "signed_out" })).toBe("Signed out of Skylight");
    expect(R.calendarStatus({})).toBe("Can't reach it now");
    const all = ["ok", "starting", "unavailable", "signed_out", "access_denied", "not_configured"].map((state) => R.calendarStatus({ state, fetchedAt: at, data: tz }));
    for (const s of all) expect(s).not.toMatch(/connected|access|refused|backend|sync/i);
  });
});
