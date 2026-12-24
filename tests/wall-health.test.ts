/**
 * The wall's own health (src/wall-health.ts), on the Pi side, and how Manage's tiles read a report (worker/wall-health.ts,
 * pure functions). David, 2026-12-09: in the Pi's Wi-Fi slowdowns every tile stayed green.
 *
 * What matters: a call counts only when its last byte arrives (the slowdowns gave a fast first byte and a crawling
 * body); failures and slow calls reach the tile; a quiet wall turns red; a home with no NAS never goes red for it.
 * Fakes answer with real delays, so the timing is measured, not assumed.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PHOTO_JOB_FILE, readPhotoJobStatus, sendHealthReport, WallHealth, writePhotoJobStatus } from "../src/wall-health.js";
import { nasFromReport, parseReport, wallFromReport, type StoredHealth } from "../worker/wall-health";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A response whose headers come at once and whose body comes after `bodyMs`, or breaks then. */
function slowBody(bodyMs: number, opts: { status?: number; breaks?: boolean } = {}): Response {
  const body = new ReadableStream<Uint8Array>({
    async start(c) {
      c.enqueue(new TextEncoder().encode("{"));
      await wait(bodyMs);
      if (opts.breaks) return c.error(new TypeError("terminated"));
      c.enqueue(new TextEncoder().encode('"ok":true}'));
      c.close();
    },
  });
  return new Response(body, { status: opts.status ?? 200 });
}

describe("WallHealth counts a call when its whole body has arrived", () => {
  it("times a call to its last byte, not its first", async () => {
    const h = new WallHealth({ fetchFn: async () => slowBody(150) });
    const res = await h.fetch("https://mantel.example.com/app/week");
    expect(h.report().calls).toBe(0); // headers in, body not yet: not finished
    expect(await res.text()).toBe('{"ok":true}');
    const r = h.report();
    expect(r.calls).toBe(1);
    expect(r.failed).toBe(0);
    expect(r.slowestMs).toBeGreaterThanOrEqual(140);
    expect(r.okAgoMs).not.toBeNull();
  });

  it("a thrown fetch, a 5xx and a body cut off are failures; a 4xx is an answer", async () => {
    const answers: (() => Promise<Response>)[] = [
      async () => {
        throw new DOMException("timed out", "TimeoutError");
      },
      async () => new Response("no", { status: 502 }),
      async () => slowBody(10, { breaks: true }),
      async () => new Response("{}", { status: 404 }),
    ];
    const h = new WallHealth({ fetchFn: async () => answers.shift()!() });
    await expect(h.fetch("https://w.example.com/a")).rejects.toThrow();
    expect(h.report().lastFail).toBe("timeout");
    await (await h.fetch("https://w.example.com/b")).text();
    expect(h.report().lastFail).toBe("http");
    await expect((await h.fetch("https://w.example.com/c")).text()).rejects.toThrow();
    expect(h.report().lastFail).toBe("cut_off");
    await (await h.fetch("https://w.example.com/d")).text();
    const r = h.report();
    expect(r.calls).toBe(4);
    expect(r.failed).toBe(3);
  });

  it("a call still hanging counts as the slowest so far", async () => {
    let t = 1_000_000;
    const h = new WallHealth({ now: () => t, fetchFn: () => new Promise<Response>(() => undefined) });
    void h.fetch("https://w.example.com/app/week");
    t += 9000;
    expect(h.report().slowestMs).toBe(9000);
  });

  it("only the last five minutes count", async () => {
    let t = 1_000_000;
    const h = new WallHealth({ now: () => t, fetchFn: async () => new Response("no", { status: 500 }) });
    await (await h.fetch("https://w.example.com/a")).text();
    expect(h.report().failed).toBe(1);
    t += 5 * 60_000 + 1;
    const r = h.report();
    expect(r.calls).toBe(0);
    expect(r.failed).toBe(0);
    expect(r.failAgoMs).toBe(5 * 60_000 + 1);
  });

  it("passes the response through unchanged", async () => {
    const h = new WallHealth({ fetchFn: async () => new Response('{"a":1}', { status: 201, headers: { "X-Test": "yes" } }) });
    const res = await h.fetch("https://w.example.com/a");
    expect(res.status).toBe(201);
    expect(res.headers.get("x-test")).toBe("yes");
    expect(await res.json()).toEqual({ a: 1 });
  });
});

describe("the report", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "health-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("is posted with the wall's token, through the recorder, with the photo job's result as ages", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const h = new WallHealth({
      fetchFn: async (url, init) => {
        seen.push({ url: String(url), init: init! });
        return new Response(null, { status: 204 });
      },
    });
    const now = Date.now();
    await writePhotoJobStatus(dir, { at: now - 60_000, nas: "unreachable", nasOkAt: now - 2 * 3_600_000, failed: 0 });
    const ok = await sendHealthReport({ health: h, baseUrl: "https://mantel.example.com", clientId: "id.access", clientSecret: "s", cacheDir: dir, now: () => now });
    expect(ok).toBe(true);
    expect(seen[0]!.url).toBe("https://mantel.example.com/app/wall-health");
    expect(seen[0]!.init.method).toBe("POST");
    expect((seen[0]!.init.headers as Record<string, string>)["CF-Access-Client-Id"]).toBe("id.access");
    const body = JSON.parse(String(seen[0]!.init.body));
    expect(body.photos).toEqual({ agoMs: 60_000, nas: "unreachable", nasOkAgoMs: 2 * 3_600_000, failed: 0 });
    // The Worker takes exactly what the Pi sends.
    expect(parseReport(body, now)).not.toBeNull();
    // The report itself was measured: the next one sees it.
    expect(h.report().calls).toBe(1);
  });

  it("never throws when the Worker can't be reached", async () => {
    const h = new WallHealth({ fetchFn: async () => Promise.reject(new TypeError("fetch failed")) });
    expect(await sendHealthReport({ health: h, baseUrl: "https://mantel.example.com", clientId: "i", clientSecret: "s", cacheDir: dir })).toBe(false);
    expect(h.report().lastFail).toBe("connect");
  });

  it("the photo job's file is hidden and survives a bad write", async () => {
    expect(PHOTO_JOB_FILE.startsWith(".")).toBe(true);
    expect(await readPhotoJobStatus(dir)).toBeNull();
    await writeFile(path.join(dir, PHOTO_JOB_FILE), "not json");
    expect(await readPhotoJobStatus(dir)).toBeNull();
    await writePhotoJobStatus(dir, { at: 5, nas: "none", nasOkAt: null, failed: 0 });
    expect(JSON.parse(await readFile(path.join(dir, PHOTO_JOB_FILE), "utf8")).nas).toBe("none");
  });
});

