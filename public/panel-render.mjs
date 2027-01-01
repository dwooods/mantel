/**
 * Pure functions for the panel: no DOM, no network. They turn the week and the settings into
 * HTML strings, so they can be tested without a browser.
 *
 * The rule that matters most: event titles, locations, meal names and profile names are typed
 * by the family (or come from a calendar feed) and are untrusted. Every one goes through esc()
 * and none is ever used as markup, a URL or a style. A colour is used only if it is six-digit hex.
 */

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" };

/** Text safe to place in HTML text or a quoted attribute. */
export function esc(value) {
  return String(value ?? "").replace(/[&<>"'`]/g, (c) => ESC[c]);
}

const HEX = /^#[0-9a-fA-F]{6}$/;
/** Colour for events on Mantel's own calendar, which carry no person. */
export const MANTEL_COLOR = "#5b7c99";
const NO_COLOR = "#8a8f98";

/** A colour safe to put in a style attribute, or null. */
export function safeColor(value) {
  return typeof value === "string" && HEX.test(value) ? value.toLowerCase() : null;
}

const INK_DARK = "#1d2129";
const INK_LIGHT = "#ffffff";
const channel = (n) => { const c = n / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };

/**
 * The text colour for a badge filled with `hex`: dark or white, whichever has more contrast
 * (WCAG relative luminance). Anything that is not six-digit hex gets white, the old default.
 * Only ever one of two fixed strings, so it is safe in a style attribute.
 */
export function inkOn(hex) {
  const c = safeColor(hex);
  if (!c) return INK_LIGHT;
  const l = 0.2126 * channel(parseInt(c.slice(1, 3), 16)) + 0.7152 * channel(parseInt(c.slice(3, 5), 16)) + 0.0722 * channel(parseInt(c.slice(5, 7), 16));
  const dark = (l + 0.05) / ((0.0155 + 0.05));
  const light = 1.05 / (l + 0.05);
  return dark > light ? INK_DARK : INK_LIGHT;
}

/**
 * Whether the slideshow is the clean one: a photo touched on the Photos page, which shows the
 * photo and nothing else. The idle screensaver keeps its clock, weather and coming events.
 */
export function cleanShow(mode, manualShow) {
  return mode === "show" && manualShow === true;
}

/** The colour an event is drawn in: its first person's, or a fixed one. */
export function colorFor(event, profiles) {
  if (Array.isArray(event.tags)) {
    // A person's colour first, then a label's, as on the card.
    for (const person of [true, false]) {
      for (const t of event.tags) {
        const c = safeColor(t && t.color);
        if (c && (t.person === true) === person) return c;
      }
    }
    return event.tags.length === 0 && event.source === "google" && event.editable === true ? MANTEL_COLOR : NO_COLOR;
  }
  const names = Array.isArray(event.profiles) ? event.profiles : [];
  for (const name of names) {
    const p = (profiles || []).find((x) => x.label === name);
    const c = p && safeColor(p.color);
    if (c) return c;
  }
  if (names.length === 0 && event.source === "google" && event.editable === true) return MANTEL_COLOR;
  return NO_COLOR;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** "2026-11-15" plus n days, by the calendar (no clock, so no daylight-saving slips). */
export function addDays(ymd, n) {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** 0 for Sunday to 6 for Saturday. */
export function dayOfWeek(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** The seven dates of the week that holds `today`, offset by whole weeks. */
export function weekDays(today, weekStart, offsetWeeks = 0) {
  // "today": a rolling week, today and the next six days.
  const back = weekStart === "today" ? 0 : (dayOfWeek(today) - (weekStart === "monday" ? 1 : 0) + 7) % 7;
  const start = addDays(today, -back + 7 * offsetWeeks);
  return Array.from({ length: 7 }, (_v, i) => addDays(start, i));
}

/** The household's calendar date of an instant, or the date written in the text when no zone is known. */
export function localDate(iso, tz) {
  if (typeof iso !== "string") return null;
  const t = Date.parse(iso);
  if (tz && !Number.isNaN(t)) {
    try {
      return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
    } catch {
      // Unknown zone: fall through to the text.
    }
  }
  const head = iso.slice(0, 10);
  return DATE.test(head) ? head : null;
}

/** "6p", "6:30p", "11a". Empty when the time cannot be read. */
export function timeLabel(iso, tz) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  let parts;
  try {
    parts = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz || undefined }).formatToParts(new Date(t));
  } catch {
    parts = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(new Date(t));
  }
  const get = (type) => (parts.find((p) => p.type === type) || {}).value || "";
  const minute = get("minute");
  return get("hour") + (minute === "00" ? "" : ":" + minute) + (get("dayPeriod").toLowerCase().startsWith("p") ? "p" : "a");
}

/**
 * The events to draw on one date, all-day first, then by start time.
 * An all-day event covers every date from its start up to, not including, its end.
 */
export function eventsOn(events, date, tz) {
  const out = [];
  for (const e of events || []) {
    const start = localDate(e.start, tz);
    if (!start) continue;
    if (e.allDay) {
      const end = localDate(e.end, tz);
      const last = end && end > start ? addDays(end, -1) : start;
      if (date >= start && date <= last) out.push(e);
    } else if (start === date) {
      out.push(e);
    }
  }
  return out.sort((a, b) => (a.allDay === b.allDay ? Date.parse(a.start) - Date.parse(b.start) : a.allDay ? -1 : 1));
}

/** The four kinds of meal, in the order a day runs, each with its fixed colour. */
export const MEAL_KINDS = [
  { key: "breakfast", label: "Breakfast", color: "#d9573f" },
  { key: "lunch", label: "Lunch", color: "#3f9aa1" },
  { key: "dinner", label: "Dinner", color: "#dc8f2e" },
  { key: "snack", label: "Snack", color: "#a9682a" },
];
const OTHER_MEAL = { key: "other", label: "Meal", color: "#8a8f98" };
/** The order of the Meal times settings: the order the day runs in. */
const MEAL_TIME_KINDS = ["breakfast", "lunch", "snack", "dinner"].map((k) => MEAL_KINDS.find((x) => x.key === k));

/** Which kind a meal is, from its category text. Anything unknown is "other". */
export function mealKind(meal) {
  const c = String((meal && meal.category) || "").trim().toLowerCase();
  return MEAL_KINDS.find((k) => k.key === c) || OTHER_MEAL;
}

/**
 * Meals for one date, in the day's order. `shown` says which kinds to keep ({dinner: true, ...});
 * a meal of an unknown kind is kept only when `keepOther` is set. Two people can have two
 * dinners on one night; both are kept.
 */
export function mealsOn(meals, date, shown, keepOther = false) {
  const order = (m) => { const i = MEAL_KINDS.indexOf(mealKind(m)); return i < 0 ? MEAL_KINDS.length : i; };
  return (meals || [])
    .filter((m) => Array.isArray(m.dates) && m.dates.includes(date))
    .filter((m) => { const k = mealKind(m); return k === OTHER_MEAL ? keepOther : !shown || shown[k.key] === true; })
    .map((m, i) => ({ m, i }))
    .sort((x, y) => order(x.m) - order(y.m) || x.i - y.i)
    .map((x) => x.m);
}

/**
 * A meal on the Meals screen: an outlined card in its kind's colour (ours, never the family's text), as a button that opens the meal sheet at that meal. It names
 * the day and the meal's place in the sheet's list (every kind, in the day's order), not in what the
 * screen's filter shows.
 */
function mealOpenCard(data, date, m) {
  const k = mealKind(m);
  const at = mealsForSheet(data, date).indexOf(m);
  return `<li><button type="button" class="dinner meal-open" style="--mc:${k.color}" data-meal-open="${date}" data-meal-at="${at}" aria-label="Open ${esc(m.title)}, ${k.label}"><span class="dinner-title">${esc(m.title)}</span><span class="dinner-tag">${k.label}</span></button></li>`;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayName = (ymd) => WEEKDAYS[dayOfWeek(ymd)];
const dayNum = (ymd) => Number(ymd.slice(8, 10));
const monthDay = (ymd) => MONTHS[Number(ymd.slice(5, 7)) - 1] + " " + dayNum(ymd);
/** A short range: "Nov 15 – 21", or "Nov 29 – Dec 5" across months (it fits the header). */
const shortRange = (a, b) => `${monthDay(a)} – ${a.slice(5, 7) === b.slice(5, 7) ? dayNum(b) : monthDay(b)}`;

/** Cards that fit in a day tile on a 16:9 screen, dinners included, at each text size. */
// Fewer, larger rows since the design review (2026-11-18): readable at a distance beats more rows.
const MAX_ROWS = { small: 6, medium: 5, large: 4 };

/**
 * Which events a full day shows, with one row kept for a note of what is hidden. Today drops what is
 * already over first (earliest first, counted as `earlier`), so what is still to come stays visible,
 * then cuts from the end (`more`). Other days show the earliest. Rubric tracker row 4 (2026-12-01):
 * before, the dropped earlier events were counted in "+N more" at the bottom, which read as later ones.
 */
export function fitEvents(events, room, isToday, now) {
  if (events.length <= room) return { shown: events, more: 0, earlier: 0 };
  const keep = Math.max(room - 1, 0);
  let list = events;
  if (isToday) {
    const over = (e) => !e.allDay && Date.parse(e.end || e.start) < now;
    let drop = events.length - keep;
    list = events.filter((e) => !(drop > 0 && over(e) && drop--));
  }
  const shown = list.slice(0, keep);
  return { shown, more: list.length - shown.length, earlier: events.length - list.length };
}

/**
 * The one note for a day's hidden events: "+N more" at the bottom when only later ones are hidden,
 * "+N earlier" at the top when only ones already over are, and "+N earlier · +M more" at the bottom
 * when both are. Null when nothing is hidden.
 */
export function hiddenNote(earlier, more) {
  if (earlier > 0 && more > 0) return { top: false, text: `+${earlier} earlier \u00b7 +${more} more` };
  if (earlier > 0) return { top: true, text: `+${earlier} earlier` };
  if (more > 0) return { top: false, text: `+${more} more` };
  return null;
}

/**
 * Today's cards after the page measures them (the week grid's `fitDays`): which to keep so the list fits
 * `room` with one note row of `labelHeight` once anything is hidden. Three steps, each only while the list
 * still does not fit:
 *   1. hide what is over, earliest first (counted in `earlier`);
 *   2. turn events still to come into one-line rows (`compact`), the latest first, never the next one:
 *      it stays a full card under the now line (UI review F1, 2026-12-02: at 7:45 AM today showed two
 *      cards and "+4 more" with room to spare, hiding the whole afternoon);
 *   3. cut from the end (counted in `more`).
 * `compactHeights` are each card's height as a one-line row (the same as `heights` when not measured).
 * `had` carries the counts the drawing already hid.
 */
export function todayCardsThatFit(heights, over, room, labelHeight, had = { earlier: 0, more: 0 }, compactHeights = heights) {
  const kept = heights.map(() => true);
  const compact = heights.map(() => false);
  let earlier = had.earlier || 0;
  let more = had.more || 0;
  const used = () =>
    heights.reduce((a, h, i) => a + (kept[i] ? (compact[i] ? compactHeights[i] : h) : 0), 0) + (earlier + more > 0 ? labelHeight : 0);
  const idx = heights.map((_h, i) => i);
  const toCome = idx.filter((i) => !over[i]);
  for (const i of idx.filter((i) => over[i])) {
    if (used() <= room) break;
    kept[i] = false;
    earlier++;
  }
  for (const i of toCome.slice(1).reverse()) {
    if (used() <= room) break;
    compact[i] = true;
  }
  for (const i of toCome.slice().reverse()) {
    if (used() <= room) break;
    kept[i] = false;
    more++;
  }
  return { kept, compact: compact.map((c, i) => c && kept[i]), earlier, more };
}

/** How strongly a person's colour fills an event card. The rest is white, so dark text stays readable. */
const TINT = 62;
const tint = (hex) => `color-mix(in srgb, ${hex} ${TINT}%, #fff)`;

/**
 * The people on an event, each with a safe colour and an initial, in the event's own order.
 * Names come from the family, so the initial is escaped where it is used.
 */
export function peopleOn(event, profiles) {
  const initial = (name) => (Array.from(String(name).trim())[0] || "?").toUpperCase();
  // The Worker sends each person and label with its own colour, matched by id on its side.
  if (Array.isArray(event.tags)) {
    return event.tags.slice(0, 4).map((t) => {
      const color = safeColor(t && t.color) || NO_COLOR;
      return { initial: initial(t && t.label), color, ink: inkOn(color) };
    });
  }
  // An older Worker: names only, and colours for people only.
  const names = [...(Array.isArray(event.profiles) ? event.profiles : []), ...(Array.isArray(event.labels) ? event.labels : [])];
  return names.slice(0, 4).map((name) => {
    const p = (profiles || []).find((x) => x.label === name);
    const color = (p && safeColor(p.color)) || NO_COLOR;
    return { initial: (Array.from(String(name).trim())[0] || "?").toUpperCase(), color, ink: inkOn(color) };
  });
}

/**
 * Whether a person is on an event, by name (people are matched by name, never by id). Labels (a school, a
 * team feed) are not people and never count. Both Worker shapes: `tags` with `person`, or bare `profiles`.
 */
export function eventIsFor(event, name) {
  if (typeof name !== "string" || !name) return false;
  if (Array.isArray(event.tags)) return event.tags.some((t) => t && t.person === true && t.label === name);
  return Array.isArray(event.profiles) && event.profiles.includes(name);
}

/** The people the wall can show one at a time: Skylight's people with a name, each once, in Skylight's order. */
export function personChoices(data) {
  const items = data && data.profiles && Array.isArray(data.profiles.items) ? data.profiles.items : [];
  const seen = new Set();
  const out = [];
  for (const p of items) {
    const label = p && typeof p.label === "string" ? p.label.trim() : "";
    if (!label || seen.has(label)) continue;
    seen.add(label);
    out.push({ label, color: safeColor(p.color) || NO_COLOR });
  }
  return out;
}

const initialOf = (name) => (Array.from(String(name).trim())[0] || "?").toUpperCase();

/** The chosen person if Skylight still lists them, else null (Everyone). */
export function personShown(data, chosen) {
  return typeof chosen === "string" && personChoices(data).some((p) => p.label === chosen) ? chosen : null;
}

/**
 * One person's view (David, 2026-12-03: "tap a person, see only their day"): the same reading with only the
 * events that person is on. Meals are not filtered: dinner always shows (David, 2026-12-02). Null person = everyone.
 */
export function forPerson(data, person) {
  if (!data || !person || !data.events || !Array.isArray(data.events.items)) return data;
  return { ...data, events: { ...data.events, items: data.events.items.filter((e) => eventIsFor(e, person)) } };
}

/**
 * The row under the header on Calendar (ux-standards section 2: filters go there): Everyone, then a chip per
 * person with their colour and initial, as on the event cards (so a name cut short by a crowded row still
 * reads). One at a time; the chosen one is filled with the accent. Names are family text,
 * escaped. Nothing when there is no one to choose between.
 */
export function whoRow(data, chosen) {
  const people = personChoices(data);
  if (people.length < 2) return "";
  const on = personShown(data, chosen);
  const all = `<button type="button" class="chip" data-person-all aria-pressed="${on === null}">Everyone</button>`;
  const chips = people
    .map((p) => `<button type="button" class="chip chip-person" data-person="${esc(p.label)}" aria-pressed="${on === p.label}"><b class="pdot" style="--c:${p.color};--t:${inkOn(p.color)}" aria-hidden="true">${esc(initialOf(p.label))}</b><span class="chip-name">${esc(p.label)}</span></button>`)
    .join("");
  return `<div class="who-row" role="group" aria-label="Whose calendar">${all}${chips}</div>`;
}

/**
 * The colours on a card, the person's first: a person's colour fills the card, and a label (a
 * school, a team feed) never takes more than the edge (design review, 2026-11-18). Only colours
 * that passed safeColor().
 */
function cardColors(event, profiles) {
  const people = peopleOn(event, profiles);
  const tags = Array.isArray(event.tags) ? event.tags.slice(0, 4) : null;
  const isPerson = (i) => (tags ? tags[i] && tags[i].person === true : i < (Array.isArray(event.profiles) ? event.profiles.length : 0));
  const ordered = [...people.map((p, i) => ({ p, i })).filter(({ i }) => isPerson(i)), ...people.map((p, i) => ({ p, i })).filter(({ i }) => !isPerson(i))];
  return [...new Set(ordered.map(({ p }) => p.color).filter((c) => c !== NO_COLOR))];
}

/** The fill for an event card: one colour, always. Safe in a style attribute. */
export function fillFor(event, profiles) {
  const colors = cardColors(event, profiles);
  return tint(colors.length ? colors[0] : colorFor(event, profiles));
}

/** The card's edge: the second colour on it (another person, or a label), or null. */
export function edgeFor(event, profiles) {
  const colors = cardColors(event, profiles);
  return colors.length > 1 ? colors[1] : null;
}

/** "3:15 - 4:15 PM", "11 AM - 1 PM", "6 PM" when there is no end. Empty when the start cannot be read. */
export function timeRange(event, tz) {
  const part = (iso) => {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return null;
    let parts;
    try {
      parts = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz || undefined }).formatToParts(new Date(t));
    } catch {
      parts = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(new Date(t));
    }
    const get = (type) => (parts.find((x) => x.type === type) || {}).value || "";
    return { clock: get("hour") + (get("minute") === "00" ? "" : ":" + get("minute")), period: get("dayPeriod").toUpperCase() };
  };
  const a = part(event.start);
  if (!a) return "";
  const b = event.end && event.end !== event.start ? part(event.end) : null;
  if (!b) return `${a.clock} ${a.period}`;
  return a.period === b.period ? `${a.clock} \u2013 ${b.clock} ${b.period}` : `${a.clock} ${a.period} \u2013 ${b.clock} ${b.period}`;
}

function eventCard(e, data, opts) {
  const ended = !e.allDay && Date.parse(e.end || e.start) < opts.now;
  const past = opts.dimPast && ended;
  const pastDay = opts.dimPast && e.allDay && opts.date < data.today;
  const cls = ["ev", e.allDay ? "ev-allday" : "", past || pastDay ? "ev-past" : "", opts.next ? "ev-next" : ""].filter(Boolean).join(" ");
  // The now mark carries the time, drawn by the CSS from this attribute. Ours, but escaped anyway.
  const nowAttr = opts.next && opts.nowText ? ` data-now="${esc(opts.nowText)}"` : "";
  const when = e.allDay ? "All day" : timeRange(e, data.timezone);
  const who = peopleOn(e, data.profiles.items)
    .map((p) => `<i style="--c:${p.color};--t:${p.ink}">${esc(p.initial)}</i>`)
    .join("");
  const edge = edgeFor(e, data.profiles.items);
  const at = Date.parse(e.start);
  // data-ev: the start, so a tap opens this event in the day sheet (matched with the title there).
  return (
    `<li class="${cls}${edge ? " ev-edge" : ""}"${nowAttr}${Number.isNaN(at) ? "" : ` data-ev="${at}"`}${ended && opts.date === data.today ? ` data-over="1"` : ""} style="--bg:${fillFor(e, data.profiles.items)}${edge ? `;--edge:${edge}` : ""}"><span class="ev-title">${esc(e.title)}</span>` +
    `<span class="ev-when">${esc(when)}</span><span class="who">${who}</span></li>`
  );
}

// An empty day says "Nothing planned" in its body, the words Meals and the day sheet use (ux-standards
// section 10; rubric tracker row 14), so the header has no count for it.
const countLabel = (n) => (n === 0 ? "" : n === 1 ? "1 event" : `${n} events`);

/**
 * Each meal's mark: a drawn icon (white, on the kind's colour) and its name for a screen reader
 * (David, 2026-11-19: icons, not letters). Drawn, not emoji: the Pi may have no emoji font.
 */
const MEAL_DRAWINGS = {
  // A cup with steam.
  breakfast: "M5 10h11v4a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5zM16 11h1.5a2.5 2.5 0 0 1 0 5H16M8 3.5v3M11 3.5v3M14 3.5v3",
  // A burger seen from the side: bun, filling, bun (a triangle read as a warning sign).
  lunch: "M4 11a8 6 0 0 1 16 0zM3 14.5h18M4 17.5h16v.5a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 18z",
  // An apple with its stalk.
  snack: "M12 8c-3-2-7 0-7 5s3 8 5 8c1 0 1.5-.5 2-.5s1 .5 2 .5c2 0 5-3 5-8s-4-7-7-5zM12 8c0-2 1-3.5 3-4.5",
  // A knife and fork, as on the rail's Meals button.
  dinner: "M7 2v8a2 2 0 0 0 2 2v10M5 2v6M9 2v6M17 22V2c-2.5 1.5-3.5 4.5-3.5 8.5 0 1.5 1 2.5 3.5 2.5",
};
function mealMark(kind) {
  return `<b class="mk" data-kind="${kind.key}" style="--mc:${kind.color}" role="img" aria-label="${kind.label}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${MEAL_DRAWINGS[kind.key]}"/></svg></b>`;
}

/** Minutes since midnight in the household's zone (the Pi's own zone when none is known). */
export function minutesNow(now, tz) {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz || undefined }).formatToParts(new Date(now));
    const get = (t) => Number((parts.find((p) => p.type === t) || {}).value);
    return get("hour") * 60 + get("minute");
  } catch {
    const d = new Date(now);
    return d.getHours() * 60 + d.getMinutes();
  }
}

/** Until when (minutes since midnight) each kind is "the next meal" on today. Dinner always shows. */
const MEAL_UNTIL = { breakfast: 10 * 60, lunch: 14 * 60, snack: 16 * 60 + 30 };

/**
 * A day's meals on at most two lines (David, 2026-11-19): today shows the next meal by the clock
 * (breakfast until 10:00, lunch until 2:00, snack until 4:30), then dinner; every other day shows
 * dinner, or its first planned meal when no dinner is planned. Several meals of one kind (two
 * people, two dinners) share their line. Titles are family text, escaped; colours and letters
 * are ours.
 */
function mealsLine(meals, isToday, minutes, target = null) {
  if (!meals.length) return "";
  const dinners = meals.filter((m) => mealKind(m).key === "dinner");
  const others = meals.filter((m) => mealKind(m).key !== "dinner" && MEAL_UNTIL[mealKind(m).key] !== undefined);
  let nextKind = null;
  if (isToday) {
    const upcoming = others
      .filter((m) => minutes < MEAL_UNTIL[mealKind(m).key])
      .sort((a, b) => MEAL_UNTIL[mealKind(a).key] - MEAL_UNTIL[mealKind(b).key]);
    nextKind = upcoming.length ? mealKind(upcoming[0]).key : null;
  } else if (!dinners.length && others.length) {
    nextKind = mealKind(others[0]).key;
  }
  const rows = [];
  if (nextKind) {
    const k = MEAL_KINDS.find((x) => x.key === nextKind);
    const titles = others.filter((m) => mealKind(m).key === nextKind).map((m) => esc(m.title)).join(" · ");
    rows.push(`<div class="meal-row meal-next">${mealMark(k)}<span class="meal-text">${titles}</span></div>`);
  }
  // One kind of mark for every meal, dinner included.
  const dk = MEAL_KINDS.find((x) => x.key === "dinner");
  if (dinners.length) rows.push(`<div class="meal-row">${mealMark(dk)}<span class="meal-text">${dinners.map((m) => esc(m.title)).join(" · ")}</span></div>`);
  if (!rows.length) return "";
  // The rest of the day's planned meals (on today, only those still to come): "+N meals" at the
  // end of a line, so nobody takes a hidden lunch for no lunch (David, 2026-11-19).
  const hidden = (isToday ? others.filter((m) => minutes < MEAL_UNTIL[mealKind(m).key]) : others).filter((m) => mealKind(m).key !== nextKind).length;
  // On the top line when there are two, so dinner keeps the whole width (seen cut on the Pi).
  if (hidden > 0) rows[0] = rows[0].replace(/<\/div>$/, `<span class="meal-more">+${hidden} ${hidden === 1 ? "meal" : "meals"}</span></div>`);
  // Tapping the meals opens the meal sheet for this day.
  return `<div class="meals-line"${target ? ` data-meals="${target}"` : ""}>${rows.join("")}</div>`;
}

/** At most this many all-day strips; the rest are "+N all day". */
const MAX_ALLDAY = 2;

function dayCell(date, data, settings, now, wx = {}) {
  const size = MAX_ROWS[settings.textSize] || MAX_ROWS.medium;
  const events = eventsOn(data.events.items, date, data.timezone);
  const meals = mealsOn(data.meals.items, date, settings.calendarMeals || { dinner: true });
  const allDayAll = events.filter((e) => e.allDay);
  // Rows are for timed events only: all-day strips and the meals line have their own bands.
  // No day is cut by a row count: the page measures each one (`fitDay` in panel.mjs), turns later events
  // into one-line rows and only then cuts, so the room a row count would leave empty is used (today since
  // rubric tracker row 4, 2026-12-01; every day since UI review F1, 2026-12-02: Fri showed three cards and
  // "+4 more" over 80 px of empty space on the Pi).
  const timedAll = events.filter((e) => !e.allDay);
  const { shown, more, earlier } = fitEvents(timedAll, Math.max(size, timedAll.length), date === data.today, now);
  const weekend = dayOfWeek(date) === 0 || dayOfWeek(date) === 6;
  const cls = [
    "day",
    date === data.today ? "day-today" : "",
    date < data.today && settings.calendar.dimPast ? "day-past" : "",
    weekend && settings.calendar.shadeWeekends ? "day-weekend" : "",
  ].filter(Boolean).join(" ");
  const isToday = date === data.today;
  // The time now, in the household's zone, for today's now mark.
  const nowText = isToday ? clockAt(new Date(now).toISOString(), data.timezone) : "";
  const card = (e, next = false) => eventCard(e, data, { dimPast: settings.calendar.dimPast, now, date, next, nowText });
  // Top band: all-day events as thin strips.
  const strips = allDayAll
    .slice(0, MAX_ALLDAY)
    .map((e) => `<li class="allday" style="--bg:${fillFor(e, data.profiles.items)}"><span class="ev-title">${esc(e.title)}</span></li>`)
    .join("");
  const extraAllDay = allDayAll.length > MAX_ALLDAY ? `<li class="allday-more">+${allDayAll.length - MAX_ALLDAY} all day</li>` : "";
  const top = strips ? `<ul class="alldays">${strips}${extraAllDay}</ul>` : "";
  // Middle band: timed events, the only band that grows. Today: a mark on the first one still to come.
  const nowAt = date === data.today ? shown.findIndex((e) => Date.parse(e.end || e.start) > now) : -1;
  const timed = shown.map((e, i) => card(e, i === nowAt)).join("");
  // What did not fit: one note, at the top when it is only events already over (where they belong in time).
  const note = hiddenNote(earlier, more);
  const noteLi = note ? `<li class="ev-more${note.top ? " ev-earlier" : ""}">${note.text}</li>` : "";
  const before = note && note.top ? noteLi : "";
  const extra = note && !note.top ? noteLi : "";
  // Today with nothing left to come: the now line sits under the day's events, outside the list
  // the page trims to fit, so it is never hidden behind "+N more".
  const nowEnd = isToday && nowAt === -1 && more === 0 && nowText ? `<div class="now-end">${esc(nowText)}</div>` : "";
  return (
    // A tap on a day opens that day's sheet, where its events can be changed or deleted.
    `<button type="button" class="${cls}" data-day="${date}"><header class="day-head"><span class="day-name">${dayName(date)}</span>` +
    `<span class="day-num"${isToday ? ` aria-label="Today, ${dayNum(date)}"` : ""}>${dayNum(date)}</span>${wx[date] ? `<span class="day-wx">${weatherIcon(wx[date])}<span class="day-wx-hi" aria-hidden="true">${wx[date].highF}°</span></span>` : ""}<span class="day-count">${countLabel(events.length)}</span></header>` +
    `${top}<ul class="evs">${before}${timed}${extra}${events.length === 0 ? `<li class="ev-none">Nothing planned</li>` : ""}</ul>${nowEnd}${mealsLine(meals, isToday, isToday ? minutesNow(now, data.timezone) : 0, date)}</button>`
  );
}

/**
 * How long until just after the next minute starts, so the grid (and its now line) changes on the
 * minute like the header clock. Never zero: on the minute exactly it waits for the next one.
 */
export function msToNextMinute(now) {
  return 60_000 - (now % 60_000) + 50;
}

/**
 * Whether the wall should reload to pick up a deploy: the page's files changed since it loaded,
 * and nobody is in the middle of something (no sheet open, no touch in the last moments). Both
 * ids must look like ids; anything else means "not sure", which never reloads.
 */
export function shouldReload(loaded, current, busy) {
  const ok = (v) => typeof v === "string" && /^[0-9a-f]{12}$/.test(v);
  return ok(loaded) && ok(current) && loaded !== current && !busy;
}

/**
 * What the slideshow does when the screen changes mode (David, 2026-11-21). Going dark lets its
 * photos go: the 24-hour run showed memory on a flat plateau through sleep, and sleep used to stop
 * the slideshow but keep its last full-size photos and their blurred copies.
 */
export function photoStep(from, to) {
  if (from === to) return null;
  if (to === "show") return "start";
  if (to === "sleep") return "release";
  if (from === "show") return "stop";
  return null;
}

/**
 * What the wall page does about the real screen (David, 2026-11-27): dark means the screen is off, not a
 * black page. `status` is what the screen service on the Pi says ({power, wakes}), or null when it cannot
 * be reached (not installed, or down): then nothing is asked and the black page stays as before.
 * A wake the page has not seen yet (a touch, or the service's fail-safe) brings the panel back; otherwise
 * the screen is set to match the mode, and each sleep asks for off at least once.
 */
export function screenAction(mode, status, seenWakes, offSent = true) {
  if (!status || typeof status.wakes !== "number") return { wake: false, request: null };
  if (seenWakes !== null && status.wakes > seenWakes) return { wake: true, request: null };
  const want = mode === "sleep" ? "off" : "on";
  // Going dark asks for off once even when the screen already reads off (2026-12-03): while a Raspberry Pi
  // Connect viewer shares the screen, the lit screen reads "off", and only an off request lets the screen
  // service find that out and end the session (src/screen.ts). `offSent`: this sleep has already asked.
  if (want === "off" && status.power === "off" && !offSent) return { wake: false, request: "off" };
  return { wake: false, request: status.power === want ? null : want };
}

/**
 * The wakes count the page holds, given the service's answer. The first answer sets it: wakes before this
 * page loaded are not this page's to act on. A count lower than the one held means the service started
 * again by itself (2026-12-01): its count began again at 0, so the page's goes back to 0 too. Left as it
 * was, a touch would light the screen and the page, still holding the old higher count, would not see a
 * new wake and would turn the screen off again under the finger.
 */
export function screenSeen(seen, status) {
  if (!status || typeof status.wakes !== "number") return seen;
  if (seen === null) return status.wakes;
  return status.wakes < seen ? 0 : seen;
}

/**
 * A screen request that did not take is not sent again for this long (2026-12-01): asked every 5 seconds
 * for 83 minutes, the switching ended with the page's renderer dead and the wall white. The screen
 * service bounds its own retries too; this keeps the page from asking ~12 times a minute for nothing.
 */
export const SCREEN_RETRY_MS = 60_000;

/** Whether to send `request` now, given the last one sent ({request, at, ok}) or null. */
export function screenAskDue(last, request, now) {
  if (!last || last.request !== request || last.ok) return true;
  return !(now - last.at < SCREEN_RETRY_MS);
}

/** The mode a freshly loaded page starts in: dark in sleep hours, so a reload at night never lights the room. */
export function startMode(sleep, now) {
  return asleep(sleep, now) ? "sleep" : "panel";
}

/** The hour after which the page reloads itself once, the first time the screen is dark. */
export const NIGHTLY_RELOAD_HOUR = 3;

/**
 * Whether the page should reload itself now: a guard against memory growing over days in a browser
 * that never closes. Once a night, after 3 AM by the display's own clock, only while the screen is
 * dark and nobody is in the middle of something. A page loaded after this morning's 3 AM waits for
 * tomorrow's. Anything unreadable never reloads.
 */
export function nightlyReloadDue(loadedAt, now, mode, busy) {
  if (mode !== "sleep" || busy || !Number.isFinite(loadedAt) || !(now instanceof Date) || Number.isNaN(now.getTime())) return false;
  const mark = new Date(now.getFullYear(), now.getMonth(), now.getDate(), NIGHTLY_RELOAD_HOUR).getTime();
  return now.getTime() >= mark && loadedAt < mark;
}

/**
 * How far the wall may move from this week. Matches the Pi server's limits. 4 back and 8 ahead
 * (David, 2026-11-18); 52 ahead once the week picker could reach a date directly (David,
 * 2026-11-21: "12 months ahead, 4 weeks back").
 */
export const WEEKS_BACK = 4;
export const WEEKS_FORWARD = 52;

/**
 * Forget weeks the page read more than `keepMs` ago, except the one on screen and any still
 * loading, so a year of browsing does not stay in memory until the next reload.
 */
export function pruneWeeks(weeks, now, keepMs, shown) {
  // `shown` is one offset, or a list of them (the month view shows several readings at once).
  const keep = Array.isArray(shown) ? shown : [shown];
  for (const [offset, entry] of weeks) {
    if (!keep.includes(offset) && !entry.loading && now - entry.at > keepMs) weeks.delete(offset);
  }
}

/** A week offset kept inside the limits. */
export function clampWeek(n) {
  return Math.max(-WEEKS_BACK, Math.min(WEEKS_FORWARD, Math.trunc(Number(n) || 0)));
}

/** Weeks to move for a drag of dx, dy pixels: a long, mostly sideways drag; left is forward. */
export function swipeWeeks(dx, dy) {
  if (Math.abs(dx) < 80 || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}

/** How long the slideshow stays on a photo touched on the Photos screen, or swiped to (David, 2026-11-29). */
export const PHOTO_HOLD_MS = 20000;
/** A finger held still this long on a photo opens "Delete this photo?" (David, 2026-11-30); moving more than the slop makes it a swipe. */
export const LONG_PRESS_MS = 600;
export const LONG_PRESS_SLOP = 12;

/**
 * In the slideshow, what a touch was, decided when the finger lifts: "next" or "prev" for a swipe (the
 * calendar's rule: 80 px across, mostly sideways; right to left is next), otherwise "tap".
 */
export function showGesture(dx, dy) {
  const by = swipeWeeks(dx, dy);
  return by > 0 ? "next" : by < 0 ? "prev" : "tap";
}

/** Days since 1970 for a YYYY-MM-DD, for counting whole days between dates. */
const dayNumber = (ymd) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10))) / 86400000;

/** Which week, counted from this one, a day falls in (unclamped; negative is back). */
export function weekOffsetFor(today, weekStart, ymd) {
  const first = weekDays(today, weekStart, 0)[0];
  return Math.floor((dayNumber(ymd) - dayNumber(first)) / 7);
}

/**
 * Week / Month keeps the date you were looking at (David, 2026-12-04, 2:36 PM: swipe to next week, Month, Week).
 * Week to Month: the month most of the shown week is in (this month for this week). Month to Week: the week you
 * left, if the month was not moved meanwhile (`kept`); otherwise this week for this month, else the month's first
 * week that is mostly in it. Returns the new { weekOffset, monthOffset }, kept inside what the wall may read.
 */
export function calSwitch(today, weekStart, to, weekOffset, monthOffset, kept) {
  if (to === "month") {
    if (weekOffset === 0) return { weekOffset, monthOffset: 0 };
    const mid = weekDays(today, weekStart, weekOffset)[3];
    const m = monthsBetween(today.slice(0, 7), mid.slice(0, 7));
    return { weekOffset, monthOffset: monthReadable(today, weekStart, m) ? m : 0 };
  }
  if (kept && kept.monthOffset === monthOffset) return { weekOffset: clampWeek(kept.weekOffset), monthOffset };
  if (monthOffset === 0) return { weekOffset: 0, monthOffset };
  const first = `${addMonths(today.slice(0, 7), monthOffset)}-01`;
  let w = weekOffsetFor(today, weekStart, first);
  if (weekDays(today, weekStart, w)[3] < first) w += 1;
  return { weekOffset: clampWeek(w), monthOffset };
}

/** Whole months from one "2026-11" to another. */
function monthsBetween(a, b) {
  return (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));
}

/** The month the week picker opens on: the month of the shown week's first day. */
export function weekPickerMonth(today, weekStart, offset) {
  return weekDays(today, weekStart, offset)[0].slice(0, 7);
}

/**
 * Jump to a week (David, 2026-11-21): a month calendar where a day opens its week. Only days in
 * the weeks the wall may show (4 back, 52 ahead) can be tapped; each carries its week's offset.
 */
export function weekJumpPicker(today, weekStart, offset, ym) {
  const first = weekDays(today, weekStart, -WEEKS_BACK)[0];
  const last = weekDays(today, weekStart, WEEKS_FORWARD)[6];
  const shown = new Set(weekDays(today, weekStart, offset));
  const days = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
  const cells = Array.from({ length: dayOfWeek(`${ym}-01`) }, () => `<span></span>`);
  for (let d = 1; d <= days; d++) {
    const ymd = `${ym}-${String(d).padStart(2, "0")}`;
    const cls = "cal-day" + (shown.has(ymd) ? " in-week" : "") + (ymd === today ? " today" : "");
    const off = ymd >= first && ymd <= last ? "" : " disabled";
    cells.push(`<button type="button" class="${cls}" data-week-to="${weekOffsetFor(today, weekStart, ymd)}" data-ymd="${ymd}"${off}>${d}</button>`);
  }
  const back = ym <= first.slice(0, 7) ? " disabled" : "";
  const fwd = ym >= last.slice(0, 7) ? " disabled" : "";
  return (
    `<div class="picker week-picker"><div class="picker-head"><button type="button" class="btn" data-week-month="-1" aria-label="Month before"${back}>&lsaquo;</button>` +
    `<strong>${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}</strong><button type="button" class="btn" data-week-month="1" aria-label="Month after"${fwd}>&rsaquo;</button>` +
    `<button type="button" class="btn" data-week-pick="close">Close</button></div>` +
    `<div class="cal-grid">${WEEKDAYS.map((w) => `<span class="cal-dow">${w}</span>`).join("")}${cells.join("")}</div></div>`
  );
}

/**
 * The bar above the week: back, the week's dates, forward, and Today when away from this week.
 * The dates open the week picker; `pickerMonth` ("YYYY-MM") draws it open on that month.
 */
export function weekBar(today, weekStart, offset, pickerMonth = null) {
  const days = weekDays(today, weekStart, offset);
  const back = offset <= -WEEKS_BACK ? " disabled" : "";
  const fwd = offset >= WEEKS_FORWARD ? " disabled" : "";
  const open = typeof pickerMonth === "string" && /^\d{4}-\d{2}$/.test(pickerMonth);
  return (
    // The arrows and the dates are one joined control (rubric criterion 4, 2026-11-19).
    `<div class="week-bar"><div class="week-step"><button type="button" class="week-arrow" data-week="-1" aria-label="Week before"${back}>&lsaquo;</button>` +
    // Just the dates: the Today button already shows when the wall is away from this week.
    `<button type="button" class="week-range" data-week-pick="open" aria-label="Pick a week" aria-expanded="${open}">${shortRange(days[0], days[6])}</button>` +
    `<button type="button" class="week-arrow" data-week="1" aria-label="Week after"${fwd}>&rsaquo;</button></div>` +
    (offset === 0 ? "" : `<button type="button" class="btn" data-week="today">Today</button>`) +
    (open ? weekJumpPicker(today, weekStart, offset, pickerMonth) : "") +
    `</div>`
  );
}

/** The eighth tile: a short list of the week after the one shown, and the way forward to it. */
function nextWeekTile(data, settings, offset, wx = {}) {
  const days = weekDays(data.today, settings.calendar.weekStart, offset + 1);
  const items = [];
  for (const d of days) for (const e of eventsOn(data.events.items, d, data.timezone)) items.push({ d, e });
  const shown = items.slice(0, 8);
  // A day's weather on its first row only (David, 2026-11-27): late in the week most of the forecast
  // falls here. A day with no events has no row, so no icon.
  const rows = shown
    .map(({ d, e }, i) => {
      const icon = wx[d] && (i === 0 || shown[i - 1].d !== d) ? `<span class="nw-wx">${weatherIcon(wx[d])}</span>` : "";
      return `<li class="ev ev-compact" style="--bg:${fillFor(e, data.profiles.items)}"><span class="ev-day">${dayName(d)}</span><span class="ev-title">${esc(e.title)}</span>${icon}</li>`;
    })
    .join("");
  const more = items.length - shown.length;
  const label = offset === 0 ? "Next week" : offset === -1 ? (settings.calendar.weekStart === "today" ? "Next 7 days" : "This week") : "Week after";
  const empty = items.length === 0 ? `<li class="ev-none">Nothing yet</li>` : "";
  // At the last week the wall may show, the tile is a preview only.
  const go = offset < WEEKS_FORWARD ? ` data-week="1"` : ` disabled`;
  return (
    `<button type="button" class="day day-other"${go}><header class="day-head"><span class="day-name">${label}</span>` +
    `<span class="day-range">${shortRange(days[0], days[6])}</span></header>` +
    `<ul class="evs">${rows}${empty}${more > 0 ? `<li class="ev-more">+${more} more</li>` : ""}</ul></button>`
  );
}

/**
 * The calendar view: seven days and the next-week tile. `offset` is weeks from this one; `data`
 * must hold that week and the one after (the regular reading for 0, a week read on demand
 * otherwise). `true` is taken as 1, for older callers.
 */
export function renderCalendar(data, settings, now, offset = 0, wx = {}) {
  const at = offset === true ? 1 : clampWeek(offset);
  if (!data) return `<div class="empty">No calendar to show yet.</div>`;
  const days = weekDays(data.today, settings.calendar.weekStart, at);
  // This week, Sunday or Monday start: when every day in the top row is over, that row shrinks
  // to fit, so the days still to come get the height (David, 2026-11-19).
  const topPast = at === 0 && settings.calendar.weekStart !== "today" && settings.calendar.dimPast && days.slice(0, 4).every((d) => d < data.today);
  return `<div class="week${topPast ? " week-top-past" : ""}">${days.map((d) => dayCell(d, data, settings, now, wx)).join("")}${nextWeekTile(data, settings, at, wx)}</div>`;
}

/**
 * Weather icons in their own colours (David, 2026-11-27): the same drawings and colours as public/app.js
 * (a test keeps the two copies equal). Each part: [path, tone]; a tone is [fill, edge or null]. A filled
 * style, drawn here (not copied from any set): every kind the weather code can tell apart, and a moon
 * for "now" after dark (David, 2026-11-27 evening; the fog icon was three grey lines and did not read
 * as weather).
 */
export const WEATHER_ICONS = {
    clear: [["M12 7a5 5 0 1 0 0 10a5 5 0 0 0 0-10Z", "sun"], ["M11 1h2v3h-2zM11 20h2v3h-2zM1 11h3v2H1zM20 11h3v2h-3zM4.2 5.6l1.4-1.4 2.1 2.1-1.4 1.4zM16.3 17.7l1.4-1.4 2.1 2.1-1.4 1.4zM4.2 18.4l2.1-2.1 1.4 1.4-2.1 2.1zM16.3 6.3l2.1-2.1 1.4 1.4-2.1 2.1z", "sun"]],
    night: [["M10.98 4A8.5 8.5 0 1 0 18.27 16.91A7.65 7.65 0 0 1 10.98 4Z", "moon"]],
    partly: [["M4.7 8.5a4.3 4.3 0 1 0 8.6 0a4.3 4.3 0 1 0 -8.6 0Z", "sun"], ["M8.3 1.2h1.4v2.3h-1.4zM1.5 7.8h2.3v1.4H1.5zM3.6 4.5l1-1 1.7 1.7-1 1zM13.4 3.5l1 1-1.7 1.7-1-1zM3.6 12.5l1.7-1.7 1 1-1.7 1.7z", "sun"], ["M10.12 21A3.21 3.21 0 0 1 10 14.59A4.77 4.77 0 0 1 19.3 14.05A3.48 3.48 0 0 1 19.02 21Z", "cloud"]],
    nightPartly: [["M8.49 2.9A5.6 5.6 0 1 0 13.29 11.41A5.04 5.04 0 0 1 8.49 2.9Z", "moon"], ["M10.12 21A3.21 3.21 0 0 1 10 14.59A4.77 4.77 0 0 1 19.3 14.05A3.48 3.48 0 0 1 19.02 21Z", "cloud"]],
    cloudy: [["M6.75 19.5A4.08 4.08 0 0 1 6.59 11.34A6.07 6.07 0 0 1 18.43 10.65A4.43 4.43 0 0 1 18.07 19.5Z", "cloud"]],
    fog: [["M7.25 13.5A3.69 3.69 0 0 1 7.1 6.11A5.49 5.49 0 0 1 17.82 5.49A4.01 4.01 0 0 1 17.49 13.5Z", "cloud"], ["M3 16h18v1.8H3zM5 20h14v1.8H5z", "mist"]],
    drizzle: [["M7.25 14.5A3.69 3.69 0 0 1 7.1 7.11A5.49 5.49 0 0 1 17.82 6.49A4.01 4.01 0 0 1 17.49 14.5Z", "cloud"], ["M6.5 17.5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0ZM11 17.5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0ZM15.5 17.5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0ZM8.7 21.2a1 1 0 1 0 2 0a1 1 0 1 0 -2 0ZM13.2 21.2a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z", "drop"]],
    rain: [["M7.25 14.5A3.69 3.69 0 0 1 7.1 7.11A5.49 5.49 0 0 1 17.82 6.49A4.01 4.01 0 0 1 17.49 14.5Z", "cloud"], ["M8 16.5h1.3l-1.2 4.8h-1.3ZM12.5 16.5h1.3l-1.2 4.8h-1.3ZM17 16.5h1.3l-1.2 4.8h-1.3Z", "drop"]],
    heavy: [["M7.25 14.5A3.69 3.69 0 0 1 7.1 7.11A5.49 5.49 0 0 1 17.82 6.49A4.01 4.01 0 0 1 17.49 14.5Z", "cloud"], ["M6 16.3h1.2l-1.2 5.6h-1.2ZM9.5 16.3h1.2l-1.2 5.6h-1.2ZM13 16.3h1.2l-1.2 5.6h-1.2ZM16.5 16.3h1.2l-1.2 5.6h-1.2ZM20 16.3h1.2l-1.2 5.6h-1.2Z", "drop"]],
    sleet: [["M7.25 14.5A3.69 3.69 0 0 1 7.1 7.11A5.49 5.49 0 0 1 17.82 6.49A4.01 4.01 0 0 1 17.49 14.5Z", "cloud"], ["M8 16.5h1.3l-1.2 4.8h-1.3ZM16.5 16.5h1.3l-1.2 4.8h-1.3Z", "drop"], ["M11.82 21.1L12.57 21.1L12.57 16.9L11.82 16.9ZM10.19 19.73L10.57 20.37L14.21 18.27L13.83 17.63ZM10.57 17.63L10.19 18.27L13.83 20.37L14.21 19.73Z", "flake"]],
    snow: [["M7.25 14.5A3.69 3.69 0 0 1 7.1 7.11A5.49 5.49 0 0 1 17.82 6.49A4.01 4.01 0 0 1 17.49 14.5Z", "cloud"], ["M7.42 20.4L8.18 20.4L8.18 16.4L7.42 16.4ZM5.88 19.08L6.26 19.72L9.72 17.72L9.34 17.08ZM6.26 17.08L5.88 17.72L9.34 19.72L9.72 19.08ZM15.82 20.4L16.57 20.4L16.57 16.4L15.82 16.4ZM14.28 19.08L14.66 19.72L18.12 17.72L17.74 17.08ZM14.66 17.08L14.28 17.72L17.74 19.72L18.12 19.08ZM11.62 23.4L12.38 23.4L12.38 19.4L11.62 19.4ZM10.08 22.08L10.46 22.72L13.92 20.72L13.54 20.08ZM10.46 20.08L10.08 20.72L13.54 22.72L13.92 22.08Z", "flake"]],
    thunder: [["M7.25 14.5A3.69 3.69 0 0 1 7.1 7.11A5.49 5.49 0 0 1 17.82 6.49A4.01 4.01 0 0 1 17.49 14.5Z", "cloud"], ["M12.5 13.5l-3.6 5.3h2.6l-1.2 4.2 4.9-6.2h-2.7l1.7-3.3z", "bolt"]],
    hail: [["M7.25 14.5A3.69 3.69 0 0 1 7.1 7.11A5.49 5.49 0 0 1 17.82 6.49A4.01 4.01 0 0 1 17.49 14.5Z", "cloud"], ["M6 18a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0ZM10.5 20.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0ZM15 18a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0Z", "ice"]]
  };
export const WEATHER_TONES = {
    sun: ["#f5b301", "#a86400"],
    moon: ["#f6d55c", "#8a6a00"],
    cloud: ["#c9d0d8", "#6f7883"],
    drop: ["#2f7fd0", null],
    flake: ["#9cc8ee", "#2a6fb8"],
    ice: ["#dcebf8", "#2a6fb8"],
    bolt: ["#f5b301", "#a86400"],
    mist: ["#7d8690", null]
  };
const WEATHER_WORDS = { clear: "Sunny", night: "Clear", partly: "Partly cloudy", nightPartly: "Partly cloudy", cloudy: "Cloudy", fog: "Fog", drizzle: "Drizzle", rain: "Rain", heavy: "Heavy rain", sleet: "Sleet", snow: "Snow", thunder: "Thunderstorms", hail: "Hail" };

/**
 * Holiday touches on the Weather screen's icons (David, 2026-12-03: "special holiday icons"). Drawn here, fixed
 * markup, never family text. Every icon keeps its own drawing and colours; only a sun or a moon is dressed:
 * Christmas, New Year and Halloween put a hat on it, the others a small white-edged badge in its corner.
 * Decoration only: the icon's words for a screen reader do not change.
 */
const HAT_AT = {
  clear: "translate(12 7.6) scale(0.95)", partly: "translate(9 4.6) scale(0.78)",
  night: "translate(8.6 6.4) rotate(-28) scale(0.72)", nightPartly: "translate(6.2 3.6) rotate(-28) scale(0.55)",
};
const HATS = {
  christmas: '<path d="M-4.2 -0.6C-3 -5 0 -7.6 4.6 -7.2L4 -0.6Z" fill="#d32f2f" stroke="#7f1010" stroke-width="0.6" stroke-linejoin="round"/><rect x="-5" y="-1.4" width="10" height="2.4" rx="1.2" fill="#fff" stroke="#9aa0aa" stroke-width="0.5"/><circle cx="4.6" cy="-7.2" r="1.4" fill="#fff" stroke="#9aa0aa" stroke-width="0.5"/>',
  newyear: '<path d="M-3.6 0L0 -8.4L3.6 0Z" fill="#7b61d6" stroke="#3f2f8a" stroke-width="0.6" stroke-linejoin="round"/><path d="M-2.4 -2.6L2.4 -2.6M-1.3 -5.4L1.3 -5.4" stroke="#f2c230" stroke-width="0.9"/><circle cx="0" cy="-8.6" r="1.2" fill="#f2c230" stroke="#a07a10" stroke-width="0.5"/>',
  halloween: '<path d="M-5.6 0.2Q0 -1.4 5.6 0.2Q0 1.4 -5.6 0.2Z" fill="#3b2e4a" stroke="#1d1626" stroke-width="0.5"/><path d="M-3 -0.4L0.4 -8.6L1.6 -6.8L3 -0.4Z" fill="#3b2e4a" stroke="#1d1626" stroke-width="0.5" stroke-linejoin="round"/><path d="M-2.8 -1.4L2.8 -1.4" stroke="#f08a24" stroke-width="0.9"/>',
};
const BADGE_EDGE = 'stroke="#fff" stroke-width="1.1" paint-order="stroke" stroke-linejoin="round"';
const BADGES = {
  christmas: `<path d="M19.6 20.2C18 19.4 16.4 19.6 15.2 18.2C16.8 17.2 18.6 17.8 19.6 20.2Z" fill="#2f8a4a" ${BADGE_EDGE}/><path d="M19.6 20.2C21.2 19.4 22.8 19.6 23.6 18C22 17.2 20.4 17.8 19.6 20.2Z" fill="#2f8a4a" ${BADGE_EDGE}/><circle cx="18.9" cy="20.6" r="1.25" fill="#d93a32" ${BADGE_EDGE}/><circle cx="20.6" cy="21" r="1.25" fill="#d93a32" ${BADGE_EDGE}/>`,
  newyear: `<path d="M19.8 15.6L20.9 18.3L23.7 18.4L21.5 20.2L22.3 22.9L19.8 21.4L17.3 22.9L18.1 20.2L15.9 18.4L18.7 18.3Z" fill="#f2c230" ${BADGE_EDGE}/>`,
  valentines: `<path d="M19.8 23C19.2 22.4 16 20.4 16 18.3C16 16.6 18.4 16 19.8 17.8C21.2 16 23.6 16.6 23.6 18.3C23.6 20.4 20.4 22.4 19.8 23Z" fill="#e0405f" ${BADGE_EDGE}/>`,
  stpatricks: `<circle cx="19.8" cy="17.4" r="1.6" fill="#3aa055" ${BADGE_EDGE}/><circle cx="18.2" cy="19.8" r="1.6" fill="#3aa055" ${BADGE_EDGE}/><circle cx="21.4" cy="19.8" r="1.6" fill="#3aa055" ${BADGE_EDGE}/><path d="M19.8 19.4Q20.4 21.6 21.6 23" stroke="#1f6a35" stroke-width="0.8" fill="none"/>`,
  easter: `<path d="M19.8 15.8C22.2 15.8 23.2 19.4 22.8 21C22.4 22.6 21.2 23.4 19.8 23.4C18.4 23.4 17.2 22.6 16.8 21C16.4 19.4 17.4 15.8 19.8 15.8Z" fill="#f7a8bf" ${BADGE_EDGE}/><path d="M17 19.6Q18.4 18.8 19.8 19.6T22.6 19.6" stroke="#2a6fb8" stroke-width="0.8" fill="none"/>`,
  july4: `<path d="M19.8 15.6L20.9 18.3L23.7 18.4L21.5 20.2L22.3 22.9L19.8 21.4L17.3 22.9L18.1 20.2L15.9 18.4L18.7 18.3Z" fill="#3a6fc4" ${BADGE_EDGE}/><circle cx="19.8" cy="19.4" r="0.9" fill="#d93a32"/>`,
  thanksgiving: `<path d="M19.8 15.4L20.6 17.4L22.6 16.8L22 18.8L23.8 19.6L21.8 20.6L22.2 22.4L19.8 21.4L17.4 22.4L17.8 20.6L15.8 19.6L17.6 18.8L17 16.8L19 17.4Z" fill="#e0782a" ${BADGE_EDGE}/><path d="M19.8 21L19.8 23.6" stroke="#8a4210" stroke-width="0.8"/>`,
  halloween: `<ellipse cx="19.8" cy="20.2" rx="3.6" ry="2.9" fill="#ec8a2c" ${BADGE_EDGE}/><path d="M18.4 20.2Q19.8 18.8 21.2 20.2M17.8 19.8Q19.8 22.8 21.8 19.8" stroke="#b85b12" stroke-width="0.6" fill="none"/><path d="M19.8 17.4Q19.6 16.4 20.6 16" stroke="#4e6220" stroke-width="0.9" fill="none" stroke-linecap="round"/>`,
};

/** The holiday's touches for one icon kind: a hat on a sun or moon where the theme has one, then the badge. */
export function holidayAccent(theme, kind) {
  const key = theme && typeof theme === "object" ? theme.key : theme;
  // Sun and moon only (David, 2026-12-03, on the wall: "not sure we need the icons next to the cloud"): a hat
  // where the theme has one, otherwise its badge; a cloud, rain or snow icon stays as it is.
  if (!BADGES[key] || !HAT_AT[kind]) return "";
  return `<g class="wx-holiday">${HATS[key] ? `<g transform="${HAT_AT[kind]}">${HATS[key]}</g>` : BADGES[key]}</g>`;
}

/**
 * A day's weather as a small coloured icon, with its words for a screen reader; "" when there is none.
 * `theme` (the Weather screen only) adds that holiday's touches.
 */
export function weatherIcon(day, theme = null) {
  const parts = day && WEATHER_ICONS[day.kind];
  if (!parts) return "";
  const paths = parts
    .map(([d, tone]) => {
      const [fill, edge] = WEATHER_TONES[tone];
      return `<path d="${d}" fill="${fill}"${edge ? ` stroke="${edge}" stroke-width="0.9" stroke-linejoin="round"` : ""}/>`;
    })
    .join("");
  const hi = Number.isInteger(day.highF) ? `, high ${day.highF}°` : "";
  return `<svg class="wx" viewBox="0 0 24 24" role="img" aria-label="${WEATHER_WORDS[day.kind]}${hi}">${paths}${theme ? holidayAccent(theme, day.kind) : ""}</svg>`;
}

/**
 * Holiday themes (David, 2026-11-28): Christmas, Thanksgiving, Halloween, New Year, Valentine's, St. Patrick's,
 * Easter and July 4th, each for a few days up to its date. The art is emoji, drawn by the Noto Color Emoji
 * font the Pi already has (free: SIL Open Font License; nothing copied into the repo). Each theme also has two
 * pale tints for the background behind the cards (decorative colour: an exception to the UI standards, David
 * 2026-11-28). Fixed text only: nothing here comes from the family.
 */
export const THEMES = {
  thanksgiving: { label: "Thanksgiving", art: ["\u{1F983}", "\u{1F342}", "\u{1F967}"], tint: ["#fde7cf", "#f7e9c8"] },
  christmas: { label: "Christmas", art: ["\u{1F384}", "\u{1F381}", "\u2744\uFE0F"], tint: ["#dcefdc", "#f8dcdc"] },
  newyear: { label: "New Year", art: ["\u{1F389}", "\u{1F386}", "\u2728"], tint: ["#fff1c2", "#e6e0fa"] },
  valentines: { label: "Valentine's Day", art: ["\u2764\uFE0F", "\u{1F49D}", "\u{1F339}"], tint: ["#fbdde6", "#fde8ef"] },
  stpatricks: { label: "St. Patrick's Day", art: ["\u2618\uFE0F", "\u{1F340}", "\u{1F308}"], tint: ["#d9f0dc", "#e6f4d6"] },
  easter: { label: "Easter", art: ["\u{1F423}", "\u{1F337}", "\u{1F95A}"], tint: ["#f3e6fa", "#fff6c9"] },
  july4: { label: "Fourth of July", art: ["\u{1F386}", "\u{1F1FA}\u{1F1F8}", "\u2B50"], tint: ["#dde6fa", "#fadcdc"] },
  halloween: { label: "Halloween", art: ["\u{1F383}", "\u{1F47B}", "\u{1F987}"], tint: ["#fde2c8", "#ece0f5"] },
};

const dateOf = (y, m, d) => `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** Western Easter Sunday for a year (the anonymous Gregorian algorithm), as YYYY-MM-DD. */
export function easterDate(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return dateOf(year, month, day);
}

/** US Thanksgiving: the fourth Thursday of November. */
export function thanksgivingDate(year) {
  const first = new Date(Date.UTC(year, 10, 1)).getUTCDay();
  return dateOf(year, 11, 1 + ((4 - first + 7) % 7) + 21);
}

/**
 * The theme for a day (YYYY-MM-DD, the household's own date), or null. Earlier entries win where two
 * overlap (Thanksgiving over the start of Christmas; St. Patrick's over an early Easter).
 */
export function themeFor(today) {
  if (typeof today !== "string" || !DATE.test(today)) return null;
  const y = Number(today.slice(0, 4));
  const tg = thanksgivingDate(y), ea = easterDate(y);
  const ranges = [
    ["thanksgiving", addDays(tg, -3), addDays(tg, 3)],
    ["christmas", dateOf(y, 12, 1), dateOf(y, 12, 26)],
    ["newyear", dateOf(y, 12, 27), dateOf(y + 1, 1, 2)],
    ["newyear", dateOf(y - 1, 12, 27), dateOf(y, 1, 2)],
    ["valentines", dateOf(y, 2, 8), dateOf(y, 2, 14)],
    ["stpatricks", dateOf(y, 3, 12), dateOf(y, 3, 17)],
    ["easter", addDays(ea, -6), ea],
    ["july4", dateOf(y, 6, 28), dateOf(y, 7, 4)],
    ["halloween", dateOf(y, 10, 18), dateOf(y, 10, 31)],
  ];
  for (const [key, from, to] of ranges) if (today >= from && today <= to) return { key, ...THEMES[key] };
  return null;
}

/**
 * The holiday itself (David, 2026-12-03): the theme's key when `today` is the day, or null. Christmas Day,
 * New Year's Day, Valentine's Day, St. Patrick's Day, Easter Sunday, July 4th, Thanksgiving and Halloween.
 * On that day the Weather screen shows the theme's wide scene (`/themes/<key>-day.svg`).
 */
export function holidayDay(today) {
  if (typeof today !== "string" || !DATE.test(today)) return null;
  const y = Number(today.slice(0, 4));
  const days = { christmas: dateOf(y, 12, 25), newyear: dateOf(y, 1, 1), valentines: dateOf(y, 2, 14), stpatricks: dateOf(y, 3, 17), easter: easterDate(y), july4: dateOf(y, 7, 4), thanksgiving: thanksgivingDate(y), halloween: dateOf(y, 10, 31) };
  for (const [key, d] of Object.entries(days)) if (today === d) return key;
  return null;
}

/**
 * The seasons (David, 2026-12-04: decorations "for all seasons"): when no holiday theme is on, the side rail
 * shows the season's art instead, so it is never bare. Meteorological seasons (winter Dec to Feb, spring Mar to
 * May, summer Jun to Aug, fall Sep to Nov), by the household's own date. Rail art only: no tint, border or scene.
 * Emoji from the Noto font, fixed text only.
 */
export const SEASONS = {
  winter: { label: "Winter", art: ["\u26C4", "\u{1F9E3}", "\u2744\uFE0F"] },
  spring: { label: "Spring", art: ["\u{1F338}", "\u{1F98B}", "\u{1F331}"] },
  summer: { label: "Summer", art: ["\u2600\uFE0F", "\u{1F349}", "\u{1F30A}"] },
  fall: { label: "Fall", art: ["\u{1F341}", "\u{1F34E}", "\u{1F342}"] },
};

/** The season for a day (YYYY-MM-DD), or null for a bad date. */
export function seasonFor(today) {
  if (typeof today !== "string" || !DATE.test(today)) return null;
  const m = Number(today.slice(5, 7));
  const key = m === 12 || m <= 2 ? "winter" : m <= 5 ? "spring" : m <= 8 ? "summer" : "fall";
  return { key, ...SEASONS[key] };
}

/**
 * What the side rail shows on a day, on every screen (David, 2026-12-04: "i want this on all pages"): the
 * holiday theme's art while one is on, otherwise the season's.
 */
export function railDecor(today) {
  return themeFor(today) || seasonFor(today);
}

/** The theme's art for the side rail: its three pieces, one under another. Decorative only. */
export function themeRail(theme) {
  return theme ? theme.art.map((a) => `<span>${a}</span>`).join("") : "";
}

/** The forecast by date, from the Pi's weather reading; only well-formed days. */
export function weatherByDate(weather) {
  const out = {};
  for (const d of (weather && Array.isArray(weather.days) ? weather.days : [])) {
    if (d && typeof d.date === "string" && DATE.test(d.date) && WEATHER_ICONS[d.kind]) out[d.date] = d;
  }
  return out;
}

/**
 * The month view (David, 2026-11-27): the calendar month, as Skylight's Month. Rows are whole weeks,
 * Monday first when the week starts on Monday, Sunday first otherwise (a rolling "today" week makes no
 * sense as a month grid). `monthOffset` is months from this one.
 */
export function monthGrid(today, weekStart, monthOffset = 0) {
  const ym = addMonths(today.slice(0, 7), monthOffset);
  const first = `${ym}-01`;
  const days = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
  const last = `${ym}-${String(days).padStart(2, "0")}`;
  const startDow = weekStart === "monday" ? 1 : 0;
  let cur = addDays(first, -((dayOfWeek(first) - startDow + 7) % 7));
  const rows = [];
  while (cur <= last) {
    rows.push(Array.from({ length: 7 }, (_v, i) => addDays(cur, i)));
    cur = addDays(cur, 7);
  }
  return { ym, first, last, rows };
}

/**
 * The two-week readings the month needs, as week offsets for the Pi's /api/week/at (each covers that
 * week and the next), kept inside the weeks the wall may read. Empty when none of the month can be read.
 */
export function monthWindows(today, weekStart, grid) {
  const a = weekOffsetFor(today, weekStart, grid.rows[0][0]);
  const b = weekOffsetFor(today, weekStart, grid.rows[grid.rows.length - 1][6]);
  const out = [];
  for (let k = Math.max(a, -WEEKS_BACK); k <= Math.min(b, WEEKS_FORWARD); k += 2) out.push(k);
  if (out.length && out[out.length - 1] + 1 < Math.min(b, WEEKS_FORWARD)) out.push(Math.min(b, WEEKS_FORWARD));
  return out;
}

/**
 * Whether the wall may go to the month `monthOffset` from this one: every week of it must be readable
 * (4 weeks back to 53 ahead), so no month shows days as empty that were simply not read. This month is
 * always shown; its first row can reach 5 weeks back, and those days are marked as not read.
 */
export function monthReadable(today, weekStart, monthOffset) {
  if (monthOffset === 0) return true;
  const g = monthGrid(today, weekStart, monthOffset);
  const a = weekOffsetFor(today, weekStart, g.rows[0][0]);
  const b = weekOffsetFor(today, weekStart, g.rows[g.rows.length - 1][6]);
  return a >= -WEEKS_BACK && b <= WEEKS_FORWARD + 1;
}

/** The first and last dates the month's readings cover. */
function readRange(today, weekStart, grid) {
  const w = monthWindows(today, weekStart, grid);
  if (!w.length) return null;
  return { from: weekDays(today, weekStart, w[0])[0], to: weekDays(today, weekStart, w[w.length - 1] + 1)[6] };
}

/**
 * One week's data from several readings: events and meals from all of them, each once (an event that
 * runs across two readings comes in both). The first reading gives today, the zone and the people.
 */
export function mergeReadings(list, fresh = null) {
  // `fresh` ({ data, from, to }): the wall's own reading of this week and next, read every 5 minutes.
  // Inside its dates it is the only source, so an event changed in Skylight shows once, as it is now,
  // however old the month's other readings are (David, 2026-11-27: those are read less often).
  const freshData = fresh && fresh.data && fresh.data.events && fresh.data.meals ? fresh.data : null;
  const datas = [freshData, ...list].filter((d) => d && d.events && d.meals);
  if (!datas.length) return null;
  const tz = datas[0].timezone;
  const inFresh = (from, to) => freshData && !(to < fresh.from || from > fresh.to);
  const seen = new Set();
  const once = (key) => (seen.has(key) ? false : (seen.add(key), true));
  const events = [];
  const meals = [];
  for (const d of datas) {
    const own = d === freshData;
    for (const e of d.events.items || []) {
      if (!own) {
        const s = localDate(e.start, tz);
        if (s && inFresh(s, e.allDay ? lastDay(e, tz) : s)) continue;
      }
      if (once(`e|${e.id}|${e.start}|${e.end}|${e.title}`)) events.push(e);
    }
    for (const m of d.meals.items || []) {
      const dates = own ? m.dates || [] : (m.dates || []).filter((x) => !inFresh(x, x));
      if (!dates.length) continue;
      const item = own ? m : { ...m, dates };
      if (once(`m|${m.title}|${m.category}|${dates.join(",")}`)) meals.push(item);
    }
  }
  const worst = (k) => (datas.every((d) => d[k].status === "ok") ? "ok" : datas.find((d) => d[k].status !== "ok")[k].status);
  return { ...datas[0], events: { ...datas[0].events, status: worst("events"), items: events }, meals: { ...datas[0].meals, status: worst("meals"), items: meals } };
}

/**
 * How long the month view keeps its other weeks before reading them again (David, 2026-11-27): 15
 * minutes while someone has touched the screen in the last 15 minutes, an hour otherwise, so a month
 * left on the wall costs about 3 reads an hour instead of 12. This week and next come from the wall's
 * own 5-minute reading either way.
 */
export const MONTH_KEEP_MS = 15 * 60 * 1000;
export const MONTH_IDLE_KEEP_MS = 60 * 60 * 1000;
export function monthKeepMs(sinceTouchMs) {
  return sinceTouchMs < MONTH_KEEP_MS ? MONTH_KEEP_MS : MONTH_IDLE_KEEP_MS;
}

/** At most this many rows of all-day bars in a month week; the rest count in each day's "+N more". */
const MONTH_LANES = 2;

/** The last day an all-day event covers (its end is exclusive), or its start. */
function lastDay(e, tz) {
  const start = localDate(e.start, tz);
  const end = localDate(e.end, tz);
  return end && end > start ? addDays(end, -1) : start;
}

/**
 * A week of the month: all-day events as bars across the days they cover (as Skylight draws "No
 * school"), in at most two rows; then each day's meals and timed events, one line each.
 */
function monthWeek(dates, ym, data, settings, now, read, wx = {}) {
  const tz = data.timezone;
  const allDay = [];
  for (const e of data.events.items || []) {
    if (!e.allDay) continue;
    const s = localDate(e.start, tz);
    if (!s) continue;
    const l = lastDay(e, tz);
    if (l < dates[0] || s > dates[6]) continue;
    allDay.push({ e, from: Math.max(0, dates.indexOf(s) === -1 ? 0 : dates.indexOf(s)), to: l > dates[6] ? 6 : dates.indexOf(l), s });
  }
  allDay.sort((x, y) => x.from - y.from || y.to - y.from - (x.to - x.from) || Date.parse(x.e.start) - Date.parse(y.e.start));
  const lanes = [];
  const hiddenOn = Array(7).fill(0);
  // Bar rows each day needs room for: a day under no bar keeps its whole height for its list.
  const usedOn = Array(7).fill(0);
  const bars = [];
  for (const b of allDay) {
    let lane = lanes.findIndex((end) => end < b.from);
    if (lane === -1 && lanes.length < MONTH_LANES) lane = lanes.push(-1) - 1;
    if (lane === -1) {
      for (let i = b.from; i <= b.to; i++) hiddenOn[i] += 1;
      continue;
    }
    lanes[lane] = b.to;
    for (let i = b.from; i <= b.to; i++) usedOn[i] = Math.max(usedOn[i], lane + 1);
    const past = settings.calendar.dimPast && lastDay(b.e, tz) < data.today;
    bars.push(
      `<span class="mbar${past ? " mbar-past" : ""}" style="grid-column:${b.from + 1} / ${b.to + 2};--lane:${lane};--bg:${fillFor(b.e, data.profiles.items)}">` +
      `<span class="ev-title">${esc(b.e.title)}</span></span>`,
    );
  }
  const cells = dates.map((date, i) => {
    const out = date.slice(0, 7) !== ym;
    const isToday = date === data.today;
    const unread = !read || date < read.from || date > read.to || (read.covered && !read.covered.some((c) => date >= c.from && date <= c.to));
    if (unread) {
      return `<div class="mday mday-out mday-unread" style="grid-column:${i + 1}" aria-label="${dayName(date)}, ${monthDay(date)}: not shown"><span class="mnum">${dayNum(date)}</span></div>`;
    }
    const meals = mealsOn(data.meals.items, date, settings.calendarMeals || { dinner: true });
    const timed = eventsOn(data.events.items, date, tz).filter((e) => !e.allDay);
    // Events first, then meals (UI review F2, 2026-12-02): dinner took the first line of every cell. Dinner
    // stays last but is never hidden; a full day's events go into "+N more" instead (David, 2026-12-02). Today's
    // events already over carry data-over, so the page hides them before anything still to come.
    const items = [
      ...timed.map((e) => {
        const ended = Date.parse(e.end || e.start) < now;
        const past = settings.calendar.dimPast && ended;
        return `<li class="mev${past ? " mev-past" : ""}"${isToday && ended ? ` data-over="1"` : ""} style="--bg:${fillFor(e, data.profiles.items)}"><span class="mev-time">${esc(timeRange({ start: e.start }, tz))}</span><span class="ev-title">${esc(e.title)}</span></li>`;
      }),
      // Dinner is pinned: the page never hides it behind "+N more" (David, 2026-12-02).
      ...meals.map((m) => `<li class="mmeal"${mealKind(m).key === "dinner" ? ` data-pin="1"` : ""} style="--mc:${mealKind(m).color}"><span class="ev-title">${esc(m.title)}</span></li>`),
    ];
    const more = hiddenOn[i] > 0 ? `<li class="ev-more">+${hiddenOn[i]} more</li>` : "";
    const weekend = dayOfWeek(date) === 0 || dayOfWeek(date) === 6;
    const cls = ["mday", out ? "mday-out" : "", isToday ? "mday-today" : "", date < data.today && settings.calendar.dimPast ? "mday-past" : "", weekend && settings.calendar.shadeWeekends ? "day-weekend" : ""].filter(Boolean).join(" ");
    // A tap anywhere in the day, bars included, opens that day's sheet, as on the week.
    return (
      `<button type="button" class="${cls}" style="grid-column:${i + 1}" data-day="${date}" aria-label="${dayName(date)}, ${monthDay(date)}">` +
      `<span class="mnum">${wx[date] ? `<span class="mwx">${weatherIcon(wx[date])}</span>` : ""}<span class="mnum-n">${dayNum(date) === 1 ? monthDay(date) : dayNum(date)}</span></span><span class="mlanes" style="--dl:${usedOn[i]}"></span><ul class="evs mlist">${items.join("")}${more}</ul></button>`
    );
  });
  return `<div class="mweek" style="--lanes:${lanes.length}">${cells.join("")}${bars.join("")}</div>`;
}

/** The month view: weekday names, then a row per week. `data` holds every week the month shows. */
export function renderMonth(data, settings, now, monthOffset = 0, wx = {}, covered = null) {
  if (!data) return `<div class="empty">No calendar to show yet.</div>`;
  const grid = monthGrid(data.today, settings.calendar.weekStart, monthOffset);
  const range = readRange(data.today, settings.calendar.weekStart, grid);
  // `covered` ([{from, to}]): the dates whose readings are in hand. The month draws as soon as any are, and a day
  // outside them is shaded as not read until its reading arrives (2026-12-01: a 20-second network blip kept the
  // whole month on "Reading the calendar..." although this week and next were on the Pi).
  const read = range && Array.isArray(covered) ? { ...range, covered } : range;
  const names = grid.rows[0].map((d) => `<span class="mdow">${dayName(d)}</span>`).join("");
  return `<div class="month" style="--weeks:${grid.rows.length}"><div class="mdows">${names}</div>${grid.rows.map((r) => monthWeek(r, grid.ym, data, settings, now, read, wx)).join("")}</div>`;
}

/** The header's bar in the month view: back, the month's name, forward, and Today away from this month. */
export function monthBar(today, weekStart, monthOffset) {
  const ym = addMonths(today.slice(0, 7), monthOffset);
  const back = monthReadable(today, weekStart, monthOffset - 1) ? "" : " disabled";
  const fwd = monthReadable(today, weekStart, monthOffset + 1) ? "" : " disabled";
  return (
    `<div class="week-bar"><div class="week-step"><button type="button" class="week-arrow" data-month="-1" aria-label="Month before"${back}>&lsaquo;</button>` +
    // data-short: the page swaps to "Jan 2027" when the full name does not fit (at Large with Today
    // showing; rubric tracker row 20), so the name is shortened, never cut to "Januar…".
    `<span class="week-range month-name" data-short="${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}">${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}</span>` +
    `<button type="button" class="week-arrow" data-month="1" aria-label="Month after"${fwd}>&rsaquo;</button></div>` +
    (monthOffset === 0 ? "" : `<button type="button" class="btn" data-month="today">Today</button>`) +
    `</div>`
  );
}

/** Week or Month, as two chips left of the bar (David, 2026-11-27). */
export function viewSwitch(calView) {
  const chip = (v, label) => `<button type="button" class="seg-btn${calView === v ? " on" : ""}" data-cal-view="${v}" aria-pressed="${calView === v}">${label}</button>`;
  return `<div class="seg view-seg" role="group" aria-label="Calendar view">${chip("week", "Week")}${chip("month", "Month")}</div>`;
}

/**
 * The meals view: two weeks from `offset` (0 is this week and next), one row per day, every meal with its
 * kind. The week bar in the header moves it, as on the calendar (David, 2026-11-24).
 */
export function renderMeals(data, settings, offset = 0) {
  if (!data) return `<div class="empty">No meals to show yet.</div>`;
  const at = clampWeek(offset);
  const filter = settings.mealsFilter || {};
  const chips = MEAL_KINDS.map((k) => {
    const on = filter[k.key] === true;
    // The same chip as the meal form's kinds (ux-standards section 6): white, filled with the accent when chosen.
    return `<button type="button" class="chip chip-kind" data-set="mealsFilter.${k.key}" data-value="${!on}" aria-pressed="${on}">${mealMark(k)}${k.label}</button>`;
  }).join("");
  const block = (offset, label) => {
    const rows = weekDays(data.today, settings.calendar.weekStart, offset)
      .map((d) => {
        const meals = mealsOn(data.meals.items, d, filter, true);
        const list = meals.length ? `<ul class="meal-list">${meals.map((m) => mealOpenCard(data, d, m)).join("")}</ul>` : `<span class="meal-none">Nothing planned</span>`;
        return `<li class="meal-day${d === data.today ? " meal-today" : ""}"><span class="meal-date">${dayName(d)} ${dayNum(d)}</span>${list}</li>`;
      })
      .join("");
    return `<section class="meal-week"><h2>${label}</h2><ul>${rows}</ul></section>`;
  };
  const title = (o) => {
    if (o === 0) return "This week";
    if (o === 1) return "Next week";
    if (o === -1) return "Last week";
    const days = weekDays(data.today, settings.calendar.weekStart, o);
    return shortRange(days[0], days[6]);
  };
  const note = data.meals.status === "ok" ? "" : `<p class="note">Meals could not be read just now.</p>`;
  // "+ Add meal" is the header's add button on this screen, where the calendar's "+ Add" is (2026-11-24).
  return `<div class="meals"><div class="meal-filter"><span class="meal-filter-label">Show</span>${chips}</div>${note}${block(at, title(at))}${block(at + 1, title(at + 1))}</div>`;
}

/** "10:42 AM" in the household's zone. */
function clockAt(iso, tz) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  try {
    return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz || undefined }).format(new Date(t));
  } catch {
    return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(new Date(t));
  }
}

const PROBLEMS = {
  unavailable: "Can't reach the calendar right now.",
  signed_out: "The calendar is signed out. Sign in again from the setup page.",
  access_denied: "The calendar can't be opened.",
  not_configured: "The calendar isn't set up yet.",
};

/**
 * The line shown above the calendar when something is wrong. Empty when all is well.
 * `reading` is what /api/week returned: {state, fetchedAt, data}.
 */
export function banner(reading) {
  if (!reading || typeof reading !== "object") return `<div class="banner banner-bad">${PROBLEMS.unavailable}</div>`;
  // Starting is not a problem: the calendar's place says so, and nothing turns red.
  if (reading.state === "starting") return "";
  const parts = [];
  if (reading.state !== "ok") {
    const why = PROBLEMS[reading.state] || PROBLEMS.unavailable;
    const since = reading.data && reading.fetchedAt ? ` Showing the calendar as it was at ${esc(clockAt(reading.fetchedAt, reading.data.timezone))}.` : "";
    parts.push(`<div class="banner ${reading.data ? "banner-stale" : "banner-bad"}">${why}${since}</div>`);
  } else if (reading.data) {
    const s = reading.data.sources || {};
    if (s.skylight === "signed_out") parts.push(`<div class="banner banner-stale">Skylight is signed out, so only the calendar kept here is shown.</div>`);
    else if (reading.data.events.status !== "ok") {
      const held = reading.data.events.heldAt;
      const since = held ? ` Showing them as they were at ${esc(clockAt(held, reading.data.timezone))}.` : "";
      parts.push(`<div class="banner banner-stale">Some events could not be read just now.${since}</div>`);
    }
  }
  return parts.join("");
}

/** Only Skylight's events are missing: worth asking again soon. Signed out is not, since waiting cannot fix it. */
export function isPartial(reading) {
  const d = reading && reading.state === "ok" ? reading.data : null;
  return !!d && d.events.status === "partial" && (d.sources || {}).skylight !== "signed_out";
}

/**
 * The line above the month, from all the readings it is drawn from. A failed one comes first; then one whose
 * events are missing outright, before one that still shows its last known events, so the line never claims more
 * than every week on screen has.
 */
export function monthBanner(readings) {
  const have = readings.filter(Boolean);
  const short = have.filter((r) => r.state === "ok" && banner(r));
  const worst = have.find((r) => r.state !== "ok") || short.find((r) => !r.data.events.heldAt) || short[0];
  return worst ? banner(worst) : "";
}

/** How long a can't-reach may last before the wall says so: a restart or a reload is shorter. */
export const STARTING_GRACE_MS = 60_000;

/**
 * The reading as the wall should show it. A can't-reach that began less than a minute ago reads
 * as starting, so a restart or a page reload does not flash an error. Signed out and refused are
 * shown at once: waiting would not change them. `failingSince` is when reads began failing, or
 * null while they succeed.
 */
export function settled(reading, failingSince, now) {
  if (!reading || reading.state !== "unavailable" || failingSince === null) return reading;
  return now - failingSince < STARTING_GRACE_MS ? { ...reading, state: "starting" } : reading;
}

/** When reads began failing: kept through repeated failures, cleared by a good read. */
export function nextFailingSince(prev, readingState, now) {
  if (readingState === "ok") return null;
  return prev === null ? now : prev;
}

/** The calendar's place when there is no week to show. The banner above says why. */
export function emptyCalendar(state) {
  return state === "starting" ? `<div class="empty">Starting up…</div>` : `<div class="empty">No calendar to show.</div>`;
}

/** The next few events still to come today, for the corner of the slideshow. */
export function upcomingToday(data, now, limit = 3) {
  if (!data) return [];
  return eventsOn(data.events.items, data.today, data.timezone)
    .filter((e) => !e.allDay && Date.parse(e.end || e.start) > now)
    .slice(0, limit);
}

/**
 * Today's meals still ahead on the screensaver (David, 2026-11-22): the kinds in `shown`, each until
 * its kind's time in `times` (minutes after midnight); gone at the time exactly. Calendar order.
 */
export function upcomingMeals(data, minutes, shown, times) {
  if (!data || !data.meals) return [];
  return mealsOn(data.meals.items, data.today, shown).filter((m) => {
    const end = (times || {})[mealKind(m).key];
    return typeof end === "number" && minutes < end;
  });
}

/** The screensaver's corner box: upcoming events, then (when switched on) today's meals still ahead. */
export function renderUpcoming(data, now, opts = { events: true }) {
  if (!data) return "";
  const events = opts.events === false ? [] : upcomingToday(data, now);
  const meals = opts.meals ? upcomingMeals(data, minutesNow(now, data.timezone), opts.shown, opts.times) : [];
  return (
    events
      .map((e) => `<div class="up" style="--c:${colorFor(e, data.profiles.items)}"><span class="up-time">${esc(timeRange({ start: e.start }, data.timezone))}</span><span class="up-title">${esc(e.title)}</span></div>`)
      .join("") +
    meals
      .map((m) => { const k = mealKind(m); return `<div class="up up-meal" style="--c:${k.color}">${mealMark(k)}<span class="up-time">${k.label}</span><span class="up-title">${esc(m.title)}</span></div>`; })
      .join("")
  );
}

/** True when the calendar should show by itself at `when` (the display's own clock). */
export function inCalendarWindow(schedule, when) {
  if (!schedule || !Array.isArray(schedule.times)) return false;
  const day = when.getDay();
  const m = when.getHours() * 60 + when.getMinutes();
  return schedule.times.some((w) => Array.isArray(w.days) && w.days.includes(day) && m >= w.from && m < w.to);
}

/** True when a mode change is a wake from sleep: the server reads nothing in sleep hours, so the page asks it for one read. */
export function needsWakeRead(from, to) {
  return from === "sleep" && to !== "sleep";
}

/** True when the screen should be dark at `when` (the display's own clock). The time may cross midnight. */
export function asleep(sleep, when) {
  if (!sleep || !sleep.enabled || sleep.from === sleep.to) return false;
  const m = when.getHours() * 60 + when.getMinutes();
  return sleep.from < sleep.to ? m >= sleep.from && m < sleep.to : m >= sleep.from || m < sleep.to;
}

/** 390 becomes "6:30 AM"; 1440 becomes "12:00 AM". */
export function minutesLabel(m) {
  const h = Math.floor(m / 60) % 24;
  const min = m % 60;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(min).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** The parts of [from, to) that fall in sleep hours, as minute spans; sleep may cross midnight. */
export function inSleep(sleep, w) {
  const spans = sleep.from < sleep.to ? [[sleep.from, sleep.to]] : [[sleep.from, 1440], [0, sleep.to]];
  return spans.map(([a, b]) => [Math.max(a, w.from), Math.min(b, w.to)]).filter(([a, b]) => a < b);
}

/**
 * Which one wins, in words, under Sleep's calendar times (David, 2026-12-09: "not knowing which one wins"). A fixed
 * sentence from the settings, matching nextMode: sleep beats the calendar times. A time that falls in sleep hours
 * is named, because there the screen stays dark. Nothing when Sleep is off or there are no times.
 */
export function screenRule(s) {
  const sleep = s.sleep || {};
  const sleepOn = sleep.enabled === true && sleep.from !== sleep.to;
  const times = ((s.schedule || {}).times || []).filter((w) => Array.isArray(w.days) && w.days.length > 0);
  if (!sleepOn || times.length === 0) return [];
  const clash = [];
  for (const w of times) for (const [a, b] of inSleep(sleep, w)) clash.push(`${minutesLabel(a)} to ${minutesLabel(b % 1440)} (${daysLabel(w.days)})`);
  return [clash.length
    ? `Sleep wins: ${clash.join(", ")} ${clash.length === 1 ? "stays" : "stay"} dark.`
    : "Sleep wins if a time above falls in sleep hours."];
}

/** Monday first, as David wrote them (2026-12-09: "M T W TH FR SA SU"). Values are getDay's: 0 is Sunday. */
export const TIME_DAYS = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [0, "Sun"]];

/** A time's days in words: "every day", "weekdays", "weekends", "no days", or the days ("Mon, Wed, Fri"). */
export function daysLabel(days) {
  const set = [...new Set(days || [])].sort();
  const key = set.join(",");
  if (key === "0,1,2,3,4,5,6") return "every day";
  if (key === "1,2,3,4,5") return "weekdays";
  if (key === "0,6") return "weekends";
  if (set.length === 0) return "no days";
  return TIME_DAYS.filter(([d]) => set.includes(d)).map(([, w]) => w).join(", ");
}

/** 300 seconds becomes "5 min"; 3600 becomes "1 hr". */
export function idleLabel(seconds) {
  const m = Math.round(seconds / 60);
  return m >= 60 && m % 60 === 0 ? `${m / 60} hr` : `${m} min`;
}

/** The screensaver's start, picked from a few fixed times (David, 2026-12-09: tiles that always show). */
export const IDLE_CHOICES = [60, 120, 300, 600, 900, 1800, 3600];

/** What the screen should show, given where it is and what just happened. */
export function nextMode(state) {
  // state: {mode, manualShow, manualSleep, inWindow, wasInWindow, idleMs, idleLimitMs, asleep}
  // Sleep turned on with the Sleep button stays until someone touches the screen, at any hour, and a
  // calendar window starting does not end it (David, 2026-11-27, as Skylight's "Enter Sleep Mode Now").
  if (state.manualSleep) return { mode: "sleep", manualShow: false };
  // Sleep wins over everything once nobody has touched the screen for the idle time. A touch
  // during sleep hours wakes the panel (the caller does that); it goes dark again when idle.
  if (state.asleep) {
    if (state.idleMs >= state.idleLimitMs) return { mode: "sleep", manualShow: false };
    return { mode: state.mode === "sleep" ? "panel" : state.mode, manualShow: state.manualShow };
  }
  // When sleep ends, the rules below decide as if the panel had been left idle.
  if (state.inWindow && !state.wasInWindow) return { mode: "panel", manualShow: false };
  if (state.mode === "show") {
    if (state.inWindow && !state.manualShow) return { mode: "panel", manualShow: false };
    return { mode: "show", manualShow: state.manualShow };
  }
  if (!state.inWindow && state.idleMs >= state.idleLimitMs) return { mode: "show", manualShow: false };
  return { mode: "panel", manualShow: false };
}

const seg = (path, value, choices, label = "") =>
  `<div class="seg" role="group"${label ? ` aria-label="${label}"` : ""}>${choices
    .map(([v, label]) => `<button type="button" class="seg-btn${v === value ? " on" : ""}" data-set="${path}" data-value="${v}" aria-pressed="${v === value}">${label}</button>`)
    .join("")}</div>`;
/**
 * On or off is a switch, as on the phone (David's card, 2026-12-24, replacing Off and On side by side). `ask` is the
 * data attributes of what a tap asks for: always the opposite of what shows, so a second tap that lands before the
 * answer asks for the same thing again and never undoes the first. `body` is the words inside it: they are the target too.
 */
const onOff = (ask, on, label, body = "", cls = "") =>
  `<button type="button" class="switch${cls ? ` ${cls}` : ""}" role="switch" aria-checked="${on}" aria-label="${label}" ${ask}>${body}<span class="knob" aria-hidden="true"></span></button>`;
/** A switch in a sheet: its field label, then the switch. */
const onOffPart = (ask, on, label) => onOff(ask, on, label, `<span class="field-label">${label}</span>`, "switch-part");
/** A Settings row that is on or off: a tap anywhere on the row flips it. */
const switchRow = (label, path, value, hint = "") =>
  onOff(`data-set="${path}" data-value="${value !== true}"`, value === true, label, `<span class="set-label">${label}${hint ? `<span class="set-hint">${hint}</span>` : ""}</span>`, "set-row");
const row = (label, control, hint = "") =>
  `<div class="set-row"><div class="set-label">${label}${hint ? `<span class="set-hint">${hint}</span>` : ""}</div>${control}</div>`;
/** The idle time as the segment's value, and the choices: the fixed ones, plus one saved before that is not among them. */
const idleValue = (v) => String(v);
const idleChoices = (v) => (IDLE_CHOICES.includes(v) ? IDLE_CHOICES : [...IDLE_CHOICES, v].sort((a, b) => a - b)).map(String);
const stepper = (path, value, min, max, step, label, cls = "") =>
  `<div class="stepper"><button type="button" data-step="${path}" data-by="${-step}" data-min="${min}" data-max="${max}" aria-label="Less">&minus;</button>` +
  `<span class="step-value${cls}">${label}</span>` +
  `<button type="button" data-step="${path}" data-by="${step}" data-min="${min}" data-max="${max}" aria-label="More">+</button></div>`;

/** Plus and minus for a time of day, in half hours, wrapping at midnight. */
const clockStepper = (path, value) =>
  `<div class="stepper"><button type="button" data-clock="${path}" data-by="-30" aria-label="Earlier">&minus;</button>` +
  `<span class="step-value step-clock">${minutesLabel(value)}</span>` +
  `<button type="button" data-clock="${path}" data-by="30" aria-label="Later">+</button></div>`;

/** A calendar time in words: "6:00 to 8:30 AM, weekdays". */
export function calendarTimeLabel(w) {
  const from = minutesLabel(w.from), to = minutesLabel(w.to % 1440);
  const same = from.slice(-2) === to.slice(-2);
  return `${same ? from.slice(0, -3) : from} to ${to}, ${daysLabel(w.days)}`;
}

/**
 * The calendar's times under Sleep (David, 2026-12-09): none until "+ Add a time". Each is one line; a tap opens
 * the time's sheet (its times, its days, Remove), so the whole of Display fits the screen at Large.
 */
function calendarTimesList(times) {
  const rows = (times || []).map((w, i) => `<button type="button" class="btn win-row" data-win-open="${i}">${calendarTimeLabel(w)} \u203a</button>`).join("");
  const add = (times || []).length < 8 ? `<button type="button" class="btn win-add" data-win-open="new">+ Add a time</button>` : "";
  return `${rows ? `<div class="wins">${rows}</div>` : ""}${add}`;
}

/** The sheet for one calendar time: `c` is {i (null when new), from, to, days}; `sleep` names any part in sleep hours. */
export function renderCalendarTime(c, sleep) {
  if (!c) return "";
  const edge = (e, label) =>
    `<div class="win-part"><button type="button" data-ct-edge="${e}" data-by="-30" aria-label="${label} earlier">&minus;</button><span>${minutesLabel(c[e] % 1440)}</span>` +
    `<button type="button" data-ct-edge="${e}" data-by="30" aria-label="${label} later">+</button></div>`;
  const chips = TIME_DAYS.map(([d, word]) => `<button type="button" class="chip" data-ct-day="${d}" aria-pressed="${c.days.includes(d)}">${word}</button>`).join("");
  const dark = sleep && sleep.enabled && sleep.from !== sleep.to ? inSleep(sleep, c) : [];
  const note = c.days.length === 0 ? "Pick at least one day."
    : dark.length ? `Sleep wins: ${dark.map(([a, b]) => `${minutesLabel(a)} to ${minutesLabel(b % 1440)}`).join(" and ")} is in sleep hours, so the screen stays dark then.`
    : "The calendar stays up at this time, even untouched.";
  return `<div class="sheet sheet-small ct-sheet"><header class="sheet-head"><h2>${c.i === null ? "Add a time" : "Calendar time"}</h2><button type="button" class="btn" data-ct="close">Close</button></header>` +
    `<div class="win">${edge("from", "Start")}<span class="win-to">to</span>${edge("to", "End")}</div>` +
    `<div class="people win-days" role="group" aria-label="Days">${chips}</div>` +
    `<p class="sheet-note">${note}</p>` +
    `<div class="sheet-actions">${c.i === null ? "" : `<button type="button" class="btn btn-danger" data-ct="remove">Remove</button>`}` +
    `<button type="button" class="btn btn-primary" data-ct="save"${c.days.length ? "" : " disabled"}>${c.i === null ? "Add" : "Save"}</button></div></div>`;
}

/**
 * Settings > Display > Status in plain words (rubric tracker row 7, ux-standards section 8): what the
 * family would say, "Up to date, read at 7:06 AM", not "Connected" and "Last read".
 */
export function calendarStatus(week) {
  const w = week || {};
  const at = w.fetchedAt ? clockAt(w.fetchedAt, w.data && w.data.timezone) : "";
  switch (w.state) {
    case "ok": return at ? `Up to date, read at ${at}` : "Up to date";
    case "starting": return "Starting up\u2026";
    case "signed_out": return "Signed out of Skylight";
    case "access_denied": return "Not let in";
    case "not_configured": return "Not set up yet";
    default: return at ? `Can't reach it now; last read at ${at}` : "Can't reach it now";
  }
}

/**
 * The settings tabs (David, 2026-11-22): one group shows at a time, and Settings always opens on
 * the first. Sleep sits under Display with Text size and Status.
 */
export const SETTINGS_TABS = [
  // Display first, with Sleep first on it (David, 2026-12-09: "group screen display under display ... make sleep
  // primary"; "Move Display page to the 1st page"). The Screensaver tab is gone: its timing is on Display and what
  // it shows always shows.
  { key: "display", label: "Display" },
  { key: "calendar", label: "Calendar" },
  { key: "meals", label: "Meals" },
  // Slideshow and Sections moved onto Display (David, 2026-12-09: "it doesnt need its own"; "they change display").
  // General (David, 2026-12-09; "Wall" clashed with Manage's Wall tile) holds the rest: Home, Wi-Fi, Alerts and sounds (David, 2026-12-09: "put alert and sounds under wall"),
  // Status. Home, Wi-Fi and Status left Display to make room (it ran 518 px past the screen at Large with them).
  { key: "general", label: "General" },
];

/**
 * The side rail's sections a household can turn off (David, 2026-12-03), in the rail's order. Calendar and
 * Settings are not here: they always show.
 */
export const SECTIONS = [
  { key: "meals", label: "Meals" },
  { key: "weather", label: "Weather" },
  { key: "photos", label: "Photos" },
  { key: "house", label: "House" },
  { key: "apps", label: "Apps" },
];

/** True unless Settings has turned this section off. Anything that is not a section (Calendar, Settings) shows. */
export function sectionShown(settings, key) {
  if (!SECTIONS.some((x) => x.key === key)) return true;
  const s = settings && settings.sections;
  return !(s && s[key] === false);
}

/** A tab's key, or the first tab for anything that is not one. */
export function settingsTab(value) {
  return SETTINGS_TABS.some((t) => t.key === value) ? value : SETTINGS_TABS[0].key;
}

/**
 * The settings view. `status` is {week, photos, persistent, readingNow, wifi}; nothing in it is family text but `wifi`'s network name, which is escaped. `tab`
 * names the group shown; anything else shows the first.
 */
/** The Home line's words: the town picked on the wall, or the display's own setting. */
export function homeLabel(home) {
  return home && typeof home.name === "string" && home.name.trim() ? home.name : "Set during setup";
}

/*
 * Home (David, 2026-11-28, "if I move, I just change it"): a sheet over Settings. Step 1 types a town with the
 * keyboard and Search; step 2 picks one of up to 5 towns (Back); step 3 names the town and Save writes it. The
 * towns come from outside: escaped, never markup. Nothing is saved before Save.
 */
export const HOME_PROBLEMS = {
  invalid_query: "Type at least 2 letters of the town.",
  unavailable: "Town search isn't answering right now. Try again in a minute.",
  not_saved: "Home could not be saved. Try again.",
};
export function homeProblem(reason) {
  return Object.prototype.hasOwnProperty.call(HOME_PROBLEMS, reason) ? HOME_PROBLEMS[reason] : HOME_PROBLEMS.unavailable;
}
export function newHome(current) {
  return { step: "type", text: "", shift: true, results: null, status: "idle", reason: null, pick: null, busy: false, current: current || null };
}
/** A Search answer as the step's state; anything malformed is "unavailable", never a partial list. */
export function homeResults(answer) {
  if (!answer || answer.ok !== true || !Array.isArray(answer.results)) return { status: "error", reason: answer && typeof answer.reason === "string" ? answer.reason : "unavailable", results: null };
  const list = answer.results.filter((r) => r && typeof r.name === "string" && r.name.trim() && r.name.length <= 120 &&
    typeof r.lat === "number" && typeof r.lon === "number" && Math.abs(r.lat) <= 90 && Math.abs(r.lon) <= 180).slice(0, 5)
    .map((r) => ({ name: r.name, lat: Math.round(r.lat * 100) / 100, lon: Math.round(r.lon * 100) / 100 }));
  return list.length ? { status: "ok", reason: null, results: list } : { status: "none", reason: null, results: [] };
}
const PHOTO_ID = /^[0-9a-f]{16}$/;

const SOURCES = {
  nas: { label: "Photo from the NAS" },
  upload: { label: "Photo added from a phone" },
  usb: { label: "Photo added from a USB stick" },
};
const sourceKey = (s) => (s === "upload" || s === "usb" ? s : "nas");

/** A photo's time in ms, or null when the server sent none (or nonsense). */
const photoTime = (i) => (typeof i.at === "number" && Number.isFinite(i.at) && i.at > 0 ? i.at : null);
const dayKey = (ms, tz) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
const dayBefore = (key) => new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10) - 1)).toISOString().slice(0, 10);

/**
 * The heading over a day's photos (David, 2026-11-30: grouped by date): "Today", "Yesterday", then
 * "Sat, Nov 28", with the year once it is not this year's. "Date unknown" when a photo has no time.
 * `key` is the photo's day as YYYY-MM-DD in the household's time zone.
 */
function dayLabel(key, nowKey, ms, tz) {
  if (key === null) return "Date unknown";
  if (key === nowKey) return "Today";
  if (key === dayBefore(nowKey)) return "Yesterday";
  const o = { timeZone: tz, weekday: "short", month: "short", day: "numeric" };
  if (key.slice(0, 4) !== nowKey.slice(0, 4)) { delete o.weekday; o.year = "numeric"; }
  return new Intl.DateTimeFormat("en-US", o).format(ms);
}

// A YYYY-MM-DD key as a UTC date, for its weekday (calendar days, so no clock or time zone is involved).
const keyDate = (key) => new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10)));
/** How many of the newest days keep a heading each (David, 2026-11-30: "days for the last 14 days"). */
export const PHOTO_DAYS = 14;

/**
 * Which run a photo belongs to, by age (David, 2026-11-30: "Automatic by age", no control):
 * - the last 14 days (today and the 13 before it): one run per day, headed as `dayLabel` says;
 * - older, but still in this calendar month: one run per week ("Week of Nov 2"), the week starting on the wall's
 *   week start, never before the 1st of the month;
 * - any earlier month: one run for the whole month ("October 2026"), its photos all shown under it;
 * - no usable time: "Date unknown".
 * A photo dated after today (a wrong clock) counts as a day.
 */
function photoRun(key, nowKey, ms, tz, weekStart) {
  if (key === null) return { key: "unknown", label: "Date unknown" };
  if (key >= addDays(nowKey, 1 - PHOTO_DAYS)) return { key: `d${key}`, label: dayLabel(key, nowKey, ms, tz) };
  if (key.slice(0, 7) === nowKey.slice(0, 7)) {
    const first = weekStart === "monday" ? 1 : 0;
    let start = addDays(key, -((keyDate(key).getUTCDay() - first + 7) % 7));
    if (start.slice(0, 7) !== key.slice(0, 7)) start = `${key.slice(0, 7)}-01`;
    return { key: `w${start}`, label: `Week of ${MONTHS[+start.slice(5, 7) - 1]} ${+start.slice(8, 10)}` };
  }
  return { key: `m${key.slice(0, 7)}`, label: `${MONTH_NAMES[+key.slice(5, 7) - 1]} ${key.slice(0, 4)}` };
}

/**
 * The photos in runs (a day, a week or a month, by age; `photoRun`), in the order given (newest first). Only
 * images with a well-formed id. `weekStart` is the wall's calendar setting ("sunday" or "monday").
 */
export function photoGroups(items, now = Date.now(), tz, weekStart = "sunday") {
  const pics = (items || []).filter((i) => i && i.type === "image" && PHOTO_ID.test(i.id));
  const nowKey = dayKey(now, tz);
  const groups = [];
  for (const i of pics) {
    const t = photoTime(i);
    const run = photoRun(t === null ? null : dayKey(t, tz), nowKey, t, tz, weekStart);
    const last = groups[groups.length - 1];
    if (last && last.key === run.key) last.items.push(i);
    else groups.push({ key: run.key, label: run.label, items: [i] });
  }
  return groups;
}

/**
 * Cut the day groups into pages that each fit the grid area without scrolling (David, 2026-11-30).
 * `m` is measured on the wall: {cols, capacity, tileH, headH, gap} in the same unit (px). A heading costs
 * `headH`, a row of tiles `tileH + gap`. A group that runs past the page continues on the next with its
 * heading again ("continued"). A heading is never left alone at the bottom: it moves with its first row.
 * Without a measure everything is one page. Returns [[{label, cont, items}]].
 */
export function photoPages(groups, m) {
  const ok = m && [m.cols, m.capacity, m.tileH, m.headH].every((n) => Number.isFinite(n) && n > 0) && Number.isFinite(m.gap) && m.gap >= 0;
  if (!ok) return groups.length ? [groups.map((g) => ({ label: g.label, cont: false, items: g.items }))] : [];
  const rowH = m.tileH + m.gap;
  const pages = [];
  let page = [];
  let used = 0;
  // Short runs share a row (rubric tracker row 11, seen on the Pi 2026-12-01: three short days filled the left half
  // of a page): a day that fits in one row goes beside the one before it while the row has room, each under its own
  // heading. Entries in one row carry the same `band` number; a band costs one heading and one row.
  let band = null;
  let bands = 0;
  // The holiday scene in the bottom-right corner (David, 2026-12-08: the tree always shows there): `m.corner` is
  // {h, n}, the scene's height over the grid's foot and how many tiles from the right it reaches. A row whose
  // tiles end in that strip leaves its last `n` places empty, so the scene never sits on a photo or its X; the
  // photos that would have gone there move on. No corner, no change.
  const c = m.corner && Number.isFinite(m.corner.h) && m.corner.h > 0 && Number.isInteger(m.corner.n) && m.corner.n > 0 && m.corner.n < m.cols ? m.corner : null;
  // Whether `rows` rows under a new heading, from where the page is now, end in the scene's strip.
  const underScene = (rows) => !!c && used + m.headH + rows * rowH - m.gap > m.capacity - c.h;
  for (const g of groups) {
    const n = g.items.length;
    if (n <= m.cols) {
      if (band && band.free >= n) { page.push({ label: g.label, cont: false, items: g.items, band: band.id }); band.free -= n; continue; }
      if (page.length && used + m.headH + rowH > m.capacity) { pages.push(page); page = []; used = 0; }
      // A new row of short runs that would end under the scene has `c.n` fewer places.
      const lose = underScene(1) ? c.n : 0;
      if (n <= m.cols - lose) {
        band = { id: ++bands, free: m.cols - n - lose };
        page.push({ label: g.label, cont: false, items: g.items, band: band.id });
        used += m.headH + rowH;
        continue;
      }
      // A full row would end under the scene: it is laid out as a longer run below, which leaves the corner empty.
    }
    band = null;
    let at = 0;
    let cont = false;
    while (at < g.items.length) {
      if (page.length && used + m.headH + rowH > m.capacity) { pages.push(page); page = []; used = 0; }
      const rows = Math.max(1, Math.floor((m.capacity - used - m.headH) / rowH));
      let take = Math.min(g.items.length - at, rows * m.cols);
      if (c) {
        const rowsUsed = Math.ceil(take / m.cols);
        const lastRow = take - (rowsUsed - 1) * m.cols;
        if (underScene(rowsUsed) && lastRow > m.cols - c.n) take = Math.max(1, take - (lastRow - (m.cols - c.n)));
      }
      page.push({ label: g.label, cont, items: g.items.slice(at, at + take) });
      used += m.headH + Math.ceil(take / m.cols) * rowH;
      at += take;
      cont = true;
    }
  }
  if (page.length) pages.push(page);
  return pages;
}

/**
 * The Photos screen: the photos of the current page under a heading for each day, newest first. Adding photos is the header's "+ Add" and
 * the list grows as it is scrolled (`view.limit`), with no controls here. `items` are the slideshow's
 * items in the order the grid shows (newest first); `view` is {page, measure, now, tz, weekStart}. Each tile says
 * where its photo came from for a screen reader.
 */
export function renderPhotos(items, view = {}) {
  const groups = photoGroups(items, view.now, view.tz, view.weekStart);
  const count = groups.reduce((n, g) => n + g.items.length, 0);
  // No line of text above the grid (David, 2026-11-30: "this text is not needed"): the grid says it all, and
  // each tile still tells a screen reader where its photo came from. Only an empty screen says anything.
  if (!count) return `<div class="photos-row"><p class="photos-note">No photos yet.</p></div>`;
  // One long list that grows as it is scrolled (David, 2026-12-18: endless scroll instead of pages). `view.limit`
  // photos are drawn, newest first, then a "Loading more" line while more are left; the wall adds more near the end.
  const endless = Number.isInteger(view.limit) && view.limit > 0;
  let shownGroups = groups;
  let left = 0;
  if (endless) {
    let room = view.limit;
    shownGroups = [];
    for (const g of groups) {
      if (room <= 0) break;
      shownGroups.push(g.items.length <= room ? g : { ...g, items: g.items.slice(0, room) });
      room -= g.items.length;
    }
    left = Math.max(0, count - view.limit);
  }
  // In the long list nothing is cut to the screen: no page ends, and no corner kept empty for the holiday scene (the
  // list ends with room below the last row instead, so the scene never sits on it once scrolled to the end).
  const measure = endless && view.measure ? { ...view.measure, capacity: Number.MAX_SAFE_INTEGER, corner: null } : view.measure;
  const pages = photoPages(shownGroups, measure);
  const page = pages[Math.min(Math.max(Number.isInteger(view.page) && !endless ? view.page : 0, 0), pages.length - 1)];
  const tile = (i) =>
    `<div class="photo-tile"><button type="button" data-photo="${i.id}" aria-label="${SOURCES[sourceKey(i.source)].label}"><img loading="lazy" decoding="async" alt="" src="/thumb/${i.id}"></button>` +
    // An X on every photo (David's card, 2026-12-07: the long press was hidden); it asks "Delete this photo?" first.
    (canDeletePhoto(i) ? `<button type="button" class="photo-x" data-photo-del="${i.id}" aria-label="Delete this photo"><span aria-hidden="true">&times;</span></button>` : "") +
    `</div>`;
  const run = (g) => `<h3 class="photos-day">${g.label}${g.cont ? " (continued)" : ""}</h3><div class="photos">${g.items.map(tile).join("")}</div>`;
  const cols = view.measure && Number.isInteger(view.measure.cols) ? view.measure.cols : 0;
  let html = "";
  for (let k = 0; k < page.length; k++) {
    const g = page[k];
    if (!g.band || !cols) { html += run(g); continue; }
    // One row shared by short runs: a grid of the page's columns, each run spanning as many as it has photos.
    let row = "";
    for (; k < page.length && page[k].band === g.band; k++) {
      const n = page[k].items.length;
      row += `<div class="photos-run" style="grid-column:span ${n}"><h3 class="photos-day">${page[k].label}</h3>` +
        `<div class="photos" style="grid-template-columns:repeat(${n},minmax(0,1fr))">${page[k].items.map(tile).join("")}</div></div>`;
    }
    k--;
    html += `<div class="photos-band" style="grid-template-columns:repeat(${cols},minmax(0,1fr))">${row}</div>`;
  }
  if (endless) html += left > 0 ? `<p class="photos-more" data-photos-more>Loading more photos\u2026</p>` : `<div class="photos-end" aria-hidden="true"></div>`;
  return html;
}

/**
 * Apps (David, 2026-12-02: "a section for Apps and have YouTube on there, below Photos"). One heading per app;
 * YouTube's tiles are the picks listed in the Pi's apps file (David chose picks only: no search, feed or Shorts).
 * `youtube` is the list from /api/apps ({title, kind}), or null while it is read. A tile carries only its place in
 * the list; the screen service finds what to play. Titles are the household's text, escaped. The grid never
 * scrolls: `perPage` tiles show and the page bar in the header turns pages, as on Photos.
 */
export const APP_KINDS = { channel: "Channel", playlist: "Playlist", video: "Video" };
const YT_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="4"/><path d="M10 9.200v5.600l4.800-2.800Z"/></svg>`;

/**
 * App icons (David, 2026-12-03: "app blocks/tiles, with a image icon as if we were clicking apps on a phone").
 * The marks are Simple Icons' (simple-icons 16.39.0, CC0; the trademarks are their owners', shown only to name the
 * service), bundled here so the wall never loads anything from the services' sites. Amazon has no mark there, so
 * Prime Video is its name in Amazon's blue. YouTube TV's mark is a wordmark that is unreadable in a square, so its
 * icon is drawn here: a TV with YouTube's play triangle (2026-12-03). Spotify and Pandora (David, 2026-12-07) are
 * Simple Icons' marks too. Any other app gets its first letter on the accent.
 */
const APP_LOGOS = {
  youtube: { cls: "youtube", svg: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>` },
  youtubetv: { cls: "youtubetv", svg: `<svg aria-hidden="true" viewBox="0 0 24 24"><path fill-rule="evenodd" d="M5 3.500h14a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3v-9a3 3 0 0 1 3-3Zm4.800 4.300v6.400l5.600-3.200Z"/><rect x="7" y="19.800" width="10" height="1.700" rx="0.850"/></svg>` },
  plex: { cls: "plex", svg: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3.987 8.409c-.96 0-1.587.28-2.12.933v-.72H0v8.88s.038.018.127.037c.138.03.821.187 1.331-.249.441-.377.542-.814.542-1.318v-1.283c.533.573 1.147.813 2 .813 1.84 0 3.253-1.493 3.253-3.48 0-2.12-1.36-3.613-3.266-3.613Zm16.748 5.595.406.591c.391.614.894.906 1.492.908.621-.012 1.064-.562 1.226-.755 0 0-.307-.27-.686-.72-.517-.614-1.214-1.755-1.24-1.803l-1.198 1.779Zm-3.205-1.955c0-2.08-1.52-3.64-3.52-3.64s-3.467 1.587-3.467 3.573a3.48 3.48 0 0 0 3.507 3.52c1.413 0 2.626-.84 3.253-2.293h-2.04l-.093.093c-.427.4-.72.533-1.227.533-.787 0-1.373-.506-1.453-1.266h4.986c.04-.214.054-.307.054-.52Zm-7.671-.219c0 .769.11 1.701.868 2.722l.056.069c-.306.526-.742.88-1.248.88-.399 0-.814-.211-1.138-.579a2.177 2.177 0 0 1-.538-1.441V6.409H9.86l-.001 5.421Zm9.283 3.46h-2.39l2.247-3.332-2.247-3.335h2.39l2.248 3.335-2.248 3.332Zm1.593-1.286Zm-17.162-.342c-.933 0-1.68-.773-1.68-1.72s.76-1.666 1.68-1.666c.92 0 1.68.733 1.68 1.68 0 .946-.733 1.706-1.68 1.706Zm18.361-1.974L24 8.622h-2.391l-.87 1.293 1.195 1.773Zm-9.404-.466c.16-.706.72-1.133 1.493-1.133.773 0 1.373.467 1.507 1.133h-3Z"/></svg>` },
  primevideo: { cls: "primevideo", svg: `<span class="app-word">prime<br>video<svg class="app-smile" viewBox="0 0 40 10" aria-hidden="true"><path d="M3 2.500q17 9 34 0"/><path d="M32 1.500l5.500 1-2 4.500"/></svg></span>` },
  spotify: { cls: "spotify", svg: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/></svg>` },
  pandora: { cls: "pandora", svg: `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M1.882 0v24H8.32a1.085 1.085 0 001.085-1.085v-4.61h1.612c7.88 0 11.103-4.442 11.103-9.636C22.119 2.257 17.247 0 12.662 0H1.882Z"/></svg>` },
};

function appIcon(key, title) {
  const logo = APP_LOGOS[key];
  if (logo) return `<span class="app-icon app-icon-${logo.cls}">${logo.svg}</span>`;
  const first = Array.from(String(title || "").trim())[0] || "?";
  return `<span class="app-icon app-icon-letter">${esc(first.toUpperCase())}</span>`;
}

/**
 * The Apps screen (David, 2026-12-02; phone-style tiles 2026-12-03): a square icon per app with its name under
 * it. YouTube picks (when the Pi lists any) open one step in; a web app (Plex, YouTube) opens in the viewer
 * window, signed in to the household's account. `apps` is {youtube: [{title, kind}], web: [{title, icon}]} from
 * /api/apps, or null while it is read. A web tile carries only its place; the screen service finds the address.
 * Titles are the household's text, escaped.
 */
// ---- Apps > Polls (David, 2026-12-13: "a poll app icon that has a QR code to load the app") ----
// A tile that opens a small sheet with a code to the phones' Polls page; voting stays on the wall.
const POLLS_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h16M6 16V11M10 16V6M14 16V9M18 16V4"/></svg>`;

/** Today's Poll chip: a hidden poll is waiting (`n` of them). Inside the day's button, so a span, not a button. */
export function pollChip(n) {
  const count = Number.isInteger(n) && n > 1 ? ` (${n})` : "";
  return `<span class="poll-chip" data-polls-back="1" role="button" aria-label="Show the hidden poll${n > 1 ? "s" : ""}">Poll${count}</span>`;
}

export function pollsTile() {
  return `<button type="button" class="app-launch app-polls" data-polls-qr="open" aria-label="Polls"><span class="app-icon app-icon-polls">${POLLS_ICON}</span><span class="app-name">Polls</span></button>`;
}

/** `p` is {status: "loading" | "ready" | "not_configured" | "failed", qr?}. One button: Close. */
export function renderPollsQr(p) {
  const head = `<header class="sheet-head"><h2>Polls</h2><button type="button" class="btn" data-polls-qr="close">Close</button></header>`;
  const note = (t) => `<p class="sheet-note">${t}</p>`;
  const qr = p && p.status === "ready" ? safeQr(p.qr) : null;
  const body = !p || p.status === "loading" ? note("Getting the code ready...")
    : qr
      ? `<div class="phone-qr">${qr}</div>` +
        `<p class="phone-steps">Point a phone's camera at the code to add a poll. Sign in as you usually do.</p>` +
        note("Vote here: tap the poll on the Calendar, tap Vote by a choice, then your name.")
      : p.status === "not_configured" ? note("Polls need the Worker's family room. It is not set up yet.")
      : note("The code isn't ready. Close this and try again in a minute.");
  return `<div class="sheet sheet-small phone-sheet polls-qr-sheet">${head}${body}</div>`;
}

// ---- The house guide (David, 2026-12-27: "There is usually 1 page we create, the contacts, things that need to get done and
// when they need to get done") ---- Typed on a phone; behind its tile on Apps always, and today's tasks on Calendar while a
// babysitter or a house-sitter is here (David, 2026-12-26: "babysitter watching the kids for the night or house-sitter ...
// or a guest is over for WiFi"). A task is ticked off here, for today.
const GUIDE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6.5C10 5 7 4.5 3.5 4.5v13.5c3.5 0 6.5.5 8.5 2 2-1.5 5-2 8.5-2V4.5C17 4.5 14 5 12 6.5zM12 6.5V20"/></svg>`;
/** A calendar event's mark, drawn: the emoji for one shows a date of its own (July 17). */
const GUIDE_CAL = `<svg viewBox="0 0 24 24"><path d="M3 10h18M8 3v4M16 3v4"/><rect x="3" y="5" width="18" height="16" rx="2"/></svg>`;
const GUIDE_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "7:30 AM", "5 PM": as the calendar's own times read. */
const guideClock = (time) => cdTimeWords(time).replace(":00", "");

export function guideTile() {
  return `<button type="button" class="app-launch app-guide" data-guide="open" aria-label="House guide"><span class="app-icon app-icon-guide">${GUIDE_ICON}</span><span class="app-name">House guide</span></button>`;
}

/** Whether a task is for `date` (YYYY-MM-DD). */
export function guideOn(task, date) {
  if (task.when === "weekly") return (task.days || []).includes(new Date(`${date}T12:00:00Z`).getUTCDay());
  return task.when === "daily" || task.date === date;
}

/** The tasks for `date`: those with no time first, as an all-day event is, then by time. */
export function guideFor(tasks, date) {
  return (tasks || []).filter((t) => guideOn(t, date)).sort((a, b) => (a.time || "").localeCompare(b.time || ""));
}

/** Whether a task is ticked off for `today`. Yesterday's ticks count for nothing, also while the copy is old. */
const guideTicked = (guide, task, today) => !!guide && guide.day === today && (guide.done || []).includes(task.id);

/** When a task is for, on any day but today: "Monday and Thursday, 7:30 AM", "Fri, Jan 2". */
export function guideWhen(task) {
  const day = task.when === "weekly" ? (task.days || []).map((d) => GUIDE_DAYS[d]).join(", ").replace(/, (\w+)$/, " and $1")
    : task.when === "once" ? longDate(task.date) : "Every day";
  return [day, guideClock(task.time)].filter(Boolean).join(", ");
}

/**
 * Which sitters are here now. Worked out from the times themselves, so each ends when it should even while the internet
 * is down and the copy is old.
 */
export function guideSitters(guide, today, minutes) {
  if (!guide) return [];
  const clock = `${today}T${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  const stay = guide.housesitter;
  return [guide.babysitter && guide.babysitter > clock ? "babysitter" : "", stay && stay.from <= today && stay.to >= today ? "housesitter" : ""].filter(Boolean);
}

/** What the guide is called in the kitchen, whoever is here (David, 2026-12-27: "house instructions and contacts"). */
const GUIDE_NAME = "House instructions and contacts";

/** Today's tasks and the calendar's events together, by time. */
export function guideToday(tasks, events, today, tz) {
  const minute = (e) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: tz || undefined }).format(new Date(e.start));
  return [
    ...guideFor(tasks, today).map((task) => ({ task, at: task.time || "", when: guideClock(task.time) })),
    ...eventsOn(events, today, tz).map((e) => ({ title: e.title, at: e.allDay ? "" : minute(e), when: e.allDay ? "All day" : timeRange(e, tz) })),
  ].sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * Who is here, on Calendar: one line. For a sitter, today's tasks, and a tap opens the guide. A task ticked off, or whose time has passed by more than an hour, is marked, so the page can leave those out
 * first when the line is full (drawGuideBand).
 */
export function guideBand(guide, today, minutes) {
  if (!guide) return "";
  if (!guideSitters(guide, today, minutes).length) return "";
  const due = guideFor(guide.tasks, today).map((t) => {
    const [h, m] = (t.time || "").split(":").map(Number);
    const done = guideTicked(guide, t, today);
    const past = done || (t.time && h * 60 + m + 60 < minutes);
    return `<span class="gb-item${past ? " gb-past" : ""}">${done ? `<span class="gb-tick" role="img" aria-label="Done">\u2713</span>` : ""}${t.time ? `<b>${guideClock(t.time)}</b>` : ""}<span class="gb-name">${esc(t.title)}</span></span>`;
  });
  return `<div class="guide-bar"><button type="button" class="guide-band" data-guide="open"><span class="gb-title">${GUIDE_NAME}</span><span class="gb-items">${due.join("")}</span><span class="gb-more" hidden></span><span class="row-go" aria-hidden="true">&rsaquo;</span></button></div>`;
}

/*
 * Bold, headings and links in Contacts and Instructions (David, 2026-12-27): `**bold**`, and a line that starts with "# " is a
 * heading. worker/guide-text.ts has the same rules, and the phone's editor writes them. Still family text: every piece is
 * escaped, and a link's address never goes into the markup.
 */
const GUIDE_BOLD = /\*\*(\S(?:.*?\S)?)\*\*/g;
const GUIDE_LINK = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;

function guideAddress(raw) {
  let u;
  try { u = new URL(/^www\./i.test(raw) ? `https://${raw}` : raw); } catch { return null; }
  return u.protocol === "https:" && !u.username && !u.password && !u.port && u.hostname.includes(".") ? u.href : null;
}
function guidePieces(text, bold) {
  const out = [];
  const add = (t, url) => { if (t) out.push({ text: t, ...(bold ? { bold: true } : {}), ...(url ? { url } : {}) }); };
  let at = 0;
  for (const m of text.matchAll(GUIDE_LINK)) {
    // What ends the sentence, or closes a bracket around the address, is not part of it.
    let raw = m[0].replace(/[.,;:!?*]+$/, "");
    while (/[)\]]$/.test(raw) && !raw.includes(raw.endsWith(")") ? "(" : "[")) raw = raw.slice(0, -1).replace(/[.,;:!?*]+$/, "");
    const url = guideAddress(raw);
    if (!url) continue;
    add(text.slice(at, m.index));
    add(raw, url);
    at = m.index + raw.length;
  }
  add(text.slice(at));
  return out;
}
/** The text line by line: [{heading, pieces: [{text, bold?, url?}]}]. An empty line has no pieces. */
export function guideLines(text) {
  return (text ? text.split("\n") : []).map((line) => {
    if (/^# +\S/.test(line)) return { heading: true, pieces: guidePieces(line.replace(/^# +/, "").replace(GUIDE_BOLD, "$1"), false) };
    const pieces = [];
    let at = 0;
    for (const m of line.matchAll(GUIDE_BOLD)) {
      pieces.push(...guidePieces(line.slice(at, m.index), false), ...guidePieces(m[1], true));
      at = m.index + m[0].length;
    }
    return { heading: false, pieces: [...pieces, ...guidePieces(line.slice(at), false)] };
  });
}
/** The nth link that opens here, as {url, host, kind}, or null. */
export function guideLink(text, sites, n) {
  const links = guideLines(text).flatMap((l) => l.pieces).map((p) => p.url && linkSite(p.url, sites)).filter(Boolean);
  return Number.isInteger(n) && n >= 0 && n < links.length ? links[n] : null;
}
/** A link is a button that names its site, as in a meal; one whose site isn't on the Pi's list yet has Add site beside it. */
function guideText(text, field, sites, canAdd) {
  let n = 0;
  const piece = (p) => {
    const site = p.url && linkSite(p.url, sites);
    const add = canAdd && p.url && !site ? addableHost(p.url) : null;
    if (site) return `<button type="button" class="link-chip" data-guide-link="${n++}" data-guide-field="${field}">Open ${site.kind === "doc" ? "the document" : esc(site.host)} &rsaquo;</button>`;
    if (add) return `<span class="link-add"><span class="link-add-text">Can't open ${esc(add)} yet</span><button type="button" class="btn" data-guide="site" data-guide-site="${esc(add)}">Add site</button></span>`;
    return p.bold ? `<b>${esc(p.text)}</b>` : esc(p.text);
  };
  let html = "", open = [];
  const close = () => { while (open.at(-1) === "") open.pop(); if (open.length) html += `<p class="guide-text">${open.join("\n")}</p>`; open = []; };
  for (const l of guideLines(text)) {
    const words = l.pieces.map(piece).join("");
    if (l.heading) { close(); html += `<h4>${words}</h4>`; }
    else if (words) open.push(words);
    else close();
  }
  close();
  return html;
}

/**
 * `sh` is {failed?, site?, siteBusy?, siteFailed?, wifi?: {status, name, qr}}; `rows` from guideToday. The Wi-Fi code is part of the page, with nothing to tap first
 * (David, 2026-12-27). The page is one sheet in two halves; one longer than the sheet scrolls by itself under its own bar
 * (David, 2026-12-27: "provide a bar to scroll"), so the tasks stay beside long instructions. `sites` are the sites a link
 * may open and `canAdd` whether one can be added here (/api/links); if not, a link shows as its address. `sh.site`: Add site was tapped, and this asks first.
 */
export function renderGuide(guide, sh, rows, today, sites = [], canAdd = false) {
  const head = (title, back = false) =>
    `<header class="sheet-head"><h2>${title}</h2><div class="sheet-actions">${back ? `<button type="button" class="btn" data-guide="back">Back</button>` : ""}<button type="button" class="btn" data-guide="close">Close</button></div></header>`;
  const note = (t) => `<p class="sheet-note">${t}</p>`;
  const w = sh.wifi || { status: "loading" };
  const qr = w.status === "ready" ? safeQr(w.qr) : null;
  const join = w.status === "loading" ? "Getting the code ready..."
    : qr ? `Point a phone's camera at the code to join <b>${esc(w.name)}</b>.`
    : w.status === "not_set" ? "No guest Wi-Fi is set. Add it on a phone: Family, House guide, Guest Wi-Fi."
    : "The code can't be read just now. It tries again every half minute.";
  if (sh.site) {
    return `<div class="sheet sheet-small">${head(`Add ${esc(sh.site)}?`, true)}` +
      (sh.siteFailed ? `<div class="banner banner-bad">Couldn't add ${esc(sh.site)}. Try again.</div>` : "") +
      `<p class="sheet-note">Links to ${esc(sh.site)} will open here.</p>` +
      `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-guide="site-add"${sh.siteBusy ? " disabled" : ""}>${sh.siteBusy ? "Adding..." : "Add it"}</button></div></div>`;
  }
  const { contacts = "", notes = "", tasks = [] } = guide || {};
  const words = (title, when) => `<span class="row-text"><span class="ev-title">${esc(title)}</span>${when ? `<span class="ev-when">${esc(when)}</span>` : ""}</span>`;
  const now = rows.map((r) => {
    if (!r.task) return `<li class="guide-row"><span class="guide-cal" aria-hidden="true">${GUIDE_CAL}</span>${words(r.title, r.when)}</li>`;
    const done = guideTicked(guide, r.task, today);
    return `<li><button type="button" class="guide-row guide-task${done ? " guide-done" : ""}" role="checkbox" aria-checked="${done}" data-guide-tick="${esc(r.task.id)}"><span class="guide-box" aria-hidden="true">${done ? "\u2713" : ""}</span>${words(r.task.title, r.when)}</button></li>`;
  });
  // A task for a day gone by is left out here too, for when the internet is down and the copy is old.
  const other = tasks.filter((t) => !guideOn(t, today) && !(t.when === "once" && t.date < today)).map((t) => `<li class="guide-row">${words(t.title, guideWhen(t))}</li>`);
  const list = (title, lis) => (lis.length ? `<h3>${title}</h3><ul class="guide-list">${lis.join("")}</ul>` : "");
  const text = (title, t, field) => (t ? `<h3>${title}</h3>${guideText(t, field, sites, canAdd)}` : "");
  // The code's place is kept while it is read, so nothing moves when it comes.
  const wifi = guide && guide.wifi && w.status !== "not_set"
    ? `<div class="guide-wifi"><h3>Guest Wi-Fi</h3><div class="guide-join"><div class="guide-qr">${qr || ""}</div><p>${join}</p></div></div>` : "";
  // Two halves (David, 2026-12-27: "contacts and instructions on the left. wifi and tasks on the right"). An empty one gives its room away.
  const sides = [text("Contacts", contacts, "contacts") + text("Instructions", notes, "notes"), wifi + list("Today", now) + list("Other days", other)].filter(Boolean);
  const none = !contacts && !notes && !tasks.length;
  return `<div class="sheet guide-sheet">${head(GUIDE_NAME)}` +
    (none ? note(guide && guide.state === "ok" ? "Nothing added yet. On a phone, open Family, then House guide." : "The guide can't be read just now. It tries again every minute.") : "") +
    (sh.failed ? `<p class="sheet-note guide-failed" role="alert">That didn't save. Try again in a minute.</p>` : "") +
    (sides.length ? `<div class="guide-sides">${sides.map((s) => `<div class="guide-half">${s}</div>`).join("")}</div>` : "") + `</div>`;
}

export function renderAppsHome(apps, playing = null, timerLeft = null, polls = false, guide = false) {
  // The kitchen Timer is an app of the wall's own (David, 2026-12-08): always last, whatever the Pi's file lists,
  // and there even while the list is read or when the file is missing, so a timer can always be started.
  const timer = timerTile(timerLeft);
  const youtube = apps && Array.isArray(apps.youtube) ? apps.youtube : [];
  const web = apps && Array.isArray(apps.web) ? apps.web : [];
  const yt = youtube.length
    ? `<button type="button" class="app-launch" data-apps-open="youtube" aria-label="YouTube picks, ${youtube.length} to choose from">${appIcon("youtube", "YouTube")}<span class="app-name">YouTube picks</span></button>`
    : "";
  const tiles = web.map((w, i) => {
    const raw = w && typeof w.title === "string" ? w.title : "";
    const title = esc(raw);
    // The app playing behind the wall (David, 2026-12-07): its tile brings the player back, marked "Playing".
    if (playing === i) return `<button type="button" class="app-launch app-playing" data-app-show="${i}" aria-label="${title}, playing. Show it">${appIcon(w && w.icon, raw)}<span class="app-name">${title}</span><span class="app-playing-tag">Playing</span></button>`;
    return `<button type="button" class="app-launch" data-app="${i}" aria-label="${title}">${appIcon(w && w.icon, raw)}<span class="app-name">${title}</span></button>`;
  });
  // The picks tile goes where the Pi's file places it among the others (first when it says nothing).
  const at = Number.isInteger(apps && apps.youtubeAt) ? Math.min(Math.max(apps.youtubeAt, 0), tiles.length) : 0;
  const all = [...tiles.slice(0, at), yt, ...tiles.slice(at), wordTile(), triviaTile(), skyTile(), hopTile(), chessTile(), polls ? pollsTile() : "", guide ? guideTile() : "", timer].filter(Boolean);
  // Big tiles centred on the screen (David, 2026-12-03: "we have a lot of space"): one row up to 4 apps, then
  // smaller tiles in rows of 4 (5 to 8) or 5 (9 or more), so added apps never push a tile off the screen.
  const fit = all.length <= 4 ? "few" : all.length <= 8 ? "some" : "many";
  return `<div class="apps-home"><div class="apps-row apps-${fit}">${all.join("")}</div></div>`;
}

/** Daily word's icon: five letter boxes, the middle one marked, Mantel's own (no game's look). */
const WORD_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="1.5" y="8.5" width="3.6" height="7" rx="0.8"/><rect x="5.9" y="8.5" width="3.6" height="7" rx="0.8"/><rect x="10.3" y="8.5" width="3.6" height="7" rx="0.8" class="on"/><rect x="14.7" y="8.5" width="3.6" height="7" rx="0.8"/><rect x="19.1" y="8.5" width="3.6" height="7" rx="0.8"/></svg>`;

/** The Daily word tile on Apps (David, 2026-12-12): Mantel's own game, before Timer. */
export function wordTile() {
  return `<button type="button" class="app-launch app-word" data-apps-open="word" aria-label="Daily word"><span class="app-icon app-icon-word">${WORD_ICON}</span><span class="app-name">Daily word</span></button>`;
}

export const WORD_ROWS = 6;
export const WORD_LEN = 5;
const PAD_ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
const MARK_WORDS = { right: "right place", near: "in the word, another place", no: "not in the word" };
const MARK_RANK = { right: 3, near: 2, no: 1 };

/** The best mark each letter has had so far (right beats near beats no), for the letter pad. */
export function padMarks(guesses) {
  const out = {};
  for (const g of Array.isArray(guesses) ? guesses : []) {
    const w = g && typeof g.word === "string" ? g.word : "";
    const m = g && Array.isArray(g.marks) ? g.marks : [];
    for (let i = 0; i < w.length; i++) {
      const was = out[w[i]];
      if (MARK_RANK[m[i]] && (!was || MARK_RANK[m[i]] > MARK_RANK[was])) out[w[i]] = m[i];
    }
  }
  return out;
}

/** What the line under the board says. */
export function wordNote(game, note) {
  if (note === "not_a_word") return "That word isn't in the list. Try another.";
  if (note === "short") return "Five letters, then Check.";
  if (note === "not_saved") return "That guess couldn't be saved. Try again.";
  if (note === "unavailable" || note === "full") return "The game isn't answering. Try again in a moment.";
  if (!game) return "Who's playing? Tap your name.";
  const n = game.guesses.length;
  if (game.solved) return n === 1 ? "Solved in one!" : `Solved in ${n}.`;
  if (game.done) return `Out of tries. The word was ${String(game.answer || "").toUpperCase()}.`;
  const left = WORD_ROWS - n;
  return n === 0 ? "Six tries to find today's five-letter word." : `${left} ${left === 1 ? "try" : "tries"} left.`;
}

function wordCell(letter, mark, label) {
  const cls = mark ? ` mark-${mark}` : letter ? " typed" : "";
  const dot = mark === "near" ? `<i class="near-dot" aria-hidden="true"></i>` : mark === "right" ? `<i class="right-bar" aria-hidden="true"></i>` : "";
  return `<span class="word-cell${cls}"${label ? ` aria-label="${esc(label)}"` : ""}>${letter ? esc(letter.toUpperCase()) : ""}${dot}</span>`;
}

/**
 * Daily word's screen: the board on the left; who is playing, the letter pad and the streaks on the right.
 * `people` are personChoices (family text, escaped); `game` is the server's view for the chosen player (or null);
 * `typing` the letters not yet checked; `board` the streak board; `note` a refusal to show under the board.
 */
export function renderWord(people, { player = null, game = null, typing = "", board = null, note = null, busy = false } = {}) {
  const list = Array.isArray(people) ? people : [];
  const chips = [...list.map((p) => ({ label: p.label, color: p.color })), { label: "Guest", color: null }]
    .map((p) => {
      const dot = p.color ? `<b class="pdot" style="--c:${p.color};--t:${inkOn(p.color)}" aria-hidden="true">${esc(initialOf(p.label))}</b>` : "";
      return `<button type="button" class="chip chip-person" data-word-player="${esc(p.label)}" aria-pressed="${player === p.label}">${dot}<span class="chip-name">${esc(p.label)}</span></button>`;
    }).join("");
  const guesses = game && Array.isArray(game.guesses) ? game.guesses : [];
  const rows = [];
  for (let r = 0; r < WORD_ROWS; r++) {
    const g = guesses[r];
    let cells = "";
    if (g) {
      for (let i = 0; i < WORD_LEN; i++) cells += wordCell(g.word[i], g.marks[i], `${g.word[i].toUpperCase()}, ${MARK_WORDS[g.marks[i]] || ""}`);
    } else if (r === guesses.length && game && !game.done) {
      const t = String(typing || "");
      for (let i = 0; i < WORD_LEN; i++) cells += wordCell(t[i] || "", null, null);
    } else {
      for (let i = 0; i < WORD_LEN; i++) cells += wordCell("", null, null);
    }
    rows.push(`<div class="word-row${r === guesses.length && game && !game.done ? " word-now" : ""}">${cells}</div>`);
  }
  const marks = padMarks(guesses);
  const off = !game || game.done || busy;
  const key = (k) => `<button type="button" class="word-key${marks[k] ? ` mark-${marks[k]}` : ""}" data-word-key="${k}"${off ? " disabled" : ""} aria-label="${k.toUpperCase()}${marks[k] ? `, ${MARK_WORDS[marks[k]]}` : ""}">${k.toUpperCase()}</button>`;
  const pad = PAD_ROWS.map((row, i) => {
    const keys = [...row].map(key).join("");
    if (i < 2) return `<div class="word-keys">${keys}</div>`;
    return `<div class="word-keys"><button type="button" class="word-key word-wide" data-word-key="back"${off ? " disabled" : ""} aria-label="Delete a letter">&#9003;</button>${keys}<button type="button" class="word-key word-wide word-check" data-word-key="check"${off ? " disabled" : ""}>Check</button></div>`;
  }).join("");
  const done = game && game.done;
  const say = wordNote(game, note);
  const streaks = renderWordStreaks(board);
  return `<div class="word${done ? " word-over" : ""}">` +
    `<div class="word-left"><div class="word-board" role="grid" aria-label="Guesses">${rows.join("")}</div>` +
    `<p class="word-note${note ? " word-note-bad" : game && game.solved ? " word-note-good" : ""}" role="status">${esc(say)}</p></div>` +
    `<div class="word-right"><div class="word-who" role="group" aria-label="Who is playing">${chips}</div>` +
    `<div class="word-pad">${pad}</div>${streaks}</div></div>`;
}

/** The streak board: the family's streak, then each person's streak, best and today. */
export function renderWordStreaks(board) {
  if (!board || typeof board !== "object") return `<div class="word-streaks"></div>`;
  const days = (n) => `${n} ${n === 1 ? "day" : "days"}`;
  const fam = Number.isInteger(board.family) ? board.family : 0;
  const today = (p) => p.today === "solved" ? `Solved in ${p.tries}` : p.today === "lost" ? "Out of tries" : p.today === "playing" ? "Playing" : "Not yet";
  const rows = (Array.isArray(board.players) ? board.players : []).map((p) =>
    `<tr><th scope="row">${esc(p.name)}</th><td class="word-today word-${esc(p.today)}">${esc(today(p))}</td><td>${esc(days(p.streak))}</td><td>${esc(days(p.best))}</td></tr>`).join("");
  return `<div class="word-streaks"><p class="word-family"><b>Family streak</b> ${esc(days(fam))}</p>` +
    (rows ? `<table class="word-table"><thead><tr><th scope="col">Who</th><th scope="col">Today</th><th scope="col">Streak</th><th scope="col">Best</th></tr></thead><tbody>${rows}</tbody></table>` : `<p class="word-none">No games yet. Today's could start a streak.</p>`) +
    `</div>`;
}

// ---- Family trivia (the games thread, David 2026-12-12/13) ----
// The game lives in the Worker's family room; phones answer at /app/trivia. The wall picks the category and length,
// shows the join code, each question with its clock, who has answered, the answer, and the scores.

const TRIVIA_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5h0"/></svg>`;

export function triviaTile() {
  return `<button type="button" class="app-launch app-trivia" data-apps-open="trivia" aria-label="Trivia"><span class="app-icon app-icon-trivia">${TRIVIA_ICON}</span><span class="app-name">Trivia</span></button>`;
}

/** The wall's categories, in the Worker's keys (worker/trivia-bank.ts). */
export const TRIVIA_CATS = [["mix", "Everything"], ["science", "Science"], ["geography", "Geography"], ["history", "History"], ["sports", "Sports"], ["movies", "Movies & TV"], ["music", "Music"], ["games", "Games"], ["animals", "Animals"], ["books", "Books & Art"]];
export const TRIVIA_LETTERS = ["A", "B", "C", "D"];
const TRIVIA_NOTES = {
  unavailable: "Can't reach the game. Still trying.",
  not_allowed: "Not allowed to reach the game. Check Manage on the phone.",
  not_configured: "Trivia needs the Worker's family room. It is not set up yet.",
  busy: "A game is being played. End it first.",
  no_players: "Nobody has joined yet. Scan the code with a phone.",
  bad_input: "That did not work. Try again.",
  no_game: "That game has ended.",
  not_now: "Too late for that.",
};

export const triviaCatName = (key) => (TRIVIA_CATS.find(([k]) => k === key) || [null, "Trivia"])[1];

/** Whole seconds left, from the game's end time and the wall's clock. */
export const triviaSecondsLeft = (game, now) => Math.max(0, Math.ceil((((game && game.endsAt) || 0) - now) / 1000));

function triviaScores(game, title) {
  const players = game && Array.isArray(game.players) ? game.players : [];
  const rows = players.map((p, i) => {
    const mark = game.phase === "question" ? `<span class="tv-done${p.answered ? " on" : ""}" aria-label="${p.answered ? "Answered" : "Not yet"}">${p.answered ? "&#10003;" : ""}</span>` : "";
    const gained = game.phase === "reveal" && p.gained > 0 ? `<span class="tv-gain">+${esc(String(p.gained))}</span>` : "";
    return `<li><span class="tv-rank">${i + 1}</span><span class="tv-name">${esc(p.name)}</span>${mark}${gained}<span class="tv-score">${esc(String(p.score))}</span></li>`;
  }).join("");
  return `<div class="tv-side"><p class="tv-side-head">${esc(title)}</p>${rows ? `<ol class="tv-scores">${rows}</ol>` : `<p class="tv-none">Nobody yet.</p>`}</div>`;
}

function triviaWins(wins) {
  const list = Array.isArray(wins) ? wins.slice(0, 8) : [];
  const rows = list.map((w) => `<li><span class="tv-name">${esc(w.name)}</span><span class="tv-score">${esc(String(w.wins))} ${w.wins === 1 ? "win" : "wins"}</span></li>`).join("");
  return `<div class="tv-side"><p class="tv-side-head">Most wins</p>${rows ? `<ol class="tv-scores tv-wins">${rows}</ol>` : `<p class="tv-none">No games won yet.</p>`}</div>`;
}

function triviaEndButton(confirmEnd) {
  if (!confirmEnd) return `<button type="button" class="btn tv-end" data-trivia-act="end">End Game</button>`;
  return `<div class="tv-confirm" role="group" aria-label="End this game?"><span>End this game? The scores go.</span>` +
    `<button type="button" class="btn btn-danger" data-trivia-act="end-yes">End It</button><button type="button" class="btn" data-trivia-act="end-no">Keep Playing</button></div>`;
}

/**
 * The Trivia screen. `t` is the page's trivia state: { read: {state, game, wins} | null, qr, cat, count, busy, note,
 * confirmEnd, setup } and `now` the wall's clock.
 */
/** The question credits: the built-in bank always, and the extra set's own line while a game uses it. */
export function triviaCredit(read) {
  const base = "Questions from the Open Trivia Database (opentdb.com), CC BY-SA 4.0.";
  return read && typeof read.credit === "string" && read.credit ? `${base} Also: ${esc(read.credit)}.` : base;
}

export function renderTrivia(t, now) {
  const read = t && t.read;
  const note = t && t.note ? `<p class="tv-note" role="status">${esc(TRIVIA_NOTES[t.note] || TRIVIA_NOTES.bad_input)}</p>` : "";
  if (!read) return `<div class="trivia tv-wait"><p class="tv-big">Reading the game...</p></div>`;
  if (read.state !== "ok" && !read.game) return `<div class="trivia tv-wait"><p class="tv-big">${esc(TRIVIA_NOTES[read.state] || TRIVIA_NOTES.unavailable)}</p></div>`;
  const game = read.game;
  if (!game || t.setup) {
    const cats = TRIVIA_CATS.map(([k, name]) => `<button type="button" class="chip tv-cat" data-trivia-cat="${k}" aria-pressed="${t.cat === k}">${esc(name)}</button>`).join("");
    const counts = [10, 20].map((n) => `<button type="button" class="seg-btn${t.count === n ? " on" : ""}" data-trivia-count="${n}" aria-pressed="${t.count === n}">${n} questions</button>`).join("");
    const playing = game && (game.phase === "question" || game.phase === "reveal");
    return `<div class="trivia tv-setup"><div class="tv-main"><p class="tv-head">Pick a category</p><div class="tv-cats" role="group" aria-label="Category">${cats}</div>` +
      `<p class="tv-head">How long</p><div class="seg" role="group" aria-label="How many questions">${counts}</div>` +
      `<button type="button" class="btn btn-primary tv-go" data-trivia-act="new"${t.busy || playing ? " disabled" : ""}>New Game</button>${note}` +
      `<p class="tv-small">${triviaCredit(read)}</p></div>${triviaWins(read.wins)}</div>`;
  }
  const head = `<p class="tv-head">${esc(triviaCatName(game.cat))}${game.number > 0 ? ` · Question ${esc(String(game.number))} of ${esc(String(game.of))}` : ` · ${esc(String(game.of))} questions`}</p>`;
  if (game.phase === "lobby") {
    const qr = t.qr ? `<div class="tv-qr" aria-label="Code for the phone's trivia page">${t.qr}</div>` : "";
    const n = game.players.length;
    return `<div class="trivia tv-lobby"><div class="tv-main">${head}<div class="tv-join">${qr}<div class="tv-join-words"><p class="tv-big">Scan to join</p>` +
      `<p class="tv-small">Or open Trivia in the phone app. Everyone answers on their phone.</p></div></div>` +
      `<div class="tv-acts"><button type="button" class="btn btn-primary" data-trivia-act="start"${n === 0 || t.busy ? " disabled" : ""}>Start${n ? ` with ${n}` : ""}</button>${triviaEndButton(t.confirmEnd)}</div>${note}</div>` +
      `${triviaScores(game, "Joined")}</div>`;
  }
  if (game.phase === "done") {
    const won = game.winners.length === 0 ? "Nobody scored this time." : game.winners.length === 1 ? `${game.winners[0]} wins!` : `Tie: ${game.winners.join(" and ")}`;
    return `<div class="trivia tv-done-screen"><div class="tv-main">${head}<p class="tv-winner">${esc(won)}</p>` +
      `<div class="tv-acts"><button type="button" class="btn btn-primary" data-trivia-act="again">Play Again</button><button type="button" class="btn" data-apps-back>Done</button></div>${note}</div>` +
      `${triviaScores(game, "Final scores")}</div>`;
  }
  const reveal = game.phase === "reveal";
  const who = (k) => reveal ? game.players.filter((p) => p.picked === k).map((p) => p.name) : [];
  const tiles = game.answers.map((a, k) => {
    const cls = reveal ? (k === game.right ? " tv-right" : " tv-wrong") : "";
    const names = who(k);
    return `<div class="tv-ans tv-a${k}${cls}"><b class="tv-letter">${TRIVIA_LETTERS[k]}</b><span class="tv-ans-text">${esc(a)}</span>` +
      (names.length ? `<span class="tv-picked">${esc(names.join(", "))}</span>` : "") + `</div>`;
  }).join("");
  const secs = triviaSecondsLeft(game, now);
  const answered = game.players.filter((p) => p.answered).length;
  const clock = reveal ? `<span class="tv-clock tv-clock-off">Answer</span>` : `<span class="tv-clock${secs <= 5 ? " tv-clock-low" : ""}" role="timer" aria-label="${secs} seconds left">${secs}</span>`;
  const status = reveal ? "" : `<p class="tv-small">${answered} of ${game.players.length} answered · answer on your phone</p>`;
  return `<div class="trivia tv-play${reveal ? " tv-reveal" : ""}"><div class="tv-main"><div class="tv-top">${head}${clock}</div>` +
    `<p class="tv-q">${esc(game.question || "")}</p><div class="tv-grid">${tiles}</div>${status}` +
    `<div class="tv-acts">${triviaEndButton(t.confirmEnd)}</div>${note}</div>${triviaScores(game, "Scores")}</div>`;
}

/** The stopwatch drawn as the rail's Timer was, on the accent: Mantel's own app, so no service's mark. */
const TIMER_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM9.500 2.500h5M12 2.500V5M12 13V9M18.500 6.500 20 5"/></svg>`;

// ---- Lightkeeper (the games thread, David 2026-12-14) ----
// Mantel's own arcade game (public/sky-game.mjs has the rules and the drawing). The page keeps the canvas; these draw
// the tile and the cards over it: who is playing before a game, "Paused" during one, and the result after.

/** Lightkeeper's icon: a comet falling toward a shield over a roof, Mantel's own. */
const SKY_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3.5l7 7" class="tail"/><circle cx="12.2" cy="11.7" r="1.9" class="head"/><path d="M6.5 15.5a7 7 0 0 1 11 0" class="arc"/><path d="M8 21v-3.2l4-2.8 4 2.8V21z" class="roof"/></svg>`;

export function skyTile() {
  return `<button type="button" class="app-launch app-sky" data-apps-open="sky" aria-label="Lightkeeper"><span class="app-icon app-icon-sky">${SKY_ICON}</span><span class="app-name">Lightkeeper</span></button>`;
}

/** The game's frame: the canvas, and the card layer over it (renderSkyCard fills it). */
export function renderSkyShell() {
  return `<div class="sky"><canvas class="sky-canvas" aria-label="Lightkeeper: tap the sky to open a shield where a comet will fly into it"></canvas><div class="sky-card-layer"></div></div>`;
}

/** The best scores, best first. `board` is [{name, best, wave, played}] (family text, escaped). */
export function skyBoard(board, player = null, unit = "Wave") {
  const rows = (Array.isArray(board) ? board : []).slice(0, 8).map((r) =>
    `<tr${r.name === player ? ` class="sky-me"` : ""}><th scope="row">${esc(r.name)}</th><td>${esc(Number(r.best).toLocaleString("en-US"))}</td><td>${esc(unit)} ${esc(r.wave)}</td></tr>`).join("");
  return rows
    ? `<table class="sky-table"><thead><tr><th scope="col">Who</th><th scope="col">Best</th><th scope="col">Reached</th></tr></thead><tbody>${rows}</tbody></table>`
    : `<p class="sky-none">No scores yet. Guest games aren't kept.</p>`;
}

/**
 * The card over the game. `t` is the page's Lightkeeper state: { phase: "pick" | "play" | "over", player, board,
 * paused, result: {score, wave, newBest, kept} | null, note }.
 */
export function renderSkyCard(people, t) {
  const list = Array.isArray(people) ? people : [];
  const player = t && typeof t.player === "string" ? t.player : null;
  const chips = [...list.map((p) => ({ label: p.label, color: p.color })), { label: "Guest", color: null }]
    .map((p) => {
      const dot = p.color ? `<b class="pdot" style="--c:${p.color};--t:${inkOn(p.color)}" aria-hidden="true">${esc(initialOf(p.label))}</b>` : "";
      return `<button type="button" class="chip chip-person" data-sky-player="${esc(p.label)}" aria-pressed="${player === p.label}">${dot}<span class="chip-name">${esc(p.label)}</span></button>`;
    }).join("");
  const note = t && t.note ? `<p class="sky-note">${esc(t.note)}</p>` : "";
  if (!t || t.phase === "pick") {
    return `<div class="sky-card"><h3 class="sky-title">Lightkeeper</h3>` +
      `<p class="sky-how">Comets are falling on the town. Tap the sky to open a shield where a comet will fly into it. Each shield uses light from the tower; it fills back up.</p>` +
      `<p class="sky-head">Who's playing?</p><div class="sky-who" role="group" aria-label="Who is playing">${chips}</div>` +
      `<button type="button" class="btn btn-primary sky-go" data-sky-act="play"${player ? "" : " disabled"}>Play</button>${note}` +
      skyBoard(t && t.board, player) + `</div>`;
  }
  if (t.phase === "play") {
    return t.paused ? `<button type="button" class="sky-card sky-paused" data-sky-act="resume"><span class="sky-title">Paused</span><span class="sky-how">Tap to carry on.</span></button>` : "";
  }
  const r = t.result || { score: 0, wave: 1, newBest: false, kept: false };
  const said = r.newBest && r.kept ? `A new best for ${player}!` : player === "Guest" ? "Guest games aren't kept." : "";
  return `<div class="sky-card"><h3 class="sky-title">The town has gone dark</h3>` +
    `<p class="sky-score"><b>${esc(Number(r.score).toLocaleString("en-US"))}</b> points, wave ${esc(r.wave)}</p>` +
    (said ? `<p class="sky-best">${esc(said)}</p>` : "") +
    `<div class="sky-acts"><button type="button" class="btn btn-primary" data-sky-act="again">Play Again</button><button type="button" class="btn" data-sky-act="who">Change Player</button></div>${note}` +
    skyBoard(t.board, player) + `</div>`;
}

// ---- Duck Dash (the games thread, David 2026-12-14; named by David) ----
// Mantel's own lane-crossing game (public/hop-game.mjs has the rules and the drawing). Like Lightkeeper, the page keeps
// the canvas and these draw the tile and the cards over it; the cards share Lightkeeper's look (the sky-card classes).

/** Duck Dash's icon: a duckling's head over a road's dashes and a wave, Mantel's own. */
const HOP_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 20h4M10 20h4M17.500 20h4" class="road"/><path d="M2.5 16.200c2-1.400 3.500-1.400 5.300 0s3.500 1.400 5.300 0 3.500-1.400 5.300 0" class="wave"/><circle cx="12" cy="8.200" r="4.600" class="body"/><path d="M15.800 8.600l3.600-.9-3.400 2.300z" class="beak"/><circle cx="13.600" cy="7" r=".9" class="eye"/></svg>`;

export function hopTile() {
  return `<button type="button" class="app-launch app-hop" data-apps-open="hop" aria-label="Duck Dash"><span class="app-icon app-icon-hop">${HOP_ICON}</span><span class="app-name">Duck Dash</span></button>`;
}

// ---- Chess (David 2026-12-20) ----
// Chess is its own page (public/chess/), shown by the wall in a frame; Apps only needs its tile.

/** Chess's icon: a knight's head in profile on a square, Mantel's own drawing. */
const CHESS_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path class="knight" d="M7.500 20.500h10M8.500 20.500c.3-2.600 1.400-4.400 3.300-5.900-1.300-.3-2.600.1-3.700.9-.9-.8-1-1.900-.3-2.800l3.600-4.500.1-2.200 1.500 1.300c3.200.5 5 3.300 5 7.300v5.900"/><circle class="eye" cx="13.300" cy="9.300" r=".8"/></svg>`;

export function chessTile() {
  return `<button type="button" class="app-launch app-chess" data-apps-open="chess" aria-label="Chess"><span class="app-icon app-icon-chess">${CHESS_ICON}</span><span class="app-name">Chess</span></button>`;
}

/** The game's frame: the canvas, and the card layer over it (renderHopCard fills it). */
export function renderHopShell() {
  return `<div class="hop"><canvas class="hop-canvas" aria-label="Duck Dash: tap above, below or beside the duckling to hop that way"></canvas><div class="sky-card-layer"></div></div>`;
}

/**
 * The card over Duck Dash. `t` is the page's Duck Dash state: { phase: "pick" | "play" | "over", player, board,
 * paused, result: {score, level, newBest, kept} | null, note }.
 */
export function renderHopCard(people, t) {
  const list = Array.isArray(people) ? people : [];
  const player = t && typeof t.player === "string" ? t.player : null;
  const chips = [...list.map((p) => ({ label: p.label, color: p.color })), { label: "Guest", color: null }]
    .map((p) => {
      const dot = p.color ? `<b class="pdot" style="--c:${p.color};--t:${inkOn(p.color)}" aria-hidden="true">${esc(initialOf(p.label))}</b>` : "";
      return `<button type="button" class="chip chip-person" data-hop-player="${esc(p.label)}" aria-pressed="${player === p.label}">${dot}<span class="chip-name">${esc(p.label)}</span></button>`;
    }).join("");
  const note = t && t.note ? `<p class="sky-note">${esc(t.note)}</p>` : "";
  if (!t || t.phase === "pick") {
    return `<div class="sky-card"><h3 class="sky-title">Duck Dash</h3>` +
      `<p class="sky-how">Help each duckling across the street and the creek to the nest. Tap above, below or beside it to hop that way. Ride the logs; the water and the traffic cost a life.</p>` +
      `<p class="sky-head">Who's playing?</p><div class="sky-who" role="group" aria-label="Who is playing">${chips}</div>` +
      `<button type="button" class="btn btn-primary sky-go" data-hop-act="play"${player ? "" : " disabled"}>Play</button>${note}` +
      skyBoard(t && t.board, player, "Level") + `</div>`;
  }
  if (t.phase === "play") {
    return t.paused ? `<button type="button" class="sky-card sky-paused" data-hop-act="resume"><span class="sky-title">Paused</span><span class="sky-how">Tap to carry on.</span></button>` : "";
  }
  const r = t.result || { score: 0, level: 1, newBest: false, kept: false };
  const said = r.newBest && r.kept ? `A new best for ${player}!` : player === "Guest" ? "Guest games aren't kept." : "";
  return `<div class="sky-card"><h3 class="sky-title">No ducklings left</h3>` +
    `<p class="sky-score"><b>${esc(Number(r.score).toLocaleString("en-US"))}</b> points, level ${esc(r.level)}</p>` +
    (said ? `<p class="sky-best">${esc(said)}</p>` : "") +
    `<div class="sky-acts"><button type="button" class="btn btn-primary" data-hop-act="again">Play Again</button><button type="button" class="btn" data-hop-act="who">Change Player</button></div>${note}` +
    skyBoard(t.board, player, "Level") + `</div>`;
}

/**
 * The Timer tile: opens the Timers sheet. While a timer runs it carries the soonest time left, as the playing app
 * carries "Playing" (`timerLeft` is railTimerLabel's text then, otherwise null).
 */
export function timerTile(timerLeft = null) {
  const left = typeof timerLeft === "string" && timerLeft ? timerLeft : null;
  const label = left ? `Timer, ${left} left` : "Timer";
  return `<button type="button" class="app-launch app-timer" data-timers="open" aria-label="${esc(label)}"><span class="app-icon app-icon-timer">${TIMER_ICON}</span><span class="app-name">Timer</span>` +
    (left ? `<span class="app-playing-tag timer-tag">${esc(left)}</span>` : "") + `</button>`;
}

/**
 * Close on every step inside Apps (Daily word, Trivia, Lightkeeper, Duck Dash, YouTube's picks), top right (David, 2026-12-13: "the <Apps
 * seems to break that pattern"; "yes, same for all"). Every app in the viewer closes with a filled Close at the top
 * right, so these do the same; it goes back to the Apps tiles.
 */
export function gameClose() {
  return `<button type="button" class="btn btn-primary game-close" data-apps-back="1">Close</button>`;
}
export function renderApps(youtube, { page = 0, perPage = 16 } = {}) {
  const head = `<h3 class="photos-day apps-head">YouTube</h3>`;
  if (youtube === null) return `${head}<div class="empty apps-empty">Reading the list...</div>`;
  const list = Array.isArray(youtube) ? youtube : [];
  if (!list.length) return `${head}<div class="empty apps-empty">No YouTube channels yet.</div>`;
  const per = Math.max(1, Number.isInteger(perPage) ? perPage : 16);
  const pages = Math.ceil(list.length / per);
  const at = Math.min(Math.max(Number.isInteger(page) ? page : 0, 0), pages - 1);
  const tiles = list.slice(at * per, at * per + per).map((p, i) => {
    const n = at * per + i;
    const kind = APP_KINDS[p && p.kind] || "Video";
    const title = esc(p && typeof p.title === "string" ? p.title : "");
    return `<button type="button" class="app-tile" data-youtube="${n}" aria-label="${title}, ${kind.toLowerCase()} on YouTube">` +
      YT_ICON +
      `<span class="app-title">${title}</span><span class="app-kind">${kind}</span></button>`;
  }).join("");
  return `${head}<div class="apps-grid">${tiles}</div>`;
}

/** How many pages Apps > YouTube takes. */
export function appsPageCount(youtube, perPage) {
  const n = Array.isArray(youtube) ? youtube.length : 0;
  const per = Math.max(1, Number.isInteger(perPage) ? perPage : 16);
  return Math.max(1, Math.ceil(n / per));
}

/** The page bar for Apps: the same bar as Photos, its arrows naming what they do. */
export function appsBar(page, pages) {
  if (!Number.isInteger(pages) || pages < 2) return "";
  const at = Math.min(Math.max(Number.isInteger(page) ? page : 0, 0), pages - 1);
  const back = at <= 0 ? " disabled" : "";
  const fwd = at >= pages - 1 ? " disabled" : "";
  return (
    `<div class="week-bar"><div class="week-step"><button type="button" class="week-arrow" data-apps-page="-1" aria-label="Previous page"${back}>&lsaquo;</button>` +
    `<span class="week-range page-name" aria-live="polite">Page ${at + 1} of ${pages}</span>` +
    `<button type="button" class="week-arrow" data-apps-page="1" aria-label="Next page"${fwd}>&rsaquo;</button></div></div>`
  );
}

/** True for a photo that can be deleted from the wall: any picture (David, 2026-11-30). How a NAS photo is dealt with (hidden for the photo job) is the back end's business; the screen is the same. */
export function canDeletePhoto(item) {
  return !!item && item.type === "image";
}

/**
 * "Delete this photo?" over the held photo: names the photo by its day, says it is removed from the wall (the same for every photo), and
 * asks. `p` is {item, now, tz, busy, error}. Cancel leaves it as it was; Delete is the one main action, bottom right.
 * It opens on a long press on the held photo (David, 2026-11-30); a tap anywhere else still leaves the slideshow.
 */
export function renderPhotoDelete(p = {}) {
  const item = p.item || {};
  const at = Number(item.at);
  const when = Number.isFinite(at) && at > 0 ? dayLabel(dayKey(at, p.tz), dayKey(p.now ?? Date.now(), p.tz), at, p.tz) : "";
  // The same question for every photo (David, 2026-11-30): where it came from is the back end's business, not the family's.
  const named = when && when !== "Date unknown" ? `From ${when === "Today" || when === "Yesterday" ? when.toLowerCase() : when}. ` : "";
  const error = p.error ? `<div class="banner banner-bad">Couldn't delete the photo. Try again.</div>` : "";
  // From the slideshow its buttons are data-show; from the grid's X (2026-12-07) they are data-photo-del, with the
  // photo itself shown small so it is clear which one goes.
  const act = p.grid ? "data-photo-del" : "data-show";
  const pic = p.grid && typeof item.id === "string" && /^[0-9a-f]{16}$/.test(item.id) ? `<img class="photo-del-pic" alt="" src="/thumb/${item.id}">` : "";
  return (
    `<div class="sheet sheet-small"><header class="sheet-head"><h2>Delete this photo?</h2><button type="button" class="btn" ${act}="close">Cancel</button></header>${error}${pic}` +
    `<p class="sheet-note">${esc(named)}It is removed from the slideshow.</p>` +
    `<div class="sheet-actions"><button type="button" class="btn btn-danger" ${act}="${p.grid ? "commit" : "delete-commit"}"${p.busy ? " disabled" : ""}>${p.busy ? "Deleting..." : "Delete"}</button></div></div>`
  );
}

/**
 * The step "+ Add" opens on Photos when there is more than one way to add (David, 2026-11-29): `ways` is
 * {phone, usb}, true for each the Pi has on. One way needs no step (the caller goes straight to it); none
 * shows nothing. Close only, no main action: nothing is written from here.
 */
export function renderPhotosAdd(ways) {
  const w = ways || {};
  if (w.phone !== true && w.usb !== true) return "";
  const head = `<header class="sheet-head"><h2>Add photos</h2><button type="button" class="btn" data-photos-add="close">Close</button></header>`;
  const way = (key, label) => `<button type="button" class="btn way" data-photos-add="${key}">${label}</button>`;
  return `<div class="sheet sheet-small photos-add">${head}<div class="ways">${w.phone === true ? way("phone", "From a phone") : ""}${w.usb === true ? way("usb", "From a USB stick") : ""}</div></div>`;
}

/**
 * The Photos glyph from the left nav (public/index.html), so the phone sheet reads as being about photos at a
 * glance (Q4, Photos phase C). Drawn, never filled, like the nav.
 */
export const PHOTO_GLYPH = "M4.500 4h15A1.500 1.500 0 0 1 21 5.500v13a1.500 1.500 0 0 1-1.500 1.500h-15A1.500 1.500 0 0 1 3 18.500v-13A1.500 1.500 0 0 1 4.500 4ZM3.500 17l5-5 4 4 3-3 5 5M15.500 9.500a1 1 0 1 0 0-.010";

export function newPhoneUpload() {
  return { status: "loading" };
}

/** The Pi's QR code, only if it is exactly the shape src/qr.ts draws (a rect and one path of moves). */
export function safeQr(svg) {
  return typeof svg === "string" &&
    /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d{1,3} \d{1,3}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="\d{1,3}" height="\d{1,3}" fill="#fff"\/><path d="[Mhvz0-9 -]*" fill="#000"\/><\/svg>$/.test(svg)
    ? svg : null;
}

/**
 * `p` is {status: "loading" | "ready" | "off" | "nonet" | "failed", url?, qr?, wifi?, back?}. Close, and Back
 * when it was opened from the "Add photos" step (one level, keeping nothing to keep).
 */
export function renderPhoneUpload(p) {
  const back = p.back === true ? `<button type="button" class="btn" data-phone="back">Back</button>` : "";
  const head = `<header class="sheet-head"><h2>Add photos from a phone</h2>${back}<button type="button" class="btn" data-phone="close">Close</button></header>`;
  const note = (t) => `<p class="sheet-note">${t}</p>`;
  const qr = p.status === "ready" ? safeQr(p.qr) : null;
  const body = p.status === "loading" ? note("Getting the code ready...")
    : p.status === "ready" && qr && typeof p.url === "string"
      ? `<svg class="phone-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="${PHOTO_GLYPH}"/></svg>` +
        `<div class="phone-qr">${qr}</div>` +
        `<p class="phone-steps">On a phone on the ${typeof p.wifi === "string" && p.wifi ? `<span class="phone-wifi">${esc(p.wifi)}</span>` : "home"} Wi-Fi, point the camera at the code, or open <span class="phone-url">${esc(p.url)}</span></p>` +
        note("Pick the photos on the phone, then tap Upload. They show in the slideshow within a minute.")
      : p.status === "off" ? note("Adding photos from a phone is not turned on.")
      : p.status === "nonet" ? note("Not on the Wi-Fi, so a phone cannot add photos.")
      : note("The code isn't ready. Close this and try again in a minute.");
  return `<div class="sheet sheet-small phone-sheet">${head}${body}</div>`;
}

/** Photos a page of the USB picker holds: six across, two down (fits every text size; scripts/sheet-fit.mjs). */
export const USB_PAGE = 12;

/** A fresh USB picker; `back` when it was opened from the "Add photos" step. */
export function newUsbImport(back) {
  return { status: "loading", back: back === true, sticks: [], stick: null, photos: [], page: 0, picked: [], marks: {}, busy: null, note: null };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * The USB picker (step 4, David 2026-11-29): "Add photos from a USB stick". `u` is
 * {status: "loading" | "none" | "reading" | "empty" | "failed" | "ready", back, sticks: [{key, label}], stick (key),
 *  photos: [{id, at}] newest first, page, picked: [id], marks: {id: "done" | "bad"}, busy: {done, total} | null,
 *  note: {bad: bool, text} | null}.
 * With no stick in, the sheet watches for one (the page asks every 2 s while it is open) and says it is waiting;
 * there is no Look again there. A photo already on the wall is dimmed with "Added"; a tap on it is refused and the
 * sheet says so, and Pick all leaves it out. Tiles are the stick's photos as small copies; a tap picks or unpicks one (✓). One main action, "Add N photos",
 * which reads "Adding 4 of 12..." while it runs. Back (from the step) and Close always work. The stick's own name
 * is display text from the system and is escaped. Never scrolls: twelve a page, ‹ Page 2 of 5 › when there are more.
 */
export function renderUsbImport(u) {
  if (!u) return "";
  const back = u.back === true ? `<button type="button" class="btn" data-usb="back">Back</button>` : "";
  const head = `<header class="sheet-head"><h2>Add photos from a USB stick</h2>${back}<button type="button" class="btn" data-usb="close">Close</button></header>`;
  const note = (t) => `<p class="sheet-note">${t}</p>`;
  const again = `<div class="sheet-actions"><button type="button" class="btn" data-usb="again">Look again</button></div>`;
  if (u.status !== "ready") {
    const body = u.status === "loading" ? note("Looking for a USB stick...")
      : u.status === "reading" ? note("Reading the photos on the stick...")
      : u.status === "none" ? note("No USB stick found. Put one in the USB port.") + `<p class="sheet-note usb-wait">Waiting for a stick...</p>`
      : u.status === "empty" ? note("No photos found on this stick. JPEG, PNG and HEIC photos work.") + again
      : note("Can't read the USB stick. Take it out, put it back, then tap Look again.") + again;
    return `<div class="sheet sheet-small usb-sheet">${head}${body}</div>`;
  }
  const photos = Array.isArray(u.photos) ? u.photos : [];
  const pages = Math.max(1, Math.ceil(photos.length / USB_PAGE));
  const page = Math.min(Math.max(0, u.page | 0), pages - 1);
  const picked = new Set(Array.isArray(u.picked) ? u.picked : []);
  const marks = u.marks || {};
  const busy = u.busy && typeof u.busy.total === "number" ? u.busy : null;
  const sticks = Array.isArray(u.sticks) && u.sticks.length > 1
    ? `<div class="usb-sticks" role="group" aria-label="USB sticks">${u.sticks.map((k) => `<button type="button" class="chip" data-usb-stick="${esc(k.key)}" aria-pressed="${k.key === u.stick}"${busy ? " disabled" : ""}>${esc(k.label)}</button>`).join("")}</div>`
    : "";
  const tiles = photos.slice(page * USB_PAGE, page * USB_PAGE + USB_PAGE).map((p) => {
    const on = picked.has(p.id);
    const mark = marks[p.id] === "done" ? `<span class="usb-mark usb-done" aria-hidden="true">✓</span>`
      : marks[p.id] === "bad" ? `<span class="usb-mark usb-bad" aria-hidden="true">✕</span>`
      : on ? `<span class="usb-mark" aria-hidden="true">✓</span>` : "";
    const when = typeof p.at === "number" && p.at > 0 ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(p.at) : "date unknown";
    const was = p.added === true;
    const said = marks[p.id] === "done" ? ", added" : was ? ", already added" : marks[p.id] === "bad" ? ", could not be added" : "";
    const src = `/api/usb/thumb?stick=${encodeURIComponent(u.stick)}&id=${encodeURIComponent(p.id)}`;
    const tag = was ? `<span class="usb-added-tag" aria-hidden="true">Added</span>` : "";
    // "usb-loading" until the small copy arrives (panel.mjs takes it off on load): the stick's copies are made on
    // request and can take a few seconds, and a plain grey tile read as broken (rubric tracker row 21).
    return `<button type="button" class="usb-tile usb-loading${on ? " on" : ""}${was ? " usb-added" : ""}" data-usb-photo="${esc(p.id)}" aria-pressed="${on}"${was ? ` aria-disabled="true"` : ""} aria-label="Photo from ${esc(when)}${said}"${busy ? " disabled" : ""}><img src="${esc(src)}" alt="" draggable="false">${mark}${tag}</button>`;
  }).join("");
  const bar = pages > 1
    ? `<div class="usb-pages"><button type="button" class="btn usb-arrow" data-usb="prev" aria-label="Previous page"${page === 0 || busy ? " disabled" : ""}>‹</button><span class="usb-page">Page ${page + 1} of ${pages}</span><button type="button" class="btn usb-arrow" data-usb="next" aria-label="Next page"${page === pages - 1 || busy ? " disabled" : ""}>›</button></div>`
    : `<div class="usb-pages"></div>`;
  const n = picked.size;
  const onWall = photos.filter((p) => p.added === true).length;
  const left = photos.length - onWall;
  const all = n > 0
    ? `<button type="button" class="btn" data-usb="none"${busy ? " disabled" : ""}>Clear</button>`
    : left > 0 ? `<button type="button" class="btn" data-usb="all">Pick all ${left}</button>` : "";
  const main = busy ? `<button type="button" class="btn btn-primary" disabled>Adding ${busy.done + 1 > busy.total ? busy.total : busy.done + 1} of ${busy.total}...</button>`
    : n > 0 ? `<button type="button" class="btn btn-primary" data-usb="add">Add ${plural(n, "photo", "photos")}</button>`
    : `<button type="button" class="btn" disabled>Pick photos</button>`;
  const banner = u.note && typeof u.note.text === "string" ? `<div class="banner${u.note.bad ? " banner-bad" : ""}">${esc(u.note.text)}</div>` : "";
  const hint = note(left === 0 ? `All ${plural(photos.length, "photo", "photos")} on this stick are already added.`
    : onWall > 0 ? `${plural(photos.length, "photo", "photos")} on the stick, ${onWall} already added. Tap the ones to add.`
    : `${plural(photos.length, "photo", "photos")} on the stick. Tap the ones to add.`);
  return `<div class="sheet usb-sheet usb-ready">${head}${sticks}${hint}<div class="usb-grid">${tiles}</div>${banner}<div class="usb-foot">${bar}<div class="usb-acts">${all}${main}</div></div></div>`;
}

export function renderHome(h) {
  if (!h) return "";
  const head = (title, back) => `<header class="sheet-head"><h2>${title}</h2>${back ? `<button type="button" class="btn" data-home="back">Back</button>` : ""}<button type="button" class="btn" data-home="close">Close</button></header>`;
  if (h.step === "confirm" && h.pick) {
    return `<div class="sheet sheet-small">${head("Use this as home?", true)}` +
      `<dl class="check"><dt>Home</dt><dd class="check-name">${esc(h.pick.name)}</dd></dl>` +
      `<p class="sheet-note">The weather, weather alerts and address search will use this town.</p>` +
      (h.reason ? `<div class="banner banner-bad">${esc(homeProblem(h.reason))}</div>` : "") +
      `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-home="save"${h.busy ? " disabled" : ""}>${h.busy ? "Saving..." : "Save"}</button></div></div>`;
  }
  if (h.step === "pick") {
    const body = h.status === "loading" ? `<p class="sheet-note">Looking up towns...</p>`
      : h.status === "ok" ? `<div class="place-list">${h.results.map((r, i) => `<button type="button" class="btn place-pick" data-home-pick="${i}">${esc(r.name)}</button>`).join("")}</div>`
      : h.status === "none" ? `<p class="sheet-note">No towns found. Go back and check the spelling.</p>`
      : `<p class="sheet-note">${esc(homeProblem(h.reason))}</p>`;
    return `<div class="sheet">${head("Pick your town", true)}<p class="sheet-note">Towns matching \u201c${esc(h.text.trim())}\u201d:</p>${body}</div>`;
  }
  const can = h.text.trim().length >= 2;
  return `<div class="sheet">${head("Home", false)}` +
    `<p class="sheet-note">Now: ${esc(homeLabel(h.current))}. Type your town, then Search.</p>` +
    `<div class="add-row add-row-fields"><button type="button" class="field on" data-home="field"><span class="field-label">Town</span><span class="field-text">${esc(h.text)}<span class="caret"></span></span></button>` +
    `<button type="button" class="btn add-find" data-home="search"${can ? "" : " disabled"}>Search</button></div>` +
    keyboard(h.shift) + `</div>`;
}

/*
 * Wi-Fi (David, 2026-11-29 and 2026-12-02): change the network the wall is on, from Settings > Display. A sheet:
 * the networks nearby (strongest first, six a page), a network's password with the wall keyboard, Join, then the
 * result. If the join fails the server has already gone back to the old network, and the sheet says which. Network
 * names come from the air: escaped, never markup. The password shows as dots unless Show is On; it is never put in
 * an attribute, a toast or a log, and the sheet forgets it when it closes.
 * `w` is {step: "list" | "password" | "joining" | "done", status: "loading" | "ok" | "failed", reason, networks,
 *  page, current, pick: network | null, text, shift, show, result: {ok, current} | {ok: false, reason, back, tried, previous} | null}.
 */
export const WIFI_PAGE = 6;
const WIFI_PROBLEMS = {
  // NetworkManager asks for the password again both when it is wrong and when the access point never let the
  // wall in (2026-12-02, a band the Pi could not use), so this does not blame the password alone.
  wrong_password: (n) => `Couldn't join ${n}. The password may be wrong, or that network can't be used here.`,
  not_found: (n) => `${n} isn't in range now. Look again.`,
  stale: () => "This list is out of date. Look again.",
  failed: (n) => `Couldn't join ${n}.`,
  busy: () => "Already joining a network. Wait a minute, then try again.",
  not_allowed: () => "Changing Wi-Fi isn't set up yet.",
  unavailable: () => "Can't reach the Wi-Fi settings right now.",
  unsupported: (n) => `${n} needs a work sign-in, which isn't possible here.`,
  invalid: () => "That password can't be used. Check it and try again.",
};
/** The sentence for a reason; `name` is already escaped. Anything unknown reads as "unavailable". */
export function wifiProblem(reason, name) {
  const f = Object.prototype.hasOwnProperty.call(WIFI_PROBLEMS, reason) ? WIFI_PROBLEMS[reason] : WIFI_PROBLEMS.unavailable;
  return f(name);
}
export function newWifi(current) {
  return { step: "list", status: "loading", reason: null, networks: [], page: 0, current: typeof current === "string" ? current : null, pick: null, text: "", shift: false, sym: false, show: false, result: null };
}
/** A scan's answer as the list's state; anything malformed is "unavailable", never a partial list. */
export function wifiResults(answer) {
  if (!answer || answer.ok !== true || !Array.isArray(answer.networks)) {
    return { status: "failed", reason: answer && typeof answer.reason === "string" ? answer.reason : "unavailable", networks: [], page: 0 };
  }
  const networks = answer.networks.filter((n) => n && typeof n.ssid === "string" && n.ssid !== "" && typeof n.signal === "number")
    .map((n) => ({ ssid: n.ssid, signal: n.signal, secure: n.secure === true, enterprise: n.enterprise === true, current: n.current === true, saved: n.saved === true }));
  return { status: "ok", reason: null, networks, page: 0 };
}
/** A password NetworkManager can take: 8 to 63 printable characters, or 64 hex digits; none for an open or saved network. */
export function wifiCanJoin(w) {
  if (!w || !w.pick) return false;
  if (!w.pick.secure || w.pick.saved) return true;
  const t = w.text;
  return /^[0-9a-fA-F]{64}$/.test(t) || (t.length >= 8 && t.length <= 63 && /^[\x20-\x7e]+$/.test(t));
}
/**
 * Where the wall is after a failed join. Refused before trying: nothing changed, so it is where it was.
 * After a try: back on a network, still getting back on the old one, or on none.
 */
export function wifiWhere(r, current) {
  if (r.tried !== true) return current ? `Nothing changed. Still on ${esc(current)}.` : "";
  if (r.back) return r.back === r.previous ? `Back on ${esc(r.back)}.` : `Now on ${esc(r.back)}.`;
  if (r.previous) return `Still getting back on ${esc(r.previous)}. Check the Wi-Fi line in Settings in a minute.`;
  return "Not on Wi-Fi now. Pick a network to join.";
}
const signalWord = (s) => (s >= 67 ? "Strong" : s >= 34 ? "Good" : "Weak");
export function renderWifi(w) {
  if (!w) return "";
  const head = (title, back, close = true) => `<header class="sheet-head"><h2>${title}</h2>${back ? `<button type="button" class="btn" data-wifi="back">Back</button>` : ""}${close ? `<button type="button" class="btn" data-wifi="close">Close</button>` : ""}</header>`;
  const name = w.pick ? esc(w.pick.ssid) : "";
  if (w.step === "joining" && w.pick) {
    return `<div class="sheet sheet-small wifi-sheet">${head(`Joining ${name}`, false, false)}` +
      `<p class="sheet-note">Joining ${name}... This can take up to 3 minutes. If it doesn't work, it goes back to ${w.current ? esc(w.current) : "the network it was on"}.</p></div>`;
  }
  if (w.step === "done" && w.pick && w.result) {
    const r = w.result;
    if (r.ok) {
      return `<div class="sheet sheet-small wifi-sheet">${head("Wi-Fi", false)}<div class="banner">Now on ${esc(r.current)}.</div>` +
        `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-wifi="close">Done</button></div></div>`;
    }
    const where = wifiWhere(r, w.current);
    const again = r.reason === "not_found" || r.reason === "stale" ? `<button type="button" class="btn" data-wifi="list">Look again</button>`
      : `<button type="button" class="btn btn-primary" data-wifi="retry">Try again</button>`;
    return `<div class="sheet sheet-small wifi-sheet">${head("Wi-Fi", false)}<div class="banner banner-bad">${wifiProblem(r.reason, name)}</div>` +
      `${where ? `<p class="sheet-note">${where}</p>` : ""}<div class="sheet-actions">${again}</div></div>`;
  }
  if (w.step === "password" && w.pick) {
    const shown = w.show ? esc(w.text) : "\u2022".repeat(Array.from(w.text).length);
    const can = wifiCanJoin(w);
    return `<div class="sheet wifi-sheet">${head(`Join ${name}`, true)}` +
      `<div class="add-row add-row-fields"><button type="button" class="field on wifi-field" data-wifi="field"><span class="field-label">Password</span><span class="field-text wifi-pw">${shown}<span class="caret"></span></span></button>` +
      `<div class="wifi-show">${onOff(`data-wifi-show="${w.show ? "off" : "on"}"`, w.show === true, "Show the password", `<span class="field-label">Show</span>`)}</div>` +
      `<button type="button" class="btn btn-primary add-find" data-wifi="join"${can ? "" : " disabled"}>Join</button></div>` +
      keyboard(w.shift, w.sym === true) + `</div>`;
  }
  const now = `<p class="sheet-note">${w.current ? `Now on ${esc(w.current)}.` : "Not on Wi-Fi now."} Tap a network to join it.</p>`;
  const again = `<button type="button" class="btn" data-wifi="list"${w.status === "loading" ? " disabled" : ""}>Look again</button>`;
  if (w.status !== "ok") {
    const body = w.status === "loading" ? `<p class="sheet-note">Looking for networks...</p>` : `<div class="banner banner-bad">${wifiProblem(w.reason, "")}</div>`;
    return `<div class="sheet sheet-small wifi-sheet">${head("Wi-Fi", false)}${now}${body}<div class="sheet-actions">${again}</div></div>`;
  }
  if (w.networks.length === 0) {
    return `<div class="sheet sheet-small wifi-sheet">${head("Wi-Fi", false)}${now}<p class="sheet-note">No networks found nearby.</p><div class="sheet-actions">${again}</div></div>`;
  }
  const pages = Math.max(1, Math.ceil(w.networks.length / WIFI_PAGE));
  const page = Math.min(Math.max(0, w.page | 0), pages - 1);
  const list = w.networks.slice(page * WIFI_PAGE, page * WIFI_PAGE + WIFI_PAGE).map((n, j) => {
    const i = page * WIFI_PAGE + j;
    const tag = n.current ? "On now" : n.enterprise ? "Can't join from here" : n.saved ? "Saved" : n.secure ? "Password" : "Open";
    const off = n.current || n.enterprise;
    return `<button type="button" class="btn place-pick wifi-pick" data-wifi-pick="${i}"${off ? ` aria-disabled="true"` : ""}>` +
      `<span class="wifi-name">${esc(n.ssid)}</span><span class="wifi-meta">${tag} \u00b7 ${signalWord(n.signal)}</span></button>`;
  }).join("");
  const bar = pages > 1
    ? `<div class="usb-pages"><button type="button" class="btn usb-arrow" data-wifi="prev" aria-label="Previous page"${page === 0 ? " disabled" : ""}>\u2039</button><span class="usb-page">Page ${page + 1} of ${pages}</span><button type="button" class="btn usb-arrow" data-wifi="next" aria-label="Next page"${page === pages - 1 ? " disabled" : ""}>\u203a</button></div>`
    : `<div class="usb-pages"></div>`;
  return `<div class="sheet wifi-sheet">${head("Wi-Fi", false)}${now}<div class="place-list">${list}</div><div class="usb-foot">${bar}<div class="usb-acts">${again}</div></div></div>`;
}

/** The Settings line's words: the network the wall is on, "Not on Wi-Fi", or "Joining..." while a join runs. */
export function wifiLabel(info) {
  if (!info) return "";
  if (info.busy) return "Joining...";
  if (info.available === false) return "Not available";
  return typeof info.current === "string" && info.current ? info.current : "Not on Wi-Fi";
}

export function renderSettings(settings, status, tab) {
  const s = settings;
  const week = status.week || {};
  // With Meals off, its tab goes too, and the screensaver's Weather and Meals rows follow their sections.
  const tabs = SETTINGS_TABS.filter((t) => t.key !== "meals" || sectionShown(s, "meals"));
  const picked = settingsTab(tab);
  const shown = tabs.some((t) => t.key === picked) ? picked : tabs[0].key;
  const photoCount = (n) => { const k = Number(n) || 0; return k === 0 ? "None yet" : k === 1 ? "1 photo" : `${k} photos`; };
  const groups = {
    calendar:
      `<section><h2>Calendar</h2>` +
      row("Start week on", seg("calendar.weekStart", s.calendar.weekStart, [["sunday", "Sunday"], ["monday", "Monday"], ["today", "Today"]])) +
      switchRow("Dim past events", "calendar.dimPast", s.calendar.dimPast) +
      switchRow("Shade weekends", "calendar.shadeWeekends", s.calendar.shadeWeekends) +
      // On Calendar, not General (2026-12-12): General is full at Large, and polls show on today's card.
      switchRow("Family polls", "polls", s.polls !== false, "on the calendar and over the photos") +
      switchRow("Countdowns", "countdowns", s.countdowns !== false, "beside today and over the photos") +
      `</section>`,
    meals:
      `<section><h2>Meals on the calendar</h2>` +
      MEAL_KINDS.map((k) => switchRow(k.label, `calendarMeals.${k.key}`, (s.calendarMeals || {})[k.key] === true)).join("") +
      `</section>` +
      `<section><h2>Meal times</h2>` +
      // The clock's fixed width, so "10:00 AM" does not push Breakfast's stepper out of line with the rest.
      MEAL_TIME_KINDS.map((k) => { const v = (s.mealTimes || {})[k.key]; return row(k.label, stepper(`mealTimes.${k.key}`, v, 15, 1440, 15, minutesLabel(v), " step-clock")); }).join("") +
      `<p class="set-hint">When a meal leaves the screensaver.</p></section>`,
    display:
      // Sleep first, and the calendar's times inside it, with the rule in words (David, 2026-12-09); beside it, the
      // screensaver's start, the sections and the text: everything that changes what the wall shows.
      `<div class="set-col">` +
      `<section class="set-sleep"><h2>Sleep</h2>` +
      switchRow("Dark at night", "sleep.enabled", s.sleep.enabled, `a touch wakes it for ${idleLabel(Number(s.idleSeconds) || 300)}`) +
      `<div class="set-sub${s.sleep.enabled ? "" : " off"}">` +
      row("From", clockStepper("sleep.from", s.sleep.from)) +
      row("Until", clockStepper("sleep.to", s.sleep.to)) +
      `</div>` +
      `<h3>Calendar instead of screensaver</h3>` +
      calendarTimesList((s.schedule || {}).times) +
      screenRule(s).map((t) => `<p class="set-rule">${t}</p>`).join("") +
      `</section></div>` +
      `<div class="set-col">` +
      `<section><h2>Screensaver</h2>` +
      `<div class="set-label set-above">Start after, with no touch</div>` +
      seg("idleSeconds", idleValue(s.idleSeconds), idleChoices(s.idleSeconds).map((v) => [v, idleLabel(v)]), "Start the screensaver after") +
      `</section>` +
      `<section><h2>Slideshow</h2>` +
      row("Order", seg("slideshow.order", s.slideshow.order, [["chronological", "Oldest first"], ["shuffle", "Shuffle"]])) +
      row("Position", seg("slideshow.fit", s.slideshow.fit, [["fit", "Fit"], ["fill", "Fill"]])) +
      switchRow("Blur background", "slideshow.blur", s.slideshow.blur) +
      row("Seconds per photo", stepper("slideshow.seconds", s.slideshow.seconds, 5, 120, 5, String(s.slideshow.seconds))) +
      switchRow("Today in history", "history", s.history !== false) +
      switchRow("Jokes", "jokes", s.jokes !== false) +
      switchRow("Quotes", "quotes", s.quotes !== false) +
      `</section></div>` +
      `<div class="set-col">` +
      `<section class="set-sections"><h2>Sections</h2>` +
      SECTIONS.map((x) => switchRow(x.label, `sections.${x.key}`, sectionShown(s, x.key))).join("") +
      `<p class="set-hint">Off hides it everywhere.</p></section>` +
      // Which way the screen stands on its mount (David, 2026-12-18), both portrait ways as the mount turns either way.
      // Here, not in its own section: the first column is full with the calendar times, the third has one row's room.
      `<section class="set-screen"><h2>Screen and text</h2>` +
      // Its label above it, as Screensaver's: beside it, the three do not fit at Large.
      `<div class="set-label set-above">Which way the screen stands</div>` +
      seg("orientation", ["left", "right"].includes(s.orientation) ? s.orientation : "landscape", [["landscape", "Landscape"], ["left", "Top left"], ["right", "Top right"]], "Which way the screen stands") +
      row("Text size", seg("textSize", s.textSize, [["small", "Small"], ["medium", "Medium"], ["large", "Large"]])) +
      switchRow("Holiday themes", "themes", s.themes !== false) +
      `</section></div>`,
    general:
      `<section><h2>Home</h2>` +
      row("Town", `<button type="button" class="btn set-home" data-home-open>${esc(homeLabel(s.home))} \u203a</button>`, "for weather and addresses") +
      `</section>` +
      (status.wifi ? `<section><h2>Wi-Fi</h2>` +
        row("Network", `<button type="button" class="btn set-home" data-wifi-open${status.wifi.available === false ? " disabled" : ""}>${esc(wifiLabel(status.wifi))} \u203a</button>`, "the internet connection") +
        `</section>` : "") +
      `<section><h2>Alerts and sounds</h2>` +
      switchRow("Texts", "texts", s.texts !== false, "texts sent to the family's number") +
      (status.doorbell ? switchRow("Doorbell", "doorbell", s.doorbell !== false, "a picture when someone rings") : "") +
      // Its own switch (David, 2026-12-07): the picture can stay on while the chime is off.
      (status.doorbell ? switchRow("Doorbell sound", "doorbellSound", s.doorbellSound !== false, "a chime when someone rings") : "") +
      switchRow("Timer sound", "timerSound", s.timerSound !== false, "an alarm when a kitchen timer ends") +
      `</section>` +
      `<section><h2>Status</h2>` +
      row("Calendar", `<div class="set-read"><span class="set-fixed">${esc(calendarStatus(week))}</span><button type="button" class="btn set-readnow" data-read-now${status.readingNow ? " disabled" : ""}>${status.readingNow ? "Checking\u2026" : "Check now"}</button></div>`) +
      row("Photos", `<span class="set-fixed">${photoCount(status.photos)}</span>`) +
      row("Settings", `<span class="set-fixed">${status.persistent ? "Kept after a restart" : "Lost after a restart"}</span>`) +
      // Only while the wall page is running out of open files (src/open-files.ts): a restart starts it afresh.
      (status.pageWarning ? row("Restart", `<span class="set-fixed">Needed today</span>`, "or the screen may go white for a few minutes") : "") +
      // Only where the doorbell service is installed (it answered); a wall without one shows no line for it.
      (status.doorbell ? row("Doorbell", `<span class="set-fixed">${esc(doorbellStatus(status.doorbell))}</span>`) : "") +
      `</section>`,
  };
  const bar =
    `<div class="seg set-tabs" role="tablist">` +
    tabs.map((t) => `<button type="button" class="seg-btn set-tab${t.key === shown ? " on" : ""}" role="tab" data-settings-tab="${t.key}" aria-selected="${t.key === shown}">${t.label}</button>`).join("") +
    `</div>`;
  // Display is three set columns (Sleep; Screensaver and Slideshow; Sections and Text), not flowing ones (2026-12-09).
  return `<div class="settings">${bar}<div class="set-body${shown === "display" ? " set-three" : ""}">${groups[shown]}</div></div>`;
}

// ----- Adding an event from the screen -----

const ADD_PROBLEMS = {
  invalid_title: "Give the event a title.",
  invalid_location: "That location can't be used. Shorten it and try again.",
  invalid_time: "That date or time can't be used.",
  end_before_start: "The end has to be after the start.",
  too_long: "That event is too long.",
  duplicate: "That event is already on the calendar.",
  unknown_person: "Skylight doesn't know one of those people. Pick them again.",
  ambiguous_person: "Two people in Skylight share a name, so it isn't clear which you mean.",
  not_confirmed: "Sent, but it didn't show up afterwards. Check the calendar before trying again.",
  outcome_unknown: "No clear answer came back. Check the calendar before trying again.",
  rate_limited: "Too many changes in a short time. Wait a few minutes and try again.",
  not_allowed: "Adding events isn't allowed yet.",
  signed_out: "The calendar is signed out, so nothing was added.",
  not_configured: "The calendar isn't set up yet.",
  unavailable: "Can't reach the calendar right now. Nothing was added.",
  wrong_calendar: "That calendar can't be used (it may be gone from Skylight), so nothing was added. Pick one again.",
  invalid_repeat: "That repeat can't be used. Change it and try again.",
  repeat_unsupported: "Repeating events can't be added. Turn Repeats off to add it once.",
  // Speak (David, 2026-12-28).
  speak_nothing_heard: "Nothing was heard. Tap Speak and try again.",
  speak_no_event: "That didn't sound like a new event. Tap Speak and say what and when.",
  speak_no_day: "No day was heard. Tap Speak and say the day too.",
  speak_over_limit: "Speak has been used too many times for now. Type it instead.",
  speak_off: "Speak is turned off. Type it instead.",
  speak_no_mic: "The mic can't be used. Type it instead.",
  speak_unavailable: "Speak isn't working right now. Type it instead.",
};

/** Why Speak filled in nothing, as an add problem. Anything unknown reads as "isn't working". */
export const speakProblem = (reason) => (Object.prototype.hasOwnProperty.call(ADD_PROBLEMS, `speak_${reason}`) ? `speak_${reason}` : "speak_unavailable");

/** Why an add was refused, in words. Anything unknown reads as "can't reach". */
export function addProblem(reason) {
  return Object.prototype.hasOwnProperty.call(ADD_PROBLEMS, reason) ? ADD_PROBLEMS[reason] : ADD_PROBLEMS.unavailable;
}

/** 1140 becomes "19:00", the form the server wants. */
export function minutesToClock(m) {
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** What the page sends for the form's values. */
export function addRequest(values) {
  return {
    title: values.title,
    date: values.date,
    allDay: values.allDay === true,
    startTime: minutesToClock(values.start),
    endTime: minutesToClock(values.end),
    location: values.location,
    ...(Array.isArray(values.people) && values.people.length ? { people: values.people } : {}),
    ...(typeof values.calendar === "string" && values.calendar !== "" ? { calendarKey: values.calendar } : {}),
    ...(values.repeat ? { repeat: eventRepeatBody(values.repeat) } : {}),
  };
}

/**
 * The repeat as the server takes it (library 1.32.0): weekly on its days when more than the first day's (one day
 * is the same rule, sent as before), monthly on the date or the nth weekday, and the end when there is one. Never a count.
 */
function eventRepeatBody(r) {
  return {
    every: r.every,
    interval: r.interval,
    ...(r.every === "week" && Array.isArray(r.weekdays) && r.weekdays.length > 1 ? { weekdays: [...r.weekdays] } : {}),
    ...(r.every === "month" ? { monthlyOn: r.monthlyOn === "weekday" ? "weekday" : "date" } : {}),
    ...(typeof r.until === "string" ? { until: r.until } : {}),
  };
}

// ----- Which calendar an event goes to (2026-11-23) -----
// The list is read fresh each time an add form opens. The form opens on the default, never on the last
// pick; with no default (never set, or gone from Skylight) nothing is chosen and there is no Preview until a pick.
// A pick applies to this one event; nothing on the form changes the default (the setup page does).

/** The server's /api/calendars answer as the form's state: loading, none (no picker), ok or failed. */
export function calendarsState(result) {
  if (!result || result.ok !== true) return { state: "failed", reason: result && typeof result.reason === "string" ? result.reason : "unavailable" };
  const speak = result.speak === true ? { speak: true } : {};
  if (result.picker !== true) return { state: "none", ...speak };
  const choices = Array.isArray(result.choices) ? result.choices.filter((c) => c && typeof c.key === "string" && typeof c.label === "string") : [];
  const defaultKey = typeof result.defaultKey === "string" && choices.some((c) => c.key === result.defaultKey) ? result.defaultKey : null;
  const defaultState = defaultKey !== null ? "set" : result.defaultState === "missing" ? "missing" : "unset";
  return { state: "ok", choices, defaultKey, defaultState, sameLabels: result.sameLabels === true, ...speak };
}

/** The form's values opened on the default: its key, or empty when there is none. */
export function withDefaultCalendar(values, calendars) {
  return { ...values, calendar: calendars && calendars.state === "ok" && calendars.defaultKey ? calendars.defaultKey : "" };
}

/** The values with this event's calendar picked. A key that is not in the list changes nothing. */
export function chooseCalendar(values, calendars, key) {
  if (!calendars || calendars.state !== "ok" || !calendars.choices.some((c) => c.key === key)) return values;
  return { ...values, calendar: key };
}

/** Whether Preview may be pressed as far as the calendar goes: no picker, or one is picked from a list that was read. */
export function calendarReady(add) {
  const c = add && add.calendars;
  if (!c || c.state === "none") return true;
  return c.state === "ok" && typeof add.values.calendar === "string" && add.values.calendar !== "";
}

const KIND_NOTE = "Stays in Skylight only. It does not reach Google.";

/** The Calendar choice on the add form: one chip per calendar, the default's the one lit when there is one. */
function calendarPicker(add) {
  const c = add.calendars;
  if (!c || c.state === "none") return "";
  if (c.state === "loading") return `<div class="add-part"><span class="field-label">Calendar</span><p class="sheet-note">Reading your calendars...</p></div>`;
  if (c.state === "failed") return `<div class="add-part"><span class="field-label">Calendar</span><p class="sheet-note">Can't read your calendar list right now, so nothing can be added. Close this and try again in a minute.</p></div>`;
  const chosen = add.values.calendar;
  const chips = c.choices.map((x) => `<button type="button" class="chip" data-add-calendar="${esc(x.key)}" aria-pressed="${x.key === chosen}">${esc(x.label)}</button>`).join("");
  const picked = c.choices.find((x) => x.key === chosen);
  // The notes run together as one short paragraph (2026-11-25): three lines of their own pushed the
  // form off the screen at Large text.
  const said = [
    c.defaultState === "missing" ? "The default calendar is gone. Pick one for this event, and set a new default on the setup page." : "",
    c.defaultState === "unset" ? "No default calendar is set. Pick one for this event, and set a default on the setup page." : "",
    c.sameLabels ? "Two calendars have the same name. Rename one in the Skylight app." : "",
    picked && picked.kind === "skylight" ? KIND_NOTE : "",
  ].filter(Boolean);
  const notes = said.length ? `<p class="sheet-note">${said.join(" ")}</p>` : "";
  return `<div class="add-part"><span class="field-label">Calendar</span><div class="people">${chips}</div>${notes}</div>`;
}

const MAX_PEOPLE = 10;

/** The form's values with `name` added or removed. Only names Skylight listed count, ten at most. */
export function togglePerson(values, name, known) {
  const have = Array.isArray(values.people) ? values.people : [];
  if (!Array.isArray(known) || !known.includes(name)) return { ...values, people: have };
  if (have.includes(name)) return { ...values, people: have.filter((n) => n !== name) };
  return { ...values, people: have.length >= MAX_PEOPLE ? have : [...have, name] };
}

/** A fresh form: today, the next half hour, one hour long. `nowMinutes` is minutes after midnight. */
export function newAdd(today, nowMinutes) {
  const start = Math.min(Math.ceil((nowMinutes + 1) / 30) * 30, 22 * 60);
  return { step: "form", field: "title", shift: true, error: null, preview: null, picker: null, month: today.slice(0, 7), typed: "", pm: start >= 720, today, values: { title: "", location: "", date: today, allDay: false, start, end: start + 60, people: [], repeat: null } };
}

/** The form after a start or end step of `by` minutes. The end always stays after the start, inside the day. */
export function stepTime(values, edge, by) {
  const v = { ...values };
  if (edge === "start") {
    const length = v.end - v.start;
    v.start = Math.min(Math.max(v.start + by, 0), 23 * 60 + 30);
    v.end = Math.min(v.start + length, 23 * 60 + 45);
    if (v.end <= v.start) v.end = v.start + 15;
  } else {
    v.end = Math.min(Math.max(v.end + by, v.start + 15), 23 * 60 + 45);
  }
  return v;
}

/** The text after one key. Keys are our own: a character, "back" or "space". Capped at 200. */
export function typeKey(text, key, shift) {
  if (key === "back") return Array.from(text).slice(0, -1).join("");
  const ch = key === "space" ? " " : shift ? key.toUpperCase() : key;
  if (Array.from(ch).length !== 1) return text;
  return Array.from(text).length >= 200 ? text : text + ch;
}

/** Digits typed for a time ("805", "1230") and AM or PM, as minutes after midnight; null when it is not a time. */
export function parseTyped(digits, pm) {
  if (!/^\d{1,4}$/.test(digits)) return null;
  const hour = Number(digits.length <= 2 ? digits : digits.slice(0, -2));
  const minute = digits.length <= 2 ? 0 : Number(digits.slice(-2));
  if (hour < 1 || hour > 12 || minute > 59) return null;
  return (hour % 12) * 60 + minute + (pm ? 720 : 0);
}

/** "805" reads "8:05" while it is being typed. */
export function typedLabel(digits) {
  if (digits === "") return "";
  return digits.length <= 2 ? digits : `${digits.slice(0, -2)}:${digits.slice(-2)}`;
}

/** The form with its start or end set to `minutes`, or null when the end would not be after the start. */
export function setTime(values, edge, minutes) {
  const v = { ...values };
  if (edge === "start") {
    const length = v.end - v.start;
    v.start = minutes;
    v.end = Math.min(minutes + length, 1439);
  } else {
    v.end = minutes;
  }
  return v.end > v.start ? v : null;
}

/** "2026-11" moved by n months. */
export function addMonths(ym, n) {
  const total = Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1 + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function monthPicker(add) {
  const ym = add.month;
  const first = `${ym}-01`;
  const days = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
  const cells = Array.from({ length: dayOfWeek(first) }, () => `<span></span>`);
  for (let d = 1; d <= days; d++) {
    const ymd = `${ym}-${String(d).padStart(2, "0")}`;
    const cls = (ymd === add.values.date ? " on" : "") + (ymd === add.today ? " today" : "");
    cells.push(`<button type="button" class="cal-day${cls}" data-add-day="${ymd}"${ymd < add.today ? " disabled" : ""}>${d}</button>`);
  }
  const back = ym > add.today.slice(0, 7);
  return (
    `<div class="picker"><div class="picker-head"><button type="button" class="btn" data-add-month="-1"${back ? "" : " disabled"} aria-label="Month before">&lsaquo;</button>` +
    `<strong>${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}</strong><button type="button" class="btn" data-add-month="1" aria-label="Month after">&rsaquo;</button></div>` +
    `<div class="cal-grid">${WEEKDAYS.map((w) => `<span class="cal-dow">${w}</span>`).join("")}${cells.join("")}</div></div>`
  );
}

function timePicker(add) {
  const ok = parseTyped(add.typed, add.pm) !== null;
  const digit = (d) => `<button type="button" class="key" data-time-key="${d}">${d}</button>`;
  return (
    `<div class="picker picker-time"><div class="picker-head"><strong>${add.picker === "end" ? "Ends" : "Starts"}</strong>` +
    `<span class="time-typed">${esc(typedLabel(add.typed)) || "&nbsp;"}<span class="caret"></span></span>` +
    `<div class="seg"><button type="button" class="seg-btn${add.pm ? "" : " on"}" data-time-pm="false">AM</button><button type="button" class="seg-btn${add.pm ? " on" : ""}" data-time-pm="true">PM</button></div></div>` +
    `<div class="time-keys">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(digit).join("")}<button type="button" class="key" data-time-key="back" aria-label="Delete">&#9003;</button>${digit(0)}` +
    `<button type="button" class="key key-set" data-time-set="1"${ok ? "" : " disabled"}>Set</button></div>` +
    `<p class="sheet-note">Type the time, for example 8 0 5 for 8:05, then Set.</p></div>`
  );
}

const KEY_ROWS = ["1234567890", "qwertyuiop", "asdfghjkl'", "zxcvbnm,.-", ":&@!?/()+#"];

/*
 * The symbols page, for the Wi-Fi password only (2026-12-02): every printable symbol a password may hold that the
 * letters page lacks (" $ % * ; < = > [ \ ] ^ _ ` { | } ~), with the ones it has, so nothing typed needs the other page.
 */
const SYM_ROWS = ["1234567890", "!@#$%^&*()", "-_=+[]{};:", "'\"`~\\|<>,.", "/?"];

/**
 * The wall keyboard. `sym` is undefined on every sheet but the Wi-Fi password: there it is false (letters, with a
 * "#+=" key by the space bar) or true (symbols, with "ABC" back to letters, and no Shift). `lines` is a meal's
 * instructions: the symbols too, with arrows for the cursor and Return.
 */
function keyboard(shift, sym, lines = false) {
  const page = sym === true ? SYM_ROWS : KEY_ROWS;
  const up = shift && sym !== true;
  const rows = page.map((row, i) => {
    const keys = Array.from(row)
      .map((k) => `<button type="button" class="key" data-key="${esc(k)}">${esc(up ? k.toUpperCase() : k)}</button>`)
      .join("");
    const lead = i === 3 && sym !== true ? `<button type="button" class="key key-wide${shift ? " on" : ""}" data-key-act="shift" aria-pressed="${shift}">Shift</button>` : "";
    const tail = i === 3 ? `<button type="button" class="key key-wide" data-key-act="back" aria-label="Delete">&#9003;</button>` : "";
    return `<div class="key-row">${lead}${keys}${tail}</div>`;
  }).join("");
  const toggle = sym === undefined ? "" : `<button type="button" class="key key-wide" data-key-act="sym" aria-label="${sym ? "Letters" : "Symbols"}">${sym ? "ABC" : "#+="}</button>`;
  const arrow = (act, sign, label) => (lines ? `<button type="button" class="key" data-key-act="${act}" aria-label="${label}">${sign}</button>` : "");
  const enter = lines ? `<button type="button" class="key key-wide" data-key-act="enter">Return</button>` : "";
  return `<div class="keys">${rows}<div class="key-row">${toggle}${arrow("left", "&larr;", "Cursor left")}<button type="button" class="key key-space" data-key-act="space">space</button>${arrow("right", "&rarr;", "Cursor right")}${enter}</div></div>`;
}

const longDate = (ymd) => `${dayName(ymd)}, ${monthDay(ymd)}`;

/** The event as the calendar will hold it, in words. `event` is what the server's preview returned. */
export function whenText(event, tz) {
  const day = localDate(event.start, tz);
  if (!day) return "";
  return `${longDate(day)}, ${event.allDay ? "all day" : timeRange(event, tz)}`;
}

/** One toggle button per person Skylight lists (twelve at most). Names are family-typed, so they are escaped. */
function peoplePicker(values, names) {
  const list = (Array.isArray(names) ? names : []).filter((n) => typeof n === "string" && n.trim() !== "").slice(0, 12);
  if (list.length === 0) return "";
  const chosen = Array.isArray(values.people) ? values.people : [];
  const chips = list
    .map((n) => `<button type="button" class="chip" data-add-person="${esc(n)}" aria-pressed="${chosen.includes(n)}">${esc(n)}</button>`)
    .join("");
  return `<div class="add-part"><span class="field-label">For (optional)</span><div class="people">${chips}</div></div>`;
}

/** A preview's header: Back to the form (what was typed is kept) and Close (out to the calendar). */
const previewHead = (title) =>
  `<header class="sheet-head"><h2>${title}</h2><div class="sheet-actions">` +
  `<button type="button" class="btn" data-add="edit">Back</button><button type="button" class="btn" data-add="cancel">Close</button></div></header>`;

/**
 * The add-event sheet. Everything typed is escaped; the keyboard's keys are our own characters.
 * `add` is {step, field, shift, error, preview, values}; `tz` is the household's zone.
 */
/*
 * Address search for Where (David, 2026-11-28): Find opens a step listing up to 5 addresses for what was
 * typed (the Worker asks Google); tapping one fills Where and goes back to the form; Back leaves Where as
 * typed. The addresses come from outside: escaped, never markup.
 */
export const PLACE_PROBLEMS = {
  invalid_query: "Type at least 3 letters of the place in Where first.",
  over_limit: "Address search has been used a lot today. Type the address instead.",
  not_configured: "Address search isn't set up.",
  not_allowed: "Searching addresses isn't allowed.",
  unavailable: "Address search isn't answering right now. Type the address instead.",
};
export const placeQueryOk = (q) => typeof q === "string" && q.trim().length >= 3 && q.trim().length <= 100;
export function placeProblem(reason) {
  return Object.prototype.hasOwnProperty.call(PLACE_PROBLEMS, reason) ? PLACE_PROBLEMS[reason] : PLACE_PROBLEMS.unavailable;
}
/*
 * Type-ahead for Where (David, 2026-11-28, "your own places plus Google type-ahead", wall only): the family's
 * own places (event locations the wall has read) match at once, then Google's matches for the same letters
 * fill in behind them. A list drops down under Where over the form (so the form never changes shape) and
 * closes on a pick or a tap anywhere else.
 */
// Three rows at most, so the list never reaches the keyboard's number row (addresses need numbers); at most
// two of them the family's own, so a Google match always has a place. Find address shows the full list.
export const SUGGEST_MAX = 3;
export const SUGGEST_MINE_MAX = 2;
const words = (t) => t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** True when every typed word starts a word of the place ("main den" finds "Main Street Dental"). */
export function placeMatches(query, place) {
  const q = words(String(query || ""));
  if (!q.length || typeof place !== "string") return false;
  const w = words(place);
  return q.every((qw) => w.some((pw) => pw.startsWith(qw)));
}
/**
 * What drops down under Where: up to 2 of the family's places that match (in the order given, most used
 * first), then Google's for these same letters, no repeats (case ignored), at most 3. Google's list counts only
 * when it was asked for exactly what is typed now.
 */
export function suggestPlaces(query, mine, google) {
  const q = typeof query === "string" ? query.trim() : "";
  if (!q) return [];
  const out = [];
  const seen = new Set();
  const take = (text, own) => {
    if (typeof text !== "string" || !text.trim() || text.length > 200) return;
    const k = text.trim().toLowerCase();
    if (seen.has(k) || k === q.toLowerCase()) return;
    seen.add(k);
    out.push({ text, mine: own });
  };
  for (const t of Array.isArray(mine) ? mine : []) {
    if (out.length >= SUGGEST_MINE_MAX) break;
    if (placeMatches(q, t)) take(t, true);
  }
  if (google && google.query === q && Array.isArray(google.list)) for (const t of google.list) if (out.length < SUGGEST_MAX) take(t, false);
  return out.slice(0, SUGGEST_MAX);
}
function suggestList(add) {
  if (add.step !== "form" || add.field !== "location" || add.picker || add.suggestOff || add.busy) return "";
  const list = suggestPlaces(add.values.location, add.mine, add.gplaces);
  if (!list.length) return "";
  return `<div class="place-suggest">${list.map((p, i) =>
    `<button type="button" class="place-suggest-item" data-add-suggest="${i}"><span class="place-suggest-text">${esc(p.text)}</span>${p.mine ? `<span class="place-suggest-note">Used before</span>` : ""}</button>`).join("")}</div>`;
}

/** The step's state from the Pi's answer: ok with a list, none, or a problem. */
export function findState(query, result) {
  if (!result || result.ok !== true) return { query, status: "error", reason: result && typeof result.reason === "string" ? result.reason : "unavailable" };
  const list = (Array.isArray(result.suggestions) ? result.suggestions : []).filter((t) => typeof t === "string" && t.trim() && t.length <= 200).slice(0, 5);
  return list.length ? { query, status: "ok", list } : { query, status: "none" };
}
function findStep(add) {
  const f = add.find;
  const body = f.status === "loading" ? `<p class="sheet-note">Looking up addresses...</p>`
    : f.status === "ok" ? `<div class="place-list">${f.list.map((t, i) => `<button type="button" class="btn place-pick" data-add-place="${i}">${esc(t)}</button>`).join("")}</div>`
    : f.status === "none" ? `<p class="sheet-note">No addresses found. Go back and type more of it.</p>`
    : `<p class="sheet-note">${esc(placeProblem(f.reason))}</p>`;
  return `<div class="sheet"><header class="sheet-head"><h2>Pick the address</h2><button type="button" class="btn" data-add="find-back">Back</button></header>` +
    `<p class="sheet-note">Matches for \u201c${esc(f.query)}\u201d:</p>${body}</div>`;
}

const MIC_ICON = `<svg class="speak-mic" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/></svg>`;
export const SPEAK_BARS = 15;

/** Speak's step: listening, with bars that follow the voice (panel.mjs moves them), then a moment while it is read. */
function speakStep(add) {
  const head = (title) => `<div class="sheet sheet-small speak-sheet"><header class="sheet-head"><h2>${title}</h2><button type="button" class="btn" data-add="speak-back">Back</button></header>`;
  if (add.speak === "thinking") return `${head("One moment...")}<p class="sheet-note speak-say">Filling in the form.</p></div>`;
  return `${head(add.speak === "listening" ? "Listening..." : "Turning on the mic...")}<div class="speak-bars" aria-hidden="true">${"<i></i>".repeat(SPEAK_BARS)}</div>` +
    `<p class="sheet-note speak-say">Say what to add, such as \u201cDentist for Avery on Tuesday at 3\u201d.</p><p class="sheet-note speak-say">It stops by itself when you finish.</p>` +
    `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-add="speak-done"${add.speak === "listening" ? "" : " disabled"}>Done</button></div></div>`;
}

/**
 * The add form filled in from what was said: every field is the spoken event's, and the calendar stays as picked. The
 * keys stay away until a field is tapped, so what was filled in is what is seen. Null when the day has gone by.
 */
export function fillSpoken(add, said, event) {
  if (event.date < add.today) return null;
  const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
  const timed = event.startTime !== "";
  let values = { ...add.values, title: event.title, location: event.location, date: event.date, allDay: event.allDay, people: [...event.people], repeat: null, ...(timed ? { start: minutes(event.startTime), end: minutes(event.endTime) } : {}) };
  const r = event.repeat;
  if (r) {
    values = setRepeatUnit(values, r.every);
    values = stepRepeatBy(values, r.interval);
    for (const d of r.weekdays) if (!values.repeat.weekdays || !values.repeat.weekdays.includes(d)) values = toggleRepeatDay(values, d);
    if (r.until) values = setRepeatEnd(values, r.until);
  }
  return { ...add, step: "form", speak: null, error: null, picker: null, field: "title", shift: false, noKeys: true, said: { text: said, noTime: !timed && !event.allDay }, values };
}
const stepRepeatBy = (values, interval) => ({ ...values, repeat: { ...values.repeat, interval } });

function saidNote(add) {
  if (!add.said || !add.noKeys || add.picker) return "";
  return `<p class="sheet-note speak-said">You said: \u201c${esc(add.said.text)}\u201d. ${add.said.noTime ? "No time was heard, so set it. Then" : "Check it, then"} tap Preview.</p>`;
}

export function renderAdd(add, tz, people = []) {
  if (!add) return "";
  if (add.step === "speak") return speakStep(add);
  if (add.step === "find" && add.find) return findStep(add);
  // The Repeats step (2026-11-28), the same as a meal's; an edit has none (the library cannot change a repeat).
  if (add.repeatOpen && !add.edit && add.step === "form") return repeatSheets(add, "add");
  const v = add.values;
  if (add.edit && add.step === "preview" && add.preview) return editPreview(add, tz);
  if (add.step === "preview" && add.preview) {
    const p = add.preview;
    const hasCalendar = typeof p.calendar === "string" && p.calendar.trim() !== "";
    // A repeating event's preview shows the rule asked for and the library's dates; with no dates, no Add it.
    const repeating = !!v.repeat && !!p.repeat && Array.isArray(p.repeat.first) && p.repeat.first.length > 0;
    return (
      `<div class="sheet sheet-small">${previewHead("Add this event?")}` +
      `<dl class="check"><dt>Title</dt><dd class="check-name">${esc(p.title)}</dd><dt>When</dt><dd>${esc(whenText(p, tz))}</dd>` +
      (p.location ? `<dt>Where</dt><dd>${esc(p.location)}</dd>` : "") +
      (Array.isArray(p.profiles) && p.profiles.length ? `<dt>For</dt><dd>${esc(p.profiles.join(", "))}</dd>` : "") +
      (hasCalendar ? `<dt>Calendar</dt><dd>${esc(p.calendar)}</dd>` : "") +
      (repeating ? `<dt>Repeats</dt><dd>${esc(describeRepeat(v.repeat, v.date))}</dd>${occurrenceRows(p.repeat)}${p.repeat.last ? "" : `<dt>Last</dt><dd>No end</dd>`}` : "") +
      `</dl>` +
      (repeating && eventSkipsLine(p.repeat.skipped) ? `<p class="sheet-note">${esc(eventSkipsLine(p.repeat.skipped))}</p>` : "") +
      (v.people && v.people.length && !(Array.isArray(p.profiles) && p.profiles.length) ? `<p class="sheet-note">People can't be saved on this calendar, so this event won't have any.</p>` : "") +
      // A preview must name its calendar (2026-11-22): no name, no Add it.
      (hasCalendar
        ? v.repeat && !repeating
          ? `<p class="sheet-note">${esc(ADD_PROBLEMS.unavailable)}</p>`
          : `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-add="commit"${add.busy ? " disabled" : ""}>${add.busy ? "Adding..." : "Add it"}</button></div>`
        : `<p class="sheet-note">${esc(ADD_PROBLEMS.wrong_calendar)}</p>`) +
      `</div>`
    );
  }
  const typing = (name) => add.field === name && !add.picker && !add.noKeys;
  const field = (name, label, value) =>
    `<button type="button" class="field${typing(name) ? " on" : ""}" data-add-field="${name}"><span class="field-label">${label}</span>` +
    `<span class="field-text">${esc(value)}${typing(name) ? `<span class="caret"></span>` : ""}</span></button>`;
  const timeStep = (edge, label, minutes) =>
    `<div class="add-part"><span class="field-label">${label}</span><div class="stepper"><button type="button" data-add-time="${edge}" data-by="-15" aria-label="Earlier">&minus;</button>` +
    `<button type="button" class="step-value step-clock step-pick${add.picker === edge ? " on" : ""}" data-add-pick="${edge}">${minutesLabel(minutes)}</button><button type="button" data-add-time="${edge}" data-by="15" aria-label="Later">+</button></div></div>`;
  return (
    `<div class="sheet"><header class="sheet-head"><h2>${add.edit ? "Edit event" : "Add event"}</h2>${add.canSpeak && !add.edit ? `<button type="button" class="btn" data-add="speak"${add.busy ? " disabled" : ""}>${MIC_ICON}Speak</button>` : ""}<button type="button" class="btn" data-add="cancel">Close</button></header>` +
    saidNote(add) +
    (add.error ? `<div class="banner banner-bad">${esc(add.edit ? editProblem(add.error) : addProblem(add.error))}</div>` : "") +
    (add.edit && add.edit.scope ? `<p class="sheet-note">${esc(eventScopeNote(add.edit.scope, add.edit.ref && add.edit.ref.date))}</p>` : "") +
    // Title and Where share one row, as the meal form's Meal and Repeats do, so the form fits the wall at
    // Large text with the calendar row and its notes (2026-11-25). scripts/sheet-fit.mjs checks it.
    `<div class="add-row add-row-fields">${field("title", "Title", v.title)}${field("location", "Where (optional)", v.location)}` +
    (add.noFind ? "" : `<button type="button" class="btn add-find" data-add="find"${placeQueryOk(v.location) ? "" : " disabled"}>Find address</button>`) + suggestList(add) + `</div>` +
    `<div class="add-row"><div class="add-part"><span class="field-label">Date</span><div class="stepper"><button type="button" data-add-date="-1" aria-label="Day before">&minus;</button>` +
    `<button type="button" class="step-value step-date step-pick${add.picker === "date" ? " on" : ""}" data-add-pick="date">${esc(longDate(v.date))}</button><button type="button" data-add-date="1" aria-label="Day after">+</button></div></div>` +
    onOffPart(`data-add="allDay" data-value="${v.allDay !== true}"`, v.allDay === true, "All day") +
    (v.allDay ? "" : timeStep("start", "Starts", v.start) + timeStep("end", "Ends", v.end)) +
    `</div>` +
    // Repeats shares the people's row (David, 2026-11-28): a row of its own did not fit at Large text.
    (add.edit ? peoplePicker(v, people) : `<div class="add-row add-row-who">${peoplePicker(v, people)}${repeatLine(add, "add")}</div>`) +
    (add.edit ? "" : calendarPicker(add)) +
    (add.picker === "date" ? monthPicker(add) : add.picker === "start" || add.picker === "end" ? timePicker(add) : add.noKeys ? "" : keyboard(add.shift)) +
    `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-add="preview"${add.busy || (!add.edit && !calendarReady(add)) ? " disabled" : ""}>${add.busy ? "Checking..." : "Preview"}</button></div></div>`
  );
}

// ----- Changing or deleting an event from the screen -----
//
// The day sheet lists a day's events by position. Each item's ref (id, date, version) stays in the
// page's memory while the sheet is open and is never written into the HTML. A repeating event asks
// which ones; nothing here picks a scope for the person.

const EDIT_PROBLEMS = {
  ...ADD_PROBLEMS,
  stale: "This event changed since it was opened. Nothing was changed. Close it and open it again.",
  not_found: "This event isn't on the calendar any more. Nothing was changed.",
  not_editable: "This event can't be changed from here.",
  scope_required: "Choose which ones first.",
  scope_not_allowed: "That choice doesn't fit this event. Nothing was changed.",
  unsupported: "On a repeating event only the title, the people and the time of day can be changed.",
  nothing_changed: "Nothing has been changed yet.",
  refused: "Skylight refused the change. Nothing was changed.",
  not_allowed: "Changing events isn't allowed.",
  signed_out: "The calendar is signed out, so nothing was changed.",
  unavailable: "Can't reach the calendar right now. Nothing was changed.",
};

/** Why a change or delete was refused, in words. Anything unknown reads as "can't reach". */
export function editProblem(reason) {
  return Object.prototype.hasOwnProperty.call(EDIT_PROBLEMS, reason) ? EDIT_PROBLEMS[reason] : EDIT_PROBLEMS.unavailable;
}

/**
 * Which ones, in the person's words (David, 2026-11-22): the real day, that day and later, all
 * repeats. "Every day" read as daily. An unreadable date falls back to "this one".
 */
function scopeText(date) {
  const ok = DATE.test(date);
  const day = ok ? longDate(date) : "this one";
  const from = ok ? monthDay(date) : "this one";
  return { day, from, From: from.charAt(0).toUpperCase() + from.slice(1) };
}
const scopeLabels = (date) => {
  const t = scopeText(date);
  return { one: `Only ${t.day}`, future: `${t.From} and later repeats`, all: "All repeats" };
};
const eventScopeNote = (scope, date) => {
  const t = scopeText(date);
  return ({
    one: `Changing only ${t.day}. It becomes its own event.`,
    future: `Changing ${t.from} and later repeats.`,
    all: "Changing all repeats of this event, including any changed on their own.",
  })[scope] || "";
};
const eventDeleteReach = (scope, date) => {
  const t = scopeText(date);
  return ({ one: `Only ${t.day} will be deleted.`, future: `${t.From} and later repeats will be deleted.`, all: "Every repeat of this event will be deleted." })[scope] || "";
};

/** Minutes after midnight of a time in the household's zone, or null. */
function minutesIn(iso, tz) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz || undefined }).formatToParts(new Date(t));
    const get = (type) => Number((parts.find((p) => p.type === type) || {}).value);
    return get("hour") * 60 + get("minute");
  } catch {
    return null;
  }
}

/** The add form, filled from an event, for changing it. `today` is the household's today. */
export function editAdd(item, scope, tz, today) {
  const date = item.date;
  let start = item.allDay ? null : minutesIn(item.start, tz);
  let end = item.allDay ? null : minutesIn(item.end, tz);
  if (start === null) start = 9 * 60;
  if (end === null || end <= start) end = Math.min(start + 60, 23 * 60 + 45);
  const values = {
    title: item.title,
    location: item.location || "",
    date,
    allDay: item.allDay === true,
    start,
    end,
    people: Array.isArray(item.profiles) ? item.profiles.slice(0, 10) : [],
  };
  // The date floor is the earlier of today and the event's own date, so a past event can be fixed.
  const floor = date < today ? date : today;
  return {
    step: "form", field: "title", shift: false, error: null, preview: null, picker: null, month: date.slice(0, 7), typed: "", pm: start >= 720, today: floor,
    values: { ...values, people: [...values.people] },
    edit: { ref: { id: item.id, date: item.date, version: item.version }, scope, original: values, recurring: item.recurring === true },
  };
}

const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

/** What the page sends for an edit: only the fields that changed. A series refuses fields it was not asked to change. */
export function editRequest(add) {
  const o = add.edit.original;
  const v = add.values;
  const changes = {};
  if (v.title.trim() !== o.title.trim()) changes.title = v.title;
  if (v.location.trim() !== o.location.trim()) changes.location = v.location;
  const whenChanged = v.date !== o.date || v.allDay !== o.allDay || (!v.allDay && (v.start !== o.start || v.end !== o.end));
  if (whenChanged) {
    changes.date = v.date;
    if (v.allDay) changes.allDay = true;
    else {
      if (o.allDay) changes.allDay = false;
      changes.startTime = minutesToClock(v.start);
      changes.endTime = minutesToClock(v.end);
    }
  }
  const people = Array.isArray(v.people) ? v.people : [];
  if (!sameSet(people, o.people)) changes.people = people;
  if (Object.keys(changes).length === 0) return { ok: false, reason: "nothing_changed" };
  return { ok: true, body: { ref: add.edit.ref, ...(add.edit.scope ? { scope: add.edit.scope } : {}), changes } };
}

/**
 * A stored series' rule in words for the event sheet, from the event's repeat as the library reads it (1.32.0):
 * "Every Monday, Wednesday and Friday, until Apr 23, 2027". "Yes" when there is no rule Mantel can read.
 */
export function storedEventRepeat(item) {
  const r = item && item.repeat;
  if (!r || typeof r !== "object" || typeof item.date !== "string") return "Yes";
  const words = describeRepeat(r, item.date);
  return words === "Repeats" ? "Yes" : words;
}

function eventRows(e, tz) {
  return (
    `<dt>Title</dt><dd class="check-name">${esc(e.title)}</dd><dt>When</dt><dd>${esc(whenText(e, tz))}</dd>` +
    (e.location ? `<dt>Where</dt><dd>${esc(e.location)}</dd>` : "") +
    (Array.isArray(e.profiles) && e.profiles.length ? `<dt>For</dt><dd>${esc(e.profiles.join(", "))}</dd>` : "")
  );
}

function editPreview(add, tz) {
  const p = add.preview;
  const b = p.before;
  const a = { ...b, ...p.after };
  const rows = [];
  const row = (label, was, now) => rows.push(`<dt>${label}</dt><dd><span class="was">${esc(was || "none")}</span> &rarr; ${esc(now || "none")}</dd>`);
  if (p.after.title !== undefined && p.after.title !== b.title) row("Title", b.title, a.title);
  if (p.after.start !== undefined || p.after.allDay !== undefined) row("When", whenText(b, tz), whenText(a, tz));
  if (p.after.location !== undefined) row("Where", b.location, a.location);
  if (p.after.profiles !== undefined) row("For", (b.profiles || []).join(", "), (a.profiles || []).join(", "));
  return (
    `<div class="sheet sheet-small">${previewHead("Save this change?")}` +
    `<dl class="check">${rows.join("")}</dl>` +
    (add.edit.scope ? `<p class="sheet-note">${esc(eventScopeNote(add.edit.scope, add.edit.ref && add.edit.ref.date))}</p>` : "") +
    `<div class="sheet-actions">` +
    `<button type="button" class="btn btn-primary" data-add="commit"${add.busy ? " disabled" : ""}>${add.busy ? "Saving..." : "Save"}</button></div></div>`
  );
}

/**
 * One day's sheet. `day` is {date, step, items, index, action, scope, preview, error, busy}:
 * "loading", "list", "event", "scope" (which ones, for a repeating event) or "confirm" (a delete).
 */
const FULL_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The add form, opened on `date` (today if that day is past): a dinner, for nobody, not repeating. */
export function mealAddStart(date, today) {
  const day = DATE.test(date) && date >= today ? date : today;
  return { values: { title: "", category: "Dinner", date: day, people: [], repeat: null }, shift: true, typing: true, today };
}

// ----- A meal's repeat (library 1.28.0; David, 2026-11-20/21) -----
//
// Skylight's own units. The end (David, 2026-11-24): daily and weekly need an end date, 2 months after
// the first day unless changed and never more than a year after it; monthly may also have no end;
// yearly has no end at all. The rule always fits its first day: a weekly repeat includes the first
// day's weekday, and an end is after the first day.

const REPEAT_DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const REPEAT_UNITS = ["day", "week", "month", "year"];
const REPEAT_DEFAULT_MONTHS = 2;

/** A day n months on, kept inside the month (Nov 30 + 3 months is Feb 28). */
function plusMonths(ymd, n) {
  const ym = addMonths(ymd.slice(0, 7), n);
  const last = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
  return `${ym}-${String(Math.min(Number(ymd.slice(8, 10)), last)).padStart(2, "0")}`;
}
const repeatMaxEnd = (date) => plusMonths(date, 12);
const fullDate = (ymd) => `${longDate(ymd)}, ${ymd.slice(0, 4)}`;

/**
 * The rule with an end that fits `date`: after it, and at most a year after it. Yearly has no end; a
 * monthly rule set to no end keeps none; every other rule gets one.
 */
function fitEnd(repeat, date) {
  if (repeat.every === "year") return { ...repeat, until: null };
  if (repeat.every === "month" && repeat.until === null) return repeat;
  const u = typeof repeat.until === "string" && DATE.test(repeat.until) ? repeat.until : "";
  const until = u > date && u <= repeatMaxEnd(date) ? u : u > date ? repeatMaxEnd(date) : plusMonths(date, REPEAT_DEFAULT_MONTHS);
  return { ...repeat, until };
}

const withRepeat = (values, repeat) => ({ ...values, repeat });

/** Choose how the meal repeats; null means it doesn't. Interval and end carry over between units. */
export function setRepeatUnit(values, unit) {
  if (!REPEAT_UNITS.includes(unit)) return withRepeat(values, null);
  const was = values.repeat;
  const base = { every: unit, interval: was ? was.interval : 1 };
  const parts =
    unit === "week" ? { weekdays: [REPEAT_DAYS[dayOfWeek(values.date)]] } : unit === "month" ? { monthlyOn: "date" } : {};
  // Coming from yearly (no end), a new unit starts with the default end, as from no repeat.
  return withRepeat(values, fitEnd({ ...base, ...parts, until: was && was.every !== "year" ? was.until : "" }, values.date));
}

/** A monthly repeat with no end (true), or back to an end date (false): the default end. Other units are unchanged. */
export function setRepeatNoEnd(values, noEnd) {
  const r = values.repeat;
  if (!r || r.every !== "month") return values;
  return withRepeat(values, noEnd ? { ...r, until: null } : fitEnd({ ...r, until: r.until === null ? "" : r.until }, values.date));
}

/** Every N: one more or one fewer, from 1 to 99. */
export function stepRepeatInterval(values, by) {
  const r = values.repeat;
  if (!r) return values;
  return withRepeat(values, { ...r, interval: Math.min(99, Math.max(1, r.interval + (by < 0 ? -1 : 1))) });
}

/** A weekday on or off, kept in Sunday-first order; the first day's weekday stays on. */
export function toggleRepeatDay(values, code) {
  const r = values.repeat;
  if (!r || r.every !== "week" || !REPEAT_DAYS.includes(code) || code === REPEAT_DAYS[dayOfWeek(values.date)]) return values;
  const on = r.weekdays.includes(code) ? r.weekdays.filter((d) => d !== code) : [...r.weekdays, code];
  return withRepeat(values, { ...r, weekdays: REPEAT_DAYS.filter((d) => on.includes(d)) });
}

/** A month repeats on the first day's date, or on its nth weekday. */
export function setRepeatMonthlyOn(values, on) {
  const r = values.repeat;
  if (!r || r.every !== "month") return values;
  return withRepeat(values, { ...r, monthlyOn: on === "weekday" ? "weekday" : "date" });
}

/** The end date, if it is after the first day and at most a year after it; otherwise unchanged. */
export function setRepeatEnd(values, ymd) {
  const r = values.repeat;
  if (!r || r.every === "year" || typeof ymd !== "string" || !DATE.test(ymd) || ymd <= values.date || ymd > repeatMaxEnd(values.date)) return values;
  return withRepeat(values, { ...r, until: ymd });
}

/** Move the add form's day by one; never before today. A repeat is kept fitting the new day. */
export function stepMealDay(add, by) {
  return setMealDay(add, addDays(add.values.date, by < 0 ? -1 : 1));
}

/**
 * Set the meal's day (from the month on the day step, or a step of one). Never before today; a weekly
 * repeat keeps the new day's weekday on and the end is refitted, as for a step.
 */
export function setMealDay(add, next) {
  if (typeof next !== "string" || !DATE.test(next) || next < add.today) return add;
  const r = add.values.repeat;
  let repeat = r ? fitEnd(r, next) : null;
  if (repeat && repeat.every === "week") {
    const code = REPEAT_DAYS[dayOfWeek(next)];
    repeat = { ...repeat, weekdays: REPEAT_DAYS.filter((d) => d === code || repeat.weekdays.includes(d)) };
  }
  return { ...add, values: { ...add.values, date: next, repeat } };
}

/**
 * Set an event's day (a step of one, or a pick from the month). A repeat is kept fitting it, as a meal's: the end
 * is refitted, and a weekly repeat keeps its days and turns the new day's weekday on (the library refuses a set
 * without the first day's, 1.32.0).
 */
export function setEventDay(values, next) {
  if (typeof next !== "string" || !DATE.test(next)) return values;
  const r = values.repeat;
  let repeat = r ? fitEnd(r, next) : null;
  if (repeat && repeat.every === "week") {
    const code = REPEAT_DAYS[dayOfWeek(next)];
    const days = Array.isArray(repeat.weekdays) ? repeat.weekdays : [];
    repeat = { ...repeat, weekdays: REPEAT_DAYS.filter((d) => d === code || days.includes(d)) };
  }
  return { ...values, date: next, repeat };
}

/** What the page sends to add a meal: the name trimmed; people only when chosen; the repeat only when set. */
export function mealAddRequest(add) {
  const v = add && add.values;
  const title = v && typeof v.title === "string" ? v.title.trim() : "";
  if (!title) return { ok: false, reason: "invalid_title" };
  const r = v.repeat;
  const repeat = r
    ? {
        every: r.every,
        interval: r.interval,
        ...(r.every === "week" ? { weekdays: [...r.weekdays] } : {}),
        ...(r.every === "month" ? { monthlyOn: r.monthlyOn } : {}),
        ...(typeof r.until === "string" ? { until: r.until } : {}),
      }
    : null;
  return {
    ok: true,
    body: { title, date: v.date, category: v.category, ...(v.people.length ? { people: [...v.people] } : {}), ...(repeat ? { repeat } : {}) },
  };
}

const ORDINAL_WORDS = ["first", "second", "third", "fourth", "fifth"];
const ordinal = (n) => {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th";
  return `${n}${suffix}`;
};
const nthWeekday = (ymd) => `${ORDINAL_WORDS[Math.ceil(dayNum(ymd) / 7) - 1]} ${FULL_DAYS[dayOfWeek(ymd)]}`;
const andList = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
const UNIT_WORDS = { day: ["day", "days"], week: ["week", "weeks"], month: ["month", "months"], year: ["year", "years"] };

/**
 * A weekly rule's days in words, Sunday first: up to three apart in full ("Monday, Wednesday and Friday"); a run
 * of three or more days in a row as a range, and then every day short ("Mon\u2013Fri", "Sun\u2013Tue and Thu"); four
 * or more short ("Sun, Tue, Thu and Sat"). Keeps the Repeats box on the add form to a few lines (2026-12-07).
 */
function weekdayWords(codes) {
  const idx = codes.map((d) => REPEAT_DAYS.indexOf(d));
  const runs = [];
  for (const i of idx) {
    const last = runs[runs.length - 1];
    if (last && last[1] === i - 1) last[1] = i;
    else runs.push([i, i]);
  }
  const short = codes.length >= 4 || runs.some(([a, b]) => b - a >= 2);
  const name = short ? WEEKDAYS : FULL_DAYS;
  return runs.flatMap(([a, b]) => (b - a >= 2 ? [`${name[a]}\u2013${name[b]}`] : b > a ? [name[a], name[b]] : [name[a]]));
}

/**
 * A rule in words, from its first day: "Every Monday and Wednesday", "Every 2 months on the first
 * Monday", "..., until May 31, 2027". A rule Mantel cannot read whole is just "Repeats".
 */
export function describeRepeat(rule, date) {
  if (!rule || !REPEAT_UNITS.includes(rule.every) || !DATE.test(date)) return "Repeats";
  const n = Number.isInteger(rule.interval) && rule.interval > 1 ? rule.interval : 1;
  const unit = UNIT_WORDS[rule.every][n > 1 ? 1 : 0];
  const every = n > 1 ? `Every ${n} ${unit}` : `Every ${unit}`;
  let text;
  if (rule.every === "week") {
    const days = weekdayWords(REPEAT_DAYS.filter((d) => (Array.isArray(rule.weekdays) ? rule.weekdays : []).includes(d)));
    if (!days.length) return "Repeats";
    text = n > 1 ? `${every} on ${andList(days)}` : `Every ${andList(days)}`;
  } else if (rule.every === "month") {
    text = `${every} on the ${rule.monthlyOn === "weekday" ? nthWeekday(date) : ordinal(dayNum(date))}`;
  } else if (rule.every === "year") {
    text = `${every} on ${MONTH_NAMES[Number(date.slice(5, 7)) - 1]} ${dayNum(date)}`;
  } else {
    text = every;
  }
  return typeof rule.until === "string" && DATE.test(rule.until) ? `${text}, until ${monthDay(rule.until)}, ${rule.until.slice(0, 4)}` : text;
}

/** The library's first-year notice in words; it does not look past the first year, so neither does this. */
export function skipsLine(notices) {
  const n = (Array.isArray(notices) ? notices : []).find((x) => x && x.code === "skips_months");
  const months = n && Array.isArray(n.months) ? n.months.filter((m) => Number.isInteger(m) && m >= 1 && m <= 12) : [];
  return months.length ? `In the first year, no meal in ${andList(months.map((m) => MONTH_NAMES[m - 1]))}.` : "";
}

/**
 * What a repeating event skips, from the library's list: months ("2027-04") with no such day, or years
 * ("2027") with no Feb 29. Empty when nothing is skipped.
 */
export function eventSkipsLine(skipped) {
  const list = (Array.isArray(skipped) ? skipped : []).filter((x) => typeof x === "string" && /^\d{4}(-\d{2})?$/.test(x));
  if (!list.length) return "";
  const months = list.filter((x) => x.length === 7).map((x) => `${MONTH_NAMES[Number(x.slice(5, 7)) - 1]} ${x.slice(0, 4)}`);
  const years = list.filter((x) => x.length === 4);
  const parts = [];
  if (months.length) parts.push(`No repeat in ${andList(months)}: ${months.length > 1 ? "those months have" : "that month has"} no such day.`);
  if (years.length) parts.push(`No repeat in ${andList(years)}: no February 29.`);
  return parts.join(" ");
}

/** The end date picker: days after the first day, up to a year after it; arrows stop at those months. */
export function repeatEndPicker(values, ym, p = "meal") {
  const max = repeatMaxEnd(values.date);
  const until = values.repeat ? values.repeat.until : "";
  const days = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
  const cells = Array.from({ length: dayOfWeek(`${ym}-01`) }, () => `<span></span>`);
  for (let d = 1; d <= days; d++) {
    const ymd = `${ym}-${String(d).padStart(2, "0")}`;
    const off = ymd > values.date && ymd <= max ? "" : " disabled";
    cells.push(`<button type="button" class="cal-day${ymd === until ? " on" : ""}" data-${p}-until="${ymd}"${off}>${d}</button>`);
  }
  const back = ym <= values.date.slice(0, 7) ? " disabled" : "";
  const fwd = ym >= max.slice(0, 7) ? " disabled" : "";
  return (
    `<div class="picker"><div class="picker-head"><button type="button" class="btn" data-${p}-until-month="-1" aria-label="Month before"${back}>&lsaquo;</button>` +
    `<strong>${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}</strong><button type="button" class="btn" data-${p}-until-month="1" aria-label="Month after"${fwd}>&rsaquo;</button>` +
    `</div><div class="cal-grid">${WEEKDAYS.map((w) => `<span class="cal-dow">${w}</span>`).join("")}${cells.join("")}</div></div>`
  );
}

/** The month to pick the meal's day from: today and later, the chosen day marked, no month before today's. */
export function mealDayPicker(add, ym) {
  const days = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
  const cells = Array.from({ length: dayOfWeek(`${ym}-01`) }, () => `<span></span>`);
  for (let d = 1; d <= days; d++) {
    const ymd = `${ym}-${String(d).padStart(2, "0")}`;
    const cls = (ymd === add.values.date ? " on" : "") + (ymd === add.today ? " today" : "");
    cells.push(`<button type="button" class="cal-day${cls}" data-meal-day-pick="${ymd}"${ymd < add.today ? " disabled" : ""}>${d}</button>`);
  }
  const back = ym <= add.today.slice(0, 7) ? " disabled" : "";
  return (
    `<div class="picker"><div class="picker-head"><button type="button" class="btn" data-meal-day-month="-1" aria-label="Month before"${back}>&lsaquo;</button>` +
    `<strong>${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}</strong><button type="button" class="btn" data-meal-day-month="1" aria-label="Month after">&rsaquo;</button>` +
    `</div><div class="cal-grid">${WEEKDAYS.map((w) => `<span class="cal-dow">${w}</span>`).join("")}${cells.join("")}</div></div>`
  );
}

const REPEAT_UNIT_LABELS = [["day", "Day"], ["week", "Week"], ["month", "Month"], ["year", "Year"]];

/** The form's Repeats line: always one line in the same place, the rule in words; it opens the Repeats step. */
function repeatLine(a, p = "meal") {
  const v = a.values;
  return `<button type="button" class="field" data-${p}-repeat-open><span class="field-label">Repeats</span><span class="field-text">${esc(v.repeat ? describeRepeat(v.repeat, v.date) : "Doesn't repeat")} &rsaquo;</span></button>`;
}

/**
 * The Repeats step (David, 2026-11-24): its own sheet with Back, in Skylight's order and words
 * (Repeats, Every, On, Repeats until), so the add form never changes shape when a repeat is set.
 */
function repeatStep(a, p = "meal") {
  const v = a.values;
  const r = v.repeat;
  const head =
    `<header class="sheet-head"><h2>Repeats</h2><div class="sheet-actions">` +
    `<button type="button" class="btn" data-${p}-repeat-close>Back</button></div></header>`;
  let body = onOffPart(`data-${p}-repeat="${r ? "none" : "on"}"`, !!r, "Repeats");
  if (r) {
    const unit = UNIT_WORDS[r.every][r.interval > 1 ? 1 : 0];
    const units = REPEAT_UNIT_LABELS.map(([u, label]) => segBtn(`data-${p}-repeat="${u}"`, r.every === u, label)).join("");
    body +=
      `<div class="add-row"><div class="add-part"><span class="field-label">Every</span><div class="stepper"><button type="button" data-${p}-interval-step="-1" aria-label="Fewer">&minus;</button>` +
      `<span class="step-value" data-${p}-interval="${r.interval}">${r.interval} ${unit}</span><button type="button" data-${p}-interval-step="1" aria-label="More">+</button></div></div>` +
      `<div class="add-part"><span class="field-label">&nbsp;</span><div class="seg" role="group" aria-label="Every">${units}</div></div></div>`;
    // Weekly on any days, the first day's always on (meals since 1.28.0, events since library 1.32.0).
    if (r.every === "week") {
      const first = REPEAT_DAYS[dayOfWeek(v.date)];
      const chips = REPEAT_DAYS.map(
        (d, i) => `<button type="button" class="chip" data-${p}-repeat-day="${d}" aria-pressed="${r.weekdays.includes(d)}"${d === first ? " disabled" : ""}>${WEEKDAYS[i]}</button>`,
      ).join("");
      body += `<div class="add-part"><span class="field-label">On</span><div class="people">${chips}</div></div>`;
    }
    if (r.every === "month") {
      body +=
        `<div class="add-part"><span class="field-label">On</span><div class="seg" role="group" aria-label="On">` +
        segBtn(`data-${p}-monthly="date"`, r.monthlyOn !== "weekday", `On the ${ordinal(dayNum(v.date))}`) +
        segBtn(`data-${p}-monthly="weekday"`, r.monthlyOn === "weekday", `On the ${nthWeekday(v.date)}`) + `</div></div>`;
    }
    if (r.every === "year") {
      body += `<div class="add-part"><span class="field-label">Repeats until</span><span class="sheet-note">No end: every year on ${esc(MONTH_NAMES[Number(v.date.slice(5, 7)) - 1])} ${dayNum(v.date)}.</span></div>`;
    } else {
      const date = typeof r.until === "string" ? `<button type="button" class="chip" data-${p}-until-open aria-pressed="true">${esc(fullDate(r.until))} &rsaquo;</button>` : `<button type="button" class="chip" data-${p}-until-open aria-pressed="false">Pick an end date</button>`;
      const noEnd = r.every === "month" ? `<button type="button" class="chip" data-${p}-no-end aria-pressed="${r.until === null}">No end</button>` : "";
      body += `<div class="add-part"><span class="field-label">Repeats until</span><div class="people">${date}${noEnd}</div></div>`;
    }
  }
  const summary = `<p class="sheet-note repeat-summary">${esc(r ? describeRepeat(r, v.date) : "Doesn't repeat")}</p>`;
  return `<div class="sheet sheet-repeat">${head}${body}${summary}</div>`;
}

/** One button of a "pick one" control in a sheet: `attr` is its data attribute, `on` whether it is the choice. */
const segBtn = (attr, on, label) => `<button type="button" class="seg-btn${on ? " on" : ""}" ${attr} aria-pressed="${on}">${label}</button>`;

/** The Repeats step, or its end date as a step inside it, for a meal ("meal") or an event ("add"). */
function repeatSheets(a, p) {
  const v = a.values;
  if (a.untilMonth && v.repeat) {
    return (
      `<div class="sheet sheet-small"><header class="sheet-head"><h2>Repeats until</h2><div class="sheet-actions">` +
      `<button type="button" class="btn" data-${p}-until-close>Back</button></div></header>` +
      `<p class="sheet-note">${esc(describeRepeat(v.repeat, v.date))}</p>${repeatEndPicker(v, a.untilMonth, p)}</div>`
    );
  }
  return repeatStep(a, p);
}

function mealAddForm(meal, people) {
  const a = meal.add;
  const v = a.values;
  // The day is picked from a month on its own small step too (2026-11-22), like an event's day.
  if (a.dayMonth) {
    return (
      `<div class="sheet sheet-small"><header class="sheet-head"><h2>Meal day</h2><div class="sheet-actions">` +
      `<button type="button" class="btn" data-meal-day-close>Back</button></div></header>${mealDayPicker(a, a.dayMonth)}</div>`
    );
  }
  // The Repeats step (2026-11-24), and its end date as a step of its own inside it, so neither
  // calendar nor choices ever push Preview off the screen. Back from the end date returns to Repeats.
  if (a.repeatOpen) return repeatSheets(a, "meal");
  const kinds = MEAL_KINDS.map(
    (k) => `<button type="button" class="chip chip-kind" data-meal-kind="${k.label}" aria-pressed="${v.category.trim().toLowerCase() === k.key}">${mealMark(k)}${k.label}</button>`,
  ).join("");
  const list = (Array.isArray(people) ? people : []).filter((n) => typeof n === "string" && n.trim() !== "").slice(0, 12);
  const chips = list.map((n) => `<button type="button" class="chip" data-meal-person="${esc(n)}" aria-pressed="${v.people.includes(n)}">${esc(n)}</button>`).join("");
  const title = `<button type="button" class="field on" data-meal-field="title"><span class="field-label">Meal</span><span class="field-text">${esc(v.title)}<span class="caret"></span></span></button>`;
  return (
    // Back only when there is a step to go back to (ux-standards section 3; rubric tracker row 6): from
    // + Add the form is the first step, so it has Close alone, like Add event.
    `<div class="sheet"><header class="sheet-head"><h2>Add a meal</h2><div class="sheet-actions">${meal.fromScreen ? "" : `<button type="button" class="btn" data-meal-act="back">Back</button>`}` +
    `<button type="button" class="btn" data-meal-act="close">Close</button></div></header>` +
    (meal.error ? `<div class="banner banner-bad">${esc(mealProblem(meal.error))}</div>` : "") +
    // Rows are shared so the form fits the wall at Large text with the keyboard up (2026-11-22): Day
    // with Kind, and Repeats as one line beside Meal, in the same place whether or not the keyboard is
    // up (2026-11-24). scripts/sheet-fit.mjs checks it.
    `<div class="add-row add-row-fields">${title}${repeatLine(a)}</div>` +
    `<div class="add-row"><div class="add-part"><span class="field-label">Day</span><div class="stepper"><button type="button" data-meal-day="-1" aria-label="Day before">&minus;</button>` +
    `<button type="button" class="step-value step-date step-pick" data-meal-day-open>${esc(longDate(v.date))}</button><button type="button" data-meal-day="1" aria-label="Day after">+</button></div></div>` +
    `<div class="add-part"><span class="field-label">Kind</span><div class="people">${kinds}</div></div></div>` +
    (chips ? `<div class="add-part"><span class="field-label">For (optional)</span><div class="people">${chips}</div></div>` : "") +
    // The keyboard shows while the name is being typed (David's wall is 1080 tall; with it and a repeat
    // the form would not fit). Tapping the Meal field brings it back.
    (a.typing ? keyboard(a.shift) : "") +
    `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-meal-act="add-preview"${meal.busy ? " disabled" : ""}>${meal.busy ? "Checking..." : "Preview"}</button></div></div>`
  );
}

/** The library's first dates and its last date (Mantel shows them; it does not work them out). */
function occurrenceRows(o) {
  const first = (Array.isArray(o.first) ? o.first : []).filter((d) => typeof d === "string" && DATE.test(d)).slice(0, 5);
  const last = typeof o.last === "string" && DATE.test(o.last) ? o.last : null;
  // One date to a line: run together they were hard to read (David, 2026-11-22).
  const line = (text) => `<span class="check-line">${esc(text)}</span>`;
  return (
    (first.length ? `<dt>First</dt><dd>${first.map((d) => line(longDate(d))).join("")}</dd>` : "") +
    (last ? `<dt>Last</dt><dd>${line(fullDate(last))}</dd>` : "")
  );
}

function mealAddPreview(meal) {
  const p = meal.preview;
  return (
    `<div class="sheet sheet-small"><header class="sheet-head"><h2>Add this meal?</h2><div class="sheet-actions">` +
    `<button type="button" class="btn" data-meal-act="back">Back</button><button type="button" class="btn" data-meal-act="close">Close</button></div></header>` +
    (meal.error ? `<div class="banner banner-bad">${esc(mealProblem(meal.error))}</div>` : "") +
    `<dl class="check"><dt>Meal</dt><dd class="check-name">${esc(p.title)}</dd><dt>Kind</dt><dd>${esc(p.category)}</dd>` +
    `<dt>Day</dt><dd>${esc(DATE.test(p.date) ? longDate(p.date) : "")}</dd>` +
    (Array.isArray(p.profiles) && p.profiles.length ? `<dt>For</dt><dd>${esc(p.profiles.join(", "))}</dd>` : "") +
    (p.repeat && DATE.test(p.date) ? `<dt>Repeats</dt><dd>${esc(describeRepeat(p.repeat, p.date))}</dd>` : "") +
    (p.repeat && p.occurrences ? occurrenceRows(p.occurrences) : "") +
    `</dl>` +
    (p.repeat && skipsLine(p.notices) ? `<p class="sheet-note">${esc(skipsLine(p.notices))}</p>` : "") +
    `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-meal-act="add-commit"${meal.busy ? " disabled" : ""}>${meal.busy ? "Adding..." : "Add it"}</button></div></div>`
  );
}

/** A day's meals for the meal sheet: every planned meal, in the day's order. */
export function mealsForSheet(data, date) {
  return mealsOn((data && data.meals && data.meals.items) || [], date, null, true);
}

// ----- Changing or deleting a meal from the screen (step 3, David 2026-11-19) -----
//
// The sheet opens at once from the week's reading; the day's meals are then read fresh with what an
// edit must name (ref: id, date, version). The ref stays in the page's memory while the sheet is open
// and is never written into the HTML. A repeating meal asks which days; nothing here picks a scope.

const MEAL_PROBLEMS = {
  invalid_title: "Give the meal a name (one line, up to 200 characters).",
  text_too_long: "The instructions are too long. Keep them under 5,000 characters.",
  invalid_date: "Choose a day.",
  invalid_repeat: "That repeat doesn't work. It needs an end date after the first day and within a year of it.",
  duplicate: "That meal is already planned for that day.",
  unknown_category: "Skylight has no meal kind by that name.",
  unknown_person: "Skylight has no one by that name. Pick people from the list.",
  ambiguous_person: "Two people in Skylight share a name, so it isn't clear which you mean.",
  stale: "This meal changed since it was opened. Nothing was changed. Close it and open it again.",
  not_found: "This meal isn't planned any more. Nothing was changed.",
  scope_required: "Choose which days first.",
  scope_not_allowed: "That choice doesn't fit this meal. Nothing was changed.",
  unsupported: "Skylight doesn't allow that change from here. Nothing was changed.",
  nothing_changed: "Nothing has been changed yet.",
  refused: "Skylight refused the change. Nothing was changed.",
  not_confirmed: "Sent to Skylight, but the change didn't show afterwards. Check the meals before trying again.",
  outcome_unknown: "Skylight didn't answer clearly. Check the meals before trying again.",
  rate_limited: "Too many changes in the last ten minutes. Wait a few minutes and try again.",
  not_allowed: "Changing meals isn't allowed.",
  signed_out: "The calendar is signed out, so nothing was changed.",
  not_configured: "Changing meals isn't set up.",
  unavailable: "Can't reach the meals right now. Nothing was changed.",
};

/** Why a meal change or delete was refused, in words. Anything unknown reads as "can't reach". */
export function mealProblem(reason) {
  return Object.prototype.hasOwnProperty.call(MEAL_PROBLEMS, reason) ? MEAL_PROBLEMS[reason] : MEAL_PROBLEMS.unavailable;
}

const mealScopeNote = (scope, date) => {
  const t = scopeText(date);
  return ({
    one: `Changing only ${t.day}. It becomes its own meal.`,
    future: `Changing ${t.from} and later repeats.`,
    all: "Changing all repeats of this meal.",
  })[scope] || "";
};
const mealDeleteReach = (scope, date) => {
  const t = scopeText(date);
  return ({ one: `Only ${t.day} will be deleted.`, future: `${t.From} and later repeats will be deleted.`, all: "Every repeat of this meal will be deleted." })[scope] || "";
};

/**
 * The fresh meal a shown meal stands for: the one with the same title, kind and repeat on that day.
 * Null when the fresh read is not in, failed, or names it more or less than once (then nothing can
 * be changed, rather than the wrong meal).
 */
export function liveFor(item, live) {
  if (!item || !Array.isArray(live)) return null;
  const key = (m) => `${String(m.title || "").trim()}|${mealKind(m).key}|${String(m.category || "").trim().toLowerCase()}|${m.recurring === true}`;
  const hits = live.filter((m) => m && typeof m.id === "string" && key(m) === key(item));
  return hits.length === 1 ? hits[0] : null;
}

/** Whether a fresh meal needs the person to choose which days: a repeating one not already edited on its own. */
export const needsScope = (live) => Boolean(live && live.recurring === true && live.detached !== true);

/** The library's limit on a meal's instructions; the Pi reads no more than this either (src/meal-edits.ts). */
const MEAL_TEXT_MAX = 5000;

/**
 * The edit form, filled from the fresh meal: the title, kind, instructions (David, 2026-12-24) and people. The whole
 * instructions are here, a Google Docs link included. Text at the limit may have been cut on its way here, so it is
 * never edited: saving it would lose the rest.
 */
export function mealEditStart(live) {
  const raw = typeof live.description === "string" ? live.description : "";
  const values = {
    title: String(live.title || ""),
    category: String(live.category || ""),
    text: raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim(),
    people: Array.isArray(live.profiles) ? live.profiles.filter((p) => typeof p === "string").slice(0, 10) : [],
  };
  return { values: { ...values, people: [...values.people] }, original: values, shift: false, textLong: raw.length >= MEAL_TEXT_MAX, caret: values.text.length, textShift: values.text === "", sym: false };
}

/** The character before or after a place in a text, whole (an emoji is two units). */
const charBefore = (text, at) => Array.from(text.slice(Math.max(0, at - 2), at)).pop() || "";
const charAfter = (text, at) => Array.from(text.slice(at, at + 2))[0] || "";

/**
 * One key on the Instructions page: a character, "space", "enter", "back", "left" or "right", at the cursor. Returns the
 * text and where the cursor is now. `form` is the edit form's {values: {text}, caret}.
 */
export function editText(form, key, shift) {
  const text = form.values.text;
  const at = Math.min(Math.max(0, form.caret), text.length);
  if (key === "left") return { text, caret: at - charBefore(text, at).length };
  if (key === "right") return { text, caret: at + charAfter(text, at).length };
  if (key === "back") {
    const n = charBefore(text, at).length;
    return { text: text.slice(0, at - n) + text.slice(at), caret: at - n };
  }
  const ch = key === "enter" ? "\n" : key === "space" ? " " : shift ? key.toUpperCase() : key;
  if (Array.from(ch).length !== 1 || text.length + ch.length > MEAL_TEXT_MAX) return { text, caret: at };
  return { text: text.slice(0, at) + ch + text.slice(at), caret: at + ch.length };
}

/** The line the cursor is on, gone; the cursor goes to the start of the line that takes its place, or the end. */
export function removeTextLine(form) {
  const text = form.values.text;
  const at = Math.min(Math.max(0, form.caret), text.length);
  const start = text.lastIndexOf("\n", at - 1) + 1;
  const end = text.indexOf("\n", at);
  if (at === 0 && text[0] === "\n") return { text: text.slice(1), caret: 0 };
  if (end !== -1) return { text: text.slice(0, start) + text.slice(end + 1), caret: start };
  const left = text.slice(0, Math.max(0, start - 1));
  return { text: left, caret: left.length };
}

/** What changed between two texts, line by line, in order: [{gone: line} | {added: line}]. Unchanged lines are left out. */
export function lineChanges(before, after) {
  let a = before === "" ? [] : before.split("\n");
  let b = after === "" ? [] : after.split("\n");
  while (a.length && b.length && a[0] === b[0]) { a = a.slice(1); b = b.slice(1); }
  while (a.length && b.length && a[a.length - 1] === b[b.length - 1]) { a = a.slice(0, -1); b = b.slice(0, -1); }
  // Far more lines than a recipe has: say it all went and all came, rather than work it out.
  if (a.length * b.length > 250000) return [...a.map((l) => ({ gone: l })), ...b.map((l) => ({ added: l }))];
  const same = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) same[i][j] = a[i] === b[j] ? same[i + 1][j + 1] + 1 : Math.max(same[i + 1][j], same[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; }
    else if (i < a.length && (j >= b.length || same[i + 1][j] >= same[i][j + 1])) out.push({ gone: a[i++] });
    else out.push({ added: b[j++] });
  }
  return out;
}

/** Toggle a person on the meal form; a name Skylight does not list is ignored. */
export function toggleMealPerson(values, name, known) {
  if (!Array.isArray(known) || !known.includes(name)) return values;
  const people = values.people.includes(name) ? values.people.filter((p) => p !== name) : [...values.people, name].slice(0, 10);
  return { ...values, people };
}

/** What the page sends for a meal edit: the ref, the person's scope, and only what changed. */
export function mealEditRequest(meal) {
  const target = meal && meal.target;
  const form = meal && meal.form;
  if (!target || !form) return { ok: false, reason: "stale" };
  const o = form.original;
  const v = form.values;
  const changes = {};
  if (v.title.trim() !== o.title.trim()) changes.title = v.title.trim();
  if (v.category.trim().toLowerCase() !== o.category.trim().toLowerCase()) changes.category = v.category;
  if (!form.textLong && v.text.trim() !== o.text) changes.description = v.text.trim();
  if (!sameSet(v.people, o.people)) changes.people = v.people;
  if (Object.keys(changes).length === 0) return { ok: false, reason: "nothing_changed" };
  return { ok: true, body: { ref: { id: target.id, date: target.date, version: target.version }, ...(meal.scope ? { scope: meal.scope } : {}), changes } };
}

/** What the page sends for a meal delete. */
export function mealRemoveRequest(meal) {
  const target = meal && meal.target;
  if (!target) return { ok: false, reason: "stale" };
  return { ok: true, body: { ref: { id: target.id, date: target.date, version: target.version }, ...(meal.scope ? { scope: meal.scope } : {}) } };
}

const kindRow = (category) => {
  const k = mealKind({ category });
  return `${MEAL_KINDS.includes(k) ? mealMark(k) : ""}<span>${esc(category || k.label)}</span>`;
};

function mealForm(meal, people) {
  const f = meal.form;
  const v = f.values;
  const kinds = MEAL_KINDS.map(
    (k) => `<button type="button" class="chip chip-kind" data-meal-kind="${k.label}" aria-pressed="${v.category.trim().toLowerCase() === k.key}">${mealMark(k)}${k.label}</button>`,
  ).join("");
  const list = (Array.isArray(people) ? people : []).filter((n) => typeof n === "string" && n.trim() !== "").slice(0, 12);
  const chips = list.map((n) => `<button type="button" class="chip" data-meal-person="${esc(n)}" aria-pressed="${v.people.includes(n)}">${esc(n)}</button>`).join("");
  return (
    `<div class="sheet"><header class="sheet-head"><h2>Edit meal</h2><div class="sheet-actions"><button type="button" class="btn" data-meal-act="back">Back</button>` +
    `<button type="button" class="btn" data-meal-act="close">Close</button></div></header>` +
    (meal.error ? `<div class="banner banner-bad">${esc(mealProblem(meal.error))}</div>` : "") +
    (meal.scope ? `<p class="sheet-note">${esc(mealScopeNote(meal.scope, meal.date))}</p>` : "") +
    // Instructions sit beside the name, as Repeats does on the add form, and open their own page (David, 2026-12-24).
    `<div class="add-row add-row-fields"><button type="button" class="field on" data-meal-field="title"><span class="field-label">Meal</span><span class="field-text">${esc(v.title)}<span class="caret"></span></span></button>` +
    `<button type="button" class="field field-more" data-meal-act="text"${f.textLong ? " disabled" : ""}><span class="field-label">Instructions</span><span class="field-text">${f.textLong ? "Too long to change here" : esc(v.text.split("\n").find((l) => l.trim()) || "Add")}</span></button></div>` +
    `<div class="add-part"><span class="field-label">Kind</span><div class="people">${kinds}</div></div>` +
    (chips ? `<div class="add-part"><span class="field-label">For (optional)</span><div class="people">${chips}</div></div>` : "") +
    keyboard(f.shift) +
    `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-meal-act="preview"${meal.busy ? " disabled" : ""}>${meal.busy ? "Checking..." : "Preview"}</button></div></div>`
  );
}

/**
 * The Instructions page of the edit form (David, 2026-12-24: "i want to be able to edit in Mantel in the kitchen"): the
 * whole text with a cursor, moved by a tap (panel.mjs) or the arrow keys, over the keyboard with its symbols, which a web
 * address needs. The text scrolls in its own box when it is longer than the room over the keys. Family text, escaped.
 */
function mealTextForm(meal) {
  const f = meal.form;
  const text = f.values.text;
  const at = Math.min(Math.max(0, f.caret), text.length);
  return (
    `<div class="sheet sheet-text"><header class="sheet-head"><h2>Instructions</h2><div class="sheet-actions"><button type="button" class="btn" data-meal-act="back">Back</button>` +
    `<button type="button" class="btn" data-meal-act="close">Close</button></div></header>` +
    (meal.error ? `<div class="banner banner-bad">${esc(mealProblem(meal.error))}</div>` : "") +
    // The last <br> gives an empty last line its height; it is not part of the text.
    `<div class="text-box" data-meal-text>${esc(text.slice(0, at))}<span class="caret"></span>${esc(text.slice(at))}<br></div>` +
    keyboard(f.textShift, f.sym === true, true) +
    `<div class="sheet-actions"><button type="button" class="btn text-line" data-meal-act="text-line"${text === "" ? " disabled" : ""}>Remove line</button>` +
    `<button type="button" class="btn btn-primary" data-meal-act="preview"${meal.busy ? " disabled" : ""}>${meal.busy ? "Checking..." : "Preview"}</button></div></div>`
  );
}

/** The most changed lines a preview lists; the rest are counted, so the sheet never scrolls. */
const PREVIEW_LINES = 6;

/** The instructions' changed lines for the preview, each marked in words as well as struck through. */
function textChangeRow(before, after) {
  const all = lineChanges(before, after);
  const shown = all.length > PREVIEW_LINES ? all.slice(0, PREVIEW_LINES - 1) : all;
  const line = (c) => {
    const words = c.gone !== undefined ? c.gone : c.added;
    return `<span class="text-change"><span class="text-mark">${c.gone !== undefined ? "Remove" : "Add"}</span><span class="text-words${c.gone !== undefined ? " was" : ""}">${esc(words.trim() || "(empty line)")}</span></span>`;
  };
  const more = all.length - shown.length;
  return `<dt>Instructions</dt><dd>${shown.map(line).join("")}${more ? `<span class="text-change text-mark">and ${more} more lines</span>` : ""}</dd>`;
}

function mealPreview(meal, head) {
  const p = meal.preview;
  const b = p.before;
  const a = p.after || {};
  const rows = [];
  const row = (label, was, now) => rows.push(`<dt>${label}</dt><dd><span class="was">${esc(was || "none")}</span> &rarr; ${esc(now || "none")}</dd>`);
  if (a.title !== undefined && a.title !== b.title) row("Meal", b.title, a.title);
  if (a.category !== undefined && a.category !== b.category) row("Kind", b.category, a.category);
  if (a.description !== undefined && meal.form) rows.push(textChangeRow(meal.form.original.text, a.description || ""));
  if (a.profiles !== undefined) row("For", (b.profiles || []).join(", "), a.profiles.join(", "));
  return (
    `<div class="sheet sheet-small">${head("Save this change?", true)}` +
    (meal.error ? `<div class="banner banner-bad">${esc(mealProblem(meal.error))}</div>` : "") +
    `<dl class="check">${rows.join("")}</dl>` +
    (meal.scope ? `<p class="sheet-note">${esc(mealScopeNote(meal.scope, meal.date))}</p>` : "") +
    `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-meal-act="save"${meal.busy ? " disabled" : ""}>${meal.busy ? "Saving..." : "Save"}</button></div></div>`
  );
}

/*
 * Links in family text (David, 2026-12-02). A link in a meal's instructions or note opens on the wall
 * only if it is https, has no user name, password or port, and its host is on the Pi's allowlist
 * (/api/links; src/link-sites.ts holds the same rule and the server checks again). It becomes a
 * button naming the site, never an <a>, and its address never goes into the markup: a tap finds it
 * again from the meal's own text by its number. Anything else stays plain text, escaped.
 */
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`]+/gi;
const LINK_KINDS = ["recipe", "video", "doc"];

/** The site a link belongs to, or null. `sites` is [{host, kind}] from /api/links. */
export function linkSite(value, sites) {
  if (!Array.isArray(sites) || !sites.length) return null;
  let u;
  try { u = new URL(value); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const host = u.hostname;
  const site = sites.find((s) => s && typeof s.host === "string" && LINK_KINDS.includes(s.kind) && (host === s.host || host.endsWith("." + s.host)));
  return site ? { url: u.href, host: host.replace(/^www\./, ""), kind: site.kind } : null;
}

const HOST_NAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const HOME_NAMES = /\.(?:local|localhost|lan|home|internal|intranet|home\.arpa)$/;

/** The site Add site can list for a link (David, 2026-12-24), or null. src/link-sites.ts siteToAdd has the same rule. */
export function addableHost(value) {
  let u;
  try { u = new URL(value); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const host = u.hostname.replace(/^www\./, "");
  return HOST_NAME.test(host) && !HOME_NAMES.test(host) ? host : null;
}

const DOCS_LINK = /https?:\/\/docs\.google\.com(?![\w.-])/i;
const DOCS_LINKS = /https?:\/\/docs\.google\.com(?![\w.-])[^\s<>"'`)\]]*/gi;

/**
 * A meal's text as the sheet shows it: without its Google Docs links, which the family keeps in Skylight and never opens
 * here (David, 2026-12-24: "something we track but not something we need to show"). A line that only led up to one
 * ("Recipe:") goes with it. The change form keeps the whole text. worker/meal-links.ts has the same rule.
 */
export function shownMealText(text) {
  if (typeof text !== "string") return "";
  if (!DOCS_LINK.test(text)) return text;
  return text
    .split(/\r?\n/)
    .flatMap((line) => {
      if (!DOCS_LINK.test(line)) return [line];
      const rest = line.replace(DOCS_LINKS, "").replace(/\(\s*\)|\[\s*\]|<\s*>/g, "").replace(/[ \t]{2,}/g, " ").replace(/ ([.,;])/g, "$1").trim();
      return /[\p{L}\p{N}]/u.test(rest) && !/^[^:]{0,30}:$/.test(rest) ? [rest] : [];
    })
    .join("\n")
    .trim();
}

/**
 * Text split into plain pieces and openable links: [{text} | {url, host, kind}]. With `canAdd`, a link whose site is
 * not listed yet is its own piece too, {add: host}.
 */
export function linkPieces(text, sites, canAdd = false) {
  const out = [];
  const s = shownMealText(text);
  let at = 0;
  for (const m of s.matchAll(URL_IN_TEXT)) {
    // A sentence's full stop or a closing bracket is not part of the address.
    const raw = m[0].replace(/[.,;:!?)\]}]+$/, "");
    const add = canAdd && !linkSite(raw, sites) ? addableHost(raw) : null;
    const site = add ? { add } : linkSite(raw, sites);
    if (!site) continue;
    if (m.index > at) out.push({ text: s.slice(at, m.index) });
    out.push(site);
    at = m.index + raw.length;
  }
  if (at < s.length) out.push({ text: s.slice(at) });
  return out;
}

/** The nth openable link in a text, or null. */
export function nthLink(text, sites, n) {
  const links = linkPieces(text, sites).filter((p) => p.url);
  return Number.isInteger(n) && n >= 0 && n < links.length ? links[n] : null;
}

const LINK_LABEL = { recipe: (h) => `Recipe on ${h}`, video: (h) => `Video on ${h}`, doc: (h) => `Doc on ${h}` };

/**
 * Escaped text with its openable links as buttons. `field` names the text for the tap ("description" or "note"). A
 * link whose site isn't listed yet says so, with Add site beside it (`canAdd`; David, 2026-12-24).
 */
export function linkedText(text, sites, field, canAdd = false) {
  let n = 0;
  return linkPieces(text, sites, canAdd)
    .map((p) => (p.add ? `<span class="link-add"><span class="link-add-text">Can't open ${esc(p.add)} yet</span><button type="button" class="btn" data-meal-act="site" data-meal-site="${esc(p.add)}">Add site</button></span>` : p.url ? `<button type="button" class="link-chip" data-meal-link="${n++}" data-meal-link-field="${field}">${esc(LINK_LABEL[p.kind](p.host))} &rsaquo;</button>` : esc(p.text)))
    .join("");
}

/**
 * The Close bar across the top of the wall while a link is open in the viewer window (David, 2026-12-02; moved to
 * the top 2026-12-03 so the Pi's own keyboard, which comes up from the bottom, can never cover it). The page itself
 * is a second browser window below the bar, run by the screen service; the bar is the only way out on a touch
 * screen. `v` is {status: "opening"|"open"|"failed", host}. The host is shown, never the path.
 *
 * No keyboard button (David, 2026-12-03: "i do not want a keyboard button"). The Pi's own keyboard has no key to
 * put itself away; Close puts it away with the window.
 *
 * A music app open (`v.music`) also gets Back to wall (David, 2026-12-07): the player drops behind the wall and
 * keeps playing; its tile on Apps brings it back. Close still stops it. Video apps and links never get it, but
 * whatever plays (`v.sound`) gets the volume.
 */
export function renderViewerBar(v, volume) {
  if (!v) return "";
  const host = v.host ? esc(v.host) : "the site";
  const text = v.status === "failed" ? `Couldn't open ${host}. Try again in a moment.` : v.status === "opening" ? `Opening ${host}...` : host;
  const music = v.status === "open" && v.music === true;
  const back = music ? `<button type="button" class="btn viewer-back" data-viewer="back">Back</button>` : "";
  // The volume: music apps (David, 2026-12-20) and everything else that plays (David, 2026-12-24: "YouTube app doesn't
  // have volume"), so an app, a video from a meal. A recipe or a doc has none.
  const vol = music || (v.status === "open" && v.sound === true) ? volumeStepper(volume, "viewer-vol", "data-viewer") : "";
  return `<div class="viewer-bar-text" aria-live="polite">${text}</div><button type="button" class="viewer-timer" data-viewer="timers" hidden></button>${vol}${back}<button type="button" class="btn btn-primary viewer-close" data-viewer="close">Close</button>`;
}

/** The volume's range and step (src/volume.ts has the same): 10 to 100 percent, 10 a tap. Never 0. */
export const VOLUME_MIN = 10;
export const VOLUME_MAX = 100;
export const VOLUME_STEP = 10;

/** A saved level the wall can use, else full (100, as the wall played before there was a control). */
export function volumeLevel(v) {
  return Number.isInteger(v) && v >= VOLUME_MIN && v <= VOLUME_MAX && v % VOLUME_STEP === 0 ? v : VOLUME_MAX;
}

/** One − or + from `level`, kept inside 10 to 100. */
export function volumeStep(level, by) {
  return Math.min(VOLUME_MAX, Math.max(VOLUME_MIN, volumeLevel(level) + (by > 0 ? VOLUME_STEP : -VOLUME_STEP)));
}

const SPEAKER_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/></svg>`;

/**
 * − level + for the volume, as every number on the wall is a stepper (ux-standards 6). `attr` is the tap's data
 * attribute ("data-viewer" in the bar, "data-playing" in the sheet); the ends are disabled, not hidden, so nothing
 * moves under the finger.
 */
function volumeStepper(volume, cls, attr) {
  const level = volumeLevel(volume);
  const off = (on) => (on ? " disabled" : "");
  return `<div class="stepper vol-stepper ${cls}" role="group" aria-label="Volume">` +
    `<button type="button" ${attr}="vol-down" aria-label="Quieter"${off(level <= VOLUME_MIN)}>&minus;</button>` +
    `<span class="step-value vol-value">${SPEAKER_ICON}<span class="vol-num">${level}%</span></span>` +
    `<button type="button" ${attr}="vol-up" aria-label="Louder"${off(level >= VOLUME_MAX)}>+</button></div>`;
}

/**
 * The Playing sheet (David, 2026-12-20): the rail's "Playing" opens it while a music app plays on behind the wall.
 * The volume, Pause or Play, the app's own page, and the way to the other apps. `p` is {playing: true|false|null,
 * busy}: null until the screen service has said, when Pause/Play waits. The app's name is the Pi's apps file's title.
 */
export function renderPlayingSheet(viewer, volume, p) {
  if (!viewer) return "";
  const name = esc(viewer.host || "Music");
  const head = `<header class="sheet-head"><h2>${name}</h2><button type="button" class="btn" data-playing="close">Close</button></header>`;
  const playing = p && typeof p.playing === "boolean" ? p.playing : null;
  const busy = Boolean(p && p.busy);
  const toggle = playing === null
    ? `<button type="button" class="btn" disabled>Pause</button>`
    : `<button type="button" class="btn" data-playing="${playing ? "pause" : "play"}"${busy ? " disabled" : ""}>${playing ? "Pause" : "Play"}</button>`;
  const vol = `<div class="playing-row"><span class="field-label">Volume</span>${volumeStepper(volume, "playing-vol", "data-playing")}</div>`;
  const note = playing === false ? `<p class="sheet-note">Paused. ${name} closes after 10 minutes paused.</p>` : "";
  const acts = `<div class="sheet-actions">${toggle}<button type="button" class="btn" data-playing="apps">All apps</button><button type="button" class="btn btn-primary" data-playing="show">Open ${name}</button></div>`;
  return `<div class="sheet playing-sheet" role="dialog" aria-label="${name}">${head}${vol}${note}${acts}</div>`;
}

/**
 * The running timers in the viewer's Close bar (David, 2026-12-08: "timer should be on top of everything"). The page
 * in the viewer is a second window over the wall, so the floating timer can't sit on it; the bar is the wall's own
 * strip above that window, so the countdown shows there while a recipe or video is open. Each timer's time left and
 * name, soonest first, in one row. A tap opens the Timers sheet: the page steps behind the wall first and comes back
 * when the sheet closes (David, 2026-12-08). Names are family text, escaped.
 */
export function renderViewerTimer(timers, now) {
  if (!timers || !Array.isArray(timers.running) || !timers.running.length) return "";
  const rows = timers.running.map((t) => `<span class="tf-row"><span class="tf-left">${clockLeft(timerLeftMs(t, now))}</span><span class="tf-name">${timerName(t)}</span></span>`);
  return `<span class="tf-icon" aria-hidden="true">${TIMER_ICON}</span><span class="tf-rows">${rows.join("")}</span>`;
}

const THUMB_UP = `<svg class="thumb" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11v9H3.5v-9zM7 11l4-7.5c1.5 0 2.5 1 2.5 2.5V9.5h5a2 2 0 0 1 2 2.4l-1.3 6.5a2 2 0 0 1-2 1.6H7"/></svg>`;
const THUMB_DOWN = `<svg class="thumb" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 13V4H3.5v9zM7 13l4 7.5c1.5 0 2.5-1 2.5-2.5v-3.5h5a2 2 0 0 0 2-2.4l-1.3-6.5a2 2 0 0 0-2-1.6H7"/></svg>`;

/** Who liked a meal and who didn't (David, 2026-12-24: rated on phones, shown here too). Nothing when nobody has said. */
function ratingFacts(rating) {
  const line = (names, icon, words) => {
    const who = Array.isArray(names) ? names.filter((n) => typeof n === "string" && n) : [];
    return who.length ? `<p class="meal-fact">${icon}<span>${words} ${esc(who.join(", "))}</span></p>` : "";
  };
  return rating ? line(rating.up, THUMB_UP, "Liked by") + line(rating.down, THUMB_DOWN, "Not liked by") : "";
}

/**
 * The meal sheet (David, 2026-11-19): one meal shows its details straight away; several are listed in
 * the day's order and a tap opens one. Back goes one step back, Close to the calendar. Edit and Delete
 * show once the day's meals have been read fresh and name this meal once. `meal` is {date, items,
 * index, live, step, action, scope, target, form, preview, error, busy}; `people` are the names
 * Skylight lists. Titles, instructions and notes are family text, escaped; a link stays text unless its site is
 * on the wall's allowlist (`sites`, from /api/links), when it is a button that opens the page in the viewer window.
 */
export function renderMealSheet(meal, people = [], sites = [], textSize = "medium", canAdd = false) {
  if (!meal) return "";
  if (meal.step === "add" && meal.add) return mealAddForm(meal, people);
  if (meal.step === "add-preview" && meal.preview) return mealAddPreview(meal);
  const items = Array.isArray(meal.items) ? meal.items : [];
  const day = DATE.test(meal.date) ? longDate(meal.date) : "";
  const one = items.length === 1;
  const item = typeof meal.index === "number" ? items[meal.index] : one ? items[0] : null;
  const head = (title, back) =>
    `<header class="sheet-head"><h2>${esc(title)}</h2><div class="sheet-actions">` +
    (back ? `<button type="button" class="btn" data-meal-act="back">Back</button>` : "") +
    `<button type="button" class="btn" data-meal-act="close">Close</button></div></header>`;
  if (!item) {
    const rows = items
      .map((m, i) => {
        const k = mealKind(m);
        const known = MEAL_KINDS.includes(k);
        return `<li><button type="button" class="day-row" data-meal-pick="${i}">${known ? mealMark(k) : ""}<span class="row-text"><span class="ev-title">${esc(m.title || "")}</span><span class="ev-when">${esc(k.label)}</span></span><span class="row-go" aria-hidden="true">&rsaquo;</span></button></li>`;
      })
      .join("");
    return (
      `<div class="sheet sheet-small">${head(day, false)}${rows ? `<ul class="day-list">${rows}</ul>` : `<p class="sheet-note">Nothing planned</p>`}` +
      `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-meal-act="add">Add a meal</button></div></div>`
    );
  }
  const error = meal.error ? `<div class="banner banner-bad">${esc(mealProblem(meal.error))}</div>` : "";
  if (meal.step === "form" && meal.form) return mealForm(meal, people);
  if (meal.step === "text" && meal.form) return mealTextForm(meal);
  if (meal.step === "preview" && meal.preview) return mealPreview(meal, head);
  if (meal.step === "scope") {
    const choices = ["one", "future", "all"];
    return (
      `<div class="sheet sheet-small">${head(meal.action === "delete" ? "Delete which days?" : "Change which days?", true)}${error}` +
      `<p class="sheet-note">${esc(item.title || "")}: ${esc(describeRepeat(item.repeat, meal.date))}.</p><div class="scope-list">` +
      choices.map((c) => `<button type="button" class="btn" data-meal-scope="${c}">${scopeLabels(meal.date)[c]}</button>`).join("") +
      `</div></div>`
    );
  }
  if (meal.step === "site" && meal.site) {
    const failed = meal.siteFailed ? `<div class="banner banner-bad">Couldn't add ${esc(meal.site)}. Try again.</div>` : "";
    return (
      `<div class="sheet sheet-small">${head(`Add ${meal.site}?`, true)}${failed}` +
      `<p class="sheet-note">Links to ${esc(meal.site)} in any meal will open here.</p>` +
      `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-meal-act="site-add"${meal.busy ? " disabled" : ""}>${meal.busy ? "Adding..." : "Add it"}</button></div></div>`
    );
  }
  if (meal.step === "confirm" && meal.preview) {
    const b = meal.preview.before;
    const reach = meal.scope ? mealDeleteReach(meal.scope, meal.date) : "";
    return (
      `<div class="sheet sheet-small">${head("Delete this meal?", true)}${error}` +
      `<dl class="check"><dt>Meal</dt><dd class="check-name">${esc(b.title)}</dd><dt>Kind</dt><dd>${esc(b.category || "Meal")}</dd><dt>Day</dt><dd>${esc(day)}</dd></dl>` +
      (reach ? `<p class="sheet-note">${esc(reach)}</p>` : "") +
      `<div class="sheet-actions"><button type="button" class="btn btn-danger" data-meal-act="delete-commit"${meal.busy ? " disabled" : ""}>${meal.busy ? "Deleting..." : "Delete"}</button></div></div>`
    );
  }
  const k = mealKind(item);
  const repeats = item.recurring || item.repeat ? `<p class="meal-fact">${esc(describeRepeat(item.repeat, meal.date))}</p>` : "";
  const names = Array.isArray(item.profiles) ? item.profiles.filter((p) => typeof p === "string" && p) : [];
  const who = names.length ? `<p class="meal-fact">For ${esc(names.join(", "))}</p>` : "";
  // Person-written text: escaped, shown with its line breaks; an allowlisted link is a button (never <a>).
  const block = (label, value, field) =>
    shownMealText(value).trim() ? `<section class="meal-block"><h3>${label}</h3><p class="meal-text-block">${linkedText(value, sites, field, canAdd)}</p></section>` : "";
  const live = liveFor(item, meal.live);
  const rated = live ? ratingFacts(live.rating) : "";
  // The newest photo of the dish, added on a phone (David, 2026-12-24). Its name is checked, so it can go in an address.
  const photo = live && /^[0-9a-f]{32}\.jpg$/.test(live.photo || "") ? `<img class="meal-photo" src="/api/meals/photo/${live.photo}" alt="The dish">` : "";
  // A kitchen timer named after this meal (David, 2026-12-07).
  const addBtn = `<button type="button" class="btn meal-add-other" data-meal-act="add">Add a meal</button><button type="button" class="btn" data-meal-act="timer">Timer</button>`;
  const actions = live
    ? `<div class="sheet-actions">${addBtn}<button type="button" class="btn" data-meal-act="delete"${meal.busy ? " disabled" : ""}>Delete</button>` +
      `<button type="button" class="btn btn-primary" data-meal-act="edit"${meal.busy ? " disabled" : ""}>Edit</button></div>`
    : meal.live === "loading" || meal.live === undefined
      ? `<div class="sheet-actions">${addBtn}</div>`
      : `<p class="sheet-note">This meal can't be changed from here right now.</p><div class="sheet-actions">${addBtn}</div>`;
  // A meal with something to read gets the wide sheet, so a recipe fits without scrolling (David, 2026-11-20).
  const hasText = [item.description, item.note].some((t) => shownMealText(t).trim() !== "");
  return (
    `<div class="sheet ${hasText || photo ? "sheet-meal" : "sheet-small"}">${head(item.title || "", !one)}${error}` +
    `<div class="meal-top${hasText ? "" : " meal-top-big"}"><div class="meal-facts"><p class="meal-fact meal-kind">${kindRow(item.category)}</p>` +
    `<p class="meal-fact">${esc(day)}</p>${repeats}${who}${rated}</div>${photo}</div>` +
    `${block("Instructions", item.description, "description")}${block("Note", item.note, "note")}${actions}</div>`
  );
}

// Why a day's events could not be read, in words. Network trouble, a timeout and anything unknown read as
// "couldn't read" (the Pi's server and this page both map them to "unavailable"), and only that can be tried
// again; signed out or not set up stay so until someone fixes them.
const DAY_READ_PROBLEMS = {
  signed_out: "The calendar is signed out, so this day can't be read.",
  not_configured: "The calendar isn't set up yet.",
  not_allowed: "Reading the calendar isn't allowed.",
};
export function dayReadProblem(reason) {
  return Object.prototype.hasOwnProperty.call(DAY_READ_PROBLEMS, reason)
    ? { text: DAY_READ_PROBLEMS[reason], retry: false }
    : { text: "Couldn't read this day. Try again.", retry: true };
}

export function renderDay(day, tz) {
  if (!day) return "";
  const head = (title, back) =>
    `<header class="sheet-head"><h2>${esc(title)}</h2><div class="sheet-actions">` +
    (back ? `<button type="button" class="btn" data-day-act="back">Back</button>` : "") +
    `<button type="button" class="btn" data-day-act="close">Close</button></div></header>`;
  const error = day.error ? `<div class="banner banner-bad">${esc(editProblem(day.error))}</div>` : "";
  const items = Array.isArray(day.items) ? day.items : [];
  const item = typeof day.index === "number" ? items[day.index] : null;
  const title = DATE.test(day.date) ? longDate(day.date) : "";
  if (day.step === "loading") return `<div class="sheet sheet-small">${head(title, false)}<p class="sheet-note">Reading the calendar...</p></div>`;
  // The read failed (UI review F4, 2026-12-02): only the reason, never "Nothing planned" over a grid full of
  // events, and Try again when trying again can help.
  if (day.step === "failed") {
    const why = dayReadProblem(day.error);
    return (
      `<div class="sheet sheet-small">${head(title, false)}<div class="banner banner-bad">${esc(why.text)}</div>` +
      (why.retry ? `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-day-act="retry">Try again</button></div>` : "") + `</div>`
    );
  }
  if (day.step === "list" || !item) {
    // Paged, never scrolled (ux-standards sections 4 and 10; David 2026-12-02, "yes" to paging a busy day). The
    // page sets day.pages from measured row heights (dayPages); until it has, every row is drawn, with the page bar,
    // so the page can measure them.
    const measured = Array.isArray(day.pages) && day.pages.length > 0;
    const pages = measured ? day.pages : [0];
    const page = measured ? Math.min(Math.max(0, day.page | 0), pages.length - 1) : 0;
    const from = measured ? pages[page] : 0;
    const to = measured && page + 1 < pages.length ? pages[page + 1] : items.length;
    const rows = items
      .map((e, i) => {
        if (i < from || i >= to) return "";
        const when = e.allDay ? "All day" : timeRange(e, tz);
        return (
          `<li><button type="button" class="day-row" data-day-item="${i}"${e.editable ? "" : " disabled"}><span class="row-text"><span class="ev-title">${esc(e.title)}</span>` +
          `<span class="ev-when">${esc(when)}${e.recurring ? " · repeats" : ""}${e.editable ? "" : " · can't be changed here"}</span></span>` +
          (e.editable ? `<span class="row-go" aria-hidden="true">&rsaquo;</span>` : "") + `</button></li>`
        );
      })
      .join("");
    const add = `<button type="button" class="btn btn-primary" data-day-act="add">Add an event</button>`;
    const paged = measured ? pages.length > 1 : items.length > 1;
    const bar = paged
      ? `<div class="usb-pages day-pages"><button type="button" class="btn usb-arrow" data-day-page="-1" aria-label="Previous page"${page === 0 ? " disabled" : ""}>‹</button>` +
        `<span class="usb-page" aria-live="polite">Page ${page + 1} of ${measured ? pages.length : 9}</span>` +
        `<button type="button" class="btn usb-arrow" data-day-page="1" aria-label="Next page"${measured && page === pages.length - 1 ? " disabled" : ""}>›</button></div>`
      : "";
    return (
      `<div class="sheet sheet-small">${head(title, false)}${error}` +
      (items.some((e) => e.editable) ? `<p class="sheet-note">Tap an event to edit or delete it.</p>` : "") +
      (rows ? `<ul class="day-list"${measured ? "" : " data-measure"}>${rows}</ul>` : `<p class="sheet-note">Nothing planned</p>`) +
      (bar ? `<div class="sheet-actions usb-foot">${bar}${add}</div></div>` : `<div class="sheet-actions">${add}</div></div>`)
    );
  }
  if (day.step === "scope") {
    const choices = day.action === "delete" ? ["one", "future", "all"] : ["one", "all"];
    return (
      `<div class="sheet sheet-small">${head(day.action === "delete" ? "Delete which?" : "Change which?", true)}${error}` +
      `<p class="sheet-note">${esc(item.title)} repeats.</p><div class="scope-list">` +
      choices.map((c) => `<button type="button" class="btn" data-day-scope="${c}">${scopeLabels(day.date)[c]}</button>`).join("") +
      `</div></div>`
    );
  }
  if (day.step === "confirm" && day.preview) {
    const p = day.preview;
    const reach = eventDeleteReach(day.scope, day.date);
    return (
      `<div class="sheet sheet-small">${head("Delete this event?", true)}${error}<dl class="check">${eventRows(p.before, tz)}</dl>` +
      (reach ? `<p class="sheet-note">${reach}</p>` : "") +
      `<div class="sheet-actions">` +
      `<button type="button" class="btn btn-danger" data-day-act="delete-commit"${day.busy ? " disabled" : ""}>${day.busy ? "Deleting..." : "Delete"}</button></div></div>`
    );
  }
  return (
    `<div class="sheet sheet-small">${head(title, true)}${error}<dl class="check">${eventRows(item, tz)}` +
    (item.recurring ? `<dt>Repeats</dt><dd>${esc(storedEventRepeat(item))}</dd>` : "") + `</dl>` +
    (item.editable
      ? `<div class="sheet-actions"><button type="button" class="btn" data-day-act="delete"${day.busy ? " disabled" : ""}>Delete</button>` +
        `<button type="button" class="btn btn-primary" data-day-act="edit"${day.busy ? " disabled" : ""}>Edit</button></div>`
      : `<p class="sheet-note">This event can't be changed from here.</p>`) +
    `</div>`
  );
}

/**
 * The day sheet's pages (David, 2026-12-02: a busy day pages, never scrolls): where each page starts, given each
 * row's measured height (its gap included) and the room the list has. Rows fill a page in order; a page always
 * takes at least one row, so a row taller than the room still gets a page of its own. [0] when everything fits.
 */
export function dayPages(heights, room) {
  const list = Array.isArray(heights) ? heights : [];
  const starts = [0];
  let used = 0;
  for (let i = 0; i < list.length; i++) {
    const h = Math.max(0, Number(list[i]) || 0);
    if (used > 0 && used + h > room) { starts.push(i); used = 0; }
    used += h;
  }
  return starts;
}

/** The page of `pages` (from dayPages) that holds row `index`. */
export function dayPageOf(pages, index) {
  let p = 0;
  for (let i = 0; i < (Array.isArray(pages) ? pages.length : 0); i++) if (pages[i] <= index) p = i;
  return p;
}

/**
 * The day sheet's item a tapped card names: the one editable item with the same start and title,
 * or -1 (the list opens). Ids are not on the week's cards, by design.
 */
export function pickTapped(items, at, title) {
  const hits = (Array.isArray(items) ? items : [])
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => e && e.editable && Date.parse(e.start) === at && e.title === title);
  return hits.length === 1 ? hits[0].i : -1;
}

/**
 * How many cards fit in `room` pixels, given each card's height (gap included). When not all fit,
 * room is kept for the "+N more" line. The page measures; this decides.
 */
export function cardsThatFit(heights, room, moreHeight) {
  const total = heights.reduce((a, h) => a + h, 0);
  if (total <= room) return heights.length;
  let used = moreHeight;
  let n = 0;
  for (const h of heights) {
    if (used + h > room) break;
    used += h;
    n++;
  }
  return n;
}

/*
 * The Weather screen (David, 2026-11-28): today large, the hours, seven days (tap a day for its hours and
 * details) and detail tiles, on Mantel's own cards. Every value comes from the Pi's checked reading; each is
 * checked again here and shown as a dash when it is missing.
 */
const HOUR = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const HHMM = /^\d{2}:\d{2}$/;
const num = (v) => typeof v === "number" && Number.isFinite(v);
const deg = (v) => (num(v) ? `${Math.round(v)}°` : "–");
const WEEKDAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "14:00" or "2026-11-28T14:00" as "2 PM". */
export function hourLabel(t) {
  const h = Number(String(t).slice(-5, -3));
  return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`;
}

/** "06:58" as "6:58 AM". */
export function clockLabel(hhmm) {
  if (typeof hhmm !== "string" || !HHMM.test(hhmm)) return "–";
  const h = Number(hhmm.slice(0, 2));
  return `${h % 12 === 0 ? 12 : h % 12}:${hhmm.slice(3)} ${h < 12 ? "AM" : "PM"}`;
}

const COMPASS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
/** Where the wind comes from, in words, from degrees. */
export function windFrom(d) {
  return num(d) && d >= 0 && d <= 360 ? COMPASS[Math.round(d / 45) % 8] : null;
}

/** The UV index in the US EPA's words. */
export function uvWord(uv) {
  if (!num(uv)) return null;
  return uv < 3 ? "Low" : uv < 6 ? "Moderate" : uv < 8 ? "High" : uv < 11 ? "Very high" : "Extreme";
}

/** The US air quality index in the EPA's words. */
export function aqiWord(aqi) {
  if (!num(aqi)) return null;
  return aqi <= 50 ? "Good" : aqi <= 100 ? "Moderate" : aqi <= 150 ? "Unhealthy for sensitive groups" : aqi <= 200 ? "Unhealthy" : aqi <= 300 ? "Very unhealthy" : "Hazardous";
}

/** A chance of rain worth showing: 10% and up, else nothing (as Apple's weather does). */
const rainText = (p) => (num(p) && p >= 10 ? `${Math.round(p)}%` : "");

const validHours = (weather) => (weather && Array.isArray(weather.hours) ? weather.hours : []).filter((h) => h && typeof h.time === "string" && HOUR.test(h.time) && WEATHER_ICONS[h.kind] && num(h.tempF));
const NOW_HOUR = /^\d{4}-\d{2}-\d{2}T\d{2}$/;
/** "YYYY-MM-DDTHH" plus n hours, by the clock text (no zone, so no daylight-saving slips). */
function plusHours(key, n) {
  const t = new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)), Number(key.slice(11, 13)) + n));
  return t.toISOString().slice(0, 13);
}

/** The next `n` hours from now, one by one (for the summary and the advice). */
export function nextHours(weather, nowHour, n = 12) {
  if (typeof nowHour !== "string" || !NOW_HOUR.test(nowHour)) return [];
  return validHours(weather).filter((h) => h.time.slice(0, 13) >= nowHour).slice(0, n);
}

/**
 * The hour columns (David, 2026-11-28: fewer and bigger, and none in the small hours). Today: now and the next
 * 3 hours, then every 2 hours, up to 11 PM; when that leaves fewer than 8 (from about 8 PM), the rest are
 * tomorrow from 7 AM every 2 hours, marked as tomorrow. Another day: 7 AM to 9 PM every 2 hours. A missing
 * hour is left out.
 */
export const TODAY_STEPS = [0, 1, 2, 3, 5, 7, 9, 11];
export const TOMORROW_HOURS = [7, 9, 11, 13, 15, 17, 19];
export const DAY_HOURS = [7, 9, 11, 13, 15, 17, 19, 21];
export const HOUR_COLUMNS = 8;
export function hoursFor(weather, date, isToday, nowHour) {
  const byKey = new Map(validHours(weather).map((h) => [h.time.slice(0, 13), h]));
  let keys;
  if (!isToday) keys = DAY_HOURS.map((h) => `${date}T${String(h).padStart(2, "0")}`);
  else if (typeof nowHour !== "string" || !NOW_HOUR.test(nowHour)) keys = [];
  else {
    const today = nowHour.slice(0, 10);
    keys = TODAY_STEPS.map((n) => plusHours(nowHour, n)).filter((k) => k.slice(0, 10) === today);
    const tomorrow = addDays(today, 1);
    for (const h of TOMORROW_HOURS) {
      if (keys.length >= HOUR_COLUMNS) break;
      keys.push(`${tomorrow}T${String(h).padStart(2, "0")}`);
    }
  }
  return keys.map((k) => byKey.get(k)).filter(Boolean);
}

function tile(label, value, sub) {
  return `<div class="wx-tile"><div class="wx-tlabel">${esc(label)}</div><div class="wx-tsub">${esc(sub || "")}</div><div class="wx-tvalue">${esc(value)}</div></div>`;
}

/** The four detail tiles for a day: now's values on today, the day's on another. */
function detailTiles(w, day, isToday, nowHour = null) {
  const from = windFrom(w.windDeg);
  const wind = isToday && num(w.windMph)
    ? tile("Wind", `${Math.round(w.windMph)} mph`, from ? `From the ${from}` : "")
    : tile("Wind", num(day.windMaxMph) ? `${Math.round(day.windMaxMph)} mph` : "–", num(day.windMaxMph) ? "Strongest that day" : "Not available");
  const feels = isToday && num(w.feelsF)
    ? tile("Feels like", deg(w.feelsF), num(day.feelsHighF) && num(day.feelsLowF) ? `High ${deg(day.feelsHighF)}, low ${deg(day.feelsLowF)}` : "")
    : tile("Feels like", num(day.feelsHighF) ? deg(day.feelsHighF) : "–", num(day.feelsLowF) ? `Low ${deg(day.feelsLowF)}` : "Not available");
  return `<section class="wx-tiles" aria-label="${isToday ? "Today" : WEEKDAY_LONG[dayOfWeek(day.date)]}, details">${[
    rainTile(w, day, isToday, nowHour),
    wind,
    tile("UV index", num(day.uvMax) ? String(Math.round(day.uvMax)) : "–", uvWord(num(day.uvMax) ? Math.round(day.uvMax) : null) || "Not available"),
    feels,
    humidityTile(w, day, isToday),
    daylightTile(day),
  ].join("")}</section>`;
}

/**
 * Chance of rain. On today it covers the hours still ahead (David, 2026-12-03: at 5 PM the tile said 99% from a
 * wet morning beside "No rain expected"); with no hours left, the whole day's figure. Another day: the day's.
 */
function rainTile(w, day, isToday, nowHour) {
  const rest = isToday ? nextHours(w, nowHour, 48).filter((h) => h.time.slice(0, 10) === day.date && num(h.rainPct)) : [];
  const pctv = rest.length ? Math.max(...rest.map((h) => h.rainPct)) : day.rainPct;
  const when = rest.length ? "Rest of today" : isToday ? "Today" : "That day";
  if (!num(pctv)) return tile("Chance of rain", "–", "Not available");
  return pctv < 10 ? tile("Chance of rain", "None", `${when}, under 10%`) : tile("Chance of rain", `${Math.round(pctv)}%`, when);
}
/** Humidity (David, 2026-12-03): now on today; that day's hourly average on another day. */
function humidityTile(w, day, isToday) {
  if (isToday && num(w.humidity)) return tile("Humidity", `${Math.round(w.humidity)}%`, "Now");
  const vals = validHours(w).filter((h) => h.time.slice(0, 10) === day.date && num(h.humidity)).map((h) => h.humidity);
  return vals.length ? tile("Humidity", `${Math.round(vals.reduce((a, b) => a + b, 0) / vals.length)}%`, "Average that day") : tile("Humidity", "–", "Not available");
}
/** Daylight (David, 2026-12-03): how long the sun is up, with sunrise and sunset under it. */
function daylightTile(day) {
  if (!HHMM.test(day.sunrise || "") || !HHMM.test(day.sunset || "")) return tile("Daylight", "–", "Not available");
  const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const len = mins(day.sunset) - mins(day.sunrise);
  if (len <= 0) return tile("Daylight", "–", "Not available");
  return tile("Daylight", `${Math.floor(len / 60)}h ${len % 60}m`, `${clockLabel(day.sunrise)} to ${clockLabel(day.sunset)}`);
}

/*
 * What to wear and take (David, 2026-11-28): a few short tips from fixed rules over the rest of today.
 * Display only, never a control.
 */
export const COAT_BELOW = 45;
export const JACKET_BELOW = 58;
export const LAYER_BELOW = 66;
export const SUNSCREEN_UV = 6;
export const WINDY_MPH = 25;
export const POOR_AIR = 100;
export function weatherAdvice(weather, nowHour) {
  const days = (weather && Array.isArray(weather.days) ? weather.days : []).filter((d) => d && typeof d.date === "string");
  const today = days[0];
  if (!today) return [];
  const hrs = nextHours(weather, nowHour).filter((h) => h.time.slice(0, 10) === today.date && Number(h.time.slice(11, 13)) <= 21);
  const out = [];
  const temps = [...hrs.map((h) => h.tempF), ...(num(weather.feelsF) ? [weather.feelsF] : [])];
  if (temps.length) {
    const cold = Math.min(...temps);
    if (cold < COAT_BELOW) out.push({ icon: "\u{1F9E5}", text: "Warm coat" });
    else if (cold < JACKET_BELOW) out.push({ icon: "\u{1F9E5}", text: "Jacket" });
    else if (cold < LAYER_BELOW) out.push({ icon: "\u{1F9E3}", text: "Light layer" });
  }
  const wet = hrs.find((h) => num(h.rainPct) && h.rainPct >= RAIN_LIKELY);
  const most = Math.max(0, ...hrs.map((h) => (num(h.rainPct) ? h.rainPct : 0)));
  if (wet) out.push({ icon: "\u2602\uFE0F", text: hrs[0] && wet.time === hrs[0].time ? "Umbrella now" : `Umbrella from ${hourLabel(wet.time)}` });
  else if (most >= RAIN_CHANCE) out.push({ icon: "\u2602\uFE0F", text: "Maybe an umbrella" });
  if (num(today.uvMax) && Math.round(today.uvMax) >= SUNSCREEN_UV) out.push({ icon: "\u{1F9F4}", text: "Sunscreen" });
  if (num(today.windMaxMph) && today.windMaxMph >= WINDY_MPH) out.push({ icon: "\u{1F4A8}", text: `Windy, up to ${Math.round(today.windMaxMph)} mph` });
  if (num(weather.aqi) && weather.aqi > POOR_AIR) out.push({ icon: "\u{1F637}", text: "Poor air: less time outside" });
  return out;
}

/** "6p" or "6:30a" (the calendar's short form) as "6 PM" or "6:30 AM", as on the rest of the Weather screen. */
const clockWords = (t) => (typeof t === "string" && /[ap]$/.test(t) ? `${t.slice(0, -1)} ${t.endsWith("p") ? "PM" : "AM"}` : "");
/* Alerts from the National Weather Service: a strip across the top, in warning colours (an exception). */
function alertsStrip(alerts, tz, today) {
  const list = (Array.isArray(alerts) ? alerts : []).filter((a) => a && typeof a.event === "string" && a.event);
  if (!list.length) return "";
  const severe = list.some((a) => a.severity === "Extreme" || a.severity === "Severe");
  const until = (a) => {
    if (typeof a.until !== "string") return "";
    const d = localDate(a.until, tz);
    const tl = clockWords(timeLabel(a.until, tz));
    return d && tl ? ` until ${d === today ? "" : dayName(d) + " "}${tl}` : "";
  };
  return `<section class="wx-alerts${severe ? " severe" : ""}" role="status"><span class="wx-alert-mark" aria-hidden="true">\u26A0\uFE0F</span>${list.map((a) => `<span class="wx-alert">${esc(a.event)}${esc(until(a))}</span>`).join("")}<span class="wx-alert-src">National Weather Service</span></section>`;
}

/** The tint group for today's card (an exception to the colour rule, David 2026-11-28). */
export function skyGroup(kind) {
  return { clear: "sun", partly: "sun", night: "night", nightPartly: "night", cloudy: "cloud", fog: "fog", drizzle: "rain", rain: "rain", heavy: "rain", sleet: "snow", snow: "snow", thunder: "storm", hail: "storm" }[kind] || "cloud";
}

/*
 * What the forecast means, in a sentence or two (David, 2026-11-28; Apple's weather does the same). Made by
 * fixed rules from the reading, never by AI, so the same forecast always gives the same words.
 */
const SKY = { clear: "Clear", night: "Clear", partly: "Partly cloudy", nightPartly: "Partly cloudy", cloudy: "Cloudy", fog: "Foggy", drizzle: "Drizzle", rain: "Rain", heavy: "Heavy rain", sleet: "Sleet", snow: "Snow", thunder: "Storms", hail: "Hail" };
const WET_KINDS = ["hail", "thunder", "heavy", "sleet", "snow", "rain", "drizzle"];
const DRY_KINDS = ["fog", "cloudy", "partly", "clear"];
/** "Rain", "Snow" or "Storms" for a wet day or hour. */
const wetWord = (kind) => (kind === "snow" || kind === "sleet" ? "Snow" : kind === "thunder" || kind === "hail" ? "Storms" : "Rain");
export const RAIN_LIKELY = 50;
export const RAIN_CHANCE = 30;

/** The sky over some hours: the most severe wet kind if it lasts 3 hours or more, else the commonest dry one. */
export function skyOver(hours) {
  const counts = {};
  for (const h of hours) { const k = h.kind === "night" ? "clear" : h.kind === "nightPartly" ? "partly" : h.kind; counts[k] = (counts[k] || 0) + 1; }
  const wet = WET_KINDS.reduce((n, k) => n + (counts[k] || 0), 0);
  if (wet >= 3) return WET_KINDS.find((k) => counts[k]);
  let best = null;
  for (const k of DRY_KINDS) if ((counts[k] || 0) > (best ? counts[best] : 0)) best = k;
  return best || WET_KINDS.find((k) => counts[k]) || null;
}

const listWords = (xs) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** The summary's sentences: the rest of today, then rain in the days ahead. [] when there is too little to say. */
export function weatherSummary(weather, nowHour) {
  const days = (weather && Array.isArray(weather.days) ? weather.days : []).filter((d) => d && typeof d.date === "string" && DATE.test(d.date) && num(d.highF));
  if (!days.length) return [];
  const out = [];
  const hrs = nextHours(weather, nowHour);
  if (hrs.length >= 3) {
    const first = hrs[0], last = hrs[hrs.length - 1];
    const top = hrs.reduce((a, h) => (h.tempF > a.tempF ? h : a), first);
    let trend;
    if (top !== first && top.tempF >= first.tempF + 3) {
      trend = `high of ${top.tempF}° around ${hourLabel(top.time)}`;
      if (last.tempF <= top.tempF - 4) trend += `, ${last.tempF}° by ${hourLabel(last.time)}`;
    } else if (last.tempF <= first.tempF - 3) trend = `cooling to ${last.tempF}° by ${hourLabel(last.time)}`;
    else trend = `staying near ${first.tempF}°`;
    const sky = skyOver(hrs);
    out.push(`${sky ? SKY[sky] : "Today"}, ${trend}.`);
    const wet = hrs.find((h) => num(h.rainPct) && h.rainPct >= RAIN_LIKELY);
    if (wet) {
      const peak = Math.max(...hrs.filter((h) => num(h.rainPct)).map((h) => h.rainPct));
      out.push(`${wetWord(skyOver(hrs.filter((h) => h.time >= wet.time)) || "rain")} likely from ${hourLabel(wet.time)} (${Math.round(peak)}%).`);
    }
  }
  const ahead = days.slice(1);
  const name = (d) => (d === ahead[0] ? "tomorrow" : WEEKDAY_LONG[dayOfWeek(d.date)]);
  const likely = ahead.filter((d) => num(d.rainPct) && d.rainPct >= RAIN_LIKELY);
  const chance = ahead.filter((d) => num(d.rainPct) && d.rainPct >= RAIN_CHANCE && d.rainPct < RAIN_LIKELY);
  if (likely.length) {
    const [f, ...more] = likely;
    let line = `${wetWord(f.kind)} likely ${name(f)} (${Math.round(f.rainPct)}%)`;
    if (more.length) line += `, and ${listWords(more.map((d) => dayName(d.date)))}`;
    if (chance.length) line += `; a chance ${listWords(chance.map((d) => dayName(d.date)))}`;
    out.push(line + ".");
  } else if (chance.length) {
    out.push(`A chance of rain ${listWords(chance.map((d) => (d === ahead[0] ? "tomorrow" : dayName(d.date))))}.`);
  } else if (ahead.length && ahead.every((d) => num(d.rainPct) && d.rainPct < 10)) {
    out.push("No rain expected the rest of the week.");
  }
  return out;
}

/**
 * The hours as columns (time, icon, rain) with the temperatures as a line across them: each temperature sits
 * at its height, highest at the top. The line is grey; only the icons carry colour.
 */
export function hourPoints(temps) {
  const lo = Math.min(...temps), hi = Math.max(...temps), span = Math.max(1, hi - lo);
  return temps.map((t, i) => ({ x: ((i + 0.5) / temps.length) * 100, y: 95 - ((t - lo) / span) * 90 }));
}
function hourChart(hours, isToday, theme = null) {
  const pts = hourPoints(hours.map((h) => h.tempF));
  const line = pts.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ");
  const first = hours[0] ? hours[0].time.slice(0, 10) : "";
  const nextAt = isToday ? hours.findIndex((h) => h.time.slice(0, 10) !== first) : -1;
  const cols = hours.map((h, i) => `<div class="wx-hour${i === nextAt ? " wx-next" : ""}">${nextAt >= 0 ? `<div class="wx-hday">${i === nextAt ? "Tomorrow" : ""}</div>` : ""}<div class="wx-hlabel">${isToday && i === 0 ? "Now" : hourLabel(h.time)}</div>${weatherIcon({ kind: h.kind }, theme)}</div>`).join("");
  const temps = hours.map((h, i) => `<span class="wx-htemp" style="left:${pts[i].x.toFixed(2)}%;top:${pts[i].y.toFixed(2)}%">${deg(h.tempF)}</span>`).join("");
  const rain = hours.map((h) => {
    const p = num(h.rainPct) ? Math.max(0, Math.min(100, h.rainPct)) : 0;
    return `<div class="wx-rcol"><div class="wx-rain">${rainText(h.rainPct)}</div><div class="wx-rbar" aria-hidden="true"><span style="height:${p >= 10 ? p.toFixed(0) : 0}%"></span></div></div>`;
  }).join("");
  const wet = hours.some((h) => num(h.rainPct) && h.rainPct >= 10);
  return `<div class="wx-hrow" style="--n:${hours.length}">${cols}</div><div class="wx-chart"><div class="wx-plot"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline points="${line}"/></svg>${temps}</div></div>${wet ? `<div class="wx-rrow" style="--n:${hours.length}">${rain}</div>` : ""}`;
}

/**
 * The Weather screen. `selected` is the day tapped (YYYY-MM-DD) or null for today; `nowHour` is the
 * place's current "YYYY-MM-DDTHH".
 */
export function renderWeather(weather, { placed = null, selected = null, nowHour = null, tz = null, theme = null, scene = null } = {}) {
  // A holiday (David, 2026-12-03): `theme` adds its touches to every icon here; `scene` is the holiday's own day,
  // whose wide picture sits beside the detail tiles. Both are fixed keys, checked against the lists.
  const th = theme && BADGES[theme.key || theme] ? theme : null;
  const sc = scene && BADGES[scene] ? scene : null;
  const icon = (d) => weatherIcon(d, th);
  // No town set (2026-12-14): no reading will ever come, so say how to get one. The button opens the same
  // town sheet as Settings > General > Town.
  if ((!weather || !num(weather.tempF)) && placed === false) {
    return `<div class="empty wx-unplaced"><p>Pick your town to see the weather.</p><button type="button" class="btn btn-primary" data-home-open>Pick your town</button></div>`;
  }
  if (!weather || !num(weather.tempF)) return `<div class="empty">Reading the weather...</div>`;
  const days = (Array.isArray(weather.days) ? weather.days : []).filter((d) => d && typeof d.date === "string" && DATE.test(d.date) && WEATHER_ICONS[d.kind] && num(d.highF) && num(d.lowF)).slice(0, 7);
  const today = days[0] ? days[0].date : null;
  const sel = days.find((d) => d.date === selected) || days[0] || null;
  const isToday = !!sel && sel.date === today;
  const word = WEATHER_WORDS[weather.kind];
  const airWord = aqiWord(weather.aqi);
  const say = weatherSummary(weather, nowHour);
  const tips = weatherAdvice(weather, nowHour);
  const nowCard = `<section class="wx-now" data-sky="${skyGroup(weather.kind)}">
    <div class="wx-now-main">${icon({ kind: weather.kind })}<div class="wx-now-temp">${deg(weather.tempF)}</div>
      <div class="wx-now-side"><div class="wx-now-word">${esc(word || "")}</div><div class="wx-now-range">H: ${deg(weather.highF)}&ensp;L: ${deg(weather.lowF)}</div>
      ${num(weather.feelsF) ? `<div class="wx-now-line">Feels like ${deg(weather.feelsF)}</div>` : ""}</div></div>
    ${say.length ? `<p class="wx-say">${say.map(esc).join(" ")}</p>` : ""}
    ${tips.length ? `<div class="wx-tips">${tips.map((t) => `<span class="wx-tip"><span aria-hidden="true">${t.icon}</span>${esc(t.text)}</span>`).join("")}</div>` : ""}
    ${airWord ? `<div class="wx-now-line">Air quality ${Math.round(weather.aqi)}, ${esc(airWord)}</div>` : ""}
  </section>`;

  const hours = sel ? hoursFor(weather, sel.date, isToday, nowHour) : [];
  const title = !sel ? "By the hour" : isToday ? "Today, by the hour" : `${WEEKDAY_LONG[dayOfWeek(sel.date)]}, ${monthDay(sel.date)}, by the hour`;
  const hourly = `<section class="wx-hours"><div class="wx-hhead"><h2>${esc(title)}${isToday ? `<span class="wx-hint">Tap a day below for its hours</span>` : ""}</h2></div>${hours.length ? hourChart(hours, isToday, th) : `<div class="wx-none">No hours for this day.</div>`}</section>`;

  const lo = Math.min(...days.map((d) => d.lowF)), hi = Math.max(...days.map((d) => d.highF));
  const span = Math.max(1, hi - lo);
  const cards = days.map((d) => {
    const left = ((d.lowF - lo) / span) * 100, width = Math.max(4, ((d.highF - d.lowF) / span) * 100);
    const on = sel && d.date === sel.date;
    return `<button type="button" class="wx-day${on ? " on" : ""}" data-wx-day="${d.date}" aria-pressed="${on ? "true" : "false"}">
      <span class="wx-dhead"><span class="wx-dname">${d.date === today ? "Today" : dayName(d.date)}</span> <span class="wx-ddate">${monthDay(d.date)}</span></span>
      ${icon(d)}<span class="wx-drange"><b>${deg(d.highF)}</b> ${deg(d.lowF)}</span>
      <span class="wx-bar" aria-hidden="true"><span style="left:${left.toFixed(1)}%;width:${Math.min(width, 100 - left).toFixed(1)}%"></span></span>
      <span class="wx-rain">${rainText(d.rainPct)}</span></button>`;
  }).join("");
  const week = days.length ? `<section class="wx-days">${cards}</section>` : "";

  const strip = alertsStrip(weather.alerts, tz || weather.tz, today);
  return `<div class="weather${strip ? " has-alerts" : ""}">${strip}${nowCard}${hourly}${week}${sel || sc ? `<div class="wx-bottom${sc ? " has-scene" : ""}">${sel ? detailTiles(weather, sel, isToday, nowHour) : ""}${sc ? `<div class="wx-scene" data-scene="${sc}" style="background-image:url(/themes/${sc}-day.svg)" aria-hidden="true"></div>` : ""}</div>` : ""}</div>`;
}

// ---- Home: thermostats and lights (David, 2026-12-02, Phase 1) ----
// A switch, a set point, Eco or a fan timer applies on one tap, with no preview (David: "Direct tap, no preview"): these
// reach only the family's own devices and the next tap undoes them. ux-standards section 7 says so.
// Names come from Google Home and Smart Life, typed by the family: escaped like any family text.

const HOUSE_MODE_WORDS = { heat: "Heat", cool: "Cool", heatcool: "Heat · Cool", off: "Off" };
const HOUSE_KEY = /^[0-9a-f]{16}$/;
const houseNum = (v) => typeof v === "number" && Number.isFinite(v);

/** Degrees as the thermostat shows them: whole in °F, halves in °C. */
export function houseDeg(value, scale) {
  if (!houseNum(value)) return "–";
  const text = scale === "C" ? (Math.round(value * 2) / 2).toFixed(value % 1 === 0 ? 0 : 1) : String(Math.round(value));
  return `${text}°`;
}

/**
 * What a thermostat is doing now, as one word and its colour role: "heat" (warm, the system is heating),
 * "cool" (cooling), "idle" (on and waiting), "quiet" (off, Eco or offline). Warm is its own colour role
 * (ux-standards section 9, David 2026-12-02): it means heat running or a light on, nothing else.
 */
/** Line icons for the House screen, drawn like the rail's (stroke, currentColor). Decorative: the words beside them say it. */
const HOUSE_ICONS = {
  bulb: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V17h5v-1.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3Z",
  flame: "M12 3c1 3 4.5 5 4.5 9.5a4.5 4.5 0 0 1-9 0c0-2 1-3.5 2-4.5.3 1.5 1 2.5 2 3 0-3 .5-5.5.5-8Z",
  snow: "M12 2v20M3.3 7l17.4 10M3.3 17 20.7 7M9.5 4 12 5.5 14.5 4M9.5 20 12 18.5 14.5 20",
  leaf: "M5 19C5 11 10 6 19 5c0 9-5 14-13 14ZM5 19l7-7",
  fan: "M12 12c0-3 1-6 4-6s3 4 0 5-4 1-4 1Zm0 0c-2.6 1.5-5.6 2.2-7.1-.4s1.8-4.6 3.6-2.3S12 12 12 12Zm0 0c2.6 1.5 4.7 3.8 3.2 6.4s-4.9.6-4.2-2.2S12 12 12 12Z",
  plug: "M9 2v5M15 2v5M6 7h12v3a6 6 0 0 1-12 0V7ZM12 16v6",
  minus: "M5 12h14",
  plus: "M12 5v14M5 12h14",
};
const houseIcon = (name, cls = "house-icon") => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${HOUSE_ICONS[name]}"/></svg>`;

export function thermostatStatus(t) {
  if (!t.online) return { word: "Offline", kind: "quiet" };
  if (t.mode === "off") return { word: "Off", kind: "quiet" };
  if (t.hvac === "heating") return { word: "Heating", kind: "heat" };
  if (t.hvac === "cooling") return { word: "Cooling", kind: "cool" };
  if (t.eco) return { word: "Eco", kind: "quiet" };
  return { word: "Idle", kind: "idle" };
}

const SECTION_WORDS = {
  thermostats: {
    signed_out: "The thermostats are signed out. Connect Nest again on the setup page.",
    unavailable: "Couldn't reach the thermostats just now.",
    rate_limited: "Google asked for fewer requests. Try again in a minute.",
    busy: "Couldn't reach the thermostats just now.",
  },
  lights: {
    signed_out: "Smart Life turned down the saved keys. Save them again on the setup page.",
    unavailable: "Couldn't reach the lights just now.",
    rate_limited: "Couldn't reach the lights just now.",
    busy: "The lights have reached today's limit on the free plan. They come back tomorrow.",
    // Tuya's own plan codes (2026-12-14): say which, never "couldn't reach".
    lapsed: "Light control stopped: Tuya's free plan has ended. Renew it on the Tuya site, then Try again.",
    quota: "Tuya's free plan has used up this month's calls. The lights come back when it resets.",
  },
};

/** − 68° +: the set point the family changes, as the biggest thing on the card. */
function houseSetpoint(t, which, pending, small) {
  const value = pending && houseNum(pending[which]) ? pending[which] : t[which];
  const label = which === "heat" ? "Heat to" : "Cool to";
  const at = (by) => Math.min(t.max, Math.max(t.min, (houseNum(value) ? value : t.min) + by));
  const canDown = houseNum(value) && value > t.min;
  const canUp = houseNum(value) && value < t.max;
  const btn = (by, sign, can) =>
    `<button type="button" class="house-step" data-house-set="${which}" data-house-key="${t.key}" data-house-to="${at(by)}" aria-label="${label} ${houseDeg(at(by), t.scale)}"${can ? "" : " disabled"}>${houseIcon(sign, "house-step-icon")}</button>`;
  return `<div class="house-set${small ? " house-set-pair" : ""}">${small ? `<span class="field-label">${which === "heat" ? "Heat" : "Cool"}</span>` : ""}` +
    `<div class="house-dial">${btn(-t.step, "minus", canDown)}<span class="house-target">${houseDeg(value, t.scale)}</span>${btn(t.step, "plus", canUp)}</div></div>`;
}

/** "Until 10:52 PM" for a fan timer, in the household's zone. */
function houseUntil(ms, tz) {
  const d = new Date(ms);
  try {
    return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz || undefined }).format(d);
  } catch {
    return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(d);
  }
}

const FAN_CHOICES = [[15, "15 min"], [30, "30 min"], [60, "1 hour"]];

/** The chip in a thermostat's corner: a pill with an icon only while it is heating or cooling; otherwise quiet words. */
function houseStatusChip(status) {
  if (status.kind === "heat") return `<span class="house-status house-status-heat">${houseIcon("flame")}${status.word}</span>`;
  if (status.kind === "cool") return `<span class="house-status house-status-cool">${houseIcon("snow")}${status.word}</span>`;
  if (status.word === "Eco") return `<span class="house-status-quiet">${houseIcon("leaf")}Eco</span>`;
  return `<span class="house-status-quiet">${status.word}</span>`;
}

/**
 * A thermostat: the set point and Inside are the card; Mode, Eco and the fan sit behind More (David, 2026-12-03),
 * because they change rarely. Closed, one line says how they stand ("Heat · Fan until 8:27 AM").
 * `opts.open` is the key of the one card whose More is open.
 */
function thermostatCard(t, pending, opts) {
  const p = pending && pending.key === t.key ? pending : null;
  const status = thermostatStatus(t);
  const head = `<div class="house-head"><h3>${esc(t.label)}</h3>${houseStatusChip(status)}</div>`;
  const inside = `<p class="house-inside">Inside ${houseDeg(t.ambient, t.scale)}${houseNum(t.humidity) ? ` · Humidity ${Math.round(t.humidity)}%` : ""}</p>`;
  if (!t.online) return `<section class="house-card house-thermo" data-house-card="${t.key}">${head}${inside}<p class="house-note">Can't reach this thermostat. Check it in the Google Home app.</p></section>`;
  const mode = p && p.mode ? p.mode : t.mode;
  const eco = p && typeof p.eco === "boolean" ? p.eco : t.eco;
  let hero;
  if (p && p.mode && p.mode !== t.mode && p.mode !== "off") hero = `<p class="house-hero-note">Changing the mode…</p>`;
  else if (mode === "off") hero = `<p class="house-hero-word">Off</p>`;
  else if (eco) {
    const range = houseNum(t.ecoHeat) || houseNum(t.ecoCool)
      ? `<span class="house-eco-range">Keeps ${[houseNum(t.ecoHeat) ? `above ${houseDeg(t.ecoHeat, t.scale)}` : "", houseNum(t.ecoCool) ? `below ${houseDeg(t.ecoCool, t.scale)}` : ""].filter(Boolean).join(" and ")}</span>`
      : "";
    hero = `<p class="house-hero-word">Eco${range}</p>`;
  } else if (mode === "heat") hero = houseSetpoint(t, "heat", p, false);
  else if (mode === "cool") hero = houseSetpoint(t, "cool", p, false);
  else if (mode === "heatcool") hero = `<div class="house-pair">${houseSetpoint(t, "heat", p, true)}${houseSetpoint(t, "cool", p, true)}</div>`;
  else hero = "";
  const now = opts.now || Date.now();
  const until = t.fan ? (p && p.fan !== undefined ? (p.fan === 0 ? null : now + p.fan * 60000) : t.fanUntil) : null;
  const fanOn = !!until && until > now;
  const open = opts.open === t.key;
  const more = `<button type="button" class="seg-btn house-more" data-house-more="${open ? "close" : "open"}" data-house-key="${t.key}" aria-expanded="${open}">${open ? "Less" : "More"}</button>`;
  if (!open) {
    const bits = [mode ? HOUSE_MODE_WORDS[mode] : "", t.canEco ? (eco ? "Eco on" : "") : "", fanOn ? `Fan until ${houseUntil(until, opts.tz)}` : ""].filter(Boolean);
    return `<section class="house-card house-thermo${p ? " house-busy" : ""}" data-house-card="${t.key}">${head}<div class="house-hero">${hero}${inside}</div>` +
      `<div class="house-summary"><span class="house-summary-text">${bits.join(" · ")}</span>${more}</div></section>`;
  }
  // Each row is [label, control]; Less sits at the end of the last row, so opening adds no row of its own.
  const rows = [];
  if (t.modes.length) rows.push(["Mode", `<div class="seg" role="group" aria-label="Mode">${t.modes.map((m) => segBtn(`data-house-mode="${m}" data-house-key="${t.key}"`, m === mode, HOUSE_MODE_WORDS[m])).join("")}</div>`]);
  if (t.canEco) rows.push(["Eco", onOff(`data-house-eco="${eco ? "off" : "on"}" data-house-key="${t.key}"`, eco === true, "Eco")]);
  if (t.fan) {
    rows.push(fanOn
      ? ["Fan", `<div class="house-fan-on"><span class="house-fan-until">On until ${houseUntil(until, opts.tz)}</span><button type="button" class="seg-btn house-stop" data-house-fan="0" data-house-key="${t.key}">Stop</button></div>`]
      : ["Run the fan", `<div class="seg" role="group" aria-label="Run the fan">${FAN_CHOICES.map(([m, w]) => segBtn(`data-house-fan="${m}" data-house-key="${t.key}"`, false, w)).join("")}</div>`]);
  }
  if (!rows.length) rows.push(["", ""]);
  const body = rows.map(([label, control], i) =>
    `<div class="house-row"><span class="field-label">${label}</span><div class="house-row-end">${control}${i === rows.length - 1 ? more : ""}</div></div>`).join("");
  return `<section class="house-card house-thermo house-open${p ? " house-busy" : ""}" data-house-card="${t.key}">${head}<div class="house-hero">${hero}${inside}</div>` +
    `<div class="house-controls">${body}</div></section>`;
}

/**
 * A light or plug is one big tile: tap anywhere to switch it. Icon, name and state stacked, so a few devices
 * fill the screen's lower half. Warm when on; offline ones are quiet and go last. Plugs (Tuya's socket and
 * power-strip types, unless named for a light) get a plug icon; everything else a bulb.
 */
function lightCard(d, pending) {
  const p = pending && pending.key === d.key ? pending : null;
  const on = p ? p.on : d.on;
  const icon = d.kind === "plug" ? "plug" : "bulb";
  const name = `<span class="house-light-name">${esc(d.label)}</span>`;
  if (!d.online) return `<section class="house-card house-light house-offline" data-house-card="${d.key}"><span class="house-light-main">${houseIcon(icon)}${name}</span><span class="house-light-state house-off">Offline</span></section>`;
  if (!d.canSwitch) return `<section class="house-card house-light house-offline" data-house-card="${d.key}"><span class="house-light-main">${houseIcon(icon)}${name}</span><span class="house-light-state">Can't be switched here</span></section>`;
  const next = on === true ? "off" : "on";
  return `<button type="button" class="house-card house-light house-light-btn${on === true ? " house-light-on" : ""}${p ? " house-busy" : ""}" data-house-card="${d.key}" data-house-light="${next}" data-house-key="${d.key}" aria-pressed="${on === true}" aria-label="${esc(d.label)}: ${on === true ? "on, tap to turn off" : on === false ? "off, tap to turn on" : "tap to turn on"}">` +
    `<span class="house-light-main">${houseIcon(icon)}${name}</span><span class="house-light-state">${on === true ? "On" : on === false ? "Off" : "–"}</span></button>`;
}

/** Lights that can be switched first, in Smart Life's order; offline or unswitchable ones after. */
const houseLightOrder = (devices) => [...devices.filter((d) => d.online && d.canSwitch), ...devices.filter((d) => !(d.online && d.canSwitch))];

/** The guest network's code. Its place is kept while it is read, so nothing moves when it comes. */
function houseWifi(w) {
  const qr = w.status === "ready" ? safeQr(w.qr) : null;
  const words = qr ? `Point a phone's camera here to join <b>${esc(w.name)}</b>.` : w.status === "loading" ? "Getting the code ready..." : "The code can't be read just now. It tries again every minute.";
  return `<section class="house-section house-section-wifi"><h2>Guest Wi-Fi</h2><div class="house-card house-wifi"><div class="house-qr">${qr || ""}</div><p>${words}</p></div></section>`;
}

/**
 * The House screen. `read` is the Pi's answer from /api/control: { ok, data } or { ok: false, reason }.
 * `pending` is the one change waiting for its answer: { key, heat?, cool?, mode?, eco?, fan?, on? }.
 * `opts` is { tz, now, open, wifi }: the household's zone and the time, for when a fan timer ends, the key of the
 * thermostat whose More is open, and the guest network, as in renderGuide; none when no network is saved.
 * A section that is not set up is left out; a section that could not be read says only that, with Try again.
 */
export function renderHouse(read, pending = null, opts = {}) {
  if (!read) return `<div class="empty">Reading the thermostats and lights...</div>`;
  if (read.ok !== true || !read.data) return `<div class="empty house-failed"><p>Couldn't reach the thermostats and lights just now.</p><button type="button" class="btn btn-primary" data-house-retry>Try again</button></div>`;
  const { nest, lights } = read.data;
  const parts = [];
  for (const [kind, section, title] of [["thermostats", nest, "Heating and cooling"], ["lights", lights, "Lights and plugs"]]) {
    if (!section || section.state === "not_set_up") continue;
    const items = kind === "thermostats" ? section.thermostats : section.devices;
    let body;
    if (section.state !== "ok") body = `<div class="house-failed"><p>${SECTION_WORDS[kind][section.state] || SECTION_WORDS[kind].unavailable}</p><button type="button" class="btn btn-primary" data-house-retry>Try again</button></div>`;
    else if (!items.length) body = `<p class="house-note">${kind === "thermostats" ? "No thermostats found in Google Home." : "No lights or plugs found in Smart Life."}</p>`;
    else body = `<div class="house-grid house-grid-${kind}">${(kind === "lights" ? houseLightOrder(items) : items).filter((x) => HOUSE_KEY.test(x.key)).map((x) => (kind === "thermostats" ? thermostatCard(x, pending, opts) : lightCard(x, pending))).join("")}</div>`;
    parts.push(`<section class="house-section house-section-${kind}"><h2>${title}</h2>${body}</section>`);
  }
  if (!parts.length) return `<div class="empty">Nothing is set up yet.</div>`;
  if (opts.wifi) {
    const last = parts.length > 1 ? parts.pop() : "";
    parts.push(`<div class="house-lower">${last}${houseWifi(opts.wifi)}</div>`);
  }
  return `<div class="house">${parts.join("")}</div>`;
}

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** The row under the header: a warning before the lights' free plan ends. Fixed words, the date as "Jan 2". */
export function houseBanner(read) {
  const l = read && read.ok && read.data && read.data.lights;
  if (!l || !l.renewSoon || typeof l.renewBy !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(l.renewBy)) return "";
  const [, m, d] = l.renewBy.split("-").map(Number);
  return `<div class="banner banner-stale">Light control stops on ${MONTHS_SHORT[m - 1]} ${d} unless the free plan is renewed on the Tuya site.</div>`;
}

/** True when the wall has anything to show on Home: the rail button shows only then (ux-standards section 10, Off). */
export function houseSetUp(read) {
  if (!read || read.ok !== true || !read.data) return false;
  return (read.data.nest && read.data.nest.state !== "not_set_up") || (read.data.lights && read.data.lights.state !== "not_set_up");
}

// ---- Texts to the wall (David, 2026-11-22 design, 2026-12-03 build) ----
// A text shows large over the slideshow for its first 10 minutes, then small, until it is dismissed on the panel
// or its day ends (the wall's own clock). Newest first, three at most, then "+N more". The words and the name are
// untrusted: escaped here, links kept as text. Each one is a yellow sticky note in handwriting (David, 2026-12-04);
// emoji show in colour, and a typed "<3" becomes a heart.

export const NOTE_BIG_MS = 10 * 60_000;
export const NOTES_SHOWN = 3;
/** Over the slideshow: five down each side, ten in all, then "+N more" (David, 2026-12-04). */
export const NOTES_SHOW_SIDE = 5;

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** Today's texts on the wall's clock, newest first. Anything malformed is left out. */
export function notesToday(notes, now) {
  const today = new Date(now);
  return (Array.isArray(notes) ? notes : [])
    .filter((n) => n && typeof n.id === "string" && typeof n.at === "number" && typeof n.text === "string" && typeof n.from === "string" && sameDay(new Date(n.at), today))
    .sort((a, b) => b.at - a.at);
}

/** "7:05 PM", as the Weather screen writes times. */
export function noteTime(at) {
  const d = new Date(at);
  const h = d.getHours() % 12 || 12;
  return `${h}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "AM" : "PM"}`;
}

/** The words as the note shows them, escaped: "<3" (a phone's typed heart) becomes ❤️. */
export function noteWords(text) {
  return esc(String(text).replace(/<3/g, "\u2764\uFE0F"));
}

function moreNote(n) {
  return n > 0 ? `<div class="note-more">+${n} more</div>` : "";
}

/**
 * The paper colour of a text's sticky note, by sender (David, 2026-12-04: "different color for different people").
 * A sender whose name matches a Skylight person gets a pale version of that person's colour, so a note matches their
 * events; anyone else gets one of six sticky-note colours, the same one every time for that name. The ink stays
 * #33290a, at least 7:1 on every paper. Returns the paper and a darker fold for the corner.
 */
export const NOTE_PAPERS = ["#fff27a", "#ffd1e3", "#c9f2c4", "#c4e4ff", "#ffd9ad", "#e4d4fc"];
const NOTE_INK = "#33290a";
export function noteColors(from, profiles) {
  const name = String(from || "").trim().toLowerCase();
  const p = (profiles || []).find((x) => x && typeof x.label === "string" && x.label.trim().toLowerCase() === name);
  const own = p && safeColor(p.color);
  let paper;
  if (own) {
    for (let w = 0.45; w >= 0; w -= 0.05) { paper = mixHex(own, "#ffffff", w); if (contrastOf(NOTE_INK, paper) >= 7) break; }
  } else {
    let h = 0;
    for (const ch of name) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    paper = NOTE_PAPERS[h % NOTE_PAPERS.length];
  }
  return { paper, fold: mixHex(paper, "#000000", 0.85) };
}
function mixHex(a, b, w) {
  const ch = (hex, i) => parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16);
  return "#" + [0, 1, 2].map((i) => Math.round(ch(a, i) * w + ch(b, i) * (1 - w)).toString(16).padStart(2, "0")).join("");
}
function lum(hex) { return 0.2126 * channel(parseInt(hex.slice(1, 3), 16)) + 0.7152 * channel(parseInt(hex.slice(3, 5), 16)) + 0.0722 * channel(parseInt(hex.slice(5, 7), 16)); }
export function contrastOf(a, b) { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
const paperStyle = (from, profiles) => { const c = noteColors(from, profiles); return ` style="--sticky:${c.paper};--sticky-fold:${c.fold}"`; };

const noteFrom = (n) => (n.poll ? `Poll \u00b7 ${esc(n.from)}` : esc(n.from));
const noteXLabel = (n) => (n.poll ? `Remove the poll from ${esc(n.from)}` : `Remove the text from ${esc(n.from)}`);

/** The cards over the slideshow: no controls (the first touch there only wakes the wall). */
export function renderNotesShow(notes, now, side = "left", profiles = []) {
  // Five top left; when more came today, up to five more top right, and only then "+N more" (David, 2026-12-04:
  // "On the left and right side if too many show up", "up to 5 messages on both sides"). Each has a small x that
  // closes it right there; a tap anywhere else still wakes the wall (David, 2026-12-06: "why cant i close a message
  // from the screensaver?").
  const list = notesToday(notes, now);
  const from = side === "right" ? NOTES_SHOW_SIDE : 0;
  return (
    list
      .slice(from, from + NOTES_SHOW_SIDE)
      .map((n) => `<div class="note${now - n.at < NOTE_BIG_MS ? " note-big" : ""}${n.poll ? " note-poll" : ""}" data-note-id="${esc(n.id)}"${paperStyle(n.from, profiles)}><div class="note-head"><span class="note-from">${noteFrom(n)}</span></div><div class="note-text">${n.poll ? pollNoteBody(n.poll, now) : noteWords(n.text)}</div>` +
        `<button type="button" class="note-x" data-note-dismiss="${esc(n.id)}" aria-label="${noteXLabel(n)}"><span aria-hidden="true">\u00d7</span></button></div>`)
      .join("") + (side === "right" ? moreNote(list.length - 2 * NOTES_SHOW_SIDE) : "")
  );
}

/** How many of today's texts float over the Week view before "+N more". */
export const NOTES_ON_DAY = 4;

/**
 * Today's texts as loose sticky notes over this week's Week view (David, 2026-12-04: "Imagine if you take a physical
 * post-it note and place it on a calendar. its not part of that day, its just a popup overlay on top of it. I can
 * move it, remove it."; "remove dismiss and make it a small x"). Newest first, each with its words and a small x,
 * four at most, then "+N more". The page places them over today's card and lets them be dragged.
 */
export function renderNotesStack(notes, now, profiles = []) {
  const list = notesToday(notes, now);
  if (list.length === 0) return "";
  const more = list.length - NOTES_ON_DAY;
  return (
    list
      .slice(0, NOTES_ON_DAY)
      .map((n) =>
        `<div class="snote${n.poll ? " snote-poll" : ""}" data-note-id="${esc(n.id)}"${n.poll ? ` data-poll-open="${esc(n.poll.id)}" role="button" tabindex="0"` : ""}${paperStyle(n.from, profiles)}><div class="note-head"><span class="note-from">${noteFrom(n)}</span></div>` +
        `<div class="snote-text">${n.poll ? pollNoteBody(n.poll, now) : noteWords(n.text)}</div>` +
        `<button type="button" class="note-x" data-note-dismiss="${esc(n.id)}" aria-label="${noteXLabel(n)}"><span aria-hidden="true">\u00d7</span></button>` + `</div>`)
      .join("") + (more > 0 ? `<div class="snote-more">+${more} more</div>` : "")
  );
}


// The doorbell (src/ring.ts, src/ring-cli.ts; David, 2026-12-06). The `mantel-ring` service on the Pi answers
// /ding on 127.0.0.1; a ring opens this sheet over whatever is on the wall, and it closes on Close or by itself.

/** How long a ring stays on the wall (David's card, 2026-12-06: "Build as designed", 2 minutes). */
export const DING_SHOW_MS = 2 * 60_000;

/**
 * The ring to show from the service's answer, or null. `seen` is the id of the last ring shown (or closed): a ring is
 * shown once, never again after Close. A ring older than DING_SHOW_MS is not shown (a page loaded later, or a clock
 * that jumped). Anything malformed is null.
 */
export function dingToShow(answer, seen, now) {
  const d = answer && typeof answer === "object" ? answer.ding : null;
  if (!d || typeof d !== "object") return null;
  if (typeof d.id !== "string" || !/^[0-9a-f]{16}$/.test(d.id) || d.id === seen) return null;
  if (typeof d.at !== "number" || !Number.isFinite(d.at)) return null;
  const age = now - d.at;
  if (age < -60_000 || age > DING_SHOW_MS) return null;
  const picture = d.picture === "ready" || d.picture === "none" ? d.picture : "waiting";
  return { id: d.id, at: d.at, name: typeof d.name === "string" && d.name ? d.name : "Doorbell", picture };
}

/** True while a ring on screen should still show. */
export function dingStillUp(ding, now) {
  return Boolean(ding) && now - ding.at < DING_SHOW_MS;
}

/** "4:12 PM" in the wall's zone. */
export function dingTime(at, tz) {
  const opts = { hour: "numeric", minute: "2-digit", hour12: true };
  try {
    return new Intl.DateTimeFormat("en-US", { ...opts, timeZone: tz || undefined }).format(new Date(at));
  } catch {
    return new Intl.DateTimeFormat("en-US", opts).format(new Date(at));
  }
}

/**
 * "Someone's at the door": the doorbell's name and the time it rang, the picture (only one taken at or after the ring;
 * the service refuses older ones), and Close. It writes nothing, so it has no main action. `pictureUrl` is the
 * service's address for this ring's picture.
 */
export function renderDoorbell(ding, tz, pictureUrl) {
  const head = `<header class="sheet-head"><h2>Someone's at the door</h2><button type="button" class="btn" data-ding="close">Close</button></header>`;
  const when = `<p class="ding-when">${esc(ding.name)} · ${esc(dingTime(ding.at, tz))}</p>`;
  const body = ding.picture === "ready" && typeof pictureUrl === "string"
    ? `<div class="ding-pic"><img src="${esc(pictureUrl)}" alt="The doorbell's picture from ${esc(dingTime(ding.at, tz))}"></div>`
    : `<div class="ding-pic ding-nopic"><p class="sheet-note">${ding.picture === "none" ? "No picture from the doorbell." : "Getting the picture…"}</p></div>`;
  return `<div class="sheet ding-sheet" role="dialog" aria-label="Someone's at the door">${head}${when}${body}</div>`;
}

/**
 * The doorbell chime (David, 2026-12-07): two falling notes, "ding-dong", made in the page (no sound file).
 * Each note is {at, hz, length} in seconds. A ring plays it only when the popup shows and Doorbell sound is on.
 */
export const CHIME = Object.freeze([
  Object.freeze({ at: 0, hz: 659.25, length: 1.4 }),
  Object.freeze({ at: 0.55, hz: 523.25, length: 1.8 }),
]);

/** How long the door chime sounds, in ms: its last note's start plus its length. */
export function chimeMs(notes = CHIME) {
  return Math.round(Math.max(...notes.map((n) => (n.at + n.length) * 1000)));
}

/** True when a ring now on screen should chime: the popup is on and so is Doorbell sound. */
export function chimeOn(settings) {
  return Boolean(settings) && settings.doorbell !== false && settings.doorbellSound !== false;
}

/** Settings > Display > Status: the doorbell's line. `answer` is the service's /ding answer, or null when it did not answer. */
export function doorbellStatus(answer) {
  const s = answer && typeof answer === "object" ? answer.state : null;
  // Rings come from the Ring browser on the Pi (src/ring-alerts.ts); without it nothing rings, whatever the sign-in.
  if (answer && answer.alerts === "off" && s !== "signed_out" && s !== "not_set_up") return "Not getting rings: check the Ring browser on the Pi";
  if (s === "ok") return "Working";
  if (s === "signed_out") return "Signed out: sign in again on the Pi";
  if (s === "unavailable") return "Can't reach Ring right now";
  return "Not set up";
}

/*
 * Kitchen timers (David, 2026-12-07: "Add kitchen timers"; Skylight and Echo Show both have them). Up to three run at
 * once. They live on this page only (no Worker, no Skylight); the list is kept in the page's own storage so a reload
 * keeps them. A timer is { id, minutes, endsAt, name? }; `name` is a meal's title when started from the meal (David,
 * 2026-12-07: "a button to start timer" on the meal), family-typed text, so escaped wherever it shows. One that ends moves to the "done" list, which shows over everything
 * until Stop, as the doorbell does, and lights a dark screen. The wall has no speaker yet, so it is seen, not heard.
 */
export const TIMER_MAX = 3;
/** The quick picks on the Timers sheet, in minutes. */
export const TIMER_PRESETS = [1, 5, 10, 15, 30];
/** The longest timer: four hours. */
export const TIMER_MAX_MINUTES = 240;
/** A finished timer nobody stopped goes away after this long, so the screen is not left lit all night. */
export const TIMER_DONE_SHOW_MS = 15 * 60_000;

/** The next value for the minutes stepper: by 1 up to 10, by 5 up to 60, then by 15; 1 to TIMER_MAX_MINUTES. */
export function timerStep(minutes, dir) {
  const m = Number.isInteger(minutes) ? minutes : 10;
  let next;
  if (dir > 0) next = m < 10 ? m + 1 : m < 60 ? m - (m % 5) + 5 : m - (m % 15) + 15;
  else next = m <= 10 ? m - 1 : m <= 60 ? Math.ceil(m / 5) * 5 - 5 : Math.ceil(m / 15) * 15 - 15;
  return Math.min(TIMER_MAX_MINUTES, Math.max(1, next));
}

/** "10 min", "1 hr", "1 hr 30 min". */
export function timerLength(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} min`;
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

/** A timer's name as the wall says it, escaped: the meal's title, or "10 min timer". */
export function timerName(t) {
  return typeof t.name === "string" && t.name.trim() ? esc(t.name.trim()) : `${timerLength(t.minutes)} timer`;
}

/** The longest name kept for a timer (a meal's title). */
export const TIMER_NAME_MAX = 60;
const timerNameOf = (name) => (typeof name === "string" && name.trim() ? name.trim().slice(0, TIMER_NAME_MAX) : undefined);

/** Milliseconds left, never below 0. */
export function timerLeftMs(t, now) {
  return Math.max(0, t.endsAt - now);
}

/** Time left as a clock: "4:32", "0:05", "1:02:05". Rounded up, so it reads 0:00 only when it has ended. */
export function clockLeft(ms) {
  const s = Math.ceil(Math.max(0, ms) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

const TIMER_ID = /^[0-9a-z]{1,24}$/;
const goodTimer = (t) => Boolean(t) && typeof t === "object" && typeof t.id === "string" && TIMER_ID.test(t.id)
  && Number.isInteger(t.minutes) && t.minutes >= 1 && t.minutes <= TIMER_MAX_MINUTES && Number.isFinite(t.endsAt);

/**
 * The timers kept in the page's storage, read back after a reload: { running, done }. Anything malformed is dropped;
 * a running one that ended while the page was away becomes done, and a done one older than TIMER_DONE_SHOW_MS goes.
 */
export function readTimers(raw, now) {
  let v = null;
  try { v = typeof raw === "string" ? JSON.parse(raw) : null; } catch { v = null; }
  const list = (x) => (Array.isArray(x) ? x.filter(goodTimer).map((t) => {
    const name = timerNameOf(t.name);
    return name ? { id: t.id, minutes: t.minutes, endsAt: t.endsAt, name } : { id: t.id, minutes: t.minutes, endsAt: t.endsAt };
  }) : []);
  return settleTimers({ running: list(v && v.running).slice(0, TIMER_MAX), done: list(v && v.done).slice(0, TIMER_MAX) }, now);
}

/** Moves timers that have ended from running to done (soonest first) and drops done ones past TIMER_DONE_SHOW_MS. */
export function settleTimers(timers, now) {
  const ended = timers.running.filter((t) => t.endsAt <= now);
  const running = timers.running.filter((t) => t.endsAt > now).sort((a, b) => a.endsAt - b.endsAt);
  const done = [...timers.done, ...ended].filter((t) => now - t.endsAt < TIMER_DONE_SHOW_MS).sort((a, b) => a.endsAt - b.endsAt);
  return { running, done };
}

/** A new timer of `minutes` (named after a meal when `name` is given), or the same list when TIMER_MAX are already running. */
export function startTimer(timers, minutes, now, id, name) {
  if (timers.running.length >= TIMER_MAX || !Number.isInteger(minutes) || minutes < 1 || minutes > TIMER_MAX_MINUTES) return timers;
  const t = { id, minutes, endsAt: now + minutes * 60_000 };
  const n = timerNameOf(name);
  if (n) t.name = n;
  return settleTimers({ ...timers, running: [...timers.running, t] }, now);
}

/** The "more time" buttons on a running timer, in minutes (David, 2026-12-07: "add/extend 1/5/10 minutes"). */
export const TIMER_EXTRA = [1, 5, 10];

/**
 * `extra` more minutes on a running timer (never past TIMER_MAX_MINUTES from now); on a done one it runs again for
 * `extra` minutes (its name stays), if there is room.
 */
export function timerMore(timers, id, now, extra = 1) {
  if (!TIMER_EXTRA.includes(extra)) return timers;
  const run = timers.running.find((t) => t.id === id);
  const cap = now + TIMER_MAX_MINUTES * 60_000;
  if (run) return settleTimers({ ...timers, running: timers.running.map((t) => (t.id === id ? { ...t, endsAt: Math.min(cap, t.endsAt + extra * 60_000) } : t)) }, now);
  const done = timers.done.find((t) => t.id === id);
  if (!done || timers.running.length >= TIMER_MAX) return timers;
  return settleTimers({ running: [...timers.running, { ...done, endsAt: now + extra * 60_000 }], done: timers.done.filter((t) => t.id !== id) }, now);
}

/** One more minute (kept for callers that predate TIMER_EXTRA). */
export function timerOneMore(timers, id, now) {
  return timerMore(timers, id, now, 1);
}

/** Starts a timer over at its full length, running or done (David, 2026-12-07: "reset"). */
export function restartTimer(timers, id, now) {
  const run = timers.running.find((t) => t.id === id);
  if (run) return settleTimers({ ...timers, running: timers.running.map((t) => (t.id === id ? { ...t, endsAt: now + t.minutes * 60_000 } : t)) }, now);
  const done = timers.done.find((t) => t.id === id);
  if (!done || timers.running.length >= TIMER_MAX) return timers;
  return settleTimers({ running: [...timers.running, { ...done, endsAt: now + done.minutes * 60_000 }], done: timers.done.filter((t) => t.id !== id) }, now);
}

/** Cancels a running timer (one tap, no question: it is not a family record, and nothing else changes). */
export function cancelTimer(timers, id) {
  return { ...timers, running: timers.running.filter((t) => t.id !== id) };
}

/**
 * The rail's Apps word: "Playing" while an app plays on behind the wall (David, 2026-12-07), so the way back to it
 * is in sight from every screen; otherwise "Apps".
 */
export function railAppsLabel(viewer) {
  // A page held behind a timer's alarm (a recipe, 2026-12-08) is hidden but not playing.
  return viewer && viewer.hidden && !viewer.held ? "Playing" : "Apps";
}

/**
 * The rail's timer: the soonest timer's time left while one runs (David, 2026-12-08: Timer lives in Apps now; the
 * rail shows only a running countdown), else "Timer". The button is hidden when nothing runs (railTimerShown).
 */
export function railTimerShown(timers) {
  return Boolean(timers && Array.isArray(timers.running) && timers.running.length > 0);
}

export function railTimerLabel(timers, now) {
  const t = timers.running[0];
  return t ? clockLeft(timerLeftMs(t, now)) : "Timer";
}

/**
 * The floating timer (David, 2026-12-08: "make the timer movable like you did notes", "like a floating movable
 * timer"): the running timers, soonest first, each its time left and name, on a card that floats over every screen
 * and can be dragged anywhere. A tap opens the Timers sheet. It sits above every sheet (David, 2026-12-08: "timer should
 * be on top of everything"). Names are family text (a meal's title), escaped.
 */
export function renderTimerFloat(timers, now) {
  const rows = timers.running.map((t) => `<span class="tf-row"><span class="tf-left">${clockLeft(timerLeftMs(t, now))}</span><span class="tf-name">${timerName(t)}</span></span>`);
  return `<span class="tf-icon" aria-hidden="true">${TIMER_ICON}</span><span class="tf-rows">${rows.join("")}</span>`;
}

/** The floating timer's words for a screen reader: each timer's time left and name. */
export function timerFloatLabel(timers, now) {
  return `Timers: ${timers.running.map((t) => `${clockLeft(timerLeftMs(t, now))} left, ${timerName(t)}`).join("; ")}. Tap to open, drag to move.`;
}

/**
 * Where the floating timer sits, in the panel's pixels: a saved place ({fx, fy}, fractions of the room it can move
 * in, so a text size change or a resize keeps it in the same corner), else the bottom right. Always inside the
 * panel, right of the rail.
 */
export function timerFloatPlace(saved, box) {
  const minX = box.railW + 8;
  const maxX = Math.max(minX, box.w - box.fw - 8);
  const maxY = Math.max(8, box.h - box.fh - 8);
  const ok = saved && Number.isFinite(saved.fx) && Number.isFinite(saved.fy);
  const fx = ok ? Math.min(Math.max(saved.fx, 0), 1) : 1;
  const fy = ok ? Math.min(Math.max(saved.fy, 0), 1) : 1;
  return { x: Math.round(minX + fx * (maxX - minX)), y: Math.round(8 + fy * (maxY - 8)) };
}

/** The saved place for a spot the timer was dragged to: the inverse of timerFloatPlace. */
export function timerFloatSave(x, y, box) {
  const minX = box.railW + 8;
  const maxX = Math.max(minX, box.w - box.fw - 8);
  const maxY = Math.max(8, box.h - box.fh - 8);
  const f = (v, lo, hi) => (hi > lo ? Math.min(Math.max((v - lo) / (hi - lo), 0), 1) : 0);
  return { fx: f(x, minX, maxX), fy: f(y, 8, maxY) };
}

/** The Timers sheet: the running timers, then a new one (quick picks, a stepper) and Start. */
export function renderTimersSheet(timers, pick, now, name) {
  const head = `<header class="sheet-head"><h2>Timers</h2><button type="button" class="btn" data-timer="close">Close</button></header>`;
  const rows = timers.running.map((t) =>
    `<li class="timer-row"><span class="timer-left">${clockLeft(timerLeftMs(t, now))}</span><span class="timer-name">${timerName(t)}</span>` +
    `<span class="timer-more">${TIMER_EXTRA.map((m) => `<button type="button" class="btn" data-timer="more" data-extra="${m}" data-id="${t.id}" aria-label="${m} more min">+${m}</button>`).join("")}</span>` +
    `<button type="button" class="btn" data-timer="restart" data-id="${t.id}">Restart</button>` +
    `<button type="button" class="btn" data-timer="cancel" data-id="${t.id}">Cancel</button></li>`).join("");
  const running = rows ? `<ul class="timer-list">${rows}</ul>` : "";
  const full = timers.running.length >= TIMER_MAX;
  const picks = `<div class="seg timer-picks" role="group" aria-label="Quick picks">${TIMER_PRESETS.map((m) => segBtn(`data-timer="pick" data-minutes="${m}"`, pick === m, timerLength(m))).join("")}</div>`;
  const step = `<div class="stepper"><button type="button" data-timer="less" aria-label="Less">&minus;</button>` +
    `<span class="step-value timer-value">${timerLength(pick)}</span><button type="button" data-timer="plus" aria-label="More">+</button></div>`;
  const make = full
    ? `<p class="sheet-note">Three timers are running. Cancel one to start another.</p>`
    : `<div class="timer-new"><span class="field-label">${timerNameOf(name) ? `New timer for ${esc(timerNameOf(name))}` : "New timer"}</span>${picks}${step}</div>`;
  const start = full ? "" : `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-timer="start">Start</button></div>`;
  return `<div class="sheet timer-sheet" role="dialog" aria-label="Timers">${head}${running}${make}${start}</div>`;
}

/** A timer has ended: over everything until Stop. "+1 min", "+5 min" and Restart run it again (only one timer, and room). */
export function renderTimerDone(timers) {
  const done = timers.done;
  const title = done.length > 1 ? `${done.length} timers done` : "Timer done";
  const names = done.map((t) => `<li>${timerName(t)}</li>`).join("");
  const again = done.length === 1 && timers.running.length < TIMER_MAX
    ? `<button type="button" class="btn" data-timer="again" data-extra="1" data-id="${done[0].id}">+1 min</button>` +
      `<button type="button" class="btn" data-timer="again" data-extra="5" data-id="${done[0].id}">+5 min</button>` +
      `<button type="button" class="btn" data-timer="restart" data-id="${done[0].id}">Restart</button>` : "";
  return `<div class="sheet timer-done" role="alertdialog" aria-label="${title}"><h2 class="timer-done-title">${title}</h2>` +
    `<ul class="timer-done-list">${names}</ul><div class="sheet-actions">${again}<button type="button" class="btn btn-primary" data-timer="stop">Stop</button></div></div>`;
}

/** The screensaver's corner: one line per running timer, above the next events. */
export function renderUpcomingTimers(timers, now) {
  return timers.running.map((t) => `<div class="up up-timer"><span class="up-time">${clockLeft(timerLeftMs(t, now))}</span><span class="up-title">${timerName(t)}</span></div>`).join("");
}

/**
 * The timer alarm (David, 2026-12-07: "sound alarm"): three short high beeps, played through the doorbell's chime path
 * (playChime in panel.mjs) every TIMER_RING_EVERY_MS while "Timer done" is up, for at most TIMER_RING_MS, so a timer
 * nobody hears does not beep all night. The alert itself stays up until Stop or TIMER_DONE_SHOW_MS.
 */
export const TIMER_CHIME = Object.freeze([
  Object.freeze({ at: 0, hz: 1046.5, length: 0.22 }),
  Object.freeze({ at: 0.3, hz: 1046.5, length: 0.22 }),
  Object.freeze({ at: 0.6, hz: 1046.5, length: 0.22 }),
]);
export const TIMER_RING_EVERY_MS = 4000;
export const TIMER_RING_MS = 2 * 60_000;

/** True when the timer alarm should sound: Timer sound is on. */
export function timerSoundOn(settings) {
  return !settings || settings.timerSound !== false;
}

/**
 * Whether the alarm beeps now. `ring` is {from, last}: when it may start (a dark monitor gets a moment to wake) and
 * when it last beeped (null before the first).
 */
export function timerRingDue(ring, now) {
  if (!ring || now < ring.from || now - ring.from >= TIMER_RING_MS) return false;
  return ring.last == null || now - ring.last >= TIMER_RING_EVERY_MS;
}

// ----- Today in history (David, 2026-12-12) -----
// A line from this day in history on the screensaver, under the date. The lines come from a bundled snapshot of
// Wikipedia's "On this day" (CC BY-SA 4.0, see public/history/NOTICE.txt), filtered to family-friendly ones. The
// page never reads the internet for it.

/** How long each of the day's lines stays up before the next. */
export const HISTORY_ROTATE_MS = 10 * 60 * 1000;

/** "MM-DD" for `now` in `timeZone` (the household's), or the runtime's own zone when that is missing or unknown. */
export function monthDayKey(now, timeZone) {
  const fmt = (tz) => new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "2-digit", day: "2-digit" }).formatToParts(now);
  let parts;
  try { parts = fmt(timeZone || undefined); } catch { parts = fmt(undefined); }
  const get = (t) => (parts.find((p) => p.type === t) || {}).value;
  return `${get("month")}-${get("day")}`;
}

/** The bundled snapshot's credit line (public/history/NOTICE.txt). */
export const SNAPSHOT_CREDIT = "Wikipedia, CC BY-SA 4.0";
/** How often the page asks again for a day that has no live lines yet. */
export const HISTORY_RETRY_MS = 15 * 60 * 1000;

/** Which of `lines` shows at `now`: they take turns, HISTORY_ROTATE_MS each, in order. Null for none. */
export function pickHistoryLine(lines, now) {
  const ok = Array.isArray(lines) ? lines.filter((x) => x && Number.isInteger(x.y) && typeof x.t === "string" && x.t.trim() !== "") : [];
  if (ok.length === 0) return null;
  return ok[Math.floor(now.getTime() / HISTORY_ROTATE_MS) % ok.length];
}

/**
 * The line to show at `now` from the bundled snapshot: the household's day, in the file's order. Null when the file
 * is missing, malformed, or has nothing for the day. Each line is `{ y, t }`: the year (negative for BC) and the text.
 */
export function historyLine(data, now, timeZone) {
  const days = data && typeof data === "object" ? data.days : null;
  if (!days || typeof days !== "object") return null;
  const list = days[monthDayKey(now, timeZone)];
  if (!Array.isArray(list)) return null;
  return pickHistoryLine(list, now);
}

/** Fewer live lines than this, and the day is topped up from the bundled, hand-read snapshot (2026-12-14). */
export const HISTORY_MIN_LIVE = 3;

/**
 * The day's lines, each with its credit (`c`): the live lines, then, when there are fewer than HISTORY_MIN_LIVE, the
 * snapshot's lines for the day from years the live lines do not have. With no live lines, the snapshot's alone.
 */
export function historyDayLines(live, data, now, timeZone) {
  const ok = (x) => x && Number.isInteger(x.y) && typeof x.t === "string" && x.t.trim() !== "";
  const out = live && Array.isArray(live.lines) ? live.lines.filter(ok).map((x) => ({ y: x.y, t: x.t, c: live.credit })) : [];
  if (out.length >= HISTORY_MIN_LIVE) return out;
  const days = data && typeof data === "object" ? data.days : null;
  const list = days && typeof days === "object" ? days[monthDayKey(now, timeZone)] : null;
  if (!Array.isArray(list)) return out;
  const years = new Set(out.map((x) => x.y));
  for (const x of list) if (ok(x) && !years.has(x.y)) { years.add(x.y); out.push({ y: x.y, t: x.t, c: SNAPSHOT_CREDIT }); }
  return out;
}

/** The server's /api/history answer as the page keeps it: whole lines only, and a credit only with lines. */
export function readLiveHistory(body) {
  const lines = body && Array.isArray(body.lines) ? body.lines.filter((x) => x && Number.isInteger(x.y) && typeof x.t === "string" && x.t.trim() !== "") : [];
  const credit = lines.length > 0 && body && typeof body.credit === "string" ? body.credit : null;
  return { lines, credit };
}

/**
 * Whether to ask the server for the day `key`: not yet asked for this day, or asked (at `askedAt`) and it has no lines
 * for the day yet and HISTORY_RETRY_MS has passed. A day with lines is never asked again by the page.
 */
export function historyAskDue(askedKey, askedAt, hasLines, key, nowMs) {
  if (askedKey !== key) return true;
  return !hasLines && nowMs - askedAt >= HISTORY_RETRY_MS;
}

/** "1901", or "44 BC". */
export function historyYear(y) {
  return y < 0 ? `${-y} BC` : String(y);
}

/** The line's markup, escaped (the text is data, never markup), with its source's credit. Empty for no line. */
export function renderHistory(line, credit) {
  if (!line) return "";
  const by = typeof credit === "string" && credit !== "" ? `<span class="hist-credit">${esc(credit)}</span>` : "";
  return `<span class="hist-when">On this day in ${esc(historyYear(line.y))}</span><span class="hist-text">${esc(line.t)}</span>${by}`;
}

// ----- Jokes and quotes on the history card (David, 2026-12-14: "swap between the daily facts, with jokes and quotes") -----

/** "YYYY-MM-DD" for `now` in `timeZone` (the household's), or the runtime's own zone when that is missing or unknown. */
export function dateKey(now, timeZone) {
  const fmt = (tz) => new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  let parts;
  try { parts = fmt(timeZone || undefined); } catch { parts = fmt(undefined); }
  const get = (t) => (parts.find((p) => p.type === t) || {}).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Jokes shown each day from the bundled, hand-picked list (public/jokes/jokes.json). */
export const JOKES_PER_DAY = 4;

/**
 * The day's jokes from the bundled list: JOKES_PER_DAY in a row, moving on by that many each day (the household's
 * day), wrapping round at the end. Empty when the file is missing or malformed.
 */
export function jokesForDay(data, now, timeZone) {
  const list = data && Array.isArray(data.jokes) ? data.jokes.filter((j) => typeof j === "string" && j.trim() !== "") : [];
  if (list.length === 0) return [];
  const day = Math.floor(Date.parse(`${dateKey(now, timeZone)}T00:00:00Z`) / 86400000);
  const n = Math.min(JOKES_PER_DAY, list.length);
  const start = (((day * n) % list.length) + list.length) % list.length;
  return Array.from({ length: n }, (_, i) => list[(start + i) % list.length]);
}

/** The server's /api/smiles answer as the page keeps it: non-empty jokes, and quotes with text (author may be ""). */
export function readSmiles(body) {
  const jokes = body && Array.isArray(body.jokes) ? body.jokes.filter((j) => typeof j === "string" && j.trim() !== "") : [];
  const quotes = body && Array.isArray(body.quotes)
    ? body.quotes.filter((x) => x && typeof x.q === "string" && x.q.trim() !== "").map((x) => ({ q: x.q, a: typeof x.a === "string" ? x.a : "" }))
    : [];
  return { jokes, quotes };
}

/**
 * What the corner card shows at `now`: the kinds that have something (history, then joke, then quote) take turns,
 * HISTORY_ROTATE_MS each, and each kind goes through its own items in order. `history` is the day's lines with their
 * credits (historyDayLines). Null when there is nothing at all.
 */
export function pickCornerItem(history, jokes, quotes, now, countdowns = null) {
  const ok = (x) => x && Number.isInteger(x.y) && typeof x.t === "string" && x.t.trim() !== "";
  const kinds = [];
  const h = Array.isArray(history) ? history.filter(ok) : [];
  if (h.length) kinds.push(["history", h]);
  if (Array.isArray(jokes) && jokes.length) kinds.push(["joke", jokes]);
  if (Array.isArray(quotes) && quotes.length) kinds.push(["quote", quotes]);
  // Countdowns take a turn too (2026-12-17): one item, the whole list, drawn by renderCountdownCorner.
  if (countdowns && countdowns.html) kinds.push(["countdown", [countdowns.html]]);
  if (kinds.length === 0) return null;
  const slot = Math.floor(now.getTime() / HISTORY_ROTATE_MS);
  const [kind, items] = kinds[slot % kinds.length];
  return { kind, item: items[Math.floor(slot / kinds.length) % items.length] };
}

/** The card's markup for a picked item, escaped (all of it is data, never markup). Empty for none. */
export function renderCorner(picked) {
  if (!picked) return "";
  if (picked.kind === "history") return renderHistory(picked.item, picked.item.c);
  if (picked.kind === "countdown") return picked.item;
  if (picked.kind === "joke") return `<span class="hist-when">A joke for today</span><span class="hist-text">${esc(picked.item)}</span>`;
  const by = picked.item.a ? `<span class="hist-credit">&mdash; ${esc(picked.item.a)}</span>` : "";
  return `<span class="hist-when">Quote of the day</span><span class="hist-text">&ldquo;${esc(picked.item.q)}&rdquo;</span>${by}`;
}

// ---- Family polls (David, 2026-12-12; design approved the same day) ----
// Asked and voted on the phones (/app/polls); the wall shows each open poll as a note beside the texts, on Calendar
// (this week or month only, sharing the four-then-"+N more" count) and over the slideshow. A closed poll's note shows
// its winner for the rest of the day. A tap on the note opens the poll's sheet: every choice with who picked it, and a
// code to the phones' Polls page. No voting on the wall. The question, choices and names are untrusted: escaped here.

/**
 * The polls as notes, for the same lists as the texts: open polls always (dated today, at the earliest, so they sit
 * with today's texts), closed ones only on the day they closed. A note's id is "poll:" and the poll's id.
 */
export function pollNotes(polls, now) {
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  return (Array.isArray(polls) ? polls : [])
    .filter((p) => p && typeof p.id === "string" && typeof p.question === "string" && typeof p.by === "string" && Array.isArray(p.choices))
    .filter((p) => p.open || (typeof p.closedAt === "number" && sameDay(new Date(p.closedAt), today)))
    .map((p) => ({ id: `poll:${p.id}`, at: p.open ? Math.max(p.at, startOfToday) : p.closedAt, from: p.by, text: p.question, poll: p }));
}

/** "Winner: Tacos", "Tie: Tacos and Pizza", "No votes", as the phones write it. */
export function pollResult(p) {
  const won = (p.winners || []).map((i) => p.choices[i] && p.choices[i].text).filter((t) => typeof t === "string");
  if (won.length === 0) return "No votes";
  if (won.length === 1) return `Winner: ${won[0]}`;
  return `Tie: ${won.slice(0, -1).join(", ")} and ${won[won.length - 1]}`;
}

/** "Closes tonight at 9 PM", "Closes tomorrow at 9 PM", "Closes Tue at 9 PM", "Closes when everyone has voted". */
export function pollCloses(p, now) {
  if (typeof p.closesAt !== "number") return "Closes when everyone has voted";
  const d = new Date(p.closesAt);
  const time = noteTime(p.closesAt).replace(":00", "");
  if (sameDay(d, new Date(now))) return `Closes tonight at ${time}`;
  if (sameDay(d, new Date(now + 86400000))) return `Closes tomorrow at ${time}`;
  return `Closes ${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} at ${time}`;
}

function pollBars(p, names, vote = false) {
  const most = Math.max(1, ...p.choices.map((c) => c.votes));
  return (
    `<ul class="poll-bars">` +
    p.choices
      .map((c, i) => {
        const won = !p.open && (p.winners || []).includes(i);
        const pct = Math.round((c.votes / most) * 100);
        return (
          `<li${won ? ` class="won"` : ""}>${vote ? `<div class="pb-row"><div class="pb-body">` : ""}<span class="pb-line"><span class="pb-text">${esc(c.text)}</span><span class="pb-n">${c.votes}</span></span>` +
          `<span class="pb-track"><span class="pb-fill" style="width:${pct}%"></span></span>` +
          (names && c.who.length ? `<span class="pb-who">${esc(c.who.join(", "))}</span>` : "") +
          (vote ? `</div><button type="button" class="btn btn-primary poll-vote" data-poll-vote="${i}">Vote</button></div>` : "") +
          `</li>`
        );
      })
      .join("") +
    `</ul>`
  );
}

/** The note's body: the question, a bar per choice, and how many voted (open) or the winner (closed). */
export function pollNoteBody(p, now) {
  return (
    `<span class="poll-q">${esc(p.question)}</span>${pollBars(p, false)}` +
    `<span class="poll-foot">${p.open ? `${p.voted} of ${p.of} voted` : esc(pollResult(p))}</span>`
  );
}

/** The poll's sheet: the question, each choice with who picked it, how it stands, and a code to vote on a phone. Close only. */
/**
 * A poll's sheet on the wall. Voting is here only (David, 2026-12-13: "no vote on the phone, just on Mantel"): each
 * choice has a Vote button; Vote asks who is voting (the people on the calendar, kept on the poll); one vote each,
 * and voting again changes it. Honour system: the wall cannot tell who taps. `ui` is {pick, busy, flash, error}:
 * `pick` the choice being voted for (the name step), `flash` the line after a saved vote.
 */
export function renderPollSheet(p, ui, now) {
  const u = ui || {};
  const head = `<header class="sheet-head"><h2>Family poll</h2><button type="button" class="btn" data-poll="close">Close</button></header>`;
  if (!p) return `<div class="sheet sheet-small poll-sheet">${head}<p class="sheet-note">This poll is gone. Someone may have deleted it.</p></div>`;
  const names = Array.isArray(p.names) ? p.names : [];
  const picking = p.open && Number.isInteger(u.pick) && p.choices[u.pick] && names.length > 0;
  if (picking) {
    const choice = p.choices[u.pick];
    const votedFor = (n) => p.choices.findIndex((c) => (c.who || []).includes(n));
    return (
      `<div class="sheet sheet-small poll-sheet">${head}<p class="poll-title">Who is voting for ${esc(choice.text)}?</p>` +
      (u.error ? `<div class="banner banner-bad" role="alert">${esc(u.error)}</div>` : "") +
      `<div class="poll-names">` +
      names
        .map((n, i) => {
          const at = votedFor(n);
          const was = at >= 0 ? `<span class="pn-was">${at === u.pick ? "Voted this" : `Now: ${esc(p.choices[at].text)}`}</span>` : "";
          return `<button type="button" class="btn btn-primary poll-name" data-poll-name="${i}"${u.busy ? " disabled" : ""}><span>${esc(n)}</span>${was}</button>`;
        })
        .join("") +
      `</div><div class="sheet-actions"><button type="button" class="btn" data-poll="back">Back</button></div></div>`
    );
  }
  const status = p.open ? `${p.voted} of ${p.of} voted \u00b7 ${pollCloses(p, now)}` : pollResult(p);
  return (
    `<div class="sheet sheet-small poll-sheet">${head}<div class="poll-main"><p class="poll-by">Asked by ${esc(p.by)}</p><p class="poll-title">${esc(p.question)}</p>` +
    `<p class="poll-status${p.open ? "" : " poll-won"}">${esc(status)}</p>` +
    (u.flash ? `<p class="poll-flash" role="status">${esc(u.flash)}</p>` : "") +
    pollBars(p, true, p.open && names.length > 0) +
    (p.open && names.length ? `<p class="sheet-note">Tap Vote by a choice, then your name. One vote each; vote again to change it.</p>` : "") +
    `</div></div>`
  );
}

// ---- Family countdowns (David, 2026-12-17: "build the countdown"; design in the doc "Family countdowns: UX and UI
// changes") ----
// Added on the phones (/app/countdowns). The wall shows the nearest beside today's date (one chip, never a row of its
// own, so events and dinner never move), all of them on a sheet and on the screensaver's corner card, a ticking clock
// in the last day, and on the day a dressed-up today and a short reveal. The look is one of a fixed list
// (COUNTDOWN_LOOKS); Plain never celebrates. Names are family text: escaped here.

/** Each look: its icon, the colour of the day (a tone class), the reveal's effect, and "It's X!" or "Today: X!". Same keys as worker/countdowns.ts. */
export const COUNTDOWN_LOOKS = {
  christmas: { emoji: "\u{1F384}", tone: "green", effect: "snow", its: true, cheer: "Merry Christmas!" },
  newyear: { emoji: "\u{1F942}", tone: "gold", effect: "fireworks", its: true, cheer: "Happy New Year!" },
  july4: { emoji: "\u{1F386}", tone: "red", effect: "fireworks", its: true, cheer: "Happy 4th of July!" },
  halloween: { emoji: "\u{1F383}", tone: "orange", effect: "confetti", its: true, cheer: "Happy Halloween!" },
  thanksgiving: { emoji: "\u{1F983}", tone: "orange", effect: "confetti", its: true, cheer: "Happy Thanksgiving!" },
  easter: { emoji: "\u{1F423}", tone: "teal", effect: "confetti", its: true, cheer: "Happy Easter!" },
  valentines: { emoji: "\u2764\uFE0F", tone: "pink", effect: "confetti", its: true, cheer: "Happy Valentine's Day!" },
  stpatricks: { emoji: "\u2618\uFE0F", tone: "green", effect: "confetti", its: true, cheer: "Happy St. Patrick's Day!" },
  hanukkah: { emoji: "\u{1F54E}", tone: "blue", effect: "snow", its: true, cheer: "Happy Hanukkah!" },
  lunarnewyear: { emoji: "\u{1F9E7}", tone: "red", effect: "fireworks", its: true, cheer: "Happy Lunar New Year!" },
  diwali: { emoji: "\u{1FA94}", tone: "gold", effect: "fireworks", its: true, cheer: "Happy Diwali!" },
  birthday: { emoji: "\u{1F382}", tone: "pink", effect: "confetti", its: true, cheer: "Happy Birthday!" },
  graduation: { emoji: "\u{1F393}", tone: "blue", effect: "confetti", its: true, cheer: "Congratulations!" },
  baby: { emoji: "\u{1F476}", tone: "teal", effect: "confetti", its: false, cheer: "It's baby day!" },
  wedding: { emoji: "\u{1F48D}", tone: "purple", effect: "confetti", its: true, cheer: "Wedding day!" },
  anniversary: { emoji: "\u{1F495}", tone: "pink", effect: "confetti", its: true, cheer: "Happy Anniversary!" },
  retirement: { emoji: "\u{1F305}", tone: "orange", effect: "confetti", its: false, cheer: "Happy retirement!" },
  pet: { emoji: "\u{1F436}", tone: "teal", effect: "confetti", its: false, cheer: "New pet day!" },
  moving: { emoji: "\u{1F4E6}", tone: "orange", effect: "confetti", its: false, cheer: "Moving day!" },
  visitors: { emoji: "\u{1F9F3}", tone: "purple", effect: "confetti", its: false, cheer: "They're here!" },
  schoolstart: { emoji: "\u{1F392}", tone: "blue", effect: "confetti", its: false, cheer: "First day of school!" },
  summer: { emoji: "\u{1F3D6}\uFE0F", tone: "gold", effect: "confetti", its: false, cheer: "Summer break!" },
  trip: { emoji: "\u2708\uFE0F", tone: "blue", effect: "confetti", its: false, cheer: "Wheels up!" },
  vacation: { emoji: "\u{1F3DD}\uFE0F", tone: "teal", effect: "confetti", its: false, cheer: "Vacation time!" },
  camping: { emoji: "\u26FA", tone: "green", effect: "confetti", its: false, cheer: "Camping time!" },
  ski: { emoji: "\u26F7\uFE0F", tone: "blue", effect: "snow", its: false, cheer: "Hit the slopes!" },
  themepark: { emoji: "\u{1F3A2}", tone: "purple", effect: "confetti", its: false, cheer: "Ride time!" },
  show: { emoji: "\u{1F39F}\uFE0F", tone: "purple", effect: "confetti", its: false, cheer: "Showtime!" },
  gameday: { emoji: "\u{1F3C8}", tone: "green", effect: "confetti", its: false, cheer: "Game day!" },
  party: { emoji: "\u{1F389}", tone: "purple", effect: "confetti", its: false, cheer: "Party time!" },
  celebration: { emoji: "\u{1F38A}", tone: "gold", effect: "confetti", its: false, cheer: "Let's celebrate!" },
  plain: { emoji: "\u{1F4C5}", tone: "none", effect: "none", its: false, cheer: "Today!" },
};
export const COUNTDOWN_EMOJI = Object.fromEntries(Object.entries(COUNTDOWN_LOOKS).map(([k, v]) => [k, v.emoji]));
/** The tones a day can take (panel.css has a class for each). */
export const COUNTDOWN_TONES = ["green", "pink", "blue", "purple", "red", "orange", "teal", "gold"];
const CD_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86400000;

/** Minutes `timeZone` is ahead of UTC at `ms` (the runtime's own zone when it is missing or unknown). */
function zoneAhead(ms, timeZone) {
  const fmt = (tz) => new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(ms));
  let parts;
  try { parts = fmt(timeZone || undefined); } catch { parts = fmt(undefined); }
  const n = (t) => Number((parts.find((p) => p.type === t) || {}).value);
  const asUtc = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour") % 24, n("minute"), n("second"));
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

const CD_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * The instant a wall-clock day and time happens in `timeZone`, or NaN. DST-safe: the offset is read at the instant
 * itself, not at "now", so a countdown across a clock change still ends on the right minute. A time the spring-forward
 * skips (2:30 AM) lands an hour off rather than failing.
 */
export function zonedMs(date, time, timeZone) {
  const m = CD_DATE.exec(typeof date === "string" ? date : "");
  const t = CD_TIME.exec(typeof time === "string" ? time : "");
  if (!m || !t) return NaN;
  const naive = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(t[1]), Number(t[2]));
  let ms = naive - zoneAhead(naive, timeZone) * 60000;
  ms = naive - zoneAhead(ms, timeZone) * 60000;
  return ms;
}

/** The instant a YYYY-MM-DD day starts (midnight) in `timeZone`, or NaN. */
export function dayStartMs(date, timeZone) {
  return zonedMs(date, "00:00", timeZone);
}

/** Whole calendar days from `a` to `b` (both YYYY-MM-DD), or NaN. */
function cdDaysBetween(a, b) {
  const x = CD_DATE.exec(a || "");
  const y = CD_DATE.exec(b || "");
  if (!x || !y) return NaN;
  return Math.round((Date.UTC(+y[1], +y[2] - 1, +y[3]) - Date.UTC(+x[1], +x[2] - 1, +x[3])) / DAY_MS);
}

/** Whole days from today (in `timeZone`) to the countdown's day: 0 on the day, 1 the day before. */
export function countdownDays(c, now, timeZone) {
  return cdDaysBetween(dateKey(now, timeZone), c && typeof c.date === "string" ? c.date : "");
}

/** The countdowns still to come or today, nearest first, each with `days` left. */
export function countdownsAhead(list, now, timeZone) {
  return (Array.isArray(list) ? list : [])
    .filter((c) => c && typeof c.name === "string" && COUNTDOWN_EMOJI[c.look])
    .map((c) => ({ ...c, days: countdownDays(c, now, timeZone) }))
    .filter((c) => Number.isInteger(c.days) && c.days >= 0)
    .sort((a, b) => a.days - b.days || countdownTargetMs(a, timeZone) - countdownTargetMs(b, timeZone));
}

/** The same list as the sheet shows it: the one it was opened for first, when it is still there. */
export function countdownsFor(list, now, timeZone, firstId) {
  const all = countdownsAhead(list, now, timeZone);
  const first = all.find((c) => c.id === firstId);
  return first ? [first, ...all.filter((c) => c !== first)] : all;
}

/** "8 d 07:42:13" (with seconds) or "8 d 07:42"; under a day "07:42:13" or "14 h 20 m" (short). Never below zero. */
export function clockText(msLeft, { seconds = true, short = false } = {}) {
  const s = Math.max(0, Math.floor(msLeft / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const two = (n) => String(n).padStart(2, "0");
  if (short) return d > 0 ? `${d} d ${h} h` : `${h} h ${m} m`;
  const hm = seconds ? `${two(h)}:${two(m)}:${two(sec)}` : `${two(h)}:${two(m)}`;
  return d > 0 ? `${d} d ${hm}` : hm;
}

/** The countdown's time ("HH:MM") when it has a good one, else null (all day). */
function cdTime(c) {
  return c && typeof c.time === "string" && CD_TIME.test(c.time) ? c.time : null;
}

/** "3:00 PM" for "15:00". */
export function cdTimeWords(time) {
  const t = CD_TIME.exec(time || "");
  if (!t) return "";
  const h = Number(t[1]);
  return `${h % 12 === 0 ? 12 : h % 12}:${t[2]} ${h < 12 ? "AM" : "PM"}`;
}

/** When the countdown arrives: its time on its day in the wall's zone, or the start of its day when it is all day. */
export function countdownTargetMs(c, timeZone) {
  return zonedMs(c.date, cdTime(c) || "00:00", timeZone);
}

/** Time left until the countdown arrives, in ms (0 or less once it has). */
export function countdownMsLeft(c, now, timeZone) {
  return countdownTargetMs(c, timeZone) - now.getTime();
}

/** The words on a chip or line for one countdown: "8 days", "14 h 20 m" in the last day, "1 sleep!", "Today!". */
export function countdownLeft(c, now, timeZone) {
  if (c.days === 0) {
    const t = cdTime(c);
    return t && countdownMsLeft(c, now, timeZone) > 0 ? `Today, ${cdTimeWords(t)}` : "Today!";
  }
  if (c.days === 1) return c.unit === "sleeps" ? "1 sleep!" : clockText(countdownMsLeft(c, now, timeZone), { short: true });
  return `${c.days} ${c.unit === "sleeps" ? "sleeps" : "days"}`;
}

/**
 * Today's countdown chip (Week and Month): the nearest countdown, "+N" when there are more. `named` puts the name in
 * ("🎄 Christmas · 8 days") when it fits; `compact` is the short form beside the Poll chip ("🎄 8"). The eve is warm, the day names the occasion. A span inside the day's button.
 */
export function countdownChip(list, now, timeZone, compact = false, noMore = false, named = false) {
  const all = countdownsAhead(list, now, timeZone);
  if (all.length === 0) return "";
  const c = all[0];
  const more = all.length - 1;
  const emoji = COUNTDOWN_EMOJI[c.look];
  let words;
  if (c.days === 0) words = compact ? "Today!" : `${c.name}!`;
  else if (compact && c.days > 1) words = String(c.days);
  else words = named ? `${c.name} \u00b7 ${countdownLeft(c, now, timeZone)}` : countdownLeft(c, now, timeZone);
  // Filled in the look's colour every day (David, 2026-12-17: the white chip read as hidden); the eve is amber.
  const cls = c.days === 1 ? " cd-eve" : ` cd-fill cd-tone-${COUNTDOWN_LOOKS[c.look].tone}${c.days === 0 ? " cd-today" : ""}`;
  const plus = more > 0 && !compact && !noMore ? ` <span class="cd-more">+${more}</span>` : "";
  const label = `Countdowns: ${c.name}, ${c.days === 0 ? "today" : countdownLeft(c, now, timeZone)}${more > 0 ? `, and ${more} more` : ""}`;
  return `<span class="cd-chip${cls}" data-countdowns="open" role="button" aria-label="${esc(label)}"><span class="cd-emoji" aria-hidden="true">${emoji}</span> ${esc(words)}${plus}</span>`;
}

/** The tone of a countdown that is today, for today's tile border, or null (none today, or only Plain). */
export function countdownTodayTone(list, now, timeZone) {
  const c = countdownsAhead(list, now, timeZone).find((x) => x.days === 0 && COUNTDOWN_LOOKS[x.look].tone !== "none");
  return c ? COUNTDOWN_LOOKS[c.look].tone : null;
}

/** "Fri, Dec 25" for a YYYY-MM-DD day. */
function cdDay(date) {
  const m = CD_DATE.exec(date);
  if (!m) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)));
}

/** Days, hours, minutes and seconds left (kept for callers that want all four). */
export function clockParts(msLeft) {
  const s = Math.max(0, Math.floor(msLeft / 1000));
  const two = (n) => String(n).padStart(2, "0");
  return { d: String(Math.floor(s / 86400)), h: two(Math.floor((s % 86400) / 3600)), m: two(Math.floor((s % 3600) / 60)), s: two(s % 60) };
}

/** "Friday, December 25" for a YYYY-MM-DD day. */
function cdLongDay(date) {
  const m = CD_DATE.exec(date);
  if (!m) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)));
}

const CD_HOUR = 3600000;

/**
 * Where a countdown is in its wait (the "path" design, 2026-12-18): the sheet shows only the detail that matters.
 * months (60+ days) → days (2-59) → hours (the last day: hours and minutes) → final (the last hour: minutes and
 * seconds) → day (an all-day countdown on its day) or started (a timed one after its time). Days are calendar days in
 * the wall's zone (the same number as the chip and the sleeps); hours and minutes count to the real instant.
 */
export function countdownStage(c, now, timeZone) {
  const days = Number.isInteger(c.days) ? c.days : countdownDays(c, now, timeZone);
  const left = countdownMsLeft(c, now, timeZone);
  if (left > 0 && left <= CD_HOUR) return "final";
  if (days >= 60) return "months";
  if (days >= 2) return "days";
  if (left > 0) return "hours";
  return cdTime(c) ? "started" : "day";
}

/** Whole months and the days after them from today to the countdown's day ("2 months, 5 days"), by the calendar. */
function cdMonthsDays(today, date) {
  const a = CD_DATE.exec(today);
  const b = CD_DATE.exec(date);
  if (!a || !b) return { mo: 0, d: 0 };
  let mo = (+b[1] - +a[1]) * 12 + (+b[2] - +a[2]);
  const at = (k) => {
    // Today's day of month k months on, held to the month's last day (Jan 31 + 1 month = Feb 28).
    const y = +a[1] + Math.floor((+a[2] - 1 + k) / 12);
    const mm = ((+a[2] - 1 + k) % 12 + 12) % 12;
    const last = new Date(Date.UTC(y, mm + 1, 0)).getUTCDate();
    return `${y}-${String(mm + 1).padStart(2, "0")}-${String(Math.min(+a[3], last)).padStart(2, "0")}`;
  };
  while (mo > 0 && cdDaysBetween(at(mo), date) < 0) mo -= 1;
  return { mo, d: cdDaysBetween(at(mo), date) };
}

/**
 * The sheet's clock for one countdown: its stage and the tiles to show, each {u, v, label}. The page re-draws the
 * sheet when the stage changes and otherwise only swaps the numbers (they flip in).
 */
export function countdownClock(c, now, timeZone) {
  const stage = countdownStage(c, now, timeZone);
  const days = Number.isInteger(c.days) ? c.days : countdownDays(c, now, timeZone);
  const left = Math.max(0, countdownMsLeft(c, now, timeZone));
  const s = Math.floor(left / 1000);
  const two = (n) => String(n).padStart(2, "0");
  const one = (n, word) => `${word}${n === 1 ? "" : "s"}`;
  const dayWord = c.unit === "sleeps" ? "sleep" : "day";
  let tiles = [];
  if (stage === "months") {
    const { mo, d } = cdMonthsDays(dateKey(now, timeZone), c.date);
    tiles = [{ u: "mo", v: String(mo), label: one(mo, "month") }, { u: "d", v: String(d), label: one(d, dayWord) }];
  } else if (stage === "days") tiles = [{ u: "d", v: String(days), label: one(days, dayWord) }];
  else if (stage === "hours") {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    tiles = [{ u: "h", v: String(h), label: one(h, "hour") }, { u: "m", v: two(m), label: one(m, "min") }];
  } else if (stage === "final") {
    const m = Math.floor(s / 60);
    tiles = [{ u: "m", v: String(m), label: one(m, "min") }, { u: "s", v: two(s % 60), label: one(s % 60, "sec") }];
  }
  return { stage, tiles };
}

/**
 * The path: stepping stones from the day the countdown was added to its day, the ones behind filled, the next one
 * glowing, milestones as bigger stones, the day itself as the look's icon. A day a stone up to 30 days, else a week
 * a stone (at most 30 stones). Christmas in December is an advent row instead: 24 doors, one opening each morning.
 * Returns {kind, stones, done, total} or null when there is nothing to draw (on the day, or no dates).
 */
export function countdownPath(c, now, timeZone) {
  const today = dateKey(now, timeZone);
  const days = cdDaysBetween(today, c.date);
  if (!(days > 0)) return null;
  const m = CD_DATE.exec(c.date);
  if (c.look === "christmas" && m && m[2] === "12" && m[3] === "25" && days <= 24) {
    const open = 25 - days;
    const stones = Array.from({ length: 24 }, (_, i) => ({ n: i + 1, state: i + 1 < open ? "done" : i + 1 === open ? "now" : "ahead" }));
    return { kind: "advent", stones, done: open, total: 24 };
  }
  let start = typeof c.added === "string" && CD_DATE.test(c.added) && cdDaysBetween(c.added, today) >= 0 ? c.added : null;
  if (!start || cdDaysBetween(start, c.date) < 1) start = null;
  // Older countdowns without an added day: start a month back, or today when it is further than that.
  const total = start ? cdDaysBetween(start, c.date) : Math.max(days, 30);
  const done = total - days;
  const n = total <= 30 ? total : Math.min(30, Math.ceil(total / 7));
  const at = (k) => Math.round((k * total) / n);
  const stones = [];
  let next = false;
  for (let k = 1; k < n; k += 1) {
    const o = at(k);
    const state = o <= done ? "done" : next ? "ahead" : "now";
    if (state === "now") next = true;
    stones.push({ o, state });
  }
  // Milestones sit on the stone nearest their day (a stone of their own when the path has one per day).
  for (const ms of Array.isArray(c.milestones) ? c.milestones : []) {
    const o = cdDaysBetween(start || today, ms.date) + (start ? 0 : done);
    if (!(o > 0 && o < total) || typeof ms.name !== "string") continue;
    let best = null;
    for (const st of stones) if (!st.ms && (best === null || Math.abs(st.o - o) < Math.abs(best.o - o))) best = st;
    if (best) best.ms = ms.name;
  }
  return { kind: total <= 30 ? "days" : "weeks", stones, done, total };
}

function renderPath(c, path) {
  if (!path) return "";
  const goal = `<li class="cd-stone cd-goal" aria-hidden="true">${COUNTDOWN_EMOJI[c.look]}</li>`;
  if (path.kind === "advent") {
    return `<ol class="cd-path cd-advent" aria-hidden="true">${path.stones.map((s) => `<li class="cd-door cd-${s.state}">${s.n}</li>`).join("")}${goal}</ol>`;
  }
  const st = (s) => s.ms
    ? `<li class="cd-stone cd-ms cd-${s.state}"><span class="cd-ms-name">${esc(s.ms)}</span></li>`
    : `<li class="cd-stone cd-${s.state}"></li>`;
  return `<ol class="cd-path cd-path-${path.kind}" aria-hidden="true">${path.stones.map(st).join("")}${goal}</ol>`;
}

/** Which family of words a look speaks in. */
const CD_FAMILY = {
  christmas: "xmas", hanukkah: "holiday", newyear: "holiday", july4: "holiday", halloween: "holiday", thanksgiving: "holiday", easter: "holiday",
  valentines: "holiday", stpatricks: "holiday", lunarnewyear: "holiday", diwali: "holiday",
  birthday: "party", anniversary: "party", party: "party", celebration: "party", show: "party", gameday: "party",
  trip: "trip", vacation: "trip", camping: "trip", ski: "trip", themepark: "trip", summer: "trip", visitors: "trip",
  graduation: "big", baby: "big", wedding: "big", retirement: "big", pet: "big", moving: "big", schoolstart: "big",
  plain: "plain",
};

/**
 * The line of words under the name, by family and how far along. Short, warm, at most one "!" (ux-standards: no
 * shouting). Picked by the day so it changes each morning, not each draw. Family-safe by construction: no family
 * text goes in except the countdown's own name, escaped by the caller.
 */
const CD_WORDS = {
  far: {
    xmas: ["Plenty of time to make a wish list.", "The elves are only warming up.", "A long way off, but it's coming."],
    holiday: ["Mark the calendar.", "A long way off, but it's coming.", "Something to look forward to."],
    party: ["Start thinking about the cake.", "Plenty of time to plan the fun.", "Something to look forward to."],
    trip: ["Start dreaming about it.", "Plenty of time to plan.", "It's on the map."],
    big: ["A big day ahead.", "Something to look forward to.", "Mark the calendar."],
    plain: ["On the calendar.", "Coming up."],
  },
  weeks: {
    xmas: ["Time to deck the halls.", "The lights are going up.", "Wish lists are due soon."],
    holiday: ["Getting closer.", "Not long now.", "Time to start getting ready."],
    party: ["The countdown is on.", "Getting closer.", "Time to plan the fun."],
    trip: ["Time to start a packing list.", "Getting closer.", "Adventure is on the way."],
    big: ["Getting closer.", "The big day is on its way.", "Not long now."],
    plain: ["Getting closer.", "Coming up."],
  },
  soon: {
    xmas: ["Santa is checking his list.", "Cookies, anyone?", "The tree is ready and waiting."],
    holiday: ["Almost here.", "So close now.", "Get ready."],
    party: ["Almost party time.", "So close now.", "Balloons at the ready."],
    trip: ["Bags out yet?", "Almost time to go.", "So close now."],
    big: ["Almost here.", "So close now.", "The big day is nearly here."],
    plain: ["Almost here.", "Coming up soon."],
  },
  eve: {
    xmas: ["Tomorrow is Christmas!", "Time to hang the stockings.", "One more sleep."],
    holiday: ["Tomorrow's the day!", "One more sleep.", "Nearly there."],
    party: ["Tomorrow's the day!", "One more sleep.", "Get the party hats ready."],
    trip: ["Tomorrow's the day!", "Last night at home.", "Bags packed?"],
    big: ["Tomorrow's the day!", "One more sleep.", "Nearly there."],
    plain: ["Tomorrow."],
  },
  today: { xmas: ["Later today!"], holiday: ["Later today!"], party: ["Later today!"], trip: ["Later today!"], big: ["Later today!"], plain: ["Later today."] },
  final: { xmas: ["Any minute now!"], holiday: ["Any minute now!"], party: ["Any minute now!"], trip: ["Any minute now!"], big: ["Any minute now!"], plain: ["Within the hour."] },
};

/** A small, steady number from a string, for picking a line. */
function cdPick(list, key) {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return list[h % list.length];
}

/** The words line for the sheet, or "" on the day (the cheer says it). Milestones speak first when one is today. */
export function countdownWords(c, now, timeZone) {
  const stage = countdownStage(c, now, timeZone);
  const today = dateKey(now, timeZone);
  const days = cdDaysBetween(today, c.date);
  if (stage === "day") return "";
  if (stage === "started") return `Started at ${cdTimeWords(cdTime(c))}.`;
  const ms = (Array.isArray(c.milestones) ? c.milestones : []).find((x) => x && x.date === today && typeof x.name === "string");
  if (ms) return `Today: ${ms.name}`;
  const fam = CD_FAMILY[c.look] || "plain";
  const step = stage === "final" ? "final" : days === 0 ? "today" : days === 1 ? "eve" : days <= 14 ? "soon" : days <= 59 ? "weeks" : "far";
  return cdPick(CD_WORDS[step][fam], `${today}:${c.id || c.name}`);
}

/** The next milestone ahead ({name, date, days}) or null. */
export function countdownNextStop(c, now, timeZone) {
  const today = dateKey(now, timeZone);
  for (const ms of Array.isArray(c.milestones) ? c.milestones : []) {
    const d = cdDaysBetween(today, ms && ms.date);
    if (d > 0 && typeof ms.name === "string") return { name: ms.name, date: ms.date, days: d };
  }
  return null;
}

/** One square of the Countdowns sheet's code, in screen pixels: at 2 it reads from about 25 cm, at 1.5 only from 10 cm. */
const CD_QR_SQUARE_PX = 2;

/**
 * The Countdowns sheet (redone 2026-12-17 at David's word: "more exciting", "for kids and adults that are excited";
 * the path, 2026-12-18): the nearest in its own colour, a big icon and name, a warm line of words, the time left in
 * only the units that matter now (see countdownStage), and the path from the day it was added. The rest as small
 * chips, and a small code to the phones' page ("Add / Update"). It closes only by Close. It writes nothing.
 * `data-stage` lets the page know when to re-draw instead of only swapping numbers. `firstId` is the countdown whose
 * day opened the sheet by itself: it is the big one, whatever else is on that day.
 */
export function renderCountdownsSheet(list, now, timeZone, qr, firstId = null) {
  const close = `<button type="button" class="btn cd-close" data-countdowns="close">Close</button>`;
  const all = countdownsFor(list, now, timeZone, firstId);
  const top = all[0];
  const tone = top ? COUNTDOWN_LOOKS[top.look].tone : "none";
  let hero;
  let stageKey = "none";
  if (!top) hero = `<div class="cd-hero"><p class="cd-hero-name">No countdowns yet</p></div>`;
  else {
    const clock = countdownClock(top, now, timeZone);
    stageKey = `${top.id}:${top.date}:${clock.stage}:${top.days}`;
    const tile = (t) => `<span class="cd-tile cd-tile-${t.u}"><span class="cd-n" data-u="${t.u}">${t.v}</span><span class="cd-u" data-l="${t.u}">${t.label}</span></span>`;
    const said = clock.tiles.map((t) => `${t.v} ${t.label}`).join(", ");
    const body = clock.stage === "day" || clock.stage === "started"
      ? `<p class="cd-today-big">${esc(COUNTDOWN_LOOKS[top.look].cheer)}</p>`
      : `<div class="cd-tiles cd-tiles-${clock.stage}" role="img" aria-label="${esc(`${said} to go`)}">${clock.tiles.map(tile).join("")}</div>`;
    const t = cdTime(top);
    const when = `${cdLongDay(top.date)}${t ? ` \u00b7 ${cdTimeWords(t)}` : ""}`;
    const words = countdownWords(top, now, timeZone);
    const stop = countdownNextStop(top, now, timeZone);
    const stopLine = stop ? `<p class="cd-stop">Next stop: <b>${esc(stop.name)}</b> in ${stop.days} ${stop.days === 1 ? "day" : "days"}</p>` : "";
    hero = `<div class="cd-hero"><span class="cd-hero-emoji" aria-hidden="true">${COUNTDOWN_EMOJI[top.look]}</span><p class="cd-hero-name">${esc(top.name)}</p>` +
      `<p class="cd-hero-day">${esc(when)}</p>${words ? `<p class="cd-words">${esc(words)}</p>` : ""}${body}${renderPath(top, countdownPath(top, now, timeZone))}${stopLine}</div>`;
  }
  const rest = all.slice(1, 6);
  const more = rest.length
    ? `<ul class="cd-more-list">${rest.map((c) => `<li class="cd-mini cd-tone-${COUNTDOWN_LOOKS[c.look].tone}"><span aria-hidden="true">${COUNTDOWN_EMOJI[c.look]}</span> ${esc(c.name)} <b>${esc(countdownLeft(c, now, timeZone))}</b></li>`).join("")}${all.length > 6 ? `<li class="cd-mini cd-tone-none">+${all.length - 6} more</li>` : ""}</ul>`
    : "";
  const svg = safeQr(qr);
  // As small as a phone still reads (David, 2027-01-01): every square is exactly 2 screen pixels, whatever the text size.
  const wide = svg ? CD_QR_SQUARE_PX * Number(/viewBox="0 0 (\d+) /.exec(svg)[1]) : 0;
  const code = svg ? `<div class="cd-qr"><div class="phone-qr" style="width:${wide}px;height:${wide}px">${svg}</div><p>Add / Update</p></div>` : "";
  return `<div class="sheet sheet-small countdowns-sheet cd-sheet-tone-${tone}" data-stage="${esc(stageKey)}">${close}${hero}<div class="cd-foot">${more}${code}</div></div>`;
}

/** The corner card's countdown turn: "Counting down", then up to four lines, the nearest with its clock and a thin path bar. */
export function renderCountdownCorner(list, now, timeZone) {
  const all = countdownsAhead(list, now, timeZone);
  if (all.length === 0) return "";
  const line = (c, i) => {
    // Days, like the chip (David 2026-12-17: "no need to time, this is basically measured in days"); the last day still
    // says "14 h 20 m" or "1 sleep!" through countdownLeft.
    const left = countdownLeft(c, now, timeZone);
    const path = i === 0 ? countdownPath(c, now, timeZone) : null;
    // No bar until at least a day of the wait has passed: an empty bar read as broken (wall photo, 2026-12-17).
    const bar = path && path.done > 0 ? `<span class="cd-c-bar" aria-hidden="true"><i style="width:${Math.round((100 * path.done) / path.total)}%"></i></span>` : "";
    return `<li><span aria-hidden="true">${COUNTDOWN_EMOJI[c.look]}</span> ${esc(c.name)} <span class="cd-c-left">\u00b7 ${esc(left)}</span>${bar}</li>`;
  };
  const more = all.length > 4 ? `<li class="cd-c-more">+${all.length - 4} more</li>` : "";
  return `<span class="hist-when">Counting down</span><ul class="cd-corner">${all.slice(0, 4).map(line).join("")}${more}</ul>`;
}

/** Hours of the day the reveal may show (local): never before 6 AM or from 8 PM. */
export const REVEAL_FROM_HOUR = 6;
export const REVEAL_UNTIL_HOUR = 20;
/** How long the reveal stays unless tapped. */
export const REVEAL_MS = 10000;

/**
 * The countdowns whose day is today, whose look celebrates (not Plain), and that this wall has not revealed yet
 * (`shown` is a list of "date:id" keys kept on the wall), only between REVEAL_FROM_HOUR and REVEAL_UNTIL_HOUR.
 */
export function revealsDue(list, now, timeZone, shown) {
  return localHour(now, timeZone) >= REVEAL_UNTIL_HOUR ? [] : dayCardsDue(list, now, timeZone, shown);
}

/**
 * The countdowns whose sheet is to be up by itself (David, 2027-01-01: "show countdown screen starting in the morning
 * until I close it"): their day is today, their look celebrates, it is REVEAL_FROM_HOUR or later, and nobody has closed
 * them (`closed` is a list of "date:id" keys). No latest hour: only Close, or the day ending, is the end of it.
 */
export function dayCardsDue(list, now, timeZone, closed) {
  if (localHour(now, timeZone) < REVEAL_FROM_HOUR) return [];
  const done = new Set(Array.isArray(closed) ? closed : []);
  return countdownsAhead(list, now, timeZone).filter((c) => c.days === 0 && COUNTDOWN_LOOKS[c.look].effect !== "none" && !done.has(`${c.date}:${c.id}`));
}
const localHour = (now, timeZone) => Math.floor(((now.getTime() + zoneAhead(now.getTime(), timeZone) * 60000) % DAY_MS + DAY_MS) % DAY_MS / 3600000);

/** The reveal's name line: "It's Christmas!" for holidays and the like, "Today: Trip to the lake!" otherwise. */
export function revealWords(c) {
  return COUNTDOWN_LOOKS[c.look].its ? `It's ${c.name}!` : `Today: ${c.name}!`;
}

/** The full-screen reveal: the emoji, the words, and falling snow, confetti or bursting fireworks, drawn by CSS. A tap closes it. */
export function renderReveal(c) {
  const look = COUNTDOWN_LOOKS[c.look];
  const kind = look.effect === "none" ? "confetti" : look.effect;
  const bits = kind === "fireworks"
    // Five bursts of 14 sparks, each burst at its own place and time.
    ? Array.from({ length: 70 }, (_, i) => { const b = Math.floor(i / 14); return `<i style="--bx:${[22, 70, 45, 82, 15][b]};--by:${[28, 22, 40, 55, 62][b]};--a:${(i % 14) * (360 / 14)};--d:${b * 0.55};--c:${b % 5}"></i>`; }).join("")
    : Array.from({ length: 36 }, (_, i) => `<i style="--x:${(i * 37) % 100};--d:${(i * 53) % 40 / 10};--s:${0.6 + ((i * 29) % 10) / 10};--c:${i % 5}"></i>`).join("");
  return `<div class="reveal reveal-${c.look} reveal-tone-${look.tone}" data-reveal="close" role="dialog" aria-label="${esc(`${look.cheer} ${revealWords(c)}`)}"><div class="reveal-fall reveal-${kind}" aria-hidden="true">${bits}</div>` +
    `<div class="reveal-card"><span class="reveal-emoji" aria-hidden="true">${COUNTDOWN_EMOJI[c.look]}</span><p class="reveal-words">${esc(look.cheer)}</p><p class="reveal-name">${esc(revealWords(c))}</p><p class="reveal-hint">Tap anywhere to close</p></div></div>`;
}

/**
 * fetch, with the reply always read to its end (2026-12-21). Chromium keeps a 2 MB shared-memory handle open for a reply
 * whose body nobody reads. The volume ask, once a minute, never read its reply; about 16 hours after a page load the wall
 * page reached Chromium's limit of 1,024 open files and died, and the wall went white. Every request in public/panel.mjs
 * goes through here, also when the caller only wants `ok` or `status`. Replies are JSON or empty; `json()` rejects, as
 * fetch's own does, when there was none.
 */
export async function fetchWhole(url, init) {
  const r = await fetch(url, init);
  let body, failed = null;
  try {
    body = await r.json();
  } catch (err) {
    failed = err ?? new Error("no reply body");
  }
  return {
    ok: r.ok,
    status: r.status,
    json: async () => {
      if (failed !== null) throw failed;
      return body;
    },
  };
}
