/**
 * How an event looks in a list, on Home and on Calendar: its people's own Skylight colours wash the whole row, as they
 * do on the wall, with each person's initial beside it, so colour never stands alone. Titles, places and names are
 * family-typed: escaped here. A colour that is not six-digit hex never reaches a style.
 */
import type { EventDto, MealSittingDto } from "@davidwoods/skylight-mcp";
import { localDate } from "./events";
import { addDays } from "./google-events";
import { escape, icon } from "./page-shell";

const HEX = /^#[0-9a-fA-F]{6}$/;
const NO_COLOR = "#8a8f98";
const MAX_FACES = 4;

export const EVENT_STYLE =
  `.ev-form{margin:0}` +
  `.ev{display:flex;gap:.75rem;align-items:center;width:100%;min-height:3.75rem;padding:.55rem .9rem;margin:.4rem 0;background:var(--card);border:1px solid var(--line);border-radius:var(--r-m);color:var(--ink);font:inherit;text-align:left;text-decoration:none;cursor:pointer}` +
  // The person's colour over the card, so it follows dark mode by itself. --w is the wash worked out per row.
  `.ev.own{border-color:transparent;background:var(--w)}` +
  `.ev-text{flex:1;min-width:0}.ev b{display:block;overflow-wrap:anywhere}.ev small{display:block;font-size:var(--t-small);color:var(--ink);overflow-wrap:anywhere}` +
  `.ev.past{background:transparent;border-color:var(--line)}.ev.past,.ev.past small{color:var(--soft)}.ev.fixed{cursor:default}` +
  // Tonight's dinner, pinned as on the wall: an amber edge, no person's colour.
  `.ev.meal{border:2px solid var(--flame)}.ev.meal .ic{color:var(--flame-ink)}` +
  `.ev.plan{border-style:dashed;border-color:var(--edge);background:transparent}.ev.plan .none{flex:1;color:var(--soft)}.ev.plan b{flex:none;color:var(--accent)}` +
  `.who{flex:0 1 auto;display:flex;flex-wrap:wrap;justify-content:flex-end;gap:.2rem}.who i{display:inline-grid;place-items:center;flex:none;width:1.7rem;height:1.7rem;border-radius:50%;background:var(--c);color:var(--t);font-style:normal;font-weight:700;font-size:var(--t-small)}`;

