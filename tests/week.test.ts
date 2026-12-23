import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { WeekService } from "../src/week.js";

const ID = "your_client_id.access";
const SECRET = "your_client_secret";
const BASE = "https://mantel.example.com";

const GOOD = {
  generatedAt: "2026-11-15T18:00:00.000Z",
  timezone: "America/Los_Angeles",
  today: "2026-11-15",
  range: { from: "2026-11-09", to: "2026-11-22" },
  sources: { skylight: "ok", google: "ok" },
  profiles: { status: "ok", items: [{ label: "Alex", color: "#3b82f6", extra: "x" }] },
  events: {
    status: "ok",
    items: [
      {
        title: "Soccer",
        start: "2026-11-15T18:30:00-08:00",
        end: "2026-11-15T19:30:00-08:00",
        allDay: false,
        location: "Field 2",
        profiles: ["Alex"],
        labels: [],
        recurring: false,
        seriesId: null,
        source: "skylight",
        editable: false,
        secretField: "must not pass",
      },
    ],
  },
  meals: { status: "ok", items: [{ dates: ["2026-11-15"], title: "Tacos", category: "Dinner", recurring: false }] },
  chores: { status: "ok", items: [{ title: "Dishes" }] },
};

function reply(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });
}

type Call = { url: URL; init: RequestInit };

function service(
  fetchFn: typeof fetch,
  over: { now?: () => number; maxAgeMs?: number; weekStart?: () => "sunday" | "monday"; log?: (line: string) => void } = {},
): WeekService {
  return new WeekService({ baseUrl: BASE, clientId: ID, clientSecret: SECRET, fetchFn, ...over });
}

