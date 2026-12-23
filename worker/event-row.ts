/**
 * How an event looks in a list, on Home and on Calendar: its people's own Skylight colours wash the whole row, as they
 * do on the wall, with each person's initial beside it, so colour never stands alone. Titles, places and names are
 * family-typed: escaped here. A colour that is not six-digit hex never reaches a style.
 */
import type { EventDto } from "@davidwoods/skylight-mcp";
import { escape } from "./page-shell";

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
  `.who{flex:none;display:flex;gap:.2rem}.who i{display:inline-grid;place-items:center;width:1.7rem;height:1.7rem;border-radius:50%;background:var(--c);color:var(--t);font-style:normal;font-weight:700;font-size:var(--t-small)}`;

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

/** Each person's initial in their colour. The names are also there in words for a screen reader. */
export function faces(e: EventDto, colours: Map<string, string>): string {
  const names = e.profiles.filter((n) => typeof n === "string" && n.trim() !== "");
  if (!names.length) return "";
  const dots = people(e, colours)
    .map((p) => `<i style="--c:${p.color};--t:${inkOn(p.color)}" aria-hidden="true">${escape((Array.from(p.name.trim())[0] ?? "?").toUpperCase())}</i>`)
    .join("");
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
