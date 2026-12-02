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
 * `room` with one note row of `labelHeight` once anything is hidden. Hides what is over first (earliest
 * first, counted in `earlier`), then cuts from the end (`more`). `had` carries the counts the drawing
 * already hid. The same rule as `fitEvents`, by height instead of rows.
 */
export function todayCardsThatFit(heights, over, room, labelHeight, had = { earlier: 0, more: 0 }) {
  const kept = heights.map(() => true);
  let earlier = had.earlier || 0;
  let more = had.more || 0;
  const used = () => heights.reduce((a, h, i) => a + (kept[i] ? h : 0), 0) + (earlier + more > 0 ? labelHeight : 0);
  const order = [
    ...heights.map((_h, i) => i).filter((i) => over[i]),
    ...heights.map((_h, i) => i).filter((i) => !over[i]).reverse(),
  ];
  for (const i of order) {
    if (used() <= room) break;
    kept[i] = false;
    if (over[i]) earlier++; else more++;
  }
  return { kept, earlier, more };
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
  // Today is not cut by a row count: the page measures it and hides what is over first (`fitToday` in
  // panel.mjs), so the room a row count would leave empty is used (rubric tracker row 4, 2026-12-01).
  const timedAll = events.filter((e) => !e.allDay);
  const { shown, more, earlier } = fitEvents(timedAll, date === data.today ? Math.max(size, timedAll.length) : size, date === data.today, now);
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
 * the screen is set to match the mode.
 */
export function screenAction(mode, status, seenWakes) {
  if (!status || typeof status.wakes !== "number") return { wake: false, request: null };
  if (seenWakes !== null && status.wakes > seenWakes) return { wake: true, request: null };
  const want = mode === "sleep" ? "off" : "on";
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

/** A day's weather as a small coloured icon, with its words for a screen reader; "" when there is none. */
export function weatherIcon(day) {
  const parts = day && WEATHER_ICONS[day.kind];
  if (!parts) return "";
  const paths = parts
    .map(([d, tone]) => {
      const [fill, edge] = WEATHER_TONES[tone];
      return `<path d="${d}" fill="${fill}"${edge ? ` stroke="${edge}" stroke-width="0.9" stroke-linejoin="round"` : ""}/>`;
    })
    .join("");
  const hi = Number.isInteger(day.highF) ? `, high ${day.highF}°` : "";
  return `<svg class="wx" viewBox="0 0 24 24" role="img" aria-label="${WEATHER_WORDS[day.kind]}${hi}">${paths}</svg>`;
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
    const items = [
      ...meals.map((m) => `<li class="mmeal" style="--mc:${mealKind(m).color}"><span class="ev-title">${esc(m.title)}</span></li>`),
      ...timed.map((e) => {
        const past = settings.calendar.dimPast && Date.parse(e.end || e.start) < now;
        return `<li class="mev${past ? " mev-past" : ""}" style="--bg:${fillFor(e, data.profiles.items)}"><span class="mev-time">${esc(timeRange({ start: e.start }, tz))}</span><span class="ev-title">${esc(e.title)}</span></li>`;
      }),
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
  signed_out: "The calendar is signed out. Sign in again from Mantel's setup page.",
  access_denied: "The wall isn't let in to the calendar.",
  not_configured: "The calendar isn't set up on the wall yet.",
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
    if (s.skylight === "signed_out") parts.push(`<div class="banner banner-stale">Skylight is signed out, so only Mantel's own calendar is shown.</div>`);
    else if (reading.data.events.status !== "ok") parts.push(`<div class="banner banner-stale">Some events could not be read just now.</div>`);
  }
  return parts.join("");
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
      .map((e) => `<div class="up" style="--c:${colorFor(e, data.profiles.items)}"><span class="up-time">${esc(timeLabel(e.start, data.timezone))}</span><span class="up-title">${esc(e.title)}</span></div>`)
      .join("") +
    meals
      .map((m) => { const k = mealKind(m); return `<div class="up up-meal" style="--c:${k.color}">${mealMark(k)}<span class="up-time">${k.label}</span><span class="up-title">${esc(m.title)}</span></div>`; })
      .join("")
  );
}

/** True when the calendar should show by itself at `when` (the display's own clock). */
export function inCalendarWindow(schedule, when) {
  if (!schedule || !schedule.enabled) return false;
  const day = when.getDay();
  const list = day === 0 || day === 6 ? schedule.weekends : schedule.weekdays;
  const m = when.getHours() * 60 + when.getMinutes();
  return (list || []).some((w) => m >= w.from && m < w.to);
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
/** On or off: Off and On as one "pick one" control, never a switch (ux-standards section 6, 2026-12-01). */
const toggle = (path, value, label) => seg(path, value === true, [[false, "Off"], [true, "On"]], label);
const row = (label, control, hint = "") =>
  `<div class="set-row"><div class="set-label">${label}${hint ? `<span class="set-hint">${hint}</span>` : ""}</div>${control}</div>`;
const stepper = (path, value, min, max, step, label, cls = "") =>
  `<div class="stepper"><button type="button" data-step="${path}" data-by="${-step}" data-min="${min}" data-max="${max}" aria-label="Less">&minus;</button>` +
  `<span class="step-value${cls}">${label}</span>` +
  `<button type="button" data-step="${path}" data-by="${step}" data-min="${min}" data-max="${max}" aria-label="More">+</button></div>`;

/** Plus and minus for a time of day, in half hours, wrapping at midnight. */
const clockStepper = (path, value) =>
  `<div class="stepper"><button type="button" data-clock="${path}" data-by="-30" aria-label="Earlier">&minus;</button>` +
  `<span class="step-value step-clock">${minutesLabel(value)}</span>` +
  `<button type="button" data-clock="${path}" data-by="30" aria-label="Later">+</button></div>`;

function windowList(kind, list) {
  const rows = list
    .map(
      (w, i) =>
        `<li class="win"><div class="win-part"><button type="button" data-win="${kind}" data-i="${i}" data-edge="from" data-by="-30">&minus;</button><span>${minutesLabel(w.from)}</span>` +
        `<button type="button" data-win="${kind}" data-i="${i}" data-edge="from" data-by="30">+</button></div><span class="win-to">to</span>` +
        `<div class="win-part"><button type="button" data-win="${kind}" data-i="${i}" data-edge="to" data-by="-30">&minus;</button><span>${minutesLabel(w.to)}</span>` +
        `<button type="button" data-win="${kind}" data-i="${i}" data-edge="to" data-by="30">+</button></div>` +
        `<button type="button" class="win-del" data-win-del="${kind}" data-i="${i}" aria-label="Remove this time">&times;</button></li>`,
    )
    .join("");
  const add = list.length < 6 ? `<button type="button" class="win-add" data-win-add="${kind}">Add a time</button>` : "";
  return `<ul class="wins">${rows || `<li class="win-none">Never</li>`}</ul>${add}`;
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
    case "access_denied": return "The wall is not let in";
    case "not_configured": return "Not set up yet";
    default: return at ? `Can't reach it now; last read at ${at}` : "Can't reach it now";
  }
}

/**
 * The settings tabs (David, 2026-11-22): one group shows at a time, and Settings always opens on
 * the first. Sleep sits under Display with Text size and Status.
 */
export const SETTINGS_TABS = [
  { key: "screensaver", label: "Screensaver" },
  { key: "calendar", label: "Calendar" },
  { key: "meals", label: "Meals" },
  { key: "slideshow", label: "Slideshow" },
  { key: "display", label: "Display" },
];

/** A tab's key, or the first tab for anything that is not one. */
export function settingsTab(value) {
  return SETTINGS_TABS.some((t) => t.key === value) ? value : SETTINGS_TABS[0].key;
}

/**
 * The settings view. `status` is {week, photos, persistent, readingNow}; nothing in it is family text. `tab`
 * names the group shown; anything else shows the first.
 */
/** The Home line's words: the town picked on the wall, or the display's own setting. */
export function homeLabel(home) {
  return home && typeof home.name === "string" && home.name.trim() ? home.name : "Set by the wall";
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
  for (const g of groups) {
    let at = 0;
    let cont = false;
    while (at < g.items.length) {
      if (page.length && used + m.headH + rowH > m.capacity) { pages.push(page); page = []; used = 0; }
      const rows = Math.max(1, Math.floor((m.capacity - used - m.headH) / rowH));
      const take = Math.min(g.items.length - at, rows * m.cols);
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
 * turning pages is the header's page bar (`photosBar`), never controls here. `items` are the slideshow's
 * items in the order the grid shows (newest first); `view` is {page, measure, now, tz, weekStart}. Each tile says
 * where its photo came from for a screen reader.
 */
export function renderPhotos(items, view = {}) {
  const groups = photoGroups(items, view.now, view.tz, view.weekStart);
  const count = groups.reduce((n, g) => n + g.items.length, 0);
  // No line of text above the grid (David, 2026-11-30: "this text is not needed"): the grid says it all, and
  // each tile still tells a screen reader where its photo came from. Only an empty screen says anything.
  if (!count) return `<div class="photos-row"><p class="photos-note">No photos yet.</p></div>`;
  const pages = photoPages(groups, view.measure);
  const page = pages[Math.min(Math.max(Number.isInteger(view.page) ? view.page : 0, 0), pages.length - 1)];
  return page.map((g) => {
    const tiles = g.items.map((i) => `<button type="button" data-photo="${i.id}" aria-label="${SOURCES[sourceKey(i.source)].label}"><img loading="lazy" decoding="async" alt="" src="/thumb/${i.id}"></button>`).join("");
    return `<h3 class="photos-day">${g.label}${g.cont ? " (continued)" : ""}</h3><div class="photos">${tiles}</div>`;
  }).join("");
}

/** How many pages the grid has for these items under this measure (1 when nothing is measured yet). */
export function photosPageCount(items, view = {}) {
  return Math.max(1, photoPages(photoGroups(items, view.now, view.tz, view.weekStart), view.measure).length);
}

/**
 * The page bar in the header, in the place the calendar's week bar has (ux-standards section 2): ‹ Page 2 of 5 ›.
 * Only when there is more than one page. The label is text, not a control: pages are turned by the arrows
 * and by swiping the grid.
 */
export function photosBar(page, pages) {
  if (!Number.isInteger(pages) || pages < 2) return "";
  const at = Math.min(Math.max(Number.isInteger(page) ? page : 0, 0), pages - 1);
  const back = at <= 0 ? " disabled" : "";
  const fwd = at >= pages - 1 ? " disabled" : "";
  return (
    `<div class="week-bar"><div class="week-step"><button type="button" class="week-arrow" data-photos-page="-1" aria-label="Newer photos"${back}>&lsaquo;</button>` +
    `<span class="week-range page-name" aria-live="polite">Page ${at + 1} of ${pages}</span>` +
    `<button type="button" class="week-arrow" data-photos-page="1" aria-label="Older photos"${fwd}>&rsaquo;</button></div></div>`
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
  return (
    `<div class="sheet sheet-small"><header class="sheet-head"><h2>Delete this photo?</h2><button type="button" class="btn" data-show="close">Cancel</button></header>${error}` +
    `<p class="sheet-note">${esc(named)}It is removed from the wall.</p>` +
    `<div class="sheet-actions"><button type="button" class="btn btn-danger" data-show="delete-commit"${p.busy ? " disabled" : ""}>${p.busy ? "Deleting..." : "Delete"}</button></div></div>`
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
      ? `<div class="phone-qr">${qr}</div>` +
        `<p class="phone-steps">On a phone on the ${typeof p.wifi === "string" && p.wifi ? `<span class="phone-wifi">${esc(p.wifi)}</span>` : "home"} Wi-Fi, point the camera at the code, or open <span class="phone-url">${esc(p.url)}</span></p>` +
        note("Pick the photos on the phone, then tap Upload. They show in the slideshow within a minute.")
      : p.status === "off" ? note("Adding photos from a phone is not turned on for this wall.")
      : p.status === "nonet" ? note("The wall is not on the Wi-Fi, so a phone cannot reach it.")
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
      : u.status === "none" ? note("No USB stick found. Put one in the wall's USB port.") + `<p class="sheet-note usb-wait">Waiting for a stick...</p>`
      : u.status === "empty" ? note("No photos found on this stick. The wall takes JPEG, PNG and HEIC photos.") + again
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
    const said = marks[p.id] === "done" ? ", added" : was ? ", already on the wall" : marks[p.id] === "bad" ? ", could not be added" : "";
    const src = `/api/usb/thumb?stick=${encodeURIComponent(u.stick)}&id=${encodeURIComponent(p.id)}`;
    const tag = was ? `<span class="usb-added-tag" aria-hidden="true">Added</span>` : "";
    return `<button type="button" class="usb-tile${on ? " on" : ""}${was ? " usb-added" : ""}" data-usb-photo="${esc(p.id)}" aria-pressed="${on}"${was ? ` aria-disabled="true"` : ""} aria-label="Photo from ${esc(when)}${said}"${busy ? " disabled" : ""}><img src="${esc(src)}" alt="" draggable="false">${mark}${tag}</button>`;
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
  const hint = note(left === 0 ? `All ${plural(photos.length, "photo", "photos")} on this stick are already on the wall.`
    : onWall > 0 ? `${plural(photos.length, "photo", "photos")} on the stick, ${onWall} already on the wall. Tap the ones to add.`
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

export function renderSettings(settings, status, tab) {
  const s = settings;
  const week = status.week || {};
  const shown = settingsTab(tab);
  const photoCount = (n) => { const k = Number(n) || 0; return k === 0 ? "None on the wall yet" : k === 1 ? "1 on the wall" : `${k} on the wall`; };
  const groups = {
    screensaver:
      `<section><h2>Screensaver</h2>` +
      row("Weather", toggle("screensaver.weather", s.screensaver.weather, "Weather")) +
      row("Time and date", toggle("screensaver.clock", s.screensaver.clock, "Time and date")) +
      row("Upcoming events", toggle("screensaver.events", s.screensaver.events, "Upcoming events")) +
      row("Meals", toggle("screensaver.meals", s.screensaver.meals !== false, "Meals"), "today's, until their time") +
      row("Start after", stepper("idleSeconds", s.idleSeconds, 60, 3600, 60, `${Math.round(s.idleSeconds / 60)} min`), "with no touch") +
      `</section>`,
    calendar:
      `<section><h2>Calendar</h2>` +
      row("Start week on", seg("calendar.weekStart", s.calendar.weekStart, [["sunday", "Sunday"], ["monday", "Monday"], ["today", "Today"]])) +
      row("Dim past events", toggle("calendar.dimPast", s.calendar.dimPast, "Dim past events")) +
      row("Shade weekends", toggle("calendar.shadeWeekends", s.calendar.shadeWeekends, "Shade weekends")) +
      `</section>` +
      `<section><h2>Show the calendar</h2>` +
      row("Use a schedule", toggle("schedule.enabled", s.schedule.enabled, "Use a schedule"), "the calendar stays up in these times, even untouched") +
      `<div class="set-sub${s.schedule.enabled ? "" : " off"}"><h3>Weekdays</h3>${windowList("weekdays", s.schedule.weekdays)}<h3>Weekends</h3>${windowList("weekends", s.schedule.weekends)}</div>` +
      `</section>`,
    meals:
      `<section><h2>Meals on the calendar</h2>` +
      MEAL_KINDS.map((k) => row(k.label, toggle(`calendarMeals.${k.key}`, (s.calendarMeals || {})[k.key] === true, k.label))).join("") +
      `</section>` +
      `<section><h2>Meal times</h2>` +
      // The clock's fixed width, so "10:00 AM" does not push Breakfast's stepper out of line with the rest.
      MEAL_TIME_KINDS.map((k) => { const v = (s.mealTimes || {})[k.key]; return row(k.label, stepper(`mealTimes.${k.key}`, v, 15, 1440, 15, minutesLabel(v), " step-clock")); }).join("") +
      `<p class="set-hint">When a meal leaves the screensaver.</p></section>`,
    slideshow:
      `<section><h2>Slideshow</h2>` +
      row("Order", seg("slideshow.order", s.slideshow.order, [["chronological", "Oldest first"], ["shuffle", "Shuffle"]])) +
      row("Position", seg("slideshow.fit", s.slideshow.fit, [["fit", "Fit to screen"], ["fill", "Fill screen"]])) +
      row("Blur background", toggle("slideshow.blur", s.slideshow.blur, "Blur background")) +
      row("Seconds until next", stepper("slideshow.seconds", s.slideshow.seconds, 5, 120, 5, String(s.slideshow.seconds))) +
      `</section>`,
    display:
      `<section><h2>Sleep</h2>` +
      row("Turn the screen dark at night", toggle("sleep.enabled", s.sleep.enabled, "Turn the screen dark at night"), "a touch wakes it") +
      `<div class="set-sub${s.sleep.enabled ? "" : " off"}">` +
      row("From", clockStepper("sleep.from", s.sleep.from)) +
      row("Until", clockStepper("sleep.to", s.sleep.to)) +
      `</div></section>` +
      `<section><h2>Home</h2>` +
      row("Town", `<button type="button" class="btn set-home" data-home-open>${esc(homeLabel(s.home))} \u203a</button>`, "the weather and address search use it") +
      `</section>` +
      `<section><h2>Text</h2>` +
      row("Text size", seg("textSize", s.textSize, [["small", "Small"], ["medium", "Medium"], ["large", "Large"]])) +
      row("Holiday themes", toggle("themes", s.themes !== false, "Holiday themes"), "on Calendar and Meals, by date") +
      `</section>` +
      `<section><h2>Status</h2>` +
      row("Calendar", `<div class="set-read"><span class="set-fixed">${esc(calendarStatus(week))}</span><button type="button" class="btn set-readnow" data-read-now${status.readingNow ? " disabled" : ""}>${status.readingNow ? "Checking\u2026" : "Check now"}</button></div>`) +
      row("Photos", `<span class="set-fixed">${photoCount(status.photos)}</span>`) +
      row("Settings", `<span class="set-fixed">${status.persistent ? "Kept when the wall restarts" : "Lost when the wall restarts"}</span>`) +
      `</section>`,
  };
  const bar =
    `<div class="seg set-tabs" role="tablist">` +
    SETTINGS_TABS.map((t) => `<button type="button" class="seg-btn set-tab${t.key === shown ? " on" : ""}" role="tab" data-settings-tab="${t.key}" aria-selected="${t.key === shown}">${t.label}</button>`).join("") +
    `</div>`;
  return `<div class="settings">${bar}<div class="set-body">${groups[shown]}</div></div>`;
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
  ambiguous_person: "Two people in Skylight share a name, so the wall can't tell which you mean.",
  not_confirmed: "Sent, but it didn't show up afterwards. Check the calendar before trying again.",
  outcome_unknown: "No clear answer came back. Check the calendar before trying again.",
  rate_limited: "Too many changes in a short time. Wait a few minutes and try again.",
  not_allowed: "The wall isn't allowed to add events yet.",
  signed_out: "The calendar is signed out, so nothing was added.",
  not_configured: "The calendar isn't set up on the wall yet.",
  unavailable: "Can't reach the calendar right now. Nothing was added.",
  wrong_calendar: "That calendar can't be used (it may be gone from Skylight), so nothing was added. Pick one again.",
  invalid_repeat: "That repeat can't be used. Change it and try again.",
  repeat_unsupported: "The wall can't add repeating events. Turn Repeats off to add it once.",
};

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
 * The repeat as the server takes it (library 1.29.0): no weekdays (a weekly event repeats on its own day),
 * monthly on the date or the nth weekday, and the end when there is one. Never a count.
 */
function eventRepeatBody(r) {
  return {
    every: r.every,
    interval: r.interval,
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
  if (result.picker !== true) return { state: "none" };
  const choices = Array.isArray(result.choices) ? result.choices.filter((c) => c && typeof c.key === "string" && typeof c.label === "string") : [];
  const defaultKey = typeof result.defaultKey === "string" && choices.some((c) => c.key === result.defaultKey) ? result.defaultKey : null;
  const defaultState = defaultKey !== null ? "set" : result.defaultState === "missing" ? "missing" : "unset";
  return { state: "ok", choices, defaultKey, defaultState, sameLabels: result.sameLabels === true };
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

function keyboard(shift) {
  const rows = KEY_ROWS.map((row, i) => {
    const keys = Array.from(row)
      .map((k) => `<button type="button" class="key" data-key="${esc(k)}">${esc(shift ? k.toUpperCase() : k)}</button>`)
      .join("");
    const lead = i === 3 ? `<button type="button" class="key key-wide${shift ? " on" : ""}" data-key-act="shift" aria-pressed="${shift}">Shift</button>` : "";
    const tail = i === 3 ? `<button type="button" class="key key-wide" data-key-act="back" aria-label="Delete">&#9003;</button>` : "";
    return `<div class="key-row">${lead}${keys}${tail}</div>`;
  }).join("");
  return `<div class="keys">${rows}<div class="key-row"><button type="button" class="key key-space" data-key-act="space">space</button></div></div>`;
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
  not_allowed: "The wall isn't allowed to search addresses.",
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

export function renderAdd(add, tz, people = []) {
  if (!add) return "";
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
  const field = (name, label, value) =>
    `<button type="button" class="field${add.field === name && !add.picker ? " on" : ""}" data-add-field="${name}"><span class="field-label">${label}</span>` +
    `<span class="field-text">${esc(value)}${add.field === name && !add.picker ? `<span class="caret"></span>` : ""}</span></button>`;
  const timeStep = (edge, label, minutes) =>
    `<div class="add-part"><span class="field-label">${label}</span><div class="stepper"><button type="button" data-add-time="${edge}" data-by="-15" aria-label="Earlier">&minus;</button>` +
    `<button type="button" class="step-value step-clock step-pick${add.picker === edge ? " on" : ""}" data-add-pick="${edge}">${minutesLabel(minutes)}</button><button type="button" data-add-time="${edge}" data-by="15" aria-label="Later">+</button></div></div>`;
  return (
    `<div class="sheet"><header class="sheet-head"><h2>${add.edit ? "Edit event" : "Add event"}</h2><button type="button" class="btn" data-add="cancel">Close</button></header>` +
    (add.error ? `<div class="banner banner-bad">${esc(add.edit ? editProblem(add.error) : addProblem(add.error))}</div>` : "") +
    (add.edit && add.edit.scope ? `<p class="sheet-note">${esc(eventScopeNote(add.edit.scope, add.edit.ref && add.edit.ref.date))}</p>` : "") +
    // Title and Where share one row, as the meal form's Meal and Repeats do, so the form fits the wall at
    // Large text with the calendar row and its notes (2026-11-25). scripts/sheet-fit.mjs checks it.
    `<div class="add-row add-row-fields">${field("title", "Title", v.title)}${field("location", "Where (optional)", v.location)}` +
    (add.noFind ? "" : `<button type="button" class="btn add-find" data-add="find"${placeQueryOk(v.location) ? "" : " disabled"}>Find address</button>`) + suggestList(add) + `</div>` +
    `<div class="add-row"><div class="add-part"><span class="field-label">Date</span><div class="stepper"><button type="button" data-add-date="-1" aria-label="Day before">&minus;</button>` +
    `<button type="button" class="step-value step-date step-pick${add.picker === "date" ? " on" : ""}" data-add-pick="date">${esc(longDate(v.date))}</button><button type="button" data-add-date="1" aria-label="Day after">+</button></div></div>` +
    `<div class="add-part"><span class="field-label">All day</span><div class="seg" role="group" aria-label="All day">` +
    [[false, "Off"], [true, "On"]].map(([b, w]) => `<button type="button" class="seg-btn${v.allDay === b ? " on" : ""}" data-add="allDay" data-value="${b}" aria-pressed="${v.allDay === b}">${w}</button>`).join("") +
    `</div></div>` +
    (v.allDay ? "" : timeStep("start", "Starts", v.start) + timeStep("end", "Ends", v.end)) +
    `</div>` +
    // Repeats shares the people's row (David, 2026-11-28): a row of its own did not fit at Large text.
    (add.edit ? peoplePicker(v, people) : `<div class="add-row add-row-who">${peoplePicker(v, people)}${repeatLine(add, "add")}</div>`) +
    (add.edit ? "" : calendarPicker(add)) +
    (add.picker === "date" ? monthPicker(add) : add.picker === "start" || add.picker === "end" ? timePicker(add) : keyboard(add.shift)) +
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
  not_allowed: "The wall isn't allowed to change events.",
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
 * Set an event's day (a step of one, or a pick from the month). A repeat is kept fitting it: the end is
 * refitted, and a weekly repeat moves to the new day's weekday (an event repeats on its own day only).
 */
export function setEventDay(values, next) {
  if (typeof next !== "string" || !DATE.test(next)) return values;
  const r = values.repeat;
  let repeat = r ? fitEnd(r, next) : null;
  if (repeat && repeat.every === "week") repeat = { ...repeat, weekdays: [REPEAT_DAYS[dayOfWeek(next)]] };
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
    const days = (Array.isArray(rule.weekdays) ? rule.weekdays : []).filter((d) => REPEAT_DAYS.includes(d)).map((d) => FULL_DAYS[REPEAT_DAYS.indexOf(d)]);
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
  const onOff =
    `<div class="add-part"><span class="field-label">Repeats</span><div class="seg" role="group" aria-label="Repeats">` +
    segBtn(`data-${p}-repeat="none"`, !r, "Off") + segBtn(`data-${p}-repeat="on"`, !!r, "On") + `</div></div>`;
  let body = onOff;
  if (r) {
    const unit = UNIT_WORDS[r.every][r.interval > 1 ? 1 : 0];
    const units = REPEAT_UNIT_LABELS.map(([u, label]) => segBtn(`data-${p}-repeat="${u}"`, r.every === u, label)).join("");
    body +=
      `<div class="add-row"><div class="add-part"><span class="field-label">Every</span><div class="stepper"><button type="button" data-${p}-interval-step="-1" aria-label="Fewer">&minus;</button>` +
      `<span class="step-value" data-${p}-interval="${r.interval}">${r.interval} ${unit}</span><button type="button" data-${p}-interval-step="1" aria-label="More">+</button></div></div>` +
      `<div class="add-part"><span class="field-label">&nbsp;</span><div class="seg" role="group" aria-label="Every">${units}</div></div></div>`;
    // An event repeats weekly on its own day only (library 1.29.0): the day is said, not chosen. To repeat
    // on more days, add another event (David, 2026-11-28).
    if (r.every === "week" && p === "add") {
      body += `<div class="add-part"><span class="field-label">On</span><span class="sheet-note">${esc(FULL_DAYS[dayOfWeek(v.date)])}, the day it starts. For more days, add another event.</span></div>`;
    } else if (r.every === "week") {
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
  invalid_date: "Choose a day.",
  invalid_repeat: "That repeat doesn't work. It needs an end date after the first day and within a year of it.",
  duplicate: "That meal is already planned for that day.",
  unknown_category: "Skylight has no meal kind by that name.",
  unknown_person: "Skylight has no one by that name. Pick people from the list.",
  ambiguous_person: "Two people in Skylight share a name, so the wall can't tell which you mean.",
  stale: "This meal changed since it was opened. Nothing was changed. Close it and open it again.",
  not_found: "This meal isn't planned any more. Nothing was changed.",
  scope_required: "Choose which days first.",
  scope_not_allowed: "That choice doesn't fit this meal. Nothing was changed.",
  unsupported: "Skylight doesn't allow that change from here. Nothing was changed.",
  nothing_changed: "Nothing has been changed yet.",
  refused: "Skylight refused the change. Nothing was changed.",
  not_confirmed: "Sent to Skylight, but the wall couldn't see the change afterwards. Check the meals before trying again.",
  outcome_unknown: "Skylight didn't answer clearly. Check the meals before trying again.",
  rate_limited: "Too many changes in the last ten minutes. Wait a few minutes and try again.",
  not_allowed: "The wall isn't allowed to change meals.",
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

/** The edit form, filled from the fresh meal. Only the title, kind and people can be changed here. */
export function mealEditStart(live) {
  const values = {
    title: String(live.title || ""),
    category: String(live.category || ""),
    people: Array.isArray(live.profiles) ? live.profiles.filter((p) => typeof p === "string").slice(0, 10) : [],
  };
  return { values: { ...values, people: [...values.people] }, original: values, shift: false };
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
    `<button type="button" class="field on" data-meal-field="title"><span class="field-label">Meal</span><span class="field-text">${esc(v.title)}<span class="caret"></span></span></button>` +
    `<div class="add-part"><span class="field-label">Kind</span><div class="people">${kinds}</div></div>` +
    (chips ? `<div class="add-part"><span class="field-label">For (optional)</span><div class="people">${chips}</div></div>` : "") +
    keyboard(f.shift) +
    `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-meal-act="preview"${meal.busy ? " disabled" : ""}>${meal.busy ? "Checking..." : "Preview"}</button></div></div>`
  );
}

function mealPreview(meal, head) {
  const p = meal.preview;
  const b = p.before;
  const a = p.after || {};
  const rows = [];
  const row = (label, was, now) => rows.push(`<dt>${label}</dt><dd><span class="was">${esc(was || "none")}</span> &rarr; ${esc(now || "none")}</dd>`);
  if (a.title !== undefined && a.title !== b.title) row("Meal", b.title, a.title);
  if (a.category !== undefined && a.category !== b.category) row("Kind", b.category, a.category);
  if (a.profiles !== undefined) row("For", (b.profiles || []).join(", "), a.profiles.join(", "));
  return (
    `<div class="sheet sheet-small">${head("Save this change?", true)}` +
    (meal.error ? `<div class="banner banner-bad">${esc(mealProblem(meal.error))}</div>` : "") +
    `<dl class="check">${rows.join("")}</dl>` +
    (meal.scope ? `<p class="sheet-note">${esc(mealScopeNote(meal.scope, meal.date))}</p>` : "") +
    `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-meal-act="save"${meal.busy ? " disabled" : ""}>${meal.busy ? "Saving..." : "Save"}</button></div></div>`
  );
}

/**
 * The meal sheet (David, 2026-11-19): one meal shows its details straight away; several are listed in
 * the day's order and a tap opens one. Back goes one step back, Close to the calendar. Edit and Delete
 * show once the day's meals have been read fresh and name this meal once. `meal` is {date, items,
 * index, live, step, action, scope, target, form, preview, error, busy}; `people` are the names
 * Skylight lists. Titles, instructions and notes are family text, escaped; links stay text.
 */
export function renderMealSheet(meal, people = []) {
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
  // Person-written text: escaped, shown with its line breaks, links left as plain text (never <a>).
  const block = (label, value) =>
    typeof value === "string" && value.trim() ? `<section class="meal-block"><h3>${label}</h3><p class="meal-text-block">${esc(value)}</p></section>` : "";
  const live = liveFor(item, meal.live);
  const addBtn = `<button type="button" class="btn meal-add-other" data-meal-act="add">Add a meal</button>`;
  const actions = live
    ? `<div class="sheet-actions">${addBtn}<button type="button" class="btn" data-meal-act="delete"${meal.busy ? " disabled" : ""}>Delete</button>` +
      `<button type="button" class="btn btn-primary" data-meal-act="edit"${meal.busy ? " disabled" : ""}>Edit</button></div>`
    : meal.live === "loading" || meal.live === undefined
      ? `<div class="sheet-actions">${addBtn}</div>`
      : `<p class="sheet-note">This meal can't be changed from here right now.</p><div class="sheet-actions">${addBtn}</div>`;
  // A meal with something to read gets the wide sheet, so a recipe fits without scrolling (David, 2026-11-20).
  const hasText = [item.description, item.note].some((t) => typeof t === "string" && t.trim() !== "");
  return (
    `<div class="sheet ${hasText ? "sheet-meal" : "sheet-small"}">${head(item.title || "", !one)}${error}` +
    `<p class="meal-fact meal-kind">${kindRow(item.category)}</p>` +
    `<p class="meal-fact">${esc(day)}</p>${repeats}${who}` +
    `${block("Instructions", item.description)}${block("Note", item.note)}${actions}</div>`
  );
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
  if (day.step === "list" || !item) {
    const rows = items
      .map((e, i) => {
        const when = e.allDay ? "All day" : timeRange(e, tz);
        return (
          `<li><button type="button" class="day-row" data-day-item="${i}"${e.editable ? "" : " disabled"}><span class="row-text"><span class="ev-title">${esc(e.title)}</span>` +
          `<span class="ev-when">${esc(when)}${e.recurring ? " · repeats" : ""}${e.editable ? "" : " · can't be changed here"}</span></span>` +
          (e.editable ? `<span class="row-go" aria-hidden="true">&rsaquo;</span>` : "") + `</button></li>`
        );
      })
      .join("");
    return (
      `<div class="sheet sheet-small">${head(title, false)}${error}` +
      (items.some((e) => e.editable) ? `<p class="sheet-note">Tap an event to edit or delete it.</p>` : "") +
      (rows ? `<ul class="day-list">${rows}</ul>` : `<p class="sheet-note">Nothing planned</p>`) +
      `<div class="sheet-actions"><button type="button" class="btn btn-primary" data-day-act="add">Add an event</button></div></div>`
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
    (item.recurring ? `<dt>Repeats</dt><dd>Yes</dd>` : "") + `</dl>` +
    (item.editable
      ? `<div class="sheet-actions"><button type="button" class="btn" data-day-act="delete"${day.busy ? " disabled" : ""}>Delete</button>` +
        `<button type="button" class="btn btn-primary" data-day-act="edit"${day.busy ? " disabled" : ""}>Edit</button></div>`
      : `<p class="sheet-note">This event can't be changed from here.</p>`) +
    `</div>`
  );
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
function detailTiles(w, day, isToday) {
  const from = windFrom(w.windDeg);
  const wind = isToday && num(w.windMph)
    ? tile("Wind", `${Math.round(w.windMph)} mph`, from ? `From the ${from}` : "")
    : tile("Wind", num(day.windMaxMph) ? `${Math.round(day.windMaxMph)} mph` : "–", num(day.windMaxMph) ? "Strongest that day" : "Not available");
  const feels = isToday && num(w.feelsF)
    ? tile("Feels like", deg(w.feelsF), num(day.feelsHighF) && num(day.feelsLowF) ? `High ${deg(day.feelsHighF)}, low ${deg(day.feelsLowF)}` : "")
    : tile("Feels like", num(day.feelsHighF) ? deg(day.feelsHighF) : "–", num(day.feelsLowF) ? `Low ${deg(day.feelsLowF)}` : "Not available");
  return `<section class="wx-tiles" aria-label="${isToday ? "Today" : WEEKDAY_LONG[dayOfWeek(day.date)]}, details">${[
    !num(day.rainPct) ? tile("Chance of rain", "–", "Not available")
      : day.rainPct < 10 ? tile("Chance of rain", "None", "Under 10%")
      : tile("Chance of rain", `${Math.round(day.rainPct)}%`, isToday ? "Today" : "That day"),
    wind,
    tile("UV index", num(day.uvMax) ? String(Math.round(day.uvMax)) : "–", uvWord(num(day.uvMax) ? Math.round(day.uvMax) : null) || "Not available"),
    feels,
  ].join("")}</section>`;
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

/*
 * The family's week in the weather (David, 2026-11-28): each timed event from now through the forecast's
 * last day, with the weather at its starting hour. The title is family-typed: escaped, never markup.
 */
/** At most this many events are drawn; the page hides the ones that do not fit and counts them in "+N more". */
export const EVENTS_SHOWN = 8;
/** "6p" or "6:30a" (the calendar's short form) as "6 PM" or "6:30 AM", as on the rest of the Weather screen. */
const clockWords = (t) => (typeof t === "string" && /[ap]$/.test(t) ? `${t.slice(0, -1)} ${t.endsWith("p") ? "PM" : "AM"}` : "");
function hourKeyIn(iso, tz) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz || undefined, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}`;
  } catch {
    return null;
  }
}
export function eventsInWeather(weather, events, tz, now) {
  const byKey = new Map(validHours(weather).map((h) => [h.time.slice(0, 13), h]));
  const out = [];
  for (const e of Array.isArray(events) ? events : []) {
    if (!e || e.allDay || typeof e.start !== "string") continue;
    const t = Date.parse(e.start);
    if (Number.isNaN(t) || t < now) continue;
    const key = hourKeyIn(e.start, tz);
    const h = key && byKey.get(key);
    if (!h) continue;
    out.push({ t, key, title: typeof e.title === "string" ? e.title : "", when: clockWords(timeLabel(e.start, tz)), hour: h });
  }
  return out.sort((a, b) => a.t - b.t);
}
function eventsCard(rows, today) {
  const shown = rows.slice(0, EVENTS_SHOWN);
  const extra = rows.length - shown.length;
  const body = shown.length
    ? shown.map((r) => {
      const d = r.key.slice(0, 10);
      const wet = num(r.hour.rainPct) && r.hour.rainPct >= RAIN_LIKELY;
      return `<li class="wx-ev${wet ? " wet" : ""}"><span class="wx-evday">${d === today ? "Today" : dayName(d)}</span><span class="wx-evtime">${esc(r.when)}</span><span class="wx-evtitle">${esc(r.title)}</span>${weatherIcon({ kind: r.hour.kind })}<span class="wx-evtemp">${deg(r.hour.tempF)}</span><span class="wx-rain">${rainText(r.hour.rainPct)}</span></li>`;
    }).join("") + `<li class="wx-evmore"${extra > 0 ? "" : " hidden"}>+${extra} more</li>`
    : `<li class="wx-none">No timed events in the next 7 days.</li>`;
  return `<section class="wx-events"><h2>Your week in the weather</h2><ul data-total="${rows.length}">${body}</ul></section>`;
}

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
function hourChart(hours, isToday) {
  const pts = hourPoints(hours.map((h) => h.tempF));
  const line = pts.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ");
  const first = hours[0] ? hours[0].time.slice(0, 10) : "";
  const nextAt = isToday ? hours.findIndex((h) => h.time.slice(0, 10) !== first) : -1;
  const cols = hours.map((h, i) => `<div class="wx-hour${i === nextAt ? " wx-next" : ""}">${nextAt >= 0 ? `<div class="wx-hday">${i === nextAt ? "Tomorrow" : ""}</div>` : ""}<div class="wx-hlabel">${isToday && i === 0 ? "Now" : hourLabel(h.time)}</div>${weatherIcon({ kind: h.kind })}</div>`).join("");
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
export function renderWeather(weather, { selected = null, nowHour = null, events = [], tz = null, now = Date.now() } = {}) {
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
    <div class="wx-now-main">${weatherIcon({ kind: weather.kind })}<div class="wx-now-temp">${deg(weather.tempF)}</div>
      <div class="wx-now-side"><div class="wx-now-word">${esc(word || "")}</div><div class="wx-now-range">H: ${deg(weather.highF)}&ensp;L: ${deg(weather.lowF)}</div>
      ${num(weather.feelsF) ? `<div class="wx-now-line">Feels like ${deg(weather.feelsF)}</div>` : ""}</div></div>
    ${say.length ? `<p class="wx-say">${say.map(esc).join(" ")}</p>` : ""}
    ${tips.length ? `<div class="wx-tips">${tips.map((t) => `<span class="wx-tip"><span aria-hidden="true">${t.icon}</span>${esc(t.text)}</span>`).join("")}</div>` : ""}
    ${airWord ? `<div class="wx-now-line">Air quality ${Math.round(weather.aqi)}, ${esc(airWord)}</div>` : ""}
  </section>`;

  const hours = sel ? hoursFor(weather, sel.date, isToday, nowHour) : [];
  const title = !sel ? "By the hour" : isToday ? "Today, by the hour" : `${WEEKDAY_LONG[dayOfWeek(sel.date)]}, ${monthDay(sel.date)}, by the hour`;
  const sun = sel && (HHMM.test(sel.sunrise || "") || HHMM.test(sel.sunset || ""))
    ? `<span class="wx-sun">Sunrise ${clockLabel(sel.sunrise)}&ensp;Sunset ${clockLabel(sel.sunset)}</span>` : "";
  const hourly = `<section class="wx-hours"><div class="wx-hhead"><h2>${esc(title)}${isToday ? `<span class="wx-hint">Tap a day below for its hours</span>` : ""}</h2>${sun}</div>${hours.length ? hourChart(hours, isToday) : `<div class="wx-none">No hours for this day.</div>`}</section>`;

  const lo = Math.min(...days.map((d) => d.lowF)), hi = Math.max(...days.map((d) => d.highF));
  const span = Math.max(1, hi - lo);
  const cards = days.map((d) => {
    const left = ((d.lowF - lo) / span) * 100, width = Math.max(4, ((d.highF - d.lowF) / span) * 100);
    const on = sel && d.date === sel.date;
    return `<button type="button" class="wx-day${on ? " on" : ""}" data-wx-day="${d.date}" aria-pressed="${on ? "true" : "false"}">
      <span class="wx-dhead"><span class="wx-dname">${d.date === today ? "Today" : dayName(d.date)}</span> <span class="wx-ddate">${monthDay(d.date)}</span></span>
      ${weatherIcon(d)}<span class="wx-drange"><b>${deg(d.highF)}</b> ${deg(d.lowF)}</span>
      <span class="wx-bar" aria-hidden="true"><span style="left:${left.toFixed(1)}%;width:${Math.min(width, 100 - left).toFixed(1)}%"></span></span>
      <span class="wx-rain">${rainText(d.rainPct)}</span></button>`;
  }).join("");
  const week = days.length ? `<section class="wx-days">${cards}</section>` : "";
  const evs = eventsCard(eventsInWeather(weather, events, tz || weather.tz, now), today);

  const strip = alertsStrip(weather.alerts, tz || weather.tz, today);
  return `<div class="weather${strip ? " has-alerts" : ""}">${strip}${nowCard}${hourly}${week}<div class="wx-bottom">${evs}${sel ? detailTiles(weather, sel, isToday) : ""}</div></div>`;
}
