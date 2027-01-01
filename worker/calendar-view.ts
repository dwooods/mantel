/**
 * The calendar as a person reads it: GET /app/calendar (David's brief, 2026-12-22: week, month, agenda and a filter by
 * person). Three views of the same read:
 * - List: two weeks, day by day, with the empty days and the way to fill them.
 * - Week and Month: a grid of days with a dot in each person's colour, and the picked day's events under it.
 *
 * Rules:
 * - The view, the day and the person are in the address, so Back, a reload and a tap on the tab do what they say. The
 *   person is there as a place in Skylight's list (who=2), never as a name or an id.
 * - Reads only, one calendar read a page. Every event is drawn by event-row.ts and opens calendar-page.ts.
 * - An event over several days shows on each of them. A day that can't be read is never shown as empty.
 * - Colour is never alone: a day's dots are counted in words for a screen reader, and its events have initials.
 */
import type { EventDto, MealSittingDto } from "@davidwoods/skylight-mcp";
import { daysOf, LIST_DAYS, monthFrom, type View } from "./calendar-days";
import type { Env } from "./env";
import { todayIn } from "./events";
import { fromCalendar } from "./came-from";
import { covers, dayOrder, dinnerRows, EVENT_STYLE, eventRow } from "./event-row";
import { addDays, parseDate, toLocalIso } from "./google-events";
import { dayWords } from "./home-words";
import { escape, FAILED_S, icon, LEFT_OPEN_S, renderPage } from "./page-shell";
import { sessionFor } from "./session";
import { attentionStrip } from "./setup-status";
import { NOT_PEOPLE } from "./texts-people";

const BASE = "/app/calendar";
/** How far from today the calendar can be turned, in days: the add form's own limit ahead, and as far back. */
const FAR = 365;
const MAX_DOTS = 4;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
const VIEWS = [["list", "List"], ["week", "Week"], ["month", "Month"]] as const;

const STYLE =
  EVENT_STYLE +
  `.day{margin:1.3rem 0 .3rem;color:var(--soft);font-weight:700;font-size:var(--t-small)}.day.now b{display:inline-block;padding:.1rem .6rem;border-radius:1rem;background:var(--flame);color:var(--on-flame)}` +
  `.views{display:flex;margin:0 0 .6rem}.views .seg-btn{flex:1;text-decoration:none}.views .seg-btn[aria-current]{background:var(--fill);color:var(--on-fill)}` +
  // The view and whose events share one row (David, 2026-12-23). The people open in a sheet from the bottom, the
  // iPhone's own way to pick one of a few. The browser's popover does it with no script: a tap outside or Escape closes it.
  `.pick-row{display:flex;flex-wrap:wrap;gap:.5rem;margin:0 0 .6rem}.pick-row .views{flex:1 1 9.5rem;min-width:0;margin:0}.views .seg-btn{min-width:0;padding:0 .4rem;font-size:min(var(--t-body),5.3vw)}@media (max-width:22rem){.views .seg-btn{padding:0 .2rem}.filter{padding:0 .5rem}}` +
  `.filter{flex:none;max-width:max(42%,7.5rem);padding:0 .8rem;font:inherit;font-weight:700;border-radius:var(--r-s);cursor:pointer}.filter span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.filter i,.sheet i{flex:none;width:.75rem;height:.75rem;border-radius:50%;background:var(--c);border:1px solid var(--card)}.filter::after{content:"\\203A";font-size:1.3rem;line-height:1;transform:rotate(90deg)}.filter.on{background:var(--fill);border-color:var(--fill);color:var(--on-fill)}` +
  `.sheet .item::after{content:none}.sheet .item[aria-current]::after{content:"\\2713";color:var(--accent);font-weight:700}` +
  `.grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:.15rem;margin:0 0 .4rem}@media (max-width:22rem){.grid{margin-inline:-14px;gap:.15rem 0}}.grid .wd{text-align:center;color:var(--soft);font-size:var(--t-small);font-weight:700}` +
  `.cell{min-width:0;font-size:min(var(--t-body),5.4vw);display:flex;flex-direction:column;align-items:center;gap:.15rem;min-height:3rem;padding:.25rem 0;border:1px solid transparent;border-radius:var(--r-s);color:var(--ink);text-decoration:none;font-weight:700}.cell.out{color:var(--soft);font-weight:400}` +
  `.cell .n{display:grid;place-items:center;min-width:min(1.75rem,100%);height:1.75rem;border-radius:1rem}.cell.now .n{background:var(--flame);color:var(--on-flame)}.cell[aria-current]{border-color:var(--accent);background:var(--card);box-shadow:inset 0 0 0 1px var(--accent)}` +
  `.dots{display:flex;gap:1.6px;height:8px}.dots i{width:8px;height:8px;border-radius:50%;background:var(--c)}` +
  `.cell:active{filter:brightness(.92)}.cell:focus-visible,.views a:focus-visible{outline:.1875rem solid var(--accent);outline-offset:-.1rem}`;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthWords = (date: string, today: string): string => `${MONTHS[Number(date.slice(5, 7)) - 1]}${date.slice(0, 4) === today.slice(0, 4) ? "" : ` ${date.slice(0, 4)}`}`;