describe("the Worker refuses a report that isn't exactly the wall's shape", () => {
  const good = { v: 1, reads: { calls: 3, failed: 0, slowestMs: 400, okAgoMs: 1000, failAgoMs: null, lastFail: null }, photos: null };
  it("takes the good one and refuses extras, wrong types and impossible counts", () => {
    expect(parseReport(good, 1)).not.toBeNull();
    expect(parseReport({ ...good, name: "x" }, 1)).toBeNull();
    expect(parseReport({ ...good, reads: { ...good.reads, failed: 4 } }, 1)).toBeNull();
    expect(parseReport({ ...good, reads: { ...good.reads, lastFail: "<b>" } }, 1)).toBeNull();
    expect(parseReport({ ...good, photos: { agoMs: 1, nas: "ok", nasOkAgoMs: 1, failed: 0, path: "/mnt" } }, 1)).toBeNull();
    expect(parseReport({ ...good, v: 2 }, 1)).toBeNull();
  });
});

const T = 10_000_000;
function report(reads: Partial<StoredHealth["reads"]>, photos: StoredHealth["photos"] = null, at = T): StoredHealth {
  return { at, reads: { calls: 10, failed: 0, slowestMs: 600, okAgoMs: 1000, failAgoMs: null, lastFail: null, ...reads }, photos };
}

describe("the Wall tile reads the report", () => {
  it("green when calls are quick and answered", () => {
    expect(wallFromReport(report({}), T + 30_000)).toEqual({ level: "ok", words: "Reported just now. Slowest call in the last 5 minutes: 0.6 s." });
  });
  it("amber when a call was slow (the slowdowns: first byte fast, body 8 to 17 s)", () => {
    expect(wallFromReport(report({ slowestMs: 9000 }), T).level).toBe("warn");
    expect(wallFromReport(report({ slowestMs: 5000 }), T).level).toBe("ok");
  });
  it("amber when some calls failed, red when most did", () => {
    expect(wallFromReport(report({ failed: 2, lastFail: "timeout" }), T)).toEqual({ level: "warn", words: "2 of 10 calls to Cloudflare failed in the last 5 minutes (last: timed out)." });
    expect(wallFromReport(report({ calls: 4, failed: 2, lastFail: "connect" }), T).level).toBe("bad");
  });
  it("red when the wall hasn't reported for more than 3 minutes", () => {
    expect(wallFromReport(report({}), T + 3 * 60_000).level).toBe("ok");
    expect(wallFromReport(report({}), T + 3 * 60_000 + 1)).toEqual({ level: "bad", words: "Last reported 3 min ago. Check that it is on and online." });
  });
});

describe("the NAS part of Photos", () => {
  const p = (x: Partial<NonNullable<StoredHealth["photos"]>>) => report({}, { agoMs: 10 * 60_000, nas: "ok", nasOkAgoMs: 10 * 60_000, failed: 0, ...x });
  it("says nothing with no NAS set, or no report", () => {
    expect(nasFromReport(p({ nas: "none", nasOkAgoMs: null }), T)).toBeNull();
    expect(nasFromReport(report({}), T)).toBeNull();
    expect(nasFromReport(null, T)).toBeNull();
  });
  it("green after a run that read the NAS", () => {
    expect(nasFromReport(p({}), T)).toEqual({ level: "ok", words: "NAS read 10 min ago." });
  });
  it("amber when one run missed the NAS, red when it hasn't been read for 3 hours", () => {
    expect(nasFromReport(p({ nas: "unreachable", nasOkAgoMs: 70 * 60_000 }), T)!.level).toBe("warn");
    expect(nasFromReport(p({ nas: "unreachable", nasOkAgoMs: 3 * 3_600_000 + 1 }), T)!.level).toBe("bad");
    // The report's own age counts: a report from an hour ago that said 2.5 h is 3.5 h now.
    expect(nasFromReport(p({ nas: "unreachable", nasOkAgoMs: 2.5 * 3_600_000 }), T + 3_600_000)!.level).toBe("bad");
  });
  it("red when the share listed nothing (unmounted), amber when the job stopped running", () => {
    expect(nasFromReport(p({ nas: "empty" }), T)!.level).toBe("bad");
    expect(nasFromReport(p({ agoMs: 2.5 * 3_600_000 + 1, nasOkAgoMs: 2.5 * 3_600_000 + 1 }), T)!.level).toBe("warn");
  });
});
