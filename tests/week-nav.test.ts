/**
 * Moving between weeks on the wall: the Pi's server reads a week on demand, four weeks back to
 * eight forward (David, 2026-11-18), and keeps each briefly. This week and next come from the
 * five-minute reading and are never fetched again here.
 *
 * Each test names the production change that would make it fail.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";
import { WeekService } from "../src/week.js";

const BASE = "https://mantel.example.com";
const SECRET = "your_client_secret";
const WEEK = (from: string, to: string) => ({
  generatedAt: "2026-11-18T18:00:00.000Z", timezone: "America/Los_Angeles", today: "2026-11-18",
  range: { from, to }, sources: { skylight: "ok", google: "ok" },
  profiles: { status: "ok", items: [] }, events: { status: "ok", items: [{ title: `From ${from}`, start: `${from}T10:00:00-08:00`, end: `${from}T11:00:00-08:00`, allDay: false }] },
  meals: { status: "ok", items: [] },
});
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
// Wednesday 2026-11-18, local midday: this week starts Sunday 2026-11-15.
const NOW = new Date(2026, 10, 18, 12).getTime();

function service(answer: (url: URL) => Response | Promise<Response>, now = () => NOW) {
  const asked: URL[] = [];
  const fetchFn = (async (input: string) => { const u = new URL(String(input)); asked.push(u); return answer(u); }) as unknown as typeof fetch;
  const w = new WeekService({ baseUrl: BASE, clientId: "your_client_id.access", clientSecret: SECRET, fetchFn, now, weekStart: () => "sunday" });
  return { w, asked };
}
const rangeOf = (u: URL) => [u.searchParams.get("from"), u.searchParams.get("to")];

describe("a week on demand", () => {
  it("reads the two weeks starting at the asked week, with the same token headers (fails if the offset were ignored)", async () => {
    const { w, asked } = service((u) => reply(WEEK(u.searchParams.get("from")!, u.searchParams.get("to")!)));
    const r = await w.weekAt(3);
    expect(asked.map(rangeOf)).toEqual([["2026-12-06", "2026-12-19"]]);
    expect(r.state).toBe("ok");
    expect(r.data?.events.items[0]?.title).toBe("From 2026-12-06");
    const back = await w.weekAt(-4);
    expect(rangeOf(asked[1]!)).toEqual(["2026-10-18", "2026-10-31"]);
    expect(back.data?.range.from).toBe("2026-10-18");
  });

  it("this week (0) is the regular reading and asks nothing (fails if 0 fetched again)", async () => {
    const { w, asked } = service((u) => reply(WEEK(u.searchParams.get("from")!, u.searchParams.get("to")!)));
    await w.refresh();
    asked.length = 0;
    const r = await w.weekAt(0);
    expect(asked).toEqual([]);
    expect(r.data?.range.from).toBe("2026-11-15");
  });

  it.each([-5, 53, 1.5, Number.NaN])("refuses offset %s without asking the Worker (fails if the limits went)", async (n) => {
    const { w, asked } = service(() => reply({}));
    expect(await w.weekAt(n)).toEqual({ state: "bad_range", fetchedAt: null, data: null });
    expect(asked).toEqual([]);
  });

  it("reads a week a year ahead (52, David 2026-11-21; fails if the old limit of 8 came back)", async () => {
    const { w, asked } = service((u) => reply(WEEK(u.searchParams.get("from")!, u.searchParams.get("to")!)));
    const r = await w.weekAt(52);
    expect(asked).toHaveLength(1);
    expect(r.data?.range.from).toBe("2027-11-14");
  });

  it("keeps a week for five minutes, then reads it again (fails if every swipe hit the Worker)", async () => {
    let t = NOW;
    const { w, asked } = service((u) => reply(WEEK(u.searchParams.get("from")!, u.searchParams.get("to")!)), () => t);
    await w.weekAt(2);
    await w.weekAt(2);
    expect(asked).toHaveLength(1);
    t += 5 * 60_000 + 1;
    await w.weekAt(2);
    expect(asked).toHaveLength(2);
  });

  it("a failed read returns the reason and no week, and is not kept (fails if a failure were cached)", async () => {
    let fail = true;
    const { w, asked } = service((u) => (fail ? reply({ error: "x" }, 502) : reply(WEEK(u.searchParams.get("from")!, u.searchParams.get("to")!))));
    expect(await w.weekAt(2)).toEqual({ state: "unavailable", fetchedAt: null, data: null });
    fail = false;
    expect((await w.weekAt(2)).state).toBe("ok");
    expect(asked).toHaveLength(2);
  });

  it("a failed week on demand does not touch this week's reading (fails if they shared state)", async () => {
    let fail = false;
    const { w } = service((u) => (fail ? reply({}, 500) : reply(WEEK(u.searchParams.get("from")!, u.searchParams.get("to")!))));
    await w.refresh();
    fail = true;
    await w.weekAt(5);
    expect(w.current().state).toBe("ok");
  });

  it("two asks for the same week at once make one read", async () => {
    const { w, asked } = service(async (u) => { await new Promise((r) => setTimeout(r, 20)); return reply(WEEK(u.searchParams.get("from")!, u.searchParams.get("to")!)); });
    await Promise.all([w.weekAt(4), w.weekAt(4)]);
    expect(asked).toHaveLength(1);
  });
});

describe("GET /api/week/at", () => {
  async function get(source: unknown, query: string) {
    const dir = await mkdtemp(path.join(tmpdir(), "mantel-wk-"));
    const library = new MediaLibrary(dir);
    await library.refresh();
    const s = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir }), library, undefined, source as never);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const port = (s.address() as AddressInfo).port;
    const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path: `/api/week/at${query}` }, (r) => {
        const c: Buffer[] = [];
        r.on("data", (x) => c.push(x));
        r.on("end", () => resolve({ status: r.statusCode ?? 0, body: Buffer.concat(c).toString() }));
      }).on("error", reject);
    });
    s.close();
    await rm(dir, { recursive: true, force: true });
    return res;
  }

  it("passes a whole-number offset on and returns only the reading's three fields", async () => {
    const seen: number[] = [];
    const src = { current: () => ({}), weekAt: async (n: number) => { seen.push(n); return { state: "ok", fetchedAt: "t", data: { today: "x" }, secret: SECRET }; } };
    const r = await get(src, "?offset=-2");
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ state: "ok", fetchedAt: "t", data: { today: "x" } });
    expect(seen).toEqual([-2]);
  });

  it.each(["", "?offset=", "?offset=2x", "?offset=1.5", "?offset=99", "?offset=53", "?offset=-5"])("refuses %s before asking (fails if junk reached the reader)", async (q) => {
    const seen: unknown[] = [];
    const src = { current: () => ({}), weekAt: async (n: unknown) => { seen.push(n); return { state: "ok", fetchedAt: null, data: null }; } };
    const r = await get(src, q);
    expect(r.status).toBe(400);
    expect(seen).toEqual([]);
  });

  it("says not configured with no week source", async () => {
    const r = await get(undefined, "?offset=1");
    expect(JSON.parse(r.body)).toEqual({ state: "not_configured", fetchedAt: null, data: null });
  });
});
