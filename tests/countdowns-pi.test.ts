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
import { qrSvg } from "../src/qr.js";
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

  it("the sheet: the nearest in its colour, only the units that matter now, no heading, the rest listed, a code only when it is a real one", () => {
    const html = R.renderCountdownsSheet([cd(2, { name: "Trip", date: "2027-01-10", look: "trip" }), cd(1, { name: "Christmas" })], NOW, TZ, "<svg onload=alert(1)>");
    // 8 days out the sheet says 8 days, the same number as the chip (calendar days), with no hours or seconds.
    expect(html).toContain('data-u="d">8<');
    expect(html).not.toContain('data-u="h"');
    expect(html).not.toContain('data-u="s"');
    expect(html).toContain("Friday, December 25");
    expect(html).toContain("cd-sheet-tone-green");
    expect(html).toContain('class="cd-words"');
    expect(html).not.toContain(">Countdowns<");
    expect(html).toContain("Trip");
    expect(html).toContain("24 days");
    expect(html).not.toContain("onload");
    expect(html).toContain('data-countdowns="close"');
  });

  it("the stages: months, then days, then hours and minutes in the last day, minutes and seconds in the last hour", () => {
    const at = (iso: string, extra = {}) => {
      const now = new Date(iso);
      const c = { ...cd(1, extra), days: R.countdownDays(cd(1, extra), now, TZ) };
      return R.countdownClock(c, now, TZ);
    };
    const far = at("2026-10-01T17:00:00Z");
    expect(far.stage).toBe("months");
    expect(far.tiles.map((t) => [t.v, t.label])).toEqual([["2", "months"], ["24", "days"]]);
    expect(at("2026-12-17T17:40:00Z").tiles.map((t) => t.u)).toEqual(["d"]);
    // 9:40 AM on Dec 24: 14 h 20 m to midnight.
    const eve = at("2026-12-24T17:40:00Z");
    expect(eve.stage).toBe("hours");
    expect(eve.tiles.map((t) => t.v)).toEqual(["14", "20"]);
    // 11:59:30 PM on Dec 24: the last hour, minutes and seconds.
    const last = at("2026-12-25T07:59:30Z");
    expect(last.stage).toBe("final");
    expect(last.tiles.map((t) => [t.v, t.label])).toEqual([["0", "mins"], ["30", "secs"]]);
    expect(at("2026-12-25T08:00:00Z").stage).toBe("day");
    expect(at("2026-12-25T08:00:00Z").tiles).toEqual([]);
    // Singular words at 1.
    expect(at("2026-12-25T06:59:00Z").tiles.map((t) => t.label)).toEqual(["hour", "min"]);
  });

  it("a timed countdown counts to its time in the wall's zone, then says when it started", () => {
    const c = cd(1, { time: "15:00" });
    expect(new Date(R.countdownTargetMs(c, TZ)).toISOString()).toBe("2026-12-25T23:00:00.000Z");
    const morning = new Date("2026-12-25T17:00:00Z"); // 9 AM on the day
    const day = { ...c, days: R.countdownDays(c, morning, TZ) };
    expect(day.days).toBe(0);
    expect(R.countdownStage(day, morning, TZ)).toBe("hours");
    expect(R.countdownClock(day, morning, TZ).tiles.map((t) => t.v)).toEqual(["6", "00"]);
    expect(R.countdownLeft(day, morning, TZ)).toBe("Today, 3:00 PM");
    expect(R.countdownWords(day, morning, TZ)).toBe("Later today!");
    // One second before and at 3 PM.
    expect(R.countdownStage(day, new Date("2026-12-25T22:59:59Z"), TZ)).toBe("final");
    const at3 = new Date("2026-12-25T23:00:00Z");
    expect(R.countdownStage(day, at3, TZ)).toBe("started");
    expect(R.countdownWords(day, at3, TZ)).toBe("Started at 3:00 PM.");
    expect(R.renderCountdownsSheet([c], at3, TZ, null)).toContain("Merry Christmas!");
    // The day before, the clock runs to 3 PM tomorrow, not to midnight.
    const before = new Date("2026-12-24T23:00:00Z");
    expect(R.countdownClock({ ...c, days: 1 }, before, TZ).tiles.map((t) => t.v)).toEqual(["24", "00"]);
  });

  it("DST: a countdown across the spring-forward ends on the right minute, and a day is still a day", () => {
    // Los Angeles springs forward at 2 AM on Sun Mar 14, 2027: midnight Mar 15 is 07:00Z (PDT), not 08:00Z.
    expect(new Date(R.dayStartMs("2027-03-15", TZ)).toISOString()).toBe("2027-03-15T07:00:00.000Z");
    expect(new Date(R.dayStartMs("2027-03-14", TZ)).toISOString()).toBe("2027-03-14T08:00:00.000Z");
    const c = cd(1, { date: "2027-03-15", time: "09:00" });
    expect(new Date(R.countdownTargetMs(c, TZ)).toISOString()).toBe("2027-03-15T16:00:00.000Z");
    // Noon Mar 13 (PST) to 9 AM Mar 15 (PDT): 45 hours on the clock face, 44 real hours (one is skipped).
    const noon = new Date("2027-03-13T20:00:00Z");
    expect(R.countdownMsLeft(c, noon, TZ) / 3600000).toBe(44);
    expect(R.countdownDays(c, noon, TZ)).toBe(2);
    // Fall back (Nov 7, 2027): midnight Nov 8 is 08:00Z (PST).
    expect(new Date(R.dayStartMs("2027-11-08", TZ)).toISOString()).toBe("2027-11-08T08:00:00.000Z");
    // A time the spring-forward skips still gives an instant on that day.
    const skipped = R.countdownTargetMs(cd(1, { date: "2027-03-14", time: "02:30" }), TZ);
    expect(Number.isFinite(skipped)).toBe(true);
    expect(R.dateKey(new Date(skipped), TZ)).toBe("2027-03-14");
  });

  it("the path: stones from the day it was added, a week a stone when long, milestones on their stone, advent in December", () => {
    const p = R.countdownPath(cd(1, { look: "birthday", date: "2026-12-27", added: "2026-12-07" }), NOW, TZ)!;
    expect(p.kind).toBe("days");
    expect(p.total).toBe(20);
    expect(p.done).toBe(10);
    expect(p.stones).toHaveLength(19);
    expect(p.stones.filter((s) => s.state === "done")).toHaveLength(10);
    expect(p.stones.filter((s) => s.state === "now")).toHaveLength(1);
    const long = R.countdownPath(cd(1, { look: "trip", date: "2027-06-17", added: "2026-12-01", milestones: [{ name: "Book hotel", date: "2027-02-01" }] }), NOW, TZ)!;
    expect(long.kind).toBe("weeks");
    expect(long.stones.length).toBeLessThanOrEqual(29);
    expect(long.stones.filter((s) => s.ms === "Book hotel")).toHaveLength(1);
    const advent = R.countdownPath(cd(1), NOW, TZ)!;
    expect(advent.kind).toBe("advent");
    expect(advent.stones.find((s) => s.state === "now")!.n).toBe(17);
    expect(R.countdownPath(cd(1, { date: "2026-12-17" }), NOW, TZ)).toBeNull();
    // No added day (an older countdown): still a path, nothing behind it.
    expect(R.countdownPath(cd(1, { look: "trip", date: "2027-01-10" }), NOW, TZ)!.done).toBeGreaterThanOrEqual(0);
    // Milestone names are family text: escaped on the sheet.
    const html = R.renderCountdownsSheet([cd(1, { look: "trip", date: "2027-01-10", added: "2026-12-01", milestones: [{ name: "<b>x</b>", date: "2026-12-20" }] })], NOW, TZ, null);
    expect(html).not.toContain("<b>x</b>");
    expect(html).toContain("Next stop: <b>&lt;b&gt;x&lt;/b&gt;</b> in 3 days");
  });

  it("the words: one line by family and stage, steady through the day, a milestone today speaks first, at most one !", () => {
    const c = cd(1, { look: "trip", date: "2027-01-10" });
    const a = R.countdownWords(c, NOW, TZ);
    expect(R.countdownWords(c, new Date(NOW.getTime() + 3600000), TZ)).toBe(a);
    expect(R.countdownWords(cd(1, { look: "trip", date: "2027-01-10", milestones: [{ name: "Pack bags", date: "2026-12-17" }] }), NOW, TZ)).toBe("Today: Pack bags");
    expect(R.countdownWords(cd(1, { date: "2026-12-17" }), NOW, TZ)).toBe("");
    for (const look of Object.keys(R.COUNTDOWN_LOOKS)) for (const date of ["2027-06-01", "2027-01-20", "2026-12-25", "2026-12-18"]) {
      const w = R.countdownWords(cd(1, { look, date }), NOW, TZ);
      expect(w.length).toBeGreaterThan(0);
      expect((w.match(/!/g) || []).length).toBeLessThanOrEqual(1);
    }
  });

  it("the corner card counts in days like the chip, and shows the bar only once a day of the wait has passed", () => {
    const fresh = R.renderCountdownCorner([cd(1, { name: "Vacation", look: "party", date: "2026-12-22", added: "2026-12-17" })], NOW, TZ);
    expect(fresh).toContain("5 days");
    expect(fresh).not.toMatch(/\d d \d\d:\d\d/);
    expect(fresh).not.toContain("cd-c-bar");
    const older = R.renderCountdownCorner([cd(1, { look: "party", date: "2026-12-22", added: "2026-12-12" })], NOW, TZ);
    expect(older).toContain('class="cd-c-bar"');
    expect(older).toContain("width:50%");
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

  it("the day's own sheet: from 6 AM with no latest hour, until it is closed, never for Plain", () => {
    const today = cd(1, { date: "2026-12-17" });
    const due = (c: unknown, at: string | Date, closed: string[] = []) => R.dayCardsDue([c], new Date(at), TZ, closed).length;
    expect(due(today, "2026-12-17T13:59:00Z")).toBe(0); // 5:59 AM
    expect(due(today, "2026-12-17T14:00:00Z")).toBe(1); // 6 AM
    expect(due(today, "2026-12-18T07:59:00Z")).toBe(1); // 11:59 PM
    expect(due(today, "2026-12-18T14:00:00Z")).toBe(0); // the next morning
    expect(due(cd(1), NOW)).toBe(0);
    expect(due(cd(1, { date: "2026-12-17", look: "plain" }), NOW)).toBe(0);
    expect(due(today, NOW, [`2026-12-17:${id(1)}`])).toBe(0);
    expect(due(today, NOW, [`2025-12-17:${id(1)}`])).toBe(1); // last year's Close does not count
  });

  it("the sheet opened for a day shows that day's countdown big, whatever else is on that day", () => {
    const list = [cd(1, { name: "Dentist", date: "2026-12-17", look: "plain" }), cd(2, { name: "Gran", date: "2026-12-17", look: "birthday", time: "17:30" })];
    const big = (first?: string) => /cd-hero-name">([^<]*)</.exec(R.renderCountdownsSheet(list, NOW, TZ, null, first))![1];
    expect(big()).toBe("Dentist"); // the earlier one, when a tap opens it
    expect(big(id(2))).toBe("Gran");
    expect(R.renderCountdownsSheet(list, NOW, TZ, null, id(2))).toContain("Dentist");
    expect(big(id(9))).toBe("Dentist"); // one that is gone changes nothing
  });

  it("the sheet's code is drawn at exactly 2 screen pixels a square, whatever the address's length", () => {
    for (const url of ["https://a.example/app/countdowns", "https://family.a-much-longer-name.example.com/app/countdowns"]) {
      const svg = qrSvg(url);
      const across = Number(/viewBox="0 0 (\d+) /.exec(svg)![1]);
      expect(R.renderCountdownsSheet([cd(1)], NOW, TZ, svg)).toContain(`class="phone-qr" style="width:${across * 2}px;height:${across * 2}px"`);
    }
  });

  it("today's tile dresses up only for a look that celebrates", () => {
    expect(R.countdownTodayTone([cd(1, { date: "2026-12-17", look: "birthday" })], NOW, TZ)).toBe("pink");
    expect(R.countdownTodayTone([cd(1, { date: "2026-12-17", look: "july4" })], NOW, TZ)).toBe("red");
    expect(R.countdownTodayTone([cd(1, { date: "2026-12-17", look: "plain" })], NOW, TZ)).toBeNull();
    expect(R.countdownTodayTone([cd(1)], NOW, TZ)).toBeNull();
  });

  it("Settings > Calendar has a Countdowns Off/On row", () => {
    const status = { week: { state: "ok", fetchedAt: null }, photos: 0, persistent: true };
    expect(R.renderSettings({ ...DEFAULTS, countdowns: false }, status, "calendar")).toContain('aria-checked="false" aria-label="Countdowns" data-set="countdowns" data-value="true"');
  });
});