describe("week reading", () => {
  it("asks the Worker once, with the token headers, a fixed host and no redirects", async () => {
    const calls: Call[] = [];
    const w = service(async (input, init) => {
      calls.push({ url: new URL(String(input)), init: init ?? {} });
      return reply(GOOD);
    });
    await w.refresh();
    expect(calls).toHaveLength(1);
    expect(calls[0].url.origin).toBe(BASE);
    expect(calls[0].url.pathname).toBe("/app/week");
    expect(calls[0].init.redirect).toBe("manual");
    const headers = new Headers(calls[0].init.headers);
    expect(headers.get("CF-Access-Client-Id")).toBe(ID);
    expect(headers.get("CF-Access-Client-Secret")).toBe(SECRET);
    expect(calls[0].url.search).not.toContain(SECRET);
  });

  it("asks for this week and next: fourteen days from the week's first day", async () => {
    // Wednesday 2026-11-11, local midday.
    const now = new Date(2026, 10, 11, 12, 0, 0).getTime();
    const ask = async (weekStart?: () => "sunday" | "monday", when = now) => {
      let url = new URL("https://x.invalid/");
      const w = service(async (input) => { url = new URL(String(input)); return reply(GOOD); }, { now: () => when, weekStart });
      await w.refresh();
      return [url.searchParams.get("from"), url.searchParams.get("to")];
    };
    expect(await ask()).toEqual(["2026-11-08", "2026-11-21"]);
    expect(await ask(() => "sunday")).toEqual(["2026-11-08", "2026-11-21"]);
    expect(await ask(() => "monday")).toEqual(["2026-11-09", "2026-11-22"]);
    // On the first day of the week the range starts today; on the last it started six days ago.
    const sunday = new Date(2026, 10, 15, 12).getTime();
    expect(await ask(() => "sunday", sunday)).toEqual(["2026-11-15", "2026-11-28"]);
    expect(await ask(() => "monday", sunday)).toEqual(["2026-11-09", "2026-11-22"]);
  });

  it("returns a closed set of fields and drops everything else", async () => {
    const w = service(async () => reply(GOOD));
    await w.refresh();
    const cur = w.current();
    expect(cur.state).toBe("ok");
    expect(Object.keys(cur.data ?? {}).sort()).toEqual(
      ["events", "generatedAt", "meals", "profiles", "range", "sources", "timezone", "today"].sort(),
    );
    expect(JSON.stringify(cur)).not.toContain("secretField");
    expect(JSON.stringify(cur)).not.toContain("Dishes");
    expect(cur.data?.profiles.items[0]).toEqual({ label: "Alex", color: "#3b82f6" });
    expect(cur.data?.events.items[0]).not.toHaveProperty("secretField");
  });

  it("never carries the token in what it returns, on success or failure", async () => {
    const ok = service(async () => reply(GOOD));
    await ok.refresh();
    expect(JSON.stringify(ok.current())).not.toContain(SECRET);
    expect(JSON.stringify(ok.current())).not.toContain(ID);
    const bad = service(async () => { throw new Error(`boom ${SECRET}`); });
    await bad.refresh();
    expect(JSON.stringify(bad.current())).not.toContain(SECRET);
  });

  it("caps long text", async () => {
    const long = { ...GOOD, events: { status: "ok", items: [{ ...GOOD.events.items[0], title: "T".repeat(5000) }] } };
    const w = service(async () => reply(long));
    await w.refresh();
    expect(w.current().data?.events.items[0].title.length).toBeLessThanOrEqual(200);
  });

  it("does not follow a redirect and reports access denied", async () => {
    let calls = 0;
    const w = service(async () => {
      calls++;
      return new Response(null, { status: 302, headers: { location: "https://login.example.invalid/" } });
    });
    await w.refresh();
    expect(calls).toBe(1);
    expect(w.current().state).toBe("access_denied");
    expect(w.current().data).toBeNull();
  });

  it.each([401, 403])("reports access denied on %i", async (status) => {
    const w = service(async () => new Response("no", { status }));
    await w.refresh();
    expect(w.current().state).toBe("access_denied");
  });

  it("tells a signed-out Skylight and Google apart from a refused token", async () => {
    const w = service(async () => reply({ error: "signed_out" }, { status: 503 }));
    await w.refresh();
    expect(w.current().state).toBe("signed_out");
  });

  it("reports unavailable on a server error or a thrown fetch", async () => {
    const a = service(async () => reply({ error: "skylight_unavailable" }, { status: 502 }));
    await a.refresh();
    expect(a.current().state).toBe("unavailable");
    const b = service(async () => { throw new Error("offline"); });
    await b.refresh();
    expect(b.current().state).toBe("unavailable");
  });

  it.each([
    ["not an object", "[]"],
    ["no events section", JSON.stringify({ ...GOOD, events: undefined })],
    ["events not a list", JSON.stringify({ ...GOOD, events: { status: "ok", items: "x" } })],
    ["no today", JSON.stringify({ ...GOOD, today: undefined })],
    ["bad today", JSON.stringify({ ...GOOD, today: "tomorrow" })],
  ])("treats a reply with %s as unavailable", async (_name, text) => {
    const w = service(async () => new Response(text, { status: 200 }));
    await w.refresh();
    expect(w.current().state).toBe("unavailable");
    expect(w.current().data).toBeNull();
  });

  it("keeps the last good week as stale when a later read fails, then drops it after the age limit", async () => {
    let t = 1_000_000;
    let fail = false;
    const w = service(async () => (fail ? new Response("no", { status: 500 }) : reply(GOOD)), {
      now: () => t,
      maxAgeMs: 60_000,
    });
    await w.refresh();
    expect(w.current().state).toBe("ok");
    fail = true;
    t += 30_000;
    await w.refresh();
    expect(w.current().state).toBe("unavailable");
    expect(w.current().data?.today).toBe("2026-11-15");
    expect(w.current().fetchedAt).toBe(new Date(1_000_000).toISOString());
    t += 31_000;
    expect(w.current().data).toBeNull();
  });

  it("a token that starts being refused still shows the old week, marked as refused", async () => {
    let deny = false;
    const w = service(async () => (deny ? new Response("no", { status: 403 }) : reply(GOOD)));
    await w.refresh();
    deny = true;
    await w.refresh();
    expect(w.current().state).toBe("access_denied");
    expect(w.current().data).not.toBeNull();
  });

  it("keeps the last good week when a later read throws", async () => {
    let boom = false;
    const w = service(async () => {
      if (boom) throw new Error("offline");
      return reply(GOOD);
    });
    await w.refresh();
    boom = true;
    await w.refresh();
    expect(w.current().state).toBe("unavailable");
    expect(w.current().data?.today).toBe("2026-11-15");
  });

  it("refresh never throws", async () => {
    const w = service(async () => { throw new TypeError("x"); });
    await expect(w.refresh()).resolves.toBeUndefined();
  });
  it("a read that started before a newer one but finished after it does not put the old week back", async () => {
    const held: Array<(r: Response) => void> = [];
    const w = service(() => new Promise<Response>((resolve) => held.push(resolve)));
    const older = w.refresh();
    const newer = w.refresh();
    held[1]!(reply({ ...GOOD, meals: { status: "ok", items: [] } }));
    await newer;
    held[0]!(reply(GOOD));
    await older;
    expect(w.current().data?.meals.items).toEqual([]);
  });
});