/** Dark or white text on a person's colour, whichever has more contrast (the wall's inkOn, panel-render.mjs). */
export function inkOn(hex: string): string {
  const ch = (n: number) => {
    const c = n / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * ch(parseInt(hex.slice(1, 3), 16)) + 0.7152 * ch(parseInt(hex.slice(3, 5), 16)) + 0.0722 * ch(parseInt(hex.slice(5, 7), 16));
  return (l + 0.05) / 0.0655 > 1.05 / (l + 0.05) ? "#1d2129" : "#ffffff";
}

/** The people on an event with the colour Skylight gives each, matched by profile id. Labels (a team, a feed) are not people. */
function people(e: EventDto, colours: Map<string, string>): { name: string; color: string }[] {
  const names = e.profiles.filter((n) => typeof n === "string" && n.trim() !== "");
  return names.slice(0, MAX_FACES).map((name, i) => {
    const id = e.profileIds[e.profiles.indexOf(name)] ?? e.profileIds[i];
    const own = id !== undefined ? colours.get(id) : undefined;
    return { name, color: own && HEX.test(own) ? own.toLowerCase() : NO_COLOR };
  });
}

const dot = (p: { name: string; color: string }): string =>
  `<i style="--c:${p.color};--t:${inkOn(p.color)}" aria-hidden="true">${escape((Array.from(p.name.trim())[0] ?? "?").toUpperCase())}</i>`;

/** Each person's initial in their colour. The names are also there in words for a screen reader. */
export function faces(e: EventDto, colours: Map<string, string>): string {
  const names = e.profiles.filter((n) => typeof n === "string" && n.trim() !== "");
  if (!names.length) return "";
  const dots = people(e, colours).map(dot).join("");
  return `<span class="who">${dots}<span class="sr">For ${escape(names.join(", "))}</span></span>`;
}

/** The row's wash: one colour, or a slanted share for each person. Empty for an event that is no one's. */
export function wash(e: EventDto, colours: Map<string, string>): string {
  const own = people(e, colours);
  if (!own.length) return "";
  const tint = (c: string) => `color-mix(in srgb,${c} 26%,var(--card))`;
  const w =
    own.length === 1
      ? tint(own[0]!.color)
      : `linear-gradient(105deg,${own.map((p, i) => `${tint(p.color)} ${Math.round((i * 100) / own.length)}% ${Math.round(((i + 1) * 100) / own.length)}%`).join(",")})`;
  return ` style="--w:${w}"`;
}

/** "3:30 PM" from a local wall time, "" for none. */
export function clock(iso: string | null): string {
  const t = iso === null ? null : /T(\d{2}):(\d{2})/.exec(iso);
  if (!t) return "";
  const h = Number(t[1]);
  return `${h % 12 || 12}${t[2] === "00" ? "" : `:${t[2]}`} ${h < 12 ? "AM" : "PM"}`;
}

/** "All day", "3:30 to 4:30 PM", "11:30 AM to 1 PM". */
export function span(e: Pick<EventDto, "allDay" | "start" | "end">): string {
  if (e.allDay) return "All day";
  const from = clock(e.start);
  const to = clock(e.end);
  if (!to || to === from) return from;
  return `${from.slice(-2) === to.slice(-2) ? from.slice(0, -3) : from} to ${to}`;
}

export const ID = /^[A-Za-z0-9_-]{1,64}$/;
export const VERSION = /^[A-Za-z0-9_+/=:.-]{1,128}$/;
export const hidden = (n: string, v: string): string => `<input type="hidden" name="${n}" value="${escape(v)}">`;

/** The days an event covers in the household's zone, both included. An all-day event's end is the day after its last. */
export function covers(e: EventDto, tz: string): { from: string; to: string } | null {
  const from = e.allDay ? (e.start ?? "").slice(0, 10) : localDate(e.start, tz);
  if (!from) return null;
  // A timed event that ends at midnight does not reach into the next day.
  const until = e.end === null ? null : new Date(Math.max(Date.parse(e.end) - 1, Date.parse(e.start ?? e.end)));
  const end = e.allDay ? (e.end ?? "").slice(0, 10) : until && !Number.isNaN(until.getTime()) ? localDate(until.toISOString(), tz) : null;
  const to = !end || end < from ? from : e.allDay && end > from ? addDays(end, -1) : end;
  return { from, to };
}

/** The order of one day's events: all-day first, then by when they start. Skylight's own order can't be trusted for this:
 * an evening event can start after midnight UTC, and then came after the next day's all-day ones (2026-12-27). */
export const dayOrder = (a: EventDto, b: EventDto): number =>
  Number(b.allDay) - Number(a.allDay) || (a.allDay ? 0 : (Date.parse(a.start ?? "") || 0) - (Date.parse(b.start ?? "") || 0));

/** Whether Mantel can change this event at all. */
export const canChange = (e: EventDto): boolean => e.editable && (e.source === "skylight" || e.source === "google");

/** An event as a button that opens its page, or a plain block when Mantel can't change it. `day` is its first day; `from` is
 * the page it is on (came-from.ts), so Back can return there. */
export function opens(e: EventDto, day: string, cls: string, attrs: string, inner: string, from: string): string {
  return canChange(e) && ID.test(e.id) && VERSION.test(e.version)
    ? `<form method="post" action="/app/calendar/event?${escape(from)}" class="ev-form">${hidden("id", e.id)}${hidden("date", day)}${hidden("version", e.version)}<button type="submit" class="${cls}"${attrs}>${inner}</button></form>`
    : `<div class="${cls} fixed"${attrs}>${inner}</div>`;
}

/** One event in a list. A row that opens nothing says where it comes from (review finding 4). */
export function eventRow(e: EventDto, day: string, colours: Map<string, string>, from: string, past = false): string {
  const line = [span(e), e.location ?? ""].filter(Boolean).join(", ");
  const w = past ? "" : wash(e, colours);
  const source = canChange(e) ? "" : `<small>${e.source === "feed" ? "From a subscribed calendar" : "From another calendar"}, read only</small>`;
  return opens(e, day, `ev${w ? " own" : ""}${past ? " past" : ""}`, w, `<span class="ev-text"><b>${escape(e.title)}</b><small>${escape(line)}${past ? ". Ended" : ""}</small>${source}</span>${faces(e, colours)}`, from);
}

/** Each person's initial in their colour with the name beside it, for the one event that has the room: what is next. */
export function named(e: EventDto, colours: Map<string, string>): string {
  const all = e.profiles.filter((n) => typeof n === "string" && n.trim() !== "");
  const more = all.length - MAX_FACES;
  return all.length
    ? `<span class="names who"><span class="sr">For</span>${people(e, colours).map((p) => `<span>${dot(p)}${escape(p.name)}</span>`).join(" ")}${more > 0 ? `<span>and ${more} more</span>` : ""}</span>`
    : "";
}

/** A day's dinners, each one opening its own meal, on Home and on Calendar. */
export function dinnerRows(dinners: MealSittingDto[], day: string, from: string, small: (m: MealSittingDto) => string): string {
  return dinners
    .map((m) => {
      const line = small(m);
      const inner = `${icon("meals")}<span class="ev-text"><b>${escape(m.title || "Untitled")}</b>${line ? `<small>${escape(line)}</small>` : ""}</span>`;
      return ID.test(m.id) && VERSION.test(m.version)
        ? `<form method="post" action="/app/meal-plan/meal?${escape(from)}" class="ev-form">${hidden("id", m.id)}${hidden("date", day)}${hidden("version", m.version)}<button type="submit" class="ev meal">${inner}</button></form>`
        : `<div class="ev meal fixed">${inner}</div>`;
    })
    .join("");
}
