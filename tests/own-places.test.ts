/**
 * The family's own places for Where's type-ahead (David, 2026-11-28): event locations the wall has read, kept
 * on the Pi (src/local-places.ts), fed by every week reading, and served to the page by /api/places/mine.
 *
 * Each test names the production change that would make it fail.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { cleanPlace, LocalPlaces, MAX_PLACES, placesFileFor } from "../src/local-places.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";
import { WeekService, type WeekData } from "../src/week.js";

const ev = (location: unknown, start = "2026-11-20T10:00:00-08:00", title = "Secret title") => ({ title, start, end: null, allDay: false, location, profiles: ["Parent One"], labels: [] });
const week = (items: unknown[]) => ({ events: { status: "ok", items } }) as unknown as WeekData;
const dirs: string[] = [];
async function tmp() {
  const d = await mkdtemp(path.join(tmpdir(), "mantel-own-"));
  dirs.push(d);
  return d;
}
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

describe("cleanPlace", () => {
  it("keeps one trimmed line of 2 to 200 characters, breaks and spaces collapsed, no control characters (fails if a control character or overlong text got in)", () => {
    expect(cleanPlace("  Main   St ")).toBe("Main St");
    expect(cleanPlace("12 Elm St\nApt 4")).toBe("12 Elm St Apt 4");
    expect(cleanPlace("a\u2028b")).toBe("a b");
    for (const bad of ["", "x", "x".repeat(201), "a\u0007b", "a\u0085b", 5, null]) expect(cleanPlace(bad)).toBeNull();
  });
});

describe("LocalPlaces", () => {
  it("counts a place once per day however often the week is read, most used first (fails if each read counted)", () => {
    const p = new LocalPlaces(null);
    for (let i = 0; i < 5; i++) p.observe(week([ev("School"), ev("Dentist")]));
    p.observe(week([ev("School", "2026-11-21T09:00:00-08:00"), ev("school", "2026-11-22T09:00:00-08:00")]));
    expect(p.list()).toEqual([
      { text: "School", uses: 3, last: "2026-11-22" },
      { text: "Dentist", uses: 1, last: "2026-11-20" },
    ]);
  });

  it("keeps only the place text, nothing else of the event (fails if titles or people were stored)", async () => {
    const file = path.join(await tmp(), "places.json");
    const p = new LocalPlaces(file);
    p.observe(week([ev("Library", undefined, "Secret title")]));
    await p.settled();
    const raw = await readFile(file, "utf8");
    expect(raw).toContain("Library");
    expect(raw).not.toContain("Secret title");
    expect(raw).not.toContain("Parent One");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("survives a restart through its file, and starts empty on a broken one (fails if the file were not read back)", async () => {
    const file = path.join(await tmp(), "places.json");
    const a = new LocalPlaces(file);
    a.observe(week([ev("Soccer field")]));
    await a.settled();
    const b = new LocalPlaces(file);
    await b.load();
    expect(b.list().map((x) => x.text)).toEqual(["Soccer field"]);
    await writeFile(file, "{not json");
    const c = new LocalPlaces(file);
    await c.load();
    expect(c.list()).toEqual([]);
  });

  it(`keeps at most ${MAX_PLACES}, dropping the least recently seen (fails if the list grew without end)`, () => {
    let t = 0;
    const p = new LocalPlaces(null, () => ++t);
    for (let i = 0; i < MAX_PLACES + 5; i++) p.observe(week([ev(`Place ${i}`)]));
    const texts = p.list().map((x) => x.text);
    expect(texts.length).toBe(MAX_PLACES);
    expect(texts).not.toContain("Place 0");
    expect(texts).toContain(`Place ${MAX_PLACES + 4}`);
  });

  it("the file sits beside the settings file, or nowhere (fails if it were written elsewhere)", () => {
    expect(placesFileFor("/var/lib/mantel/settings.json")).toBe("/var/lib/mantel/places.json");
    expect(placesFileFor(null)).toBeNull();
  });
});

describe("WeekService feeds the places", () => {
  const BASE = "https://mantel.example.com";
  const reading = (u: URL) => ({
    generatedAt: "2026-11-18T18:00:00.000Z", timezone: "America/Los_Angeles", today: "2026-11-18",
    range: { from: u.searchParams.get("from"), to: u.searchParams.get("to") }, sources: { skylight: "ok", google: "ok" },
    profiles: { status: "ok", items: [] },
    events: { status: "ok", items: [{ title: "x", start: `${u.searchParams.get("from")}T10:00:00-08:00`, end: null, allDay: false, location: `Near ${u.searchParams.get("from")}` }] },
    meals: { status: "ok", items: [] },
  });
  function service(onData: (d: WeekData) => void) {
    const fetchFn = (async (input: string) => new Response(JSON.stringify(reading(new URL(String(input)))), { headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    return new WeekService({ baseUrl: BASE, clientId: "your_client_id.access", clientSecret: "your_client_secret", fetchFn, now: () => new Date(2026, 10, 18, 12).getTime(), weekStart: () => "sunday", onData });
  }

  it("hands over this week's reading and each week opened on demand (fails if either path skipped it)", async () => {
    const seen: string[] = [];
    const w = service((d) => seen.push(d.events.items[0]!.location!));
    await w.refresh();
    await w.weekAt(3);
    expect(seen).toEqual(["Near 2026-11-15", "Near 2026-12-06"]);
  });

  it("a failure in the places list never breaks the reading (fails if onData's error escaped)", async () => {
    const w = service(() => {
      throw new Error("boom");
    });
    await w.refresh();
    expect(w.current().state).toBe("ok");
    expect((await w.weekAt(2)).state).toBe("ok");
  });
});

describe("GET /api/places/mine", () => {
  let server: http.Server | undefined;
  afterEach(() => {
    server?.close();
    server = undefined;
  });
  async function serve(own?: LocalPlaces) {
    const dir = await tmp();
    const library = new MediaLibrary(dir);
    await library.refresh();
    server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir }), library, undefined, undefined, undefined, undefined, undefined, undefined, undefined, own);
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    return (server.address() as AddressInfo).port;
  }
  const get = (port: number, method = "GET") =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/api/places/mine", method }, (res) => {
        const c: Buffer[] = [];
        res.on("data", (x) => c.push(x));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(c).toString() }));
      });
      req.on("error", reject);
      req.end();
    });

  it("answers the texts only, most used first (fails if counts or dates leaked, or the order went)", async () => {
    const own = new LocalPlaces(null);
    own.observe(week([ev("Dentist"), ev("School")]));
    own.observe(week([ev("School", "2026-11-21T09:00:00-08:00")]));
    const r = await get(await serve(own));
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: true, places: ["School", "Dentist"] });
  });

  it("with no store answers an empty list, and refuses anything but GET (fails if it crashed)", async () => {
    const port = await serve();
    expect(JSON.parse((await get(port)).body)).toEqual({ ok: true, places: [] });
    expect((await get(port, "POST")).status).toBe(405);
  });
});