describe("week reading: untrusted values and limits", () => {
  async function read(body: unknown) {
    const w = service(async () => reply(body));
    await w.refresh();
    return w.current();
  }

  it.each([
    ["a css injection", "red;background:url(https://x.invalid)"],
    ["a named colour", "red"],
    ["short hex", "#fff"],
    ["hex with a tail", "#3b82f6;x"],
    ["a number", 123456],
  ])("drops a profile colour that is %s", async (_name, color) => {
    const cur = await read({ ...GOOD, profiles: { status: "ok", items: [{ label: "Alex", color }] } });
    expect(cur.data?.profiles.items).toEqual([{ label: "Alex", color: null }]);
  });

  it("drops a time zone it does not know, and keeps a real one", async () => {
    expect((await read({ ...GOOD, timezone: "Not/AZone" })).data?.timezone).toBeNull();
    expect((await read({ ...GOOD, timezone: "<script>" })).data?.timezone).toBeNull();
    expect((await read(GOOD)).data?.timezone).toBe("America/Los_Angeles");
  });

  it("keeps only real dates on a meal", async () => {
    const meals = { status: "ok", items: [{ title: "Tacos", dates: ["2026-11-15", "tomorrow", 5, "2026-11-16T00:00"] }] };
    expect((await read({ ...GOOD, meals })).data?.meals.items[0].dates).toEqual(["2026-11-15"]);
  });

  it("keeps a meal's repeat rule as a closed shape, and anything else as null (library 1.28.0)", async () => {
    const at = async (repeat: unknown) =>
      (await read({ ...GOOD, meals: { status: "ok", items: [{ title: "Tacos", dates: ["2026-11-15"], recurring: true, repeat }] } })).data?.meals.items[0].repeat;
    expect(await at({ every: "week", interval: 2, weekdays: ["MO", "WE"], until: "2027-03-17" }))
      .toEqual({ every: "week", interval: 2, weekdays: ["MO", "WE"], until: "2027-03-17" });
    expect(await at({ every: "month", interval: 1, monthlyOn: "weekday", until: null }))
      .toEqual({ every: "month", interval: 1, monthlyOn: "weekday", until: null });
    expect(await at({ every: "other" })).toEqual({ every: "other" });
    expect(await at(null)).toBeNull();
    expect(await at(undefined)).toBeNull();
    // Anything the Pi cannot read whole is null, never a guess or a partial rule.
    for (const bad of [
      "weekly", { every: "fortnight", interval: 1, until: null }, { every: "week", interval: 0, until: null },
      { every: "week", interval: 100, until: null }, { every: "week", interval: 1.5, until: null },
      { every: "week", interval: 1, weekdays: ["XX"], until: null }, { every: "month", interval: 1, monthlyOn: "day", until: null },
      { every: "day", interval: 1, until: "soon" }, { every: "day", interval: 1 }, { every: "day", interval: 1, until: null, extra: 1 },
      { every: "day", interval: 1, weekdays: ["MO"], until: null }, { every: "week", interval: 1, monthlyOn: "date", until: null },
    ]) expect(await at(bad)).toBeNull();
  });

  it("drops events with no title or start, and caps the lists", async () => {
    const ev = GOOD.events.items[0];
    const many = Array.from({ length: 600 }, () => ev);
    const cur = await read({
      ...GOOD,
      events: { status: "ok", items: [{ ...ev, title: 5 }, { ...ev, start: undefined }, "x", null, ...many] },
      meals: { status: "ok", items: Array.from({ length: 150 }, () => ({ title: "M", dates: [] })) },
      profiles: { status: "ok", items: Array.from({ length: 80 }, () => ({ label: "P", color: "#000000" })) },
    });
    expect(cur.data?.events.items.length).toBe(496);
    expect(cur.data?.meals.items.length).toBe(100);
    expect(cur.data?.profiles.items.length).toBe(50);
  });

  it("refuses a reply that is too large", async () => {
    const big = { ...GOOD, pad: "x".repeat(2_100_000) };
    expect((await read(big)).state).toBe("unavailable");
  });

  it("treats a login page sent with status 200 as unavailable", async () => {
    const w = service(async () => new Response("<!doctype html><title>Sign in</title>", { status: 200, headers: { "content-type": "text/html" } }));
    await w.refresh();
    expect(w.current().state).toBe("unavailable");
    expect(w.current().data).toBeNull();
  });

  it("treats 'not configured' from the Worker as unavailable, not signed out", async () => {
    const w = service(async () => reply({ error: "not_configured" }, { status: 503 }));
    await w.refresh();
    expect(w.current().state).toBe("unavailable");
  });

  it("goes back to ok when a good read follows a failed one", async () => {
    let fail = true;
    const w = service(async () => (fail ? new Response("no", { status: 403 }) : reply(GOOD)));
    await w.refresh();
    expect(w.current().state).toBe("access_denied");
    fail = false;
    await w.refresh();
    expect(w.current().state).toBe("ok");
    expect(w.current().data?.today).toBe("2026-11-15");
  });

  it.each([
    ["a month end", new Date(2026, 11, 2, 12), "2026-11-29", "2026-12-12"],
    ["a year end", new Date(2026, 11, 29, 12), "2026-12-27", "2027-01-09"],
    ["a leap day", new Date(2028, 2, 2, 12), "2028-02-27", "2028-03-11"],
  ])("computes the range across %s", async (_name, when, from, to) => {
    let url = new URL("https://x.invalid/");
    const w = service(async (input) => { url = new URL(String(input)); return reply(GOOD); }, { now: () => when.getTime() });
    await w.refresh();
    expect(url.searchParams.get("from")).toBe(from);
    expect(url.searchParams.get("to")).toBe(to);
  });
});

