/**
 * Demo mode's made-up household (David, 2026-12-09: "a demo mode so the product page can screen-record the real
 * wall and phone site with no household data"). Everything here is invented: four placeholder people (Avery, Blake,
 * Casey, Drew), generic event titles, a dinner every day, weather, two thermostats and a few lights. Nothing is read
 * from a file, an account or the network, and nothing here may ever name a real person, place or device.
 *
 * Dates are built from the demo's own clock (src/demo/clock.ts), so the week is always "this week", and a forced date
 * (DEMO_DATE) moves the whole household with it.
 */
import type { HomeData, Light, Thermostat } from "../home.js";
import type { WallNote } from "../texts.js";
import type { Weather, WeatherKind } from "../weather.js";
import type { WeekData, WeekEvent, WeekMeal, WeekTag } from "../week.js";

export const PEOPLE = [
  { label: "Avery", color: "#3b82f6" },
  { label: "Blake", color: "#ef4444" },
  { label: "Casey", color: "#10b981" },
  { label: "Drew", color: "#f59e0b" },
] as const;
export type Person = 0 | 1 | 2 | 3;
const EVERYONE: Person[] = [0, 1, 2, 3];

/** YYYY-MM-DD of a local date. */
export function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/** A local date `n` days after `date` (YYYY-MM-DD). */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return ymd(new Date(y, m - 1, d + n));
}
/** The local wall-clock time `hhmm` on `date`, with this machine's offset: "2026-12-09T17:00:00-08:00". */
export function at(date: string, hhmm: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const [h, min] = hhmm.split(":").map(Number) as [number, number];
  const t = new Date(y, m - 1, d, h, min);
  const off = -t.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const abs = Math.abs(off);
  return `${date}T${hhmm}:00${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}
/** Day of the week of a YYYY-MM-DD, 0 = Sunday. */
export function weekday(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d).getDay();
}
/** Whole days from 1970-01-01 to `date`, for a pattern that changes from week to week but is the same on every read. */
function dayNumber(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return Math.round(Date.UTC(y, m - 1, d) / 864e5);
}

/** One event as the Pi's server hands it to the page. */
export interface DemoEvent {
  title: string;
  date: string;
  /** "HH:MM", or null for an all-day event. */
  from: string | null;
  to: string | null;
  who: Person[];
  location?: string;
  recurring?: boolean;
}

function tagsOf(who: readonly Person[]): WeekTag[] {
  return who.map((p) => ({ label: PEOPLE[p].label, color: PEOPLE[p].color, person: true }));
}

export function toWeekEvent(e: DemoEvent): WeekEvent {
  const allDay = e.from === null;
  return {
    title: e.title,
    // All-day events carry midnight with the offset: a bare date lands a day early on the page.
    start: allDay ? at(e.date, "00:00") : at(e.date, e.from!),
    end: allDay ? at(addDays(e.date, 1), "00:00") : at(e.date, e.to ?? e.from!),
    allDay,
    location: e.location ?? null,
    profiles: e.who.map((p) => PEOPLE[p].label),
    labels: [],
    tags: tagsOf(e.who),
    recurring: e.recurring ?? false,
    seriesId: e.recurring ? `demo-${e.title.toLowerCase().replace(/[^a-z]+/g, "-")}` : null,
    source: "skylight",
    editable: true,
  };
}

/**
 * The made-up schedule for one day: a regular week (practices and lessons that repeat) plus a few one-off things
 * that change from week to week, so Month does not look like the same week four times.
 */
export function eventsOn(date: string): DemoEvent[] {
  const wd = weekday(date);
  const week = Math.floor((dayNumber(date) + 4) / 7); // changes every Sunday
  const r = (title: string, from: string | null, to: string | null, who: Person[], location?: string): DemoEvent => ({ title, date, from, to, who, recurring: true, ...(location ? { location } : {}) });
  const o = (title: string, from: string | null, to: string | null, who: Person[], location?: string): DemoEvent => ({ title, date, from, to, who, ...(location ? { location } : {}) });
  const out: DemoEvent[] = [];
  switch (wd) {
    case 0:
      out.push(r("Farmers market", "09:30", "10:30", EVERYONE));
      if (week % 2 === 0) out.push(o("Soccer game", "13:00", "14:30", [2], "Community fields"));
      else out.push(o("Hike", "13:00", "15:30", [0, 3]));
      break;
    case 1:
      out.push(r("Swim practice", "06:30", "07:30", [0], "Community pool"));
      out.push(r("Piano lesson", "15:45", "16:30", [3]));
      if (week % 3 === 0) out.push(o("Book club", "19:30", "21:00", [1]));
      break;
    case 2:
      out.push(r("Carpool", "07:45", "08:15", [1, 3]));
      out.push(r("Soccer practice", "16:30", "18:00", [2], "Community fields"));
      out.push(r("Yoga", "18:30", "19:30", [1]));
      if (week % 3 === 1) out.push(o("Dentist", "09:00", "10:00", [3]));
      break;
    case 3:
      out.push(r("Swim practice", "06:30", "07:30", [0], "Community pool"));
      out.push(r("Grocery run", "12:00", "12:45", [1]));
      out.push(r("Art class", "15:30", "16:30", [3]));
      if (week % 2 === 1) out.push(o("Team call", "11:00", "11:30", [1]));
      break;
    case 4:
      out.push(r("Carpool", "07:45", "08:15", [1, 3]));
      out.push(r("Soccer practice", "16:30", "18:00", [2], "Community fields"));
      if (week % 3 === 2) out.push(o("Parent teacher night", "18:30", "19:30", [0, 1]));
      else out.push(o("Library pickup", "15:00", "15:30", [3]));
      break;
    case 5:
      out.push(r("Movie night", "19:00", "21:00", EVERYONE));
      if (week % 2 === 0) out.push(o("Science fair", "16:00", "17:00", [3]));
      break;
    case 6:
      out.push(r("Swim meet", "08:00", "11:00", [0], "Community pool"));
      if (week % 2 === 0) out.push(o("Birthday party", "13:00", "15:00", [3]));
      else out.push(o("Bike ride", "10:00", "11:30", [1, 2]));
      if (week % 4 === 1) out.push(o("Camping trip", null, null, EVERYONE));
      break;
  }
  return out;
}

/** Dinners, one a day, in a two-week rotation. A few carry a recipe line (the meal sheet shows it; Timer is on it). */
const DINNERS: { title: string; description?: string }[] = [
  { title: "Tacos" },
  { title: "Spaghetti and meatballs", description: "Simmer the sauce 20 minutes.\nBoil the pasta 10 minutes." },
  { title: "Sheet pan chicken", description: "Roast at 425°F for 25 minutes." },
  { title: "Veggie stir fry" },
  { title: "Homemade pizza", description: "Bake 12 minutes at 475°F." },
  { title: "Salmon and rice", description: "Bake the salmon 15 minutes at 400°F." },
  { title: "Chili", description: "Simmer 30 minutes." },
  { title: "Burgers" },
  { title: "Lemon herb chicken", description: "Roast at 400°F for 35 minutes." },
  { title: "Pancakes for dinner" },
  { title: "Chicken curry", description: "Simmer 25 minutes." },
  { title: "Soup and grilled cheese" },
  { title: "Fish tacos" },
  { title: "Roast vegetables and couscous", description: "Roast 30 minutes at 425°F." },
];

export function dinnerOn(date: string): WeekMeal {
  const d = DINNERS[((dayNumber(date) % DINNERS.length) + DINNERS.length) % DINNERS.length]!;
  return { dates: [date], title: d.title, category: "Dinner", recurring: false, description: d.description ?? null, note: null, profiles: [], repeat: null };
}

/** Fourteen days from `from`, as the Worker would hand them over; `extra` are events added during the demo. */
export function weekData(from: string, today: string, timezone: string, extra: readonly DemoEvent[], generatedAt: string): WeekData {
  const to = addDays(from, 13);
  const days = Array.from({ length: 14 }, (_v, i) => addDays(from, i));
  const events = days.flatMap((d) => eventsOn(d)).concat(extra.filter((e) => e.date >= from && e.date <= to));
  events.sort((a, b) => (a.date + (a.from ?? "")).localeCompare(b.date + (b.from ?? "")));
  return {
    generatedAt,
    timezone,
    today,
    range: { from, to },
    sources: { skylight: "ok", google: "ok" },
    profiles: { status: "ok", items: PEOPLE.map((p) => ({ label: p.label, color: p.color })) },
    events: { status: "ok", items: events.map(toWeekEvent) },
    meals: { status: "ok", items: days.map(dinnerOn) },
  };
}

/** A week of mild winter or summer weather (by the month), with an hourly line for today and tomorrow. */
export function weather(today: string, timezone: string, nowHour: number): Weather {
  const month = Number(today.slice(5, 7));
  const warm = month >= 5 && month <= 9;
  const base = warm ? 78 : 52;
  const kinds: WeatherKind[] = ["partly", "clear", "clear", "cloudy", "rain", "partly", "clear"];
  const days = kinds.map((kind, i) => ({
    date: addDays(today, i),
    kind,
    highF: base + [4, 6, 7, 2, -3, 1, 5][i]!,
    lowF: base - 14 + [0, 2, 3, 1, -2, -1, 2][i]!,
    rainPct: kind === "rain" ? 70 : kind === "cloudy" ? 30 : 5,
    sunrise: warm ? "05:52" : "07:12",
    sunset: warm ? "20:21" : "16:51",
    uvMax: warm ? 8 : 2,
    windMaxMph: 9 + i,
    feelsHighF: base + [3, 5, 7, 1, -4, 0, 4][i]!,
    feelsLowF: base - 16,
  }));
  const hours = Array.from({ length: 48 }, (_v, h) => {
    const date = addDays(today, Math.floor(h / 24));
    const hh = h % 24;
    const day = hh >= (warm ? 6 : 7) && hh < (warm ? 20 : 17);
    const k: WeatherKind = day ? (h < 24 ? "partly" : "clear") : h < 24 ? "nightPartly" : "night";
    return { time: `${date}T${String(hh).padStart(2, "0")}:00`, kind: k, tempF: Math.round(base - 10 + 14 * Math.sin(((hh - 9) / 24) * 2 * Math.PI)), rainPct: 5, humidity: 55 };
  });
  const now = hours[Math.min(47, Math.max(0, nowHour))]!;
  return {
    tempF: now.tempF, highF: days[0]!.highF, lowF: days[0]!.lowF, kind: now.kind, feelsF: now.tempF - 1, humidity: 55,
    windMph: 7, windDeg: 220, aqi: 24, days, hours, tz: timezone, alerts: [],
  };
}

/** Two thermostats and a few lights, none of them anybody's real device names. */
export function home(now: number): HomeData {
  const t = (key: string, label: string, over: Partial<Thermostat>): Thermostat => ({
    key, label, online: true, scale: "F", ambient: 68, humidity: 42, mode: "heat", modes: ["heat", "cool", "heatcool", "off"], eco: false, canEco: true,
    ecoHeat: 62, ecoCool: 80, fan: true, fanUntil: null, hvac: "off", heat: 68, cool: null, min: 50, max: 90, step: 1, ...over,
  });
  const l = (key: string, label: string, over: Partial<Light>): Light => ({ key, label, online: true, on: false, canSwitch: true, kind: "light", ...over });
  return {
    nest: {
      state: "ok",
      thermostats: [t("1111111111111111", "Upstairs", { ambient: 67, heat: 68, hvac: "heating" }), t("2222222222222222", "Downstairs", { mode: "heatcool", ambient: 70, heat: 66, cool: 76 })],
    },
    lights: {
      state: "ok",
      renewBy: ymd(new Date(now + 180 * 864e5)),
      renewSoon: false,
      devices: [l("3333333333333333", "Porch lights", { on: true }), l("4444444444444444", "Backyard lights", {}), l("5555555555555555", "Lamp", { kind: "plug" })],
    },
  };
}

/** Texts already on the wall when it starts, and the ones the demo can drop on, in turn. */
export const NOTES_AT_START: { from: Person; text: string; minutesAgo: number }[] = [
  { from: 1, text: "Pick up milk on the way home, please!", minutesAgo: 50 },
];
export const NOTES_TO_DROP: { from: Person; text: string }[] = [
  { from: 0, text: "Practice ran late. Home by 6:15 🏊" },
  { from: 2, text: "Can we have tacos again this week?" },
  { from: 3, text: "Don't forget the science fair poster board" },
  { from: 1, text: "Running 10 minutes behind, start dinner without me" },
];

/** A random UUID-shaped id, as the Worker gives texts. */
export function noteId(n: number): string {
  const hex = (n + 0x1000).toString(16).padStart(12, "0");
  return `0d3e0000-0000-4000-8000-${hex.slice(-12)}`;
}
export function note(n: number, from: Person, text: string, at: number): WallNote {
  return { id: noteId(n), at, from: PEOPLE[from].label, text };
}

/** Apps, as the apps file would list them: well-known services only. In the demo nothing opens for real. */
export const APPS_FILE = JSON.stringify({
  web: [
    { title: "Plex", url: "https://app.plex.tv/desktop/" },
    { title: "Prime Video", url: "https://www.amazon.com/gp/video/storefront" },
    { title: "YouTube", url: "https://www.youtube.com/" },
    { title: "Spotify", url: "https://open.spotify.com/" },
    { title: "Pandora", url: "https://www.pandora.com/" },
  ],
});

/** Address suggestions for the add form's Where: generic placeholder places only. */
export function places(q: string): string[] {
  const all = ["Community pool", "Community fields", "Public library, Main Street", "Springfield Elementary School", "City park"];
  const s = q.trim().toLowerCase();
  return all.filter((p) => p.toLowerCase().includes(s)).slice(0, 5);
}

/** The demo's one open poll: asked by Avery, three of four voted, closes tomorrow at 9 PM (wall clock). */
export function poll(now: number): import("../room.js").WallPoll {
  const d = new Date(now + 24 * 3600_000);
  d.setHours(21, 0, 0, 0);
  return {
    id: "00000000-0000-4000-8000-0000000000a1",
    question: "Dinner on Friday?",
    by: PEOPLE[0].label,
    at: now - 40 * 60_000,
    open: true,
    closesAt: d.getTime(),
    closedAt: null,
    choices: [
      { text: "Tacos", votes: 2, who: [PEOPLE[1].label, PEOPLE[2].label] },
      { text: "Homemade pizza", votes: 1, who: [PEOPLE[0].label] },
      { text: "Curry", votes: 0, who: [] },
    ],
    voted: 3,
    of: 4,
    names: PEOPLE.slice(0, 4).map((p) => p.label),
    winners: [],
  };
}
