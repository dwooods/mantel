/**
 * Measuring the wall (2026-11-20): the Pi's server side. Three flag files that only sudo creates:
 * "on" lets the page record frame times, tap delays and freezes into a local file; "drive" refuses every
 * write from the wall while a script drives it, so a scripted run can never change Skylight. The page
 * cannot switch either on. What is kept is numbers and fixed names only, never text from the page.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { cleanBatch, MeasureStore } from "../src/measure.js";
import { createServer } from "../src/server.js";

let dir: string;
let mdir: string;
let server: http.Server;
let port: number;
let seen: string[];

const meals = {
  day: async () => ({ ok: true, items: [] }),
  previewEdit: async () => { seen.push("previewEdit"); return { ok: false, reason: "stale" }; },
  commitEdit: async () => { seen.push("commitEdit"); return { ok: false, reason: "stale" }; },
  previewRemove: async () => { seen.push("previewRemove"); return { ok: false, reason: "stale" }; },
  commitRemove: async () => { seen.push("commitRemove"); return { ok: false, reason: "stale" }; },
  previewAdd: async () => { seen.push("previewAdd"); return { ok: false, reason: "stale" }; },
  commitAdd: async () => { seen.push("commitAdd"); return { ok: false, reason: "stale" }; },
} as never;
const events = {
  preview: async () => { seen.push("eventPreview"); return { ok: false, reason: "invalid_title" }; },
  commit: async () => { seen.push("eventCommit"); return { ok: false, reason: "invalid_title" }; },
} as never;

function call(method: string, p: string, body?: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject);
    req.end(body);
  });
}
const good = () => ({ "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` });
const BATCH = { v: 1, view: "calendar", frames: [{ k: "swipe", d: [16.6, 17.1, 33.4] }], events: [{ n: "click", d: 48 }], loaf: [{ d: 120, b: 70 }] };

async function boot(withStore = true) {
  dir = await mkdtemp(path.join(tmpdir(), "mantel-measure-"));
  mdir = path.join(dir, "measure");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(mdir);
  const library = new MediaLibrary(dir);
  await library.refresh();
  seen = [];
  const store = withStore ? new MeasureStore(mdir, { cacheMs: 0, maxBytes: 4000 }) : undefined;
  server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir }), library, undefined, undefined, undefined, events, undefined, meals, store);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
}
afterEach(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });

describe("the flags", () => {
  beforeEach(() => boot());

  it("reports both off until sudo makes the files, and the page cannot set them", async () => {
    expect(JSON.parse((await call("GET", "/api/measure")).body)).toEqual({ on: false, drive: false });
    await writeFile(path.join(mdir, "on"), "");
    await writeFile(path.join(mdir, "drive"), "");
    expect(JSON.parse((await call("GET", "/api/measure")).body)).toEqual({ on: true, drive: true });
    for (const m of ["PUT", "DELETE"]) expect((await call(m, "/api/measure", "{}", good())).status).not.toBe(200);
  });

  it("serves the page's recorder module", async () => {
    const r = await call("GET", "/measure.mjs");
    expect(r.status).toBe(200);
    expect(r.body).toContain("export async function startMeasuring");
  });

  it("with no measure folder configured, it is always off and a batch is refused", async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
    await boot(false);
    expect(JSON.parse((await call("GET", "/api/measure")).body)).toEqual({ on: false, drive: false });
    expect((await call("POST", "/api/measure", JSON.stringify(BATCH), good())).status).toBe(404);
  });
});

describe("a batch from the page", () => {
  beforeEach(() => boot());

  it("is refused while measuring is off, and nothing is written", async () => {
    expect((await call("POST", "/api/measure", JSON.stringify(BATCH), good())).status).toBe(404);
    expect((await readdir(mdir)).filter((f) => f.endsWith(".jsonl"))).toEqual([]);
  });

  it("is kept as one line of numbers and fixed names, with the server's time", async () => {
    await writeFile(path.join(mdir, "on"), "");
    const r = await call("POST", "/api/measure", JSON.stringify({ ...BATCH, title: "Dentist", frames: [{ k: "swipe", d: [16.6, 17.1, 33.4], extra: "x" }] }), good());
    expect(r.status).toBe(204);
    const files = (await readdir(mdir)).filter((f) => f.endsWith(".jsonl"));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^page-\d{4}-\d{2}-\d{2}\.jsonl$/);
    const lines = (await readFile(path.join(mdir, files[0]!), "utf8")).trim().split("\n");
    expect(lines).toHaveLength(1);
    const row = JSON.parse(lines[0]!);
    expect(row).toEqual({ t: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/), view: "calendar", frames: [{ k: "swipe", d: [16.6, 17.1, 33.4] }], events: [{ n: "click", d: 48 }], loaf: [{ d: 120, b: 70 }] });
    expect(lines[0]).not.toContain("Dentist");
  });

  it("needs this page's own origin and JSON", async () => {
    await writeFile(path.join(mdir, "on"), "");
    expect((await call("POST", "/api/measure", JSON.stringify(BATCH), { "Content-Type": "application/json", Origin: "https://example.com" })).status).toBe(403);
    expect((await call("POST", "/api/measure", JSON.stringify(BATCH), { "Content-Type": "text/plain", Origin: `http://127.0.0.1:${port}` })).status).toBe(403);
    expect((await call("POST", "/api/measure", "x".repeat(70_000), good())).status).toBe(413);
    expect((await call("POST", "/api/measure", "{not json", good())).status).toBe(400);
  });

  it("stops writing once the folder reaches its size cap", async () => {
    await writeFile(path.join(mdir, "on"), "");
    const big = { v: 1, frames: [{ k: "tap", d: Array.from({ length: 300 }, () => 16.7) }] };
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await call("POST", "/api/measure", JSON.stringify(big), good())).status;
    expect(last).toBe(507);
    const size = (await Promise.all((await readdir(mdir)).map(async (f) => (await readFile(path.join(mdir, f))).length))).reduce((a, b) => a + b, 0);
    expect(size).toBeLessThanOrEqual(4000);
  });
});

describe("while a script drives the wall", () => {
  beforeEach(() => boot());

  it("every write route is refused before anything is sent; with the flag gone they go through again", async () => {
    await writeFile(path.join(mdir, "drive"), "");
    const routes = ["/api/events/preview", "/api/events/commit", "/api/events/edit/commit", "/api/events/delete/commit", "/api/meals/add/preview", "/api/meals/add/commit", "/api/meals/edit/commit", "/api/meals/delete/commit"];
    for (const p of routes) {
      const r = await call("POST", p, JSON.stringify({ title: "x" }), good());
      expect([p, r.status, JSON.parse(r.body)]).toEqual([p, 503, { ok: false, reason: "unavailable" }]);
    }
    expect(seen).toEqual([]);
    await rm(path.join(mdir, "drive"));
    await call("POST", "/api/meals/add/commit", JSON.stringify({ title: "x" }), good());
    await call("POST", "/api/events/commit", JSON.stringify({ title: "x" }), good());
    expect(seen).toEqual(["commitAdd", "eventCommit"]);
  });
});

describe("cleanBatch keeps only numbers and fixed names", () => {
  it("drops unknown kinds and names, bad numbers, and caps every list", () => {
    const out = cleanBatch({
      v: 1, view: "<script>",
      frames: [{ k: "swipe", d: [16, -1, Number.NaN, 70_000, "9"] }, { k: "bogus", d: [1] }],
      events: [{ n: "click", d: 40 }, { n: "Dentist at 3", d: 40 }],
      loaf: Array.from({ length: 900 }, () => ({ d: 60, b: 10 })),
    });
    expect(out).not.toBeNull();
    expect(out!.view).toBeUndefined();
    expect(out!.frames).toEqual([{ k: "swipe", d: [16] }]);
    expect(out!.events).toEqual([{ n: "click", d: 40 }]);
    expect(out!.loaf).toHaveLength(500);
  });
  it("refuses anything that is not a version-1 batch", () => {
    expect(cleanBatch(null)).toBeNull();
    expect(cleanBatch({ v: 2 })).toBeNull();
    expect(cleanBatch([])).toBeNull();
  });
});

describe("config", () => {
  it("MANTEL_MEASURE_DIR is off unless set, and must be an absolute path with no ..", () => {
    expect(loadConfig({ SCREENSAVER_MEDIA_DIR: "/x" }).measureDir).toBeNull();
    expect(loadConfig({ SCREENSAVER_MEDIA_DIR: "/x", MANTEL_MEASURE_DIR: "/var/lib/mantel-screensaver/measure" }).measureDir).toBe("/var/lib/mantel-screensaver/measure");
    for (const bad of ["measure", "/var/lib/../etc"]) expect(() => loadConfig({ SCREENSAVER_MEDIA_DIR: "/x", MANTEL_MEASURE_DIR: bad })).toThrow(/MANTEL_MEASURE_DIR/);
  });
});
