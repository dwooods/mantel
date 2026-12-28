/**
 * Demo mode for the wall (David, 2026-12-09): the real wall page and the real Pi server (createServer), with every
 * source behind it made up (src/demo/fixtures.ts). For screen recordings: the product page shows the wall without any
 * household data.
 *
 *   npm run demo:wall            then open http://127.0.0.1:8787/ in Chrome at 1920x1080
 *
 * What is real: the page, its rendering, timers, notes, the slideshow, themes, settings, and the screen service's
 * viewer bookkeeping (src/viewer.ts), so a music app can go "behind the wall", and the games and Today in history
 * through their real classes (src/demo/games.ts). What is fake: the week, meals, weather,
 * House, texts, apps' windows (nothing opens) and the screen's power switch. It never reads the wall's config, never
 * calls Mantel's Worker, Skylight, Google, Nest, Tuya, Ring or a weather service, and keeps its files in a temporary
 * folder of its own.
 *
 * Controls, all optional:
 *   DEMO_DATE=2026-12-25   the page's and the server's date (holiday themes follow the date)
 *   DEMO_TIME=17:30        the time of day it starts at (the clock then runs on)
 *   DEMO_PORT=8787         the wall's port (the screen service must be on 8788: the page asks there)
 *   DEMO_TEXT_SIZE=large   small, medium or large
 *   DEMO_HERE=babysitter   who is here, on Calendar: babysitter, housesitter, or both with commas
 *   http://127.0.0.1:8787/demo                 this list, with links
 *   http://127.0.0.1:8787/demo/text            drops the next made-up text onto the wall (it lands within 15 s)
 *   POST /demo/event (JSON, from the phone demo) puts an event added on the phone on the wall's week
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseApps } from "../apps.js";
import type { Config } from "../config.js";
import type { DayItem, EventEditor } from "../edits.js";
import type { CalendarsResult, EventResult, EventWriter } from "../events.js";
import type { HomeControl, HomeData, LightResult, ThermostatResult } from "../home.js";
import { MediaLibrary } from "../media.js";
import type { MealEditor, MealItem } from "../meal-edits.js";
import { createScreenServer, ScreenService, type Power } from "../screen.js";
import { createServer } from "../server.js";
import { qrSvg } from "../qr.js";
import { SettingsStore } from "../settings.js";
import type { WallNote } from "../texts.js";
import type { WallPoll } from "../room.js";
import type { WallCountdown } from "../countdowns.js";
import type { GuideTask } from "../guide.js";
import { Viewer, type ViewerProcess } from "../viewer.js";
import { VolumeService } from "../volume.js";
import type { WeatherSource } from "../weather.js";
import type { WeekReading, WeekSource } from "../week.js";
import * as F from "./fixtures.js";
import { demoArcade, demoHistory, demoSmiles, demoTrivia, demoWords } from "./games.js";
import { writeDemoPhotos } from "./photos.js";

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public");
/** The page asks the screen service here (public/panel.mjs SCREEN); it cannot move. */
const SCREEN_PORT = 8788;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** How far the demo's clock is from the real one: DEMO_DATE and DEMO_TIME, each optional. */
export function clockOffset(env: NodeJS.ProcessEnv, realNow = Date.now()): number {
  const date = env.DEMO_DATE?.trim();
  const time = env.DEMO_TIME?.trim();
  if (date && !DATE.test(date)) throw new Error("DEMO_DATE must be YYYY-MM-DD");
  if (time && !HHMM.test(time)) throw new Error("DEMO_TIME must be HH:MM (24-hour)");
  if (!date && !time) return 0;
  const real = new Date(realNow);
  const [y, m, d] = date ? (date.split("-").map(Number) as [number, number, number]) : [real.getFullYear(), real.getMonth() + 1, real.getDate()];
  const [hh, mm] = time ? (time.split(":").map(Number) as [number, number]) : [real.getHours(), real.getMinutes()];
  return new Date(y, m - 1, d, hh, mm, time ? 0 : real.getSeconds()).getTime() - realNow;
}