interface Person {
  id: string;
  name: string;
  color: string;
}

export async function calendarView(request: Request, env: Env): Promise<Response> {
  const tz = env.SKYLIGHT_TIMEZONE ?? "";
  const session = sessionFor(env);
  const today = todayIn(tz);
  const draw = (status: number, body: string, add?: string) =>
    renderPage(status, { title: "Calendar", heading: "Calendar", section: "calendar", body, style: STYLE, refresh: status === 200 ? LEFT_OPEN_S : FAILED_S, ...(add ? { add: { href: add, label: "Add Event" } } : {}) });
  if (!session || !today) return draw(200, `<p>The calendar isn't set up yet.</p>`);

  const q = new URL(request.url).searchParams;
  const view: View = VIEWS.find(([v]) => v === q.get("view"))?.[0] ?? "list";
  const asked = q.get("date") ?? "";
  const near = DATE.test(asked) && parseDate(asked) !== null && asked >= addDays(today, -FAR) && asked <= addDays(today, FAR);
  // The list looks ahead only: what is over is in Week and Month.
  const date = near && (view !== "list" || asked >= today) ? asked : today;
  const wanted = /^[1-9]\d?$/.test(q.get("who") ?? "") ? Number(q.get("who")) : 0;
  const to = (v: View, d: string, who = wanted): string =>
    escape(`${BASE}?${new URLSearchParams({ ...(v === "list" ? {} : { view: v }), ...(d === today ? {} : { date: d }), ...(who ? { who: String(who) } : {}) })}`.replace(/\?$/, ""));

  const days = daysOf(view, date);
  const dinnerDay = view === "list" ? today : date;
  const quiet = async <T>(read: Promise<{ ok: true; data: T } | { ok: false }>): Promise<T | null> => {
    try {
      const r = await read;
      return r.ok ? r.data : null;
    } catch {
      return null;
    }
  };
  const [events, profiles, meals] = await Promise.all([
    quiet<EventDto[]>(session.pageEvents({ from: days[0]!, to: days[days.length - 1]! })),
    quiet<{ id: string; label: string | null; color: string | null }[]>(session.profiles()),
    quiet<MealSittingDto[]>(session.pageMeals({ from: dinnerDay, to: dinnerDay })),
  ]);
  // Every way out of this page says what was on it, so Back and View Calendar return to it.
  const from = fromCalendar(view, date === today ? "" : date, wanted);
  const add = `/app/add?${date > today ? `date=${date}&` : ""}${from}`;
  // The connection checks are Home's; here they run only when the calendar can't be read, to say why.
  if (events === null) return draw(503, `${await attentionStrip(env)}<p class="error">The calendar couldn't be read right now.</p><a class="btn main" href="${to(view, date)}">Try Again</a>`, add);

  // Colours are a nicety: if the people can't be read, the initials fall back to grey and the calendar still shows.
  const colours = new Map<string, string>();
  for (const p of profiles ?? []) if (typeof p.color === "string") colours.set(p.id, p.color);
  const people: Person[] = (profiles ?? [])
    .filter((p) => typeof p.label === "string" && p.label.trim() !== "" && !NOT_PEOPLE.has(p.label.trim().toLowerCase()))
    .map((p) => ({ id: p.id, name: p.label!.trim(), color: typeof p.color === "string" && HEX.test(p.color) ? p.color : "#8a8f98" }));
  const person = people[wanted - 1];

  const nowLocal = toLocalIso(Date.now(), tz).slice(0, 16);
  const byDay = new Map<string, { e: EventDto; from: string; past: boolean }[]>(days.map((d) => [d, []]));
  for (const e of events) {
    if (person && !e.profileIds.includes(person.id)) continue;
    const c = covers(e, tz);
    if (!c) continue;
    const end = e.allDay ? null : Date.parse(e.end ?? e.start ?? "");
    const past = e.allDay ? c.to < today : end !== null && !Number.isNaN(end) && toLocalIso(end, tz).slice(0, 16) <= nowLocal;
    for (const [d, list] of byDay) if (d >= c.from && d <= c.to) list.push({ e, from: c.from, past });
  }
  for (const list of byDay.values()) list.sort((a, b) => dayOrder(a.e, b.e));

  // Tonight's dinner, as the wall pins it: the meal, the way to plan one, or nothing when meals can't be read.
  const dinner = (d: string): string => {
    if (d !== dinnerDay || meals === null) return "";
    const dinners = meals.filter((m) => m.dates.includes(d) && (m.category ?? "").toLowerCase() === "dinner");
    if (dinners.length) return dinnerRows(dinners, d, from, () => "Dinner");
    return d < today ? "" : `<a class="ev plan dinner" href="/app/meal-plan/add?date=${d}&amp;kind=Dinner"><span class="none">Dinner: nothing planned</span><b>Plan</b></a>`;
  };
  const dayList = (d: string): string => {
    const rows = byDay.get(d)!.map((r) => eventRow(r.e, r.from, colours, from, r.past)).join("");
    const nothing = person ? `Nothing for ${escape(person.name)}` : "Nothing planned";
    const empty = rows ? "" : d < today ? `<p class="note">${nothing}.</p>` : `<a class="ev plan" href="/app/add?date=${d}&amp;${escape(from)}"><span class="none">${nothing}</span><b>Add</b></a>`;
    const words = dayWords(d);
    return `<p class="day${d === today ? " now" : ""}" id="day-${d}">${d === today ? `<b>Today, ${words}</b>` : words}</p>${rows}${empty}${dinner(d)}`;
  };

  const seg = `<nav class="seg views" aria-label="View">${VIEWS.map(([v, name]) => `<a class="seg-btn" href="${to(v, v === "list" && date < today ? today : date)}"${v === view ? ` aria-current="true"` : ""}>${name}</a>`).join("")}</nav>`;
  // The button says whose events are showing, so a filter left on is never a surprise.
  const on = person ? wanted : 0;
  const whose = [{ name: "Everyone", color: "" }, ...people];
  const dot = (p: { color: string }): string => (p.color ? `<i style="--c:${p.color}"></i>` : "");
  const now = whose[on]!;
  const filter =
    people.length > 1
      ? `<button type="button" class="chip filter${on ? " on" : ""}" popovertarget="whose" aria-label="Whose events: ${escape(now.name)}">${dot(now)}<span>${escape(now.name)}</span></button>` +
        `<div popover id="whose" class="sheet" role="dialog" aria-labelledby="whose-h"><h2 id="whose-h">Show events for</h2><ul class="list">${whose
          .map((p, i) => `<li><a class="item" href="${to(view, date, i)}"${i === on ? ` aria-current="true"` : ""}>${dot(p)}<span class="item-text"><span class="item-name">${escape(p.name)}</span></span></a></li>`)
          .join("")}</ul><button type="button" class="btn" popovertarget="whose" popovertargetaction="hide">Cancel</button></div>`
      : "";
  const pick = `<div class="pick-row">${seg}${filter}</div>`;
  const lost = wanted && !person ? `<p class="note">Showing everyone. That person couldn't be found just now.</p>` : "";

  const step = (n: number): string => (view === "month" ? monthFrom(date, n) : addDays(date, n * (view === "week" ? 7 : LIST_DAYS)));
  const land = (d: string): string => (view === "month" && d.slice(0, 7) === today.slice(0, 7) ? today : d);
  const inReach = (d: string): boolean => d >= addDays(today, -FAR) && d <= addDays(today, FAR);
  if (view === "list") {
    const next = step(1);
    const more = inReach(next) ? `<a class="btn" href="${to("list", next)}">Next Two Weeks</a>` : "";
    return draw(200, pick + lost + days.map(dayList).join("") + more + (date === today ? "" : `<a class="btn" href="${to("list", today)}">Back to Today</a>`), add);
  }

  const turn = (n: number, name: string): string => {
    const d = land(step(n));
    return inReach(d) ? `<a class="${n > 0 ? "fwd" : "bwd"}" href="${to(view, d)}" aria-label="${name}">${icon("back")}</a>` : "";
  };
  const what = view === "month" ? "month" : "week";
  const title = view === "month" || days[0]!.slice(0, 7) === days[6]!.slice(0, 7) ? monthWords(date, today) : `${monthWords(days[0]!, today)} and ${monthWords(days[6]!, today)}`;
  const cell = (d: string): string => {
    const list = byDay.get(d)!;
    // One dot for each person with something that day, not one an event.
    const ids = person ? (list.length ? [person.id] : []) : [...new Set(list.flatMap((r) => (r.e.profileIds.length ? r.e.profileIds : [""])))];
    const colors = [...new Set(ids.map((id) => (HEX.test(colours.get(id) ?? "") ? colours.get(id)! : "#8a8f98")))].slice(0, MAX_DOTS);
    const cls = `cell${d === today ? " now" : ""}${view === "month" && d.slice(0, 7) !== date.slice(0, 7) ? " out" : ""}`;
    const words = `${d === today ? "Today, " : ""}${dayWords(d)}, ${list.length === 0 ? "nothing planned" : `${list.length} event${list.length === 1 ? "" : "s"}`}`;
    return `<a class="${cls}" href="${to(view, d)}" aria-label="${words}"${d === date ? ` aria-current="date"` : ""}><span class="n">${Number(d.slice(8))}</span><span class="dots">${colors.map((c) => `<i style="--c:${c}"></i>`).join("")}</span></a>`;
  };
  const grid = `<div class="grid">${["S", "M", "T", "W", "T", "F", "S"].map((w) => `<span class="wd" aria-hidden="true">${w}</span>`).join("")}${days.map(cell).join("")}</div>`;
  const back = date === today ? "" : `<a href="${to(view, today)}">Today</a>`;
  return draw(200, `${pick}${lost}<div class="turn">${turn(-1, `Previous ${what}`)}<h2>${title}</h2>${back}${turn(1, `Next ${what}`)}</div>${grid}${dayList(date)}`, add);
}
