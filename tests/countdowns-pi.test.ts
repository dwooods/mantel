/**
 * Family countdowns, the Pi and the page (2026-12-17): the Pi's client of GET /app/room?parts=countdowns
 * (src/countdowns.ts), its /api/countdowns route, the Settings switch, and what the page draws (public/panel-render.mjs):
 * days left in the wall's zone, the chip's forms, the last-day clock, the sheet, the corner card's turn and the reveal.
 * The Worker is a fake here. How it looks on the wall is checked in Chrome, not here.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { LOOKS as PI_LOOKS, readCountdown, WallCountdowns } from "../src/countdowns.js";
import { LOOK_TABLE } from "../worker/countdown-looks.js";
import { createServer } from "../src/server.js";
import { applyPatch, DEFAULTS } from "../src/settings.js";
// @ts-expect-error plain JS module shared with the browser
import * as R from "../public/panel-render.mjs";

const TZ = "America/Los_Angeles";
const TOKEN = { clientId: "id.access", clientSecret: "test-secret-never-out" };
const id = (n: number) => `0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`;
const cd = (n: number, over: Record<string, unknown> = {}) => ({ id: id(n), name: `Countdown ${n}`, date: "2026-12-25", look: "christmas", unit: "days", ...over });
// 9:40 AM in Los Angeles on Thu Dec 17 2026.
const NOW = new Date("2026-12-17T17:40:00Z");

function client(answer: () => { status: number; body: unknown } | Error, enabled: () => boolean = () => true) {
  const seen: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    const a = answer();
    if (a instanceof Error) throw a;
    return new Response(JSON.stringify(a.body), { status: a.status });
  }) as unknown as typeof fetch;
  return { seen, c: new WallCountdowns({ baseUrl: "https://worker.example.com", ...TOKEN, enabled, fetchFn }) };
}

describe("the Pi's countdowns client", () => {
  it("reads the room with the display's token, keeps clean countdowns nearest first, never sends the token anywhere else", async () => {
    const { seen, c } = client(() => ({ status: 200, body: { status: "ok", countdowns: [cd(2, { date: "2027-01-10" }), cd(1, { date: "2026-12-18" })] } }));
    await c.poll();
    expect(seen[0]!.url).toBe("https://worker.example.com/app/room?parts=countdowns");
    expect(seen[0]!.init.redirect).toBe("manual");
    expect((seen[0]!.init.headers as Record<string, string>)["CF-Access-Client-Secret"]).toBe(TOKEN.clientSecret);
    const cur = c.current();
    expect(cur.state).toBe("ok");
    expect(cur.countdowns.map((x) => x.id)).toEqual([id(1), id(2)]);
    expect(JSON.stringify(cur)).not.toContain(TOKEN.clientSecret);
  });

  it("drops a countdown with a bad id, date, look or unit, and cleans the name", () => {
    expect(readCountdown(cd(1, { id: "x" }))).toBeNull();
    expect(readCountdown(cd(1, { date: "Dec 25" }))).toBeNull();
    expect(readCountdown(cd(1, { look: "fireworks" }))).toBeNull();
    expect(readCountdown(cd(1, { unit: "weeks" }))).toBeNull();
    expect(readCountdown(cd(1, { name: " \u202e " }))).toBeNull();
    expect(readCountdown(cd(1, { name: "Xmas\u202e\u0000 day" }))!.name).toBe("Xmas day");
    expect(readCountdown(cd(1, { name: "y".repeat(80) }))!.name).toHaveLength(30);
    // The extras: good ones kept, a wrong one dropped on its own (the countdown stays).
    const extra = readCountdown(cd(1, { time: "07:40", added: "2026-12-01", milestones: [{ name: "Eve\u202e", date: "2026-12-24" }, { name: "Late", date: "2026-12-25" }, "x"] }))!;
    expect(extra).toMatchObject({ time: "07:40", added: "2026-12-01", milestones: [{ name: "Eve", date: "2026-12-24" }] });
    const bad = readCountdown(cd(1, { time: "7:40pm", added: "2027-01-01", milestones: "nope" }))!;
    expect(bad.time).toBeUndefined();
    expect(bad.added).toBeUndefined();
    expect(bad.milestones).toBeUndefined();
  });

  it("a failed read keeps the last good list; Off reads nothing and shows nothing", async () => {
    let fail = false;
    let on = true;
    const { seen, c } = client(() => (fail ? new Error("offline") : { status: 200, body: { status: "ok", countdowns: [cd(1)] } }), () => on);
    await c.poll();
    fail = true;
    await c.poll();
    expect(c.current().countdowns).toHaveLength(1);
    on = false;
    const before = seen.length;
    await c.poll();
    expect(seen.length).toBe(before);
    expect(c.current()).toEqual({ state: "off", countdowns: [] });
  });

  it("an older Worker without countdowns answers unavailable, not an empty list as if there were none", async () => {
    const { c } = client(() => ({ status: 200, body: { status: "ok" } }));
    await c.poll();
    expect(c.current().state).toBe("unavailable");
  });

  it("the Settings switch exists, is on by default and saves", () => {
    expect(DEFAULTS.countdowns).toBe(true);
    const r = applyPatch(DEFAULTS, { countdowns: false });
    expect(r.ok && r.settings.countdowns).toBe(false);
  });

  let server: http.Server | undefined;
  afterEach(() => server?.close());
  it("GET /api/countdowns hands the page the cleaned list", async () => {
    const { c } = client(() => ({ status: 200, body: { status: "ok", countdowns: [cd(1)] } }));
    await c.poll();
    const dir = await mkdtemp(path.join(tmpdir(), "mantel-cd-srv-"));
    const args: unknown[] = Array(25).fill(undefined);
    args[0] = loadConfig({ SCREENSAVER_MEDIA_DIR: dir, SCREENSAVER_PORT: "0" });
    args[1] = new MediaLibrary(dir);
    args[24] = c;
    server = (createServer as (...a: unknown[]) => http.Server)(...args);
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const body = await new Promise<string>((resolve) => http.get({ host: "127.0.0.1", port, path: "/api/countdowns" }, (res) => { let t = ""; res.on("data", (d) => (t += d)); res.on("end", () => resolve(t)); }));
    expect(JSON.parse(body)).toEqual({ state: "ok", countdowns: [readCountdown(cd(1))] });
  });
});

describe("one list of looks", () => {
  it("the Worker, the Pi server and the page know the same looks, with the same icons, and every tone has its CSS", async () => {
    const keys = LOOK_TABLE.map((l) => l.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...PI_LOOKS]).toEqual(keys);
    expect(Object.keys(R.COUNTDOWN_LOOKS)).toEqual(keys);
    for (const l of LOOK_TABLE) {
      expect(R.COUNTDOWN_LOOKS[l.key].emoji).toBe(l.emoji);
      expect(R.COUNTDOWN_LOOKS[l.key].tone).toBe(l.tone);
      expect(R.COUNTDOWN_LOOKS[l.key].effect).toBe(l.effect);
      expect(R.COUNTDOWN_LOOKS[l.key].its).toBe(l.its);
      if (l.tone !== "none") expect(R.COUNTDOWN_TONES).toContain(l.tone);
    }
    // Plain is the only quiet one; the five first looks are still there (stored countdowns keep working).
    expect(LOOK_TABLE.filter((l) => l.effect === "none").map((l) => l.key)).toEqual(["plain"]);
    for (const k of ["christmas", "birthday", "trip", "party", "plain"]) expect(keys).toContain(k);
    const css = await (await import("node:fs/promises")).readFile(new URL("../public/panel.css", import.meta.url), "utf8");
    for (const t of R.COUNTDOWN_TONES) {
      expect(css).toContain(`.cd-chip.cd-tone-${t} {`);
      expect(css).toContain(`.cd-day-${t},`);
    }
  });
});

describe("what the page draws", () => {
  it("days left are counted in the wall's zone, so late evening is still today", () => {
    // 11:30 PM on Dec 24 in Los Angeles is already Dec 25 in UTC.
    const late = new Date("2026-12-25T07:30:00Z");
    expect(R.countdownDays(cd(1), late, TZ)).toBe(1);
    expect(R.countdownDays(cd(1), NOW, TZ)).toBe(8);
    expect(new Date(R.dayStartMs("2026-12-25", TZ)).toISOString()).toBe("2026-12-25T08:00:00.000Z");
  });

  it("the chip: days ahead, a clock in the last day (or 1 sleep!), the name on the day, +N for more; compact beside Poll", () => {
    expect(R.countdownChip([cd(1)], NOW, TZ)).toContain("> 8 days<");
    expect(R.countdownChip([cd(1, { unit: "sleeps" })], NOW, TZ)).toContain("8 sleeps");
    expect(R.countdownChip([cd(1)], NOW, TZ, true)).toContain("> 8<");
    const named = R.countdownChip([cd(1, { name: "Christmas" })], NOW, TZ, false, false, true);
    expect(named).toContain("> Christmas \u00b7 8 days<");
    expect(named).toContain("cd-fill cd-tone-green");
    expect(R.countdownChip([cd(1, { look: "plain" })], NOW, TZ)).toContain("cd-fill cd-tone-none");
    const eve = R.countdownChip([cd(1, { date: "2026-12-18" })], NOW, TZ);
    expect(eve).toContain("cd-eve");
    expect(eve).toContain("14 h 20 m");
    expect(R.countdownChip([cd(1, { date: "2026-12-18", unit: "sleeps" })], NOW, TZ)).toContain("1 sleep!");
    const today = R.countdownChip([cd(1, { date: "2026-12-17", name: "Christmas" })], NOW, TZ);
    expect(today).toContain("Christmas!");
    expect(today).toContain("cd-fill cd-tone-green cd-today");
    const two = R.countdownChip([cd(2, { date: "2027-01-10" }), cd(1)], NOW, TZ);
    expect(two).toContain("8 days");
    expect(two).toContain("+1");
    expect(R.countdownChip([cd(1, { date: "2026-12-16" })], NOW, TZ)).toBe("");
  });

  it("family text is escaped everywhere it is drawn", () => {
    const bad = [cd(1, { name: "<img src=x onerror=alert(1)>", date: "2026-12-17" })];
    for (const html of [R.countdownChip(bad, NOW, TZ), R.renderCountdownsSheet(bad, NOW, TZ, null), R.renderCountdownCorner(bad, NOW, TZ), R.renderReveal({ ...bad[0], days: 0 })]) {
      expect(html).not.toContain("<img");
      expect(html).toContain("&lt;img");
    }
  });

  it("the sheet: the nearest in its colour with d/h/m/s tiles, no heading, the rest listed, a code only when it is a real one", () => {
    const html = R.renderCountdownsSheet([cd(2, { name: "Trip", date: "2027-01-10", look: "trip" }), cd(1, { name: "Christmas" })], NOW, TZ, "<svg onload=alert(1)>");
    // 9:40 AM on Dec 17 to midnight starting Dec 25: 7 days, 14 h 20 m (the chip says 8 days: calendar days, or sleeps).
    expect(html).toContain('data-u="d">7<');
    expect(html).toContain('data-u="h">14<');
    expect(html).toContain('data-u="m">20<');
    expect(html).toContain('data-u="s">00<');
    expect(html).toContain("Friday, December 25");
    expect(html).toContain("cd-sheet-tone-green");
    expect(html).not.toContain(">Countdowns<");
    expect(html).toContain("Trip");
    expect(html).toContain("24 days");
    expect(html).not.toContain("onload");
    expect(html).toContain('data-countdowns="close"');
  });

  it("the corner card takes a turn with history, jokes and quotes, and lists four then +N more", () => {
    const list = [1, 2, 3, 4, 5].map((n) => cd(n, { date: `2027-01-0${n}` }));
    const html = R.renderCountdownCorner(list, NOW, TZ);
    expect(html).toContain("Counting down");
    expect(html).toContain("+1 more");
    const slot = R.HISTORY_ROTATE_MS;
    const kinds = new Set([0, 1, 2, 3].map((i) => R.pickCornerItem([{ y: 1900, t: "x" }], ["joke"], [{ q: "q", a: "" }], new Date(i * slot), { html }).kind));
    expect([...kinds].sort()).toEqual(["countdown", "history", "joke", "quote"]);
    expect(R.pickCornerItem([], [], [], NOW, null)).toBeNull();
  });

  it("the reveal: on the day only, not for Plain, not before 6 AM or from 8 PM, once per countdown", () => {
    const xmas = cd(1, { date: "2026-12-17" });
    expect(R.revealsDue([xmas], NOW, TZ, [])).toHaveLength(1);
    expect(R.revealsDue([cd(1)], NOW, TZ, [])).toHaveLength(0);
    expect(R.revealsDue([cd(1, { date: "2026-12-17", look: "plain" })], NOW, TZ, [])).toHaveLength(0);
    expect(R.revealsDue([xmas], new Date("2026-12-17T13:30:00Z"), TZ, [])).toHaveLength(0); // 5:30 AM
    expect(R.revealsDue([xmas], new Date("2026-12-18T04:00:00Z"), TZ, [])).toHaveLength(0); // 8 PM
    expect(R.revealsDue([xmas], NOW, TZ, [`2026-12-17:${id(1)}`])).toHaveLength(0);
    expect(R.revealWords({ ...xmas, name: "Christmas" })).toBe("It's Christmas!");
    expect(R.revealWords({ ...xmas, look: "trip", name: "Trip to the lake" })).toBe("Today: Trip to the lake!");
    expect(R.renderReveal(xmas)).toContain("reveal-snow");
    expect(R.renderReveal({ ...xmas, look: "party" })).toContain("reveal-confetti");
    expect(R.renderReveal({ ...xmas, look: "july4" })).toContain("reveal-fireworks");
    expect(R.revealWords({ ...xmas, look: "july4", name: "4th of July" })).toBe("It's 4th of July!");
    expect(R.renderReveal({ ...xmas, name: "Christmas" })).toContain(">Merry Christmas!<");
    expect(R.renderReveal({ ...xmas, look: "trip", name: "Trip to the lake" })).toContain(">Wheels up!<");
    for (const [k, l] of Object.entries(R.COUNTDOWN_LOOKS)) expect(typeof l.cheer === "string" && l.cheer.endsWith("!"), k).toBe(true);
    const day = R.renderCountdownsSheet([cd(1, { date: "2026-12-17", name: "Christmas" })], NOW, TZ, null);
    expect(day).toContain(">Merry Christmas!<");
    expect(day).not.toContain("cd-tiles");
  });

  it("today's tile dresses up only for a look that celebrates", () => {
    expect(R.countdownTodayTone([cd(1, { date: "2026-12-17", look: "birthday" })], NOW, TZ)).toBe("pink");
    expect(R.countdownTodayTone([cd(1, { date: "2026-12-17", look: "july4" })], NOW, TZ)).toBe("red");
    expect(R.countdownTodayTone([cd(1, { date: "2026-12-17", look: "plain" })], NOW, TZ)).toBeNull();
    expect(R.countdownTodayTone([cd(1)], NOW, TZ)).toBeNull();
  });

  it("Settings > Calendar has a Countdowns Off/On row", () => {
    const status = { week: { state: "ok", fetchedAt: null }, photos: 0, persistent: true };
    expect(R.renderSettings({ ...DEFAULTS, countdowns: false }, status, "calendar")).toContain('data-set="countdowns" data-value="false" aria-pressed="true"');
  });
});