/** The script put first on the page when the clock is moved: the same Date stand-in the wiring scripts use. */
export function clockScript(offsetMs: number): string {
  return `(() => { const Real = Date; const delta = ${Math.round(offsetMs)};
  globalThis.Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(Real.now() + delta); } static now() { return Real.now() + delta; } };
  try { performance.mark("mantel-demo-clock"); } catch {} })();`;
}

export interface DemoWall {
  wall: http.Server;
  screen: http.Server;
  /** Drops the next made-up text; returns it. */
  dropText(): WallNote;
  /** Adds an event (from the phone demo) to the week. */
  addEvent(e: F.DemoEvent): void;
  close(): Promise<void>;
}

export interface DemoWallOptions {
  port: number;
  host?: string;
  screenPort?: number;
  offsetMs?: number;
  textSize?: "small" | "medium" | "large";
  /** Who is here, for the house guide's line on Calendar. */
  here?: ("babysitter" | "housesitter")[];
  /** Smaller photos for tests. */
  photoSize?: { w: number; h: number };
  log?: (line: string) => void;
}

export async function startDemoWall(opts: DemoWallOptions): Promise<DemoWall> {
  const log = opts.log ?? (() => undefined);
  const offset = opts.offsetMs ?? 0;
  const now = () => Date.now() + offset;
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = () => F.ymd(new Date(now()));
  const host = opts.host ?? "127.0.0.1";
  const origin = `http://${host}:${opts.port}`;

  const tmp = mkdtempSync(path.join(os.tmpdir(), "mantel-demo-"));
  const mediaDir = path.join(tmp, "media");
  const photos = writeDemoPhotos(mediaDir, now(), opts.photoSize);
  const settingsFile = path.join(tmp, "settings.json");
  // No sleep window and no night schedule (a recording at 10 PM must not find a dark wall); the slideshow starts after a
  // minute alone, or at once from a photo on Photos.
  writeFileSync(settingsFile, JSON.stringify({
    textSize: opts.textSize ?? "medium",
    idleSeconds: 60,
    sleep: { enabled: false, from: 1260, to: 390 },
    schedule: { times: [] },
    calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "week" },
    calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false },
    home: { name: "Springfield, Illinois", lat: 39.8, lon: -89.65 },
  }));
  const settings = new SettingsStore(settingsFile);
  await settings.load();
  const library = new MediaLibrary(mediaDir);
  await library.refresh();
  log(`demo: ${photos} made-up photos`);

  // The week: made up for any fourteen days, plus what the phone demo added.
  const extra: F.DemoEvent[] = [];
  const weekFrom = (offsetWeeks: number): string => {
    const d = new Date(now());
    const start = settings.current().calendar.weekStart;
    const back = start === "today" ? 0 : (d.getDay() - (start === "monday" ? 1 : 0) + 7) % 7;
    return F.ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() - back + offsetWeeks * 7));
  };
  const reading = (offsetWeeks: number): WeekReading => {
    const fetchedAt = new Date(now()).toISOString();
    return { state: "ok", fetchedAt, data: F.weekData(weekFrom(offsetWeeks), today(), timezone, extra, fetchedAt) };
  };
  const week: WeekSource = {
    current: () => reading(0),
    weekAt: async (n) => reading(n),
    wake: async () => undefined,
    readNow: async () => reading(0),
  };
  const weather: WeatherSource = { current: () => F.weather(today(), timezone, new Date(now()).getHours()) };

  const people = (v: unknown): string[] => (Array.isArray(v) ? v.filter((p): p is string => typeof p === "string" && F.PEOPLE.some((q) => q.label === p)) : []);
  const view = (input: unknown, calendar: boolean): EventResult => {
    const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const title = typeof o.title === "string" ? o.title.trim() : "";
    const date = typeof o.date === "string" && DATE.test(o.date) ? o.date : "";
    if (!title) return { ok: false, reason: "invalid_title" };
    const allDay = o.allDay === true;
    const from = typeof o.startTime === "string" && HHMM.test(o.startTime) ? o.startTime : "";
    const to = typeof o.endTime === "string" && HHMM.test(o.endTime) ? o.endTime : "";
    if (!date || (!allDay && (!from || !to))) return { ok: false, reason: "invalid_time" };
    if (!allDay && to <= from) return { ok: false, reason: "end_before_start" };
    const who = people(o.people);
    const location = typeof o.location === "string" && o.location.trim() ? o.location.trim() : null;
    return {
      ok: true,
      confirmed: true,
      event: {
        title, allDay, location,
        start: allDay ? F.at(date, "00:00") : F.at(date, from),
        end: allDay ? F.at(F.addDays(date, 1), "00:00") : F.at(date, to),
        ...(who.length ? { profiles: who } : {}),
        ...(calendar ? { calendar: "Family" } : {}),
      },
    };
  };
  const addEvent = (e: F.DemoEvent) => void extra.push(e);
  const events: EventWriter = {
    preview: async (input) => view(input, true),
    commit: async (input) => {
      const r = view(input, false);
      if (r.ok) {
        const o = input as Record<string, string>;
        addEvent({ title: r.event.title, date: o.date!, from: r.event.allDay ? null : o.startTime!, to: r.event.allDay ? null : o.endTime!, who: people((input as Record<string, unknown>).people).map((p) => F.PEOPLE.findIndex((q) => q.label === p) as F.Person), ...(r.event.location ? { location: r.event.location } : {}) });
      }
      return r;
    },
    calendars: async (): Promise<CalendarsResult> => ({ ok: true, picker: true, choices: [{ key: "aaaaaaaaaaaaaaaaaaaaaaaa", label: "Family", kind: "skylight" }, { key: "bbbbbbbbbbbbbbbbbbbbbbbb", label: "Kids' activities", kind: "skylight" }], defaultKey: "aaaaaaaaaaaaaaaaaaaaaaaa", defaultState: "set", sameLabels: false, speak: true }),
    // Speak hears the same sentence whatever is said: demo mode sends no sound anywhere.
    speak: async () => {
      const day = new Date(`${today()}T12:00:00Z`);
      day.setUTCDate(day.getUTCDate() + ((2 - day.getUTCDay() + 7) % 7 || 7));
      return { ok: true, said: `Dentist for ${F.PEOPLE[2].label} on Tuesday at 3`, event: { title: "Dentist", date: day.toISOString().slice(0, 10), startTime: "15:00", endTime: "16:00", allDay: false, location: "", people: [F.PEOPLE[2].label], repeat: null } };
    },
    places: async (q) => ({ ok: true, suggestions: F.places(q) }),
  };
  const unsupported = async () => ({ ok: false as const, reason: "unsupported" as const });
  const editor: EventEditor = {
    day: async (date) => {
      if (!DATE.test(date)) return { ok: false, reason: "invalid_time" };
      const list = [...F.eventsOn(date), ...extra.filter((e) => e.date === date)];
      const items: DayItem[] = list.map((e, n) => {
        const w = F.toWeekEvent(e);
        return { id: String(1000 + n), date, version: "0000000" + String(n).padStart(1, "0"), title: w.title, start: w.start, end: w.end ?? w.start, allDay: w.allDay, location: w.location, profiles: w.profiles, recurring: w.recurring, ...(w.recurring ? { repeat: { every: "week" as const, interval: 1, weekdays: [["SU", "MO", "TU", "WE", "TH", "FR", "SA"][F.weekday(date)]!] } } : {}), editable: false };
      });
      return { ok: true, items };
    },
    previewEdit: unsupported, commitEdit: unsupported, previewRemove: unsupported, commitRemove: unsupported,
  };
  const meals: MealEditor = {
    day: async (date) => {
      if (!DATE.test(date)) return { ok: false, reason: "invalid_date" };
      const m = F.dinnerOn(date);
      const item: MealItem = { id: "7001", date, version: "00000000", title: m.title, category: m.category, recurring: false, detached: false, description: m.description, note: m.note, profiles: [], rating: { up: ["Avery", "Blake"], down: ["Casey"] } };
      return { ok: true, items: [item] };
    },
    previewEdit: unsupported, commitEdit: unsupported, previewRemove: unsupported, commitRemove: unsupported, previewAdd: unsupported, commitAdd: unsupported,
  };

  // House: one tap changes the made-up device at once, as Nest and Tuya would.
  let house: HomeData = F.home(now());
  const homeControl: HomeControl = {
    read: async () => ({ ok: true, data: structuredClone(house) }),
    setThermostat: async (input): Promise<ThermostatResult> => {
      const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
      const t = house.nest.thermostats.find((x) => x.key === o.key);
      if (!t) return { ok: false, reason: "unknown_device" };
      for (const k of ["heat", "cool"] as const) if (typeof o[k] === "number") t[k] = Math.min(t.max, Math.max(t.min, o[k] as number));
      if (typeof o.mode === "string" && t.modes.includes(o.mode as never)) {
        t.mode = o.mode as typeof t.mode;
        if (t.mode === "heat") { t.heat ??= 68; t.cool = null; }
        if (t.mode === "cool") { t.cool ??= 75; t.heat = null; }
        if (t.mode === "heatcool") { t.heat ??= 66; t.cool ??= 76; }
        if (t.mode === "off") { t.heat = null; t.cool = null; }
      }
      if (typeof o.eco === "boolean") t.eco = o.eco;
      if (typeof o.fan === "number") t.fanUntil = o.fan > 0 ? now() + o.fan * 60_000 : null;
      t.hvac = t.eco || t.mode === "off" ? "off" : t.heat !== null && t.ambient !== null && t.heat > t.ambient ? "heating" : t.cool !== null && t.ambient !== null && t.cool < t.ambient ? "cooling" : "off";
      return { ok: true, thermostat: structuredClone(t) };
    },
    setLight: async (input): Promise<LightResult> => {
      const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
      const l = house.lights.devices.find((x) => x.key === o.key);
      if (!l) return { ok: false, reason: "unknown_device" };
      if (typeof o.on === "boolean") l.on = o.on;
      return { ok: true, light: structuredClone(l) };
    },
  };

  // Texts: one already up, and more on demand. The page reads every 15 s; a new one drops on when it is first seen.
  let n = 0;
  const notes: WallNote[] = F.NOTES_AT_START.map((s) => F.note(n++, s.from, s.text, now() - s.minutesAgo * 60_000));
  let dropAt = 0;
  const dropText = (): WallNote => {
    const s = F.NOTES_TO_DROP[dropAt++ % F.NOTES_TO_DROP.length]!;
    const fresh = F.note(n++, s.from, s.text, now());
    notes.push(fresh);
    log(`demo: a text from ${fresh.from} is on its way (Mantel reads every 15 s)`);
    return fresh;
  };
  const texts = {
    current: () => (settings.current().texts ? { state: "ok" as const, notes: notes.slice() } : { state: "off" as const, notes: [] }),
    dismiss: async (id: unknown) => {
      const i = notes.findIndex((x) => x.id === id);
      if (i < 0) return false;
      notes.splice(i, 1);
      return true;
    },
    poll: async () => undefined,
  };

  // Polls: one open, as the phones would have it after three votes. Read with the texts; nothing is voted on the wall.
  const polls: WallPoll[] = [F.poll(now())];
  const hidden = new Set<string>();
  const room = {
    current: () => (settings.current().polls ? { state: "ok" as const, polls: polls.filter((p) => !hidden.has(p.id)), hidden: polls.filter((p) => p.open && hidden.has(p.id)).length } : { state: "off" as const, polls: [], hidden: 0 }),
    dismiss: async (id: unknown) => {
      if (typeof id !== "string" || !polls.some((x) => x.id === id)) return false;
      hidden.add(id);
      return true;
    },
    restore: async () => {
      const back = polls.filter((p) => p.open && hidden.has(p.id));
      for (const p of back) hidden.delete(p.id);
      return back[0]?.id ?? null;
    },
    poll: async () => undefined,
    phoneUrl: () => "https://family.example.com/app/polls",
    fresh: async () => undefined,
    // A vote in the demo: one per name, replacing that name's earlier vote; the last name closes it.
    vote: async (id: unknown, choice: unknown, name: unknown) => {
      const p = polls.find((x) => x.id === id);
      if (!p || !p.open || typeof name !== "string" || !p.names.includes(name) || typeof choice !== "number" || !p.choices[choice]) return { ok: false, reason: "bad_input" };
      for (const c of p.choices) c.who = c.who.filter((n) => n !== name);
      p.choices[choice]!.who.push(name);
      for (const c of p.choices) c.votes = c.who.length;
      p.voted = p.choices.reduce((a, c) => a + c.votes, 0);
      if (p.voted >= p.of) Object.assign(p, { open: false, closedAt: Date.now(), winners: [p.choices.reduce((b, c, i, all) => (c.votes > all[b]!.votes ? i : b), 0)] });
      return { ok: true, poll: p };
    },
  };

  // Countdowns (2026-12-17): made up, dated from the demo's own day, so DEMO_DATE=2026-12-24 shows Christmas Eve's clock
  // and DEMO_DATE=2026-12-25 the day itself (its reveal and dressed-up tile).
  const plus = (n: number) => F.ymd(new Date(now() + n * 86_400_000));
  const countdowns = {
    current: () => {
      if (!settings.current().countdowns) return { state: "off" as const, countdowns: [] };
      const t = today();
      const xmas = `${t.slice(0, 4)}-12-25` >= t ? `${t.slice(0, 4)}-12-25` : `${Number(t.slice(0, 4)) + 1}-12-25`;
      const list: WallCountdown[] = [
        { id: "0c000001-aaaa-4bbb-8ccc-dddddddddddd", name: "Christmas", date: xmas, look: "christmas", unit: "sleeps", added: plus(-30) < xmas ? plus(-30) : xmas },
        { id: "0c000002-aaaa-4bbb-8ccc-dddddddddddd", name: "Gran's birthday", date: plus(3), look: "birthday", unit: "days", time: "17:30", added: plus(-12) },
        { id: "0c000003-aaaa-4bbb-8ccc-dddddddddddd", name: "Trip to the lake", date: plus(20), look: "trip", unit: "sleeps", added: plus(-6),
          milestones: [{ name: "Book the cabin", date: plus(5) }, { name: "Pack bags", date: plus(18) }] },
        { id: "0c000004-aaaa-4bbb-8ccc-dddddddddddd", name: "Dentist", date: plus(40), look: "plain", unit: "days" },
      ];
      return { state: "ok" as const, countdowns: list.sort((a, b) => (a.date < b.date ? -1 : 1)) };
    },
    poll: async () => undefined,
    phoneQr: () => qrSvg("https://family.example.com/app/countdowns"),
  };

  // The house guide (2026-12-26), with whoever `opts.here` says. The network is made up: its code joins nothing.
  const task = (n: number, t: Omit<GuideTask, "id">): GuideTask => ({ id: `0d00000${n}-aaaa-4bbb-8ccc-dddddddddddd`, ...t });
  const weekday = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
  const guideTasks = [
    task(1, { title: "Feed the dog", when: "daily", time: "07:30" }),
    task(2, { title: "Dinner for the dog", when: "daily", time: "17:30" }),
    task(3, { title: "Black bin to the curb", when: "weekly", days: [weekday(plus(0)), weekday(plus(3))].sort(), time: "19:00" }),
    task(4, { title: "Bring in the big package", when: "once", date: plus(0) }),
    task(5, { title: "Water the plants", when: "weekly", days: [weekday(plus(2))] }),
    task(6, { title: "Last walk", when: "daily", time: "21:00" }),
  ];
  let guideDone = [guideTasks[0]!.id];
  const guide = {
    current: () => ({
      state: "ok" as const,
      babysitter: opts.here?.includes("babysitter") ? `${plus(1)}T06:00` : null,
      housesitter: opts.here?.includes("housesitter") ? { from: plus(0), to: plus(3) } : null,
      wifi: true,
      contacts: "Avery: (217) 555-0123\nBlake: (217) 555-0124\nNeighbors, number 12: (217) 555-0131\n**Vet**, open until 6: (217) 555-0150\nwww.example.com/book-a-visit",
      notes: "# Dog\nOne scoop of dry food each time, and half a can from the fridge at dinner. The bag is in the pantry. **No table scraps**, even if he asks nicely.\n\n# Trash\nThe blue bin goes out every other week. Wheels to the curb.\n\n# House\nThe spare key is with the neighbors. The back door sticks, so lift it as you close it.",
      tasks: guideTasks,
      day: plus(0),
      done: guideDone,
    }),
    tick: async (id: unknown, on: unknown, date: unknown) => {
      if (!guideTasks.some((t) => t.id === id) || date !== plus(0)) return { ok: false };
      guideDone = [...guideDone.filter((x) => x !== id), ...(on ? [id as string] : [])];
      return { ok: true, day: plus(0), done: guideDone };
    },
    wifi: async () => ({ state: "ok" as const, name: "Example Guest", qr: qrSvg("WIFI:T:WPA;S:Example Guest;P:not-a-real-one;;") }),
  };

  const appsFile = path.join(tmp, "apps.json");
  writeFileSync(appsFile, F.APPS_FILE);
  const apps = parseApps(F.APPS_FILE);
  const config: Config = {
    mediaDir, host, port: opts.port, allowedHosts: [], settingsFile, measureDir: null, photoSeconds: 10, videoMaxSeconds: 60, rescanSeconds: 600, quiet: null,
    weather: null, week: null, uploadPort: null, usbRoot: null, linkSitesFile: null, appsFile, wifi: false,
  };
  // Games and Today in history (src/demo/games.ts): the real classes, made-up data behind them.
  const words = await demoWords(tmp, today);
  const arcade = await demoArcade(tmp);
  const trivia = demoTrivia(now);
  const history = demoHistory(PUBLIC_DIR, now);
  const smiles = demoSmiles(now);
  const server = createServer(
    config, library, weather, week, settings, events, editor, meals, undefined, undefined,
    async () => ({ ok: true, results: [{ name: "Springfield, Illinois", lat: 39.8, lon: -89.65 }] }),
    () => [], async () => null, undefined, undefined, homeControl,
    { sites: () => [], youtube: () => apps.youtube, web: () => apps.web, youtubeAt: () => apps.youtubeAt },
    texts,
    room,
    words,
    { game: trivia.game, phoneQr: trivia.phoneQr },
    arcade,
    history,
    smiles,
    countdowns,
    undefined,
    undefined,
    guide,
  );

  // The demo's own routes go first; everything else is the real server.
  const real = server.listeners("request")[0] as http.RequestListener;
  server.removeAllListeners("request");
  const indexHtml = readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8");
  server.on("request", (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const send = (status: number, body: string, type = "text/plain; charset=utf-8") => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
      res.end(body);
    };
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html") && offset !== 0) {
      // The clock goes in before any of the page's own scripts.
      return send(200, indexHtml.replace("<head>", `<head>\n  <script src="/demo/clock.js"></script>`), "text/html; charset=utf-8");
    }
    if (url.pathname === "/demo/clock.js") return send(200, clockScript(offset), "text/javascript; charset=utf-8");
    if (url.pathname === "/demo/text" && (req.method === "GET" || req.method === "POST")) {
      const t = dropText();
      return send(200, `A text from ${t.from} is on its way: "${t.text}". Mantel reads every 15 seconds; it drops on when it is next seen.\n`);
    }
    if (url.pathname === "/demo/event" && req.method === "POST") {
      let body = "";
      req.on("data", (c: Buffer) => { body += c.toString("utf8"); if (body.length > 4096) req.destroy(); });
      req.on("end", () => {
        try {
          const e = JSON.parse(body) as F.DemoEvent;
          if (typeof e.title !== "string" || !DATE.test(e.date)) return send(400, "bad event\n");
          addEvent({ title: e.title.slice(0, 120), date: e.date, from: e.from && HHMM.test(e.from) ? e.from : null, to: e.to && HHMM.test(e.to) ? e.to : null, who: (Array.isArray(e.who) ? e.who : []).filter((p): p is F.Person => [0, 1, 2, 3].includes(p as number)) });
          log(`demo: "${e.title}" added from the phone; Mantel shows it at its next read (within a minute)`);
          send(200, "ok\n");
        } catch {
          send(400, "bad event\n");
        }
      });
      return;
    }
    if (url.pathname === "/demo" && req.method === "GET") {
      return send(200, `<!doctype html><meta charset="utf-8"><title>Mantel demo</title><body style="font:16px system-ui;max-width:40em;margin:2em auto">
<h1>Mantel demo</h1><p>Everything on this screen is made up. Nothing here reaches a real account.</p>
<ul><li><a href="/">Open Mantel</a> (Chrome window at 1920x1080)</li><li><a href="/demo/text" target="_blank">Drop a text onto Mantel</a> (lands within 15 seconds)</li></ul>
<p>Clock: ${new Date(now()).toString()}</p></body>`, "text/html; charset=utf-8");
    }
    return real(req, res);
  });

  // The screen service, with the real viewer bookkeeping and nothing behind it: no window opens and no screen switches.
  let power: Power = "on";
  const service = new ScreenService({ screen: { read: async () => power, set: async (t) => { power = t; } }, failSafeMs: 10 * 60_000 });
  let pid = 900000;
  const procs = new Map<number, () => void>();
  const viewer = new Viewer({
    sites: () => [], youtube: () => apps.youtube, web: () => apps.web, profileDir: path.join(tmp, "viewer"), idleMs: 60 * 60_000,
    spawn: (): ViewerProcess => {
      const me = ++pid;
      const listeners: (() => void)[] = [];
      procs.set(me, () => listeners.splice(0).forEach((f) => f()));
      return { pid: me, once: (_e, f) => listeners.push(f) };
    },
    kill: (p) => { procs.get(p)?.(); procs.delete(p); },
    // A music app "plays" for as long as it is open.
    music: { playing: async () => true, hide: async () => true, show: async () => true, quiet: async () => true },
    log,
  });
  // The volume: the real service over a pretend output (no sound leaves the demo).
  let level = 1;
  const volume = new VolumeService({ scope: "wall", target: { read: async () => level, set: async (v) => { level = v; return true; } }, log });
  const screen = createScreenServer(service, { origin, port: opts.screenPort ?? SCREEN_PORT, viewer, volume });

  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(opts.port, host, () => resolve()); });
  await new Promise<void>((resolve, reject) => { screen.once("error", reject); screen.listen(opts.screenPort ?? SCREEN_PORT, "127.0.0.1", () => resolve()); });

  return {
    wall: server,
    screen,
    dropText,
    addEvent,
    close: async () => {
      await Promise.all([server, screen].map((s) => new Promise<void>((r) => { s.closeAllConnections?.(); s.close(() => r()); })));
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}

async function main(): Promise<void> {
  const port = Number(process.env.DEMO_PORT || 8787);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === SCREEN_PORT) throw new Error("DEMO_PORT must be a free port from 1024 to 65535, not 8788");
  const size = process.env.DEMO_TEXT_SIZE;
  if (size && !["small", "medium", "large"].includes(size)) throw new Error("DEMO_TEXT_SIZE must be small, medium or large");
  const offsetMs = clockOffset(process.env);
  const demo = await startDemoWall({ port, offsetMs, here: (process.env.DEMO_HERE ?? "").split(",").filter((w): w is "babysitter" | "housesitter" => ["babysitter", "housesitter"].includes(w)), ...(size ? { textSize: size as "small" | "medium" | "large" } : {}), log: (l) => console.log(l) });
  const base = `http://127.0.0.1:${port}`;
  console.log(`\nMantel demo: ${base}/   (open in Chrome, window 1920x1080)`);
  console.log(`  Drop a text onto Mantel: ${base}/demo/text`);
  console.log(`  Demo clock: ${new Date(Date.now() + offsetMs).toString()}${offsetMs ? " (DEMO_DATE/DEMO_TIME)" : ""}`);
  console.log("  Everything shown is made up. Ctrl-C stops it and deletes its temporary files.\n");
  const stop = () => void demo.close().finally(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