describe("week start-up retry", () => {
  afterEach(() => vi.useRealTimers());

  it("retries soon while there is no week, then settles to the normal interval", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const w = service(async () => {
      calls++;
      if (calls === 1) throw new Error("offline");
      return reply(GOOD);
    });
    w.start(5 * 60_000, 30_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toBe(2);
    expect(w.current().state).toBe("ok");
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(3);
  });
});

describe("a week without Skylight's events (partial)", () => {
  afterEach(() => vi.useRealTimers());
  const ev = (title: string, hour: number, over: object = {}) => ({
    ...GOOD.events.items[0], title, start: `2026-11-15T${hour}:00:00-08:00`, end: `2026-11-15T${hour + 1}:00:00-08:00`, ...over,
  });
  const google = (title: string, hour: number, over: object = {}) => ev(title, hour, { source: "google", editable: true, ...over });
  const full = { ...GOOD, events: { status: "ok", items: [google("Dentist", 10), ev("Soccer", 12), google("Old plan", 14)] } };
  const partial = { ...GOOD, events: { status: "partial", items: [google("Dentist", 10), google("New plan", 16)] } };
  const titles = (w: WeekService) => w.current().data?.events.items.map((e) => e.title);

  it("keeps Skylight's last events beside Google's new ones, and says when they were read", async () => {
    let t = Date.parse("2026-11-15T18:00:00Z");
    let body: unknown = full;
    const w = service(async () => reply(body), { now: () => t, log: () => {} });
    await w.refresh();
    expect(w.current().data?.events.heldAt).toBeUndefined();
    const goodAt = new Date(t).toISOString();
    body = partial;
    // Two partial reads in a row: the second must still hold from the full one, not from the first.
    for (let i = 0; i < 2; i++) {
      t += 60_000;
      await w.refresh();
      // Soccer is kept; Old plan was deleted in Google, so it does not come back.
      expect(titles(w)).toEqual(["Dentist", "Soccer", "New plan"]);
      expect(w.current()).toMatchObject({ state: "ok", fetchedAt: new Date(t).toISOString(), data: { events: { status: "partial", heldAt: goodAt } } });
    }
    body = full;
    await w.refresh();
    expect(titles(w)).toEqual(["Dentist", "Soccer", "Old plan"]);
    expect(w.current().data?.events).toMatchObject({ status: "ok" });
    expect(w.current().data?.events.heldAt).toBeUndefined();
  });

  it("shows an event once when it is in both, however each writes the time", async () => {
    let body: unknown = { ...GOOD, events: { status: "ok", items: [
      ev("Dentist", 10, { source: "google" }),
      ev("No school", 10, { allDay: true, start: "2026-11-16T00:00:00-08:00", end: "2026-11-17T00:00:00-08:00" }),
    ] } };
    const w = service(async () => reply(body), { log: () => {} });
    await w.refresh();
    body = { ...GOOD, events: { status: "partial", items: [
      google("Dentist", 10, { start: "2026-11-15T18:00:00Z", end: "2026-11-15T19:00:00Z" }),
      google("No school", 10, { allDay: true, start: "2026-11-16", end: "2026-11-17" }),
    ] } };
    await w.refresh();
    expect(titles(w)).toEqual(["Dentist", "No school"]);
  });

  it("drops the kept events after the age limit, and holds nothing when Skylight is signed out", async () => {
    let t = 1_000_000;
    let body: unknown = full;
    const w = service(async () => reply(body), { now: () => t, maxAgeMs: 60_000, log: () => {} });
    await w.refresh();
    body = { ...partial, sources: { skylight: "signed_out", google: "ok" } };
    await w.refresh();
    expect(titles(w)).toEqual(["Dentist", "New plan"]);
    body = partial;
    t += 59_000;
    await w.refresh();
    expect(titles(w)).toContain("Soccer");
    t += 2_000;
    await w.refresh();
    expect(titles(w)).toEqual(["Dentist", "New plan"]);
    expect(w.current().data?.events.heldAt).toBeUndefined();
  });

  it("reads again soon until Skylight answers, logging it once; signed out waits for the usual read", async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    let calls = 0;
    let body: unknown = partial;
    const w = service(async () => { calls++; return reply(body); }, { log: (l) => log.push(l) });
    w.start(5 * 60_000);
    await vi.advanceTimersByTimeAsync(30_000); // at 0, 10 and 30 s
    expect(calls).toBe(3);
    expect(log).toEqual(["week: this week read without Skylight's events"]);
    body = full;
    await vi.advanceTimersByTimeAsync(40_000);
    expect(calls).toBe(4);
    expect(log[1]).toBe("week: this week read ok again after 3 failed");
    body = { ...partial, sources: { skylight: "signed_out", google: "ok" } };
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(calls).toBe(5);
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(calls).toBe(5);
  });

  it("does the same for a week opened on demand, and reads a partial one again after a minute, not five", async () => {
    let t = new Date(2026, 10, 15, 12).getTime();
    let calls = 0;
    let body: unknown = full;
    const w = service(async () => { calls++; return reply(body); }, { now: () => t, log: () => {} });
    await w.weekAt(2);
    body = partial;
    t += 5 * 60_000 + 1;
    const held = await w.weekAt(2);
    expect(held.data?.events.items.map((e) => e.title)).toEqual(["Dentist", "Soccer", "New plan"]);
    // Another week has no earlier read: nothing is borrowed from week 2.
    const other = await w.weekAt(4);
    expect(other.data?.events.items.map((e) => e.title)).toEqual(["Dentist", "New plan"]);
    expect(other.data?.events.heldAt).toBeUndefined();
    t += 59_000;
    await w.weekAt(2);
    expect(calls).toBe(3);
    t += 2_000;
    body = full;
    expect((await w.weekAt(2)).data?.events.status).toBe("ok");
    expect(calls).toBe(4);
    t += 4 * 60_000;
    await w.weekAt(2);
    expect(calls).toBe(4);
  });
});

describe("week config", () => {
  const base = { SCREENSAVER_MEDIA_DIR: "/x" };
  const full = { MANTEL_WORKER_URL: BASE, MANTEL_ACCESS_CLIENT_ID: ID, MANTEL_ACCESS_CLIENT_SECRET: SECRET };

  it("is off unless all three are set, and refuses a partial set", () => {
    expect(loadConfig(base).week).toBeNull();
    expect(loadConfig({ ...base, ...full }).week).toEqual({ baseUrl: BASE, clientId: ID, clientSecret: SECRET });
    for (const drop of Object.keys(full)) {
      const part: Record<string, string> = { ...full };
      delete part[drop];
      expect(() => loadConfig({ ...base, ...part })).toThrow(/together/);
    }
  });

  it.each([
    ["plain http", "http://mantel.example.com"],
    ["a path", "https://mantel.example.com/app"],
    ["a query", "https://mantel.example.com/?a=1"],
    ["credentials in the address", "https://user:pw@mantel.example.com"],
    ["not an address", "mantel"],
  ])("refuses a worker address with %s", (_name, url) => {
    expect(() => loadConfig({ ...base, ...full, MANTEL_WORKER_URL: url })).toThrow(/MANTEL_WORKER_URL/);
  });

  it.each([
    ["a space", "abc def"],
    ["a newline", "abc\ndef"],
    ["a colon-space header injection", "abc\r\nX-Evil: 1"],
  ])("refuses a client secret with %s", (_name, secret) => {
    expect(() => loadConfig({ ...base, ...full, MANTEL_ACCESS_CLIENT_SECRET: secret })).toThrow(/MANTEL_ACCESS_CLIENT_SECRET/);
  });

  it.each([
    ["a space", "abc def"],
    ["a header injection", "abc\r\nX-Evil: 1"],
  ])("refuses a client id with %s", (_name, id) => {
    expect(() => loadConfig({ ...base, ...full, MANTEL_ACCESS_CLIENT_ID: id })).toThrow(/MANTEL_ACCESS_CLIENT_ID/);
  });

  it("does not echo the secret in a config error", () => {
    try {
      loadConfig({ ...base, ...full, MANTEL_ACCESS_CLIENT_SECRET: "bad secret value" });
    } catch (e) {
      expect(String(e)).not.toContain("bad secret value");
    }
  });
});

describe("event tags from the Worker", () => {
  it("keeps a closed, checked set: label, colour (six-digit hex, either case, or nothing), person", async () => {
    const { parseWeek } = await import("../src/week.js");
    const base = { generatedAt: "2026-11-15T20:00:00Z", timezone: "America/Los_Angeles", today: "2026-11-15", range: { from: "2026-11-15", to: "2026-11-28" }, sources: { skylight: "ok", google: "ok" }, profiles: { status: "ok", items: [] }, meals: { status: "ok", items: [] } };
    const e = (tags: unknown) => ({ title: "Game", start: "2026-11-15T15:15:00-08:00", end: null, allDay: false, profiles: [], labels: [], tags });
    const read = (tags: unknown) => parseWeek({ ...base, events: { status: "ok", items: [e(tags)] } })?.events.items[0]?.tags;
    expect(read([{ label: "Sam", color: "#E8452c", person: true, id: "11", extra: 1 }, { label: "Feed", color: "red", person: "yes" }])).toEqual([
      { label: "Sam", color: "#E8452c", person: true },
      { label: "Feed", color: null, person: false },
    ]);
    expect(read([{ color: "#000000" }, "x", null])).toEqual([]);
    expect(read(Array.from({ length: 30 }, () => ({ label: "L", color: null })))).toHaveLength(8);
    // An older Worker sends no tags at all: that is "not sent", not "none".
    expect(read(undefined)).toBeNull();
    expect(read("x")).toBeNull();
  });
});
