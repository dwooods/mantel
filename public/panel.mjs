/**
 * The panel's wiring: reads this server only (/api/week, /api/settings, /api/media), draws the
 * views from panel-render.mjs, and decides between the panel and the slideshow.
 *
 * Everything drawn from the week goes through the renderer, which escapes it. This file adds
 * no family text to the page itself.
 */
import * as R from "/panel-render.mjs";
import { startMeasuring } from "/measure.mjs";
import * as Sky from "/sky-game.mjs";
import * as Hop from "/hop-game.mjs";
import { hasMic, listen } from "/speak.mjs";

const $ = (id) => document.getElementById(id);
const panel = $("panel");
const view = $("pview");
const showui = $("showui");
const show = window.MantelShow;
// When this page loaded, for the nightly reload.
const pageLoadedAt = Date.now();
if (show) show.claim();

const DEFAULTS = {
  screensaver: { weather: true, clock: true, events: true },
  schedule: { times: [] },
  sleep: { enabled: false, from: 1200, to: 420 },
  idleSeconds: 300,
  slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 },
  calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "week" },
  calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false },
  mealsFilter: { breakfast: true, lunch: true, dinner: true, snack: true },
  textSize: "medium",
  themes: true,
  sections: { meals: true, weather: true, photos: true, house: true, apps: true },
  orientation: "landscape",
  volume: 100,
};
const TEXT = { small: 1.75, medium: 2, large: 2.3 };

const state = {
  settings: DEFAULTS,
  // The Timers sheet was opened from the viewer's Close bar; closing it brings the page back (bringBackFromTimers).
  timersFromViewer: false,
  // The sites a link in a meal's text may open (/api/links; David, 2026-12-02). Empty: none.
  links: [],
  // Whether a meal's link to another site offers Add site (David, 2026-12-24).
  linksAdd: false,
  // The link viewer window over the wall (src/viewer.ts): {status: "opening"|"open"|"failed", host} or null.
  viewer: null,
  // A ring at the door on screen (renderDoorbell): {id, at, name, picture} or null. It sits over every other sheet.
  ding: null,
  // Kitchen timers (renderTimersSheet; David, 2026-12-07): { running, done }, kept in the page's storage. The Timers
  // sheet while open: { pick } (the minutes a new timer will run), or null.
  timers: { running: [], done: [] },
  timerSheet: null,
  // The Playing sheet (David, 2026-12-20): {playing: true|false|null, busy} while open.
  playingSheet: null,
  // The timer alarm while "Timer done" is up: {from, last} (R.timerRingDue).
  timerRing: null,
  // Apps > YouTube's picks (/api/apps; David, 2026-12-02): [{title, kind}], or null until read. The page, and
  // how many tiles fit one (measured, as on Photos).
  apps: null,
  // null: the Apps screen's tiles; "youtube": YouTube's picks, one step in; "word": Daily word.
  appsOpen: null,
  // Daily word (David, 2026-12-12/13): the chosen player (a person's name or "Guest"), the server's view of their
  // game today, the letters typed and not yet checked, the streak board, a refusal to show, and a guess in flight.
  word: { player: null, game: null, typing: "", board: null, note: null, busy: false },
  // Family trivia (the games thread): the last read of the game ({state, game, wins}), the join code, the setup
  // screen's picks, a button in flight, a note for a refused button, the End Game question, and whether Play Again
  // brought the setup back over a finished game.
  trivia: { read: null, qr: null, cat: "mix", count: 10, busy: false, note: null, confirmEnd: false, setup: false },
  // Lightkeeper (the games thread, David 2026-12-14): which card is up ("pick" before a game, "play", "over"), who is
  // playing, the best scores, whether the game is paused, the last game's result, and a note. The game itself is
  // `sky.game` (public/sky-game.mjs), outside the state, as it changes every frame.
  sky: { phase: "pick", player: null, board: null, paused: false, result: null, note: null },
  // Duck Dash (the games thread, David 2026-12-14): the same cards as Lightkeeper; the game is `hop.game`.
  hop: { phase: "pick", player: null, board: null, paused: false, result: null, note: null },
  appsPage: 0,
  appsPer: 16,
  persistent: false,
  reading: { state: "starting", fetchedAt: null, data: null },
  // When reads began failing (the page's own start counts), or null while they succeed. A
  // can't-reach shorter than a minute shows as starting up.
  failingSince: Date.now(),
  view: "calendar",
  // The Settings tab shown. Settings always opens on the first (David, 2026-11-22), so it is reset on entry.
  settingsTab: "display",
  // A calendar time being changed on its sheet (Settings > Display > Sleep), or null.
  calTime: null,
  // Weeks from this one shown on the calendar (-4 to 52), and the other weeks read on demand.
  weekOffset: 0,
  weeks: new Map(),
  // The week picker's month ("YYYY-MM") while it is open, else null (David, 2026-11-21).
  weekPick: null,
  // Months from this one in the month view (David, 2026-11-27).
  monthOffset: 0,
  // The week left for Month, so Week returns to it (memory only; cleared on every reset to today).
  calKeep: null,
  // The day tapped on the Weather screen (YYYY-MM-DD), or null for today (David, 2026-11-28).
  wxDay: null,
  mode: "panel",
  manualShow: false,
  // The photo on screen in a slideshow started from Photos (null until it is up), the "Delete this photo?" question
  // open over it ({id, item, busy, error}), and a short line on the bar after a delete.
  heldId: null,
  photoDelete: null,
  // "Delete this photo?" from the X on a Photos tile (2026-12-07): {id, item, busy, error}, or null.
  gridDelete: null,
  // The Sleep button was pressed: dark until someone touches the screen (David, 2026-11-27).
  manualSleep: false,
  // The screen service's wake count the page has acted on; null until its first answer.
  screenWakes: null,
  lastInput: Date.now(),
  wasInWindow: false,
  swallowUntil: 0,
  add: null,
  // The phone-upload sheet (Photos > + Add > From a phone), or null.
  // Which page of Photos is shown (0 is the newest).
  // How many photos the Photos list draws; it grows as the list is scrolled (David, 2026-12-18). 0 = not started.
  photoLimit: 0,
  phone: null,
  // The USB picker (Photos > + Add > From a USB stick), or null.
  usb: null,
  // The "Add photos" step (Photos > + Add, when there is more than one way), or false.
  photosAdd: false,
  // The day sheet: one day's events, read fresh when it opens. Each event's ref (id, date,
  // version) lives here only while the sheet is open; it is never written into the page.
  day: null,
  // One person's view (a name, or null for everyone). Kept in the page only, never saved: the wall goes back
  // to everyone when left alone, so the next person to walk up never sees a filtered calendar unawares.
  person: null,
};

async function getJson(url) {
  const r = await R.fetchWhole(url, { cache: "no-store" });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}

function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 3500);
}

function applySettings() {
  const s = state.settings;
  panel.style.setProperty("--ts", String(TEXT[s.textSize] || TEXT.medium));
  panel.dataset.text = TEXT[s.textSize] ? s.textSize : "medium";
  showui.style.setProperty("--ts", String(TEXT[s.textSize] || TEXT.medium));
  // What the screensaver shows always shows (David, 2026-12-09: its Off/On buttons are gone); Weather and Meals still
  // follow Settings > Display > Sections. The saved switches are kept in the file but no longer read.
  document.body.classList.remove("no-clock", "no-weather", "no-events");
  if (show) show.configure({ ...s.slideshow, textSize: s.textSize });
  // After this module has run to its end (SCREEN is declared further down).
  setTimeout(syncOrientation, 0);
  setTimeout(syncVolume, 0);
  drawSections();
  drawUpcoming();
  drawHistory();
}

/**
 * The rail's sections as Settings has them (David, 2026-12-03). A section turned off loses its button; if it is
 * the screen being shown, the wall goes back to Calendar. House turned back on is checked again at once.
 */
let houseWasOn = null;
function drawSections() {
  for (const b of document.querySelectorAll("#rail button[data-view]")) {
    if (b.dataset.view !== "house") b.hidden = !R.sectionShown(state.settings, b.dataset.view);
  }
  const houseOn = R.sectionShown(state.settings, "house");
  if (!houseOn) { house.setUp = false; stopHouse(); }
  else if (houseWasOn === false) void loadHouse();
  houseWasOn = houseOn;
  drawHouseRail();
  if (!R.sectionShown(state.settings, state.view)) { state.view = "calendar"; state.appsOpen = null; draw(); }
}

// The link allowlist is read once at start; the nightly reload picks up a change to the Pi's file.
async function loadLinks() {
  try {
    const r = await getJson("/api/links");
    state.links = r && Array.isArray(r.sites) ? r.sites : [];
    state.linksAdd = Boolean(r && r.canAdd === true);
  } catch {
    // What was read before stays: none at the start, so no link opens.
  }
}

// Apps > YouTube's picks, read when Apps opens (the list is a file on the Pi; a change shows the next time).
async function loadApps() {
  let apps = { youtube: [], web: [] };
  try {
    const r = await getJson("/api/apps");
    apps = { youtube: r && Array.isArray(r.youtube) ? r.youtube : [], web: r && Array.isArray(r.web) ? r.web : [], youtubeAt: r && Number.isInteger(r.youtubeAt) ? r.youtubeAt : 0 };
  } catch {
    /* none */
  }
  state.apps = apps;
  if (state.view === "apps" && state.mode === "panel") draw();
}

/**
 * How many tiles fit on one Apps page: the grid's columns times the rows that fit under the heading. Measured
 * from the real tiles, so it follows the text size; drawn again when the count changes.
 */
function fitApps() {
  const grid = view.querySelector(".apps-grid");
  const tile = grid && grid.querySelector(".app-tile");
  if (!grid || !tile) return;
  const cols = getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length || 1;
  const gap = parseFloat(getComputedStyle(grid).rowGap) || 0;
  // The room from the grid's top to the bottom of the screen's area (inside its padding), from the real layout.
  const room = view.getBoundingClientRect().bottom - (parseFloat(getComputedStyle(view).paddingBottom) || 0) - grid.getBoundingClientRect().top;
  const rows = Math.max(1, Math.floor((room + gap) / (tile.offsetHeight + gap)));
  const per = cols * rows;
  if (per !== state.appsPer) { state.appsPer = per; draw(); }
}
function goAppsPage(by) {
  state.appsPage += by;
  draw();
}

async function loadSettings() {
  try {
    const r = await getJson("/api/settings");
    state.settings = r.settings;
    state.persistent = r.persistent === true;
  } catch {
    // Keep what we have.
  }
  applySettings();
}

async function save(patch) {
  try {
    const r = await R.fetchWhole("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const body = await r.json();
    const weekStartChanged = body.settings.calendar.weekStart !== state.settings.calendar.weekStart;
    state.settings = body.settings;
    state.persistent = body.persistent === true;
    applySettings();
    draw();
    if (weekStartChanged) { state.weeks.clear(); state.weekOffset = 0; state.monthOffset = 0; state.calKeep = null; setTimeout(loadWeek, 500); }
  } catch {
    toast("That change could not be saved.");
  }
}

async function loadWeek() {
  try {
    const r = await getJson("/api/week");
    if (r && typeof r === "object" && typeof r.state === "string") state.reading = r;
  } catch {
    // The Pi's own server did not answer (for example while it restarts): keep the last week,
    // mark it as not current.
    state.reading = { ...state.reading, state: "unavailable" };
  }
  state.failingSince = R.nextFailingSince(state.failingSince, state.reading.state, Date.now());
  // Not right yet: ask again soon rather than waiting for the minute.
  clearTimeout(loadWeek.soon);
  if (state.reading.state !== "ok") loadWeek.soon = setTimeout(loadWeek, 5000);
  else if (R.isPartial(state.reading)) loadWeek.soon = setTimeout(loadWeek, WEEK_RETRY_MS);
  if (state.view === "calendar" || state.view === "meals" || state.view === "weather") draw();
  drawUpcoming();
}

/**
 * "Check now" in Settings (David, 2026-11-27): load a deploy if one is waiting, else ask the Pi for a fresh read (it reads at most once in
 * 30 s however often this is tapped), then drop the other weeks kept here and redraw from the new one.
 */
async function readNow() {
  if (readNow.busy) return;
  readNow.busy = true;
  if (state.view === "settings") draw();
  // A deploy waiting to show loads now: the tap is the person asking for the newest (David, 2026-12-03).
  const build = await readBuild();
  if (R.shouldReload(loadedBuild, build, false)) { location.reload(); return; }
  const r = await postJson("/api/week/read-now", {});
  readNow.busy = false;
  forgetWeeks();
  await loadWeek();
  if (state.view === "settings") draw();
  if (!r || r.ok !== true) toast("Couldn't reach the calendar. Showing the last week read.");
}

/** This week's reading as the wall shows it: a short can't-reach reads as starting up. */
const shownThisWeek = () => R.settled(state.reading, state.failingSince, Date.now());

const WEEK_KEEP_MS = 5 * 60 * 1000;
/** How long a week whose read failed, or came without Skylight's events, waits before it is asked again. */
const WEEK_RETRY_MS = 10 * 1000;

/** Week or Month on the calendar screen. */
const calView = () => (state.settings.calendar && state.settings.calendar.view === "month" ? "month" : "week");
const monthShown = () => state.view === "calendar" && calView() === "month";

/** The week readings the month on screen needs (offsets for /api/week/at; 0 is the regular reading). */
function monthOffsets() {
  const b = weekBasis();
  return R.monthWindows(b.today, b.weekStart, R.monthGrid(b.today, b.weekStart, state.monthOffset));
}

/** The household's today and week start, for the week bar. */
function weekBasis() {
  const d = state.reading.data;
  return { today: d && d.today ? d.today : localNow().today, weekStart: state.settings.calendar.weekStart };
}

/** Read the week at `offset` from the Pi's server unless a fresh copy is kept. */
async function ensureWeek(offset, keepMs = WEEK_KEEP_MS) {
  const kept = state.weeks.get(offset);
  if (kept && (kept.loading || (kept.reading && kept.reading.state === "ok" && !kept.failedAt && Date.now() - kept.at < keepMs))) return;
  // A read that just failed is asked again after a pause, not at once: every draw would otherwise ask again the moment
  // it failed, a tight loop while the Worker cannot be reached (found 2026-12-01 when the failure was made instant).
  if (kept && kept.failedAt && Date.now() - kept.failedAt < WEEK_RETRY_MS) return;
  R.pruneWeeks(state.weeks, Date.now(), WEEK_KEEP_MS, monthShown() ? [state.weekOffset, ...monthOffsets()] : state.weekOffset);
  // The last reading stays on screen while the new one is read, so nothing flickers to "Reading...".
  const entry = { at: Date.now(), loading: true, reading: kept ? kept.reading : null };
  state.weeks.set(offset, entry);
  let reading;
  try {
    reading = await getJson("/api/week/at?offset=" + offset);
  } catch {
    reading = { state: "unavailable", fetchedAt: null, data: null };
  }
  if (state.weeks.get(offset) !== entry) return;
  entry.loading = false;
  entry.reading = reading && typeof reading.state === "string" ? reading : { state: "unavailable", fetchedAt: null, data: null };
  if (entry.reading.state !== "ok" || R.isPartial(entry.reading)) {
    entry.failedAt = Date.now();
    // Ask again once the pause is over, if the week is still on screen then.
    setTimeout(() => { if (state.weeks.get(offset) === entry && state.mode === "panel") draw(); }, WEEK_RETRY_MS + 50);
  }
  if ((state.weekOffset === offset && (state.view === "calendar" || state.view === "meals")) || (monthShown() && monthOffsets().includes(offset))) draw();
}

/** Move the month view by `by` months, or back to this month with "today". */
function goMonth(by) {
  const b = weekBasis();
  const next = by === "today" ? 0 : state.monthOffset + Number(by);
  if (!R.monthReadable(b.today, b.weekStart, next)) { draw(); return; }
  state.monthOffset = next;
  draw();
}

/** Move the calendar by `by` weeks, or back to this week with "today". */
function goWeek(by) {
  state.weekPick = null;
  const next = by === "today" ? 0 : R.clampWeek(state.weekOffset + Number(by));
  if (next === state.weekOffset) { draw(); return; }
  state.weekOffset = next;
  draw();
  if (next !== 0) ensureWeek(next);
}

/** After a change from the wall: forget the other weeks, so they are read again. */
function forgetWeeks() {
  state.weeks.clear();
  if (state.weekOffset !== 0) ensureWeek(state.weekOffset);
}

function zone() {
  const d = state.reading.data;
  const w = show && show.weather();
  return (d && d.timezone) || (w && w.tz) || undefined;
}

/** The weather place's hour now, "YYYY-MM-DDTHH", for the Weather screen's "Now". */
function nowHour() {
  const parts = (tz) => Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  let p;
  try { p = parts(zone()); } catch { p = parts(undefined); }
  return `${p.year}-${p.month}-${p.day}T${p.hour}`;
}

function drawHeader() {
  const now = new Date();
  let date, time;
  try {
    date = now.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: zone() });
    time = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: zone() });
  } catch {
    date = now.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
    time = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  }
  if ($("pdate").textContent !== date) $("pdate").textContent = date;
  if ($("ptime").textContent !== time) $("ptime").textContent = time;
}

function drawWeather() {
  const el = $("pweather");
  const w = show && show.weather();
  el.textContent = "";
  if (!w || typeof w.tempF !== "number") return;
  const icon = show.icon(w.kind);
  if (icon) el.appendChild(icon);
  const temp = document.createElement("span");
  temp.textContent = w.tempF + "°";
  const range = document.createElement("span");
  range.className = "range";
  range.textContent = "H: " + w.highF + "° L: " + w.lowF + "°";
  el.append(temp, range);
}

// Texts to the wall: the Pi's cleaned list, read every 15 seconds (the Pi asks the Worker every 30). Drawn over the
// slideshow and in the row under the panel's header; the panel's row has Dismiss.
state.notes = [];
// The text tapped to the front of today's stack; the newest otherwise.
async function loadNotes() {
  try {
    const r = await getJson("/api/texts");
    state.notes = r && Array.isArray(r.notes) ? r.notes : [];
    noteArrivals(allNotes());
  } catch {
    /* keep what is shown: a missed read does not take a text away */
  }
  drawNotes();
}
// Family polls (David, 2026-12-12): read with the texts every 15 seconds, and every 2 seconds (a fresh read of the
// Worker) while a poll's sheet is open. They join the texts' notes. Voting is on the wall only (2026-12-13): Vote by a
// choice, then a name; the server sends it to the Worker with the display's token.
state.polls = [];
state.pollsHidden = 0;
state.pollSheet = null;
// Apps > Polls (2026-12-13): the sheet with a code to the phones' Polls page.
state.pollsQr = null;
async function openPollsQr() {
  const p = { status: "loading", qr: null };
  state.pollsQr = p;
  drawAdd();
  let r = null;
  try { r = await getJson("/api/room/qr"); } catch { r = null; }
  if (state.pollsQr !== p) return;
  p.status = r && r.state === "ok" && typeof r.qr === "string" ? "ready" : r && r.state === "not_configured" ? "not_configured" : "failed";
  p.qr = p.status === "ready" ? r.qr : null;
  drawAdd();
}
function closePollsQr() {
  state.pollsQr = null;
  drawAdd();
}
async function loadPolls(fresh = false) {
  try {
    const r = await getJson(fresh ? "/api/room?fresh=1" : "/api/room");
    state.polls = r && Array.isArray(r.polls) ? r.polls : [];
    state.pollsHidden = r && Number.isInteger(r.hidden) ? r.hidden : 0;
    noteArrivals(allNotes());
  } catch {
    /* keep what is shown */
  }
  drawNotes();
  drawPollChip();
  if (state.pollSheet) drawAdd();
}
// A Poll chip on today's tile (week or month), only while an open poll is hidden on this wall (David, 2026-12-13:
// "a poll button on the day tile", not the top bar). A tap brings them all back and opens the newest. The grid is
// redrawn often, so the chip is put back after each draw.
function drawPollChip() {
  placePollChip();
  drawCountdownChip();
}
function placePollChip() {
  const want = state.view === "calendar" && state.pollsHidden > 0 ? R.pollChip(state.pollsHidden) : "";
  for (const old of view.querySelectorAll(".poll-chip")) if (!want || !old.closest(".day-today, .mday-today")) old.remove();
  if (!want) return;
  const at = view.querySelector(".day-today .day-num, .mday-today .mnum-n");
  if (!at) return;
  const have = at.parentElement.querySelector(".poll-chip");
  if (have && have.outerHTML === want) return;
  if (have) have.remove();
  at.insertAdjacentHTML("afterend", want);
}
async function bringPollsBack() {
  const r = await postJson("/api/room/restore", {});
  state.pollsHidden = 0;
  drawPollChip();
  await loadPolls(true);
  if (r && typeof r.id === "string" && state.polls.some((p) => p.id === r.id)) openPollSheet(r.id);
}
// Family countdowns (David, 2026-12-17). The Pi reads them from the Worker every five minutes; the page asks the Pi
// every minute (a local read). One chip beside today's date; the sheet; the corner card's turn; the reveal on the day.
state.countdowns = [];
state.cdSheet = null;
async function loadCountdowns() {
  try {
    const r = await getJson("/api/countdowns");
    state.countdowns = r && Array.isArray(r.countdowns) ? r.countdowns : [];
  } catch {
    /* keep what is shown */
  }
  drawPollChip();
  drawHistory();
  checkReveal();
  if (state.cdSheet) drawAdd();
}
// The house guide (David, 2026-12-26). The Pi reads it from the Worker every minute; the page asks the Pi every 30 seconds.
state.guide = null;
state.guideSheet = null;
async function loadGuide() {
  let r = null;
  if (state.guideSheet && state.guideSheet.wifi && state.guideSheet.wifi.status === "failed") void readGuestWifi(state.guideSheet);
  const before = state.guideTicks;
  try { r = await getJson("/api/guide"); } catch { return; /* keep what is shown */ }
  // A read that began before a tick would bring the old ticks back for a moment.
  if (!r || !Array.isArray(r.tasks) || before !== state.guideTicks || JSON.stringify(r) === JSON.stringify(state.guide)) return;
  state.guide = r;
  guideChanged();
}
state.guideTicks = 0;
function guideChanged() {
  if (state.mode === "panel" && (state.view === "calendar" || (state.view === "apps" && !state.appsOpen))) draw();
  if (state.guideSheet) {
    if (state.guide.wifi && !state.guideSheet.wifi) void readGuestWifi(state.guideSheet);
    drawAdd();
  }
}
/** A task ticked off, or its tick taken back: shown at once, and put back if the Worker didn't take it. */
async function tickGuide(sh, id) {
  const { today } = localNow();
  const g = state.guide;
  if (sh.busy) return;
  sh.busy = true;
  sh.failed = false;
  const old = g.day === today ? g.done : [];
  const on = !old.includes(id);
  state.guideTicks++;
  state.guide = { ...g, day: today, done: on ? [...old, id] : old.filter((x) => x !== id) };
  guideChanged();
  const r = await postJson("/api/guide/tick", { id, on, date: today });
  state.guideTicks++;
  sh.busy = false;
  const ok = !!r && r.ok === true && Array.isArray(r.done);
  state.guide = { ...state.guide, day: ok ? r.day : today, done: ok ? r.done : old };
  sh.failed = !ok;
  guideChanged();
}
function drawGuideBand() {
  $("pguide").innerHTML = state.view === "calendar" ? R.guideBand(state.guide, localNow().today, localNow().minutes) : "";
  const box = $("pguide").querySelector("[data-guide=open] .gb-items");
  if (!box) return;
  // What doesn't fit is counted: what is over goes first, then the latest.
  const more = $("pguide").querySelector(".gb-more");
  let left = 0;
  while (box.scrollWidth > box.clientWidth + 1 && box.children.length > 1) {
    (box.querySelector(".gb-past") || box.lastElementChild).remove();
    more.hidden = false;
    more.textContent = `+${++left} more`;
  }
}
function onGuide(d) {
  const sh = state.guideSheet;
  if (d.guide === "close") state.guideSheet = null;
  else if (d.guideTick) { void tickGuide(sh, d.guideTick); return; }
  else if (d.guideLink !== undefined) {
    const link = state.guide && (d.guideField === "contacts" || d.guideField === "notes") ? R.guideLink(state.guide[d.guideField], state.links, Number(d.guideLink)) : null;
    if (link) void openViewer({ url: link.url }, link.host);
    return;
  } else if (d.guide === "site") { sh.site = d.guideSite; sh.siteFailed = false; }
  else if (d.guide === "back") sh.site = null;
  else if (d.guide === "site-add") { void addGuideSite(sh); return; }
  drawAdd();
}
function openGuide() {
  state.guideSheet = {};
  if (state.guide && state.guide.wifi) void readGuestWifi(state.guideSheet);
  drawAdd();
}
/** The code is asked for each time the guide is opened, and forgotten when it is closed. */
async function readGuestWifi(sh) {
  const w = { status: "loading" };
  sh.wifi = w;
  let r = null;
  try { r = await getJson("/api/guide/wifi"); } catch { r = null; }
  if (state.guideSheet !== sh || sh.wifi !== w) return;
  sh.wifi = r && r.state === "ok" ? { status: "ready", name: r.name, qr: r.qr } : { status: r && r.state === "not_set" ? "not_set" : "failed" };
  drawAdd();
}
/** Add it on "Add <site>?", as for a meal's link: the site joins the Pi's list, and the link is a button at once. */
async function addGuideSite(sh) {
  if (sh.siteBusy || !sh.site) return;
  sh.siteBusy = true;
  sh.siteFailed = false;
  drawAdd();
  const result = await postJson("/api/links/add", { host: sh.site });
  const ok = Boolean(result && result.ok === true);
  if (ok) { await loadLinks(); toast("Added."); }
  sh.siteBusy = false;
  if (ok) sh.site = null; else sh.siteFailed = true;
  if (state.guideSheet === sh) drawAdd();
}
/** The guide. Nothing is drawn again when nothing changed, so a swipe is never cut short; a change keeps each half where it was. */
function drawGuide(sheet) {
  const sh = state.guideSheet;
  const d = state.reading.data;
  const { today } = localNow();
  const rows = state.guide ? R.guideToday(state.guide.tasks, d && d.events ? d.events.items : [], today, zone()) : [];
  const html = R.renderGuide(state.guide, sh, rows, today, state.links, state.linksAdd);
  if (sh.html === html && sh.node && sh.node === sheet.firstElementChild) return;
  sheet.innerHTML = html;
  sh.html = html;
  sh.node = sheet.firstElementChild;
  sh.at = sh.at || [];
  [...sheet.querySelectorAll(".guide-half")].forEach((half, i) => {
    half.scrollTop = sh.at[i] || 0;
    half.addEventListener("scroll", () => { sh.at[i] = half.scrollTop; }, { passive: true });
  });
}
function countdownsOn() {
  return !state.settings || state.settings.countdowns !== false;
}
// The chip goes beside today's date, after the Poll chip when there is one, shortened there ("🎄 8"). It never makes
// the header wrap or grow (David, 2026-12-17: events and dinner never move): measured on the real layout each draw,
// and if even the short form does not fit, it is left off today for that draw (the corner card still has it).
function drawCountdownChip() {
  const now = new Date();
  const list = countdownsOn() && state.view === "calendar" ? state.countdowns : [];
  for (const old of view.querySelectorAll(".cd-chip")) old.remove();
  const tile = view.querySelector(".day-today, .mday-today");
  for (const t of view.querySelectorAll(".cd-day")) if (t !== tile || !list.length) t.classList.remove("cd-day", ...R.COUNTDOWN_TONES.map((k) => `cd-day-${k}`));
  if (!tile || !list.length) return;
  const tone = R.countdownTodayTone(list, now, zone());
  for (const k of R.COUNTDOWN_TONES) tile.classList.toggle(`cd-day-${k}`, tone === k);
  tile.classList.toggle("cd-day", tone !== null);
  const at = tile.querySelector(".day-num, .mnum-n");
  if (!at) return;
  const host = at.parentElement;
  const after = host.querySelector(".poll-chip") || at;
  const fits = () => host.getBoundingClientRect().height <= before + 1 && host.scrollWidth <= host.clientWidth + 1;
  const before = host.getBoundingClientRect().height;
  const poll = !!host.querySelector(".poll-chip");
  // First choice (Week): the named chip on the "5 events" line, which is a line of its own with room to spare, so the
  // name fits and the date line stays as it is. Then beside the date as before.
  const count = host.querySelector(".day-count");
  if (count) {
    const html = R.countdownChip(list, now, zone(), false, false, true);
    if (!html) return;
    count.insertAdjacentHTML("beforeend", html);
    if (fits()) return;
    for (const noMore of [true]) {
      count.querySelector(".cd-chip").remove();
      count.insertAdjacentHTML("beforeend", R.countdownChip(list, now, zone(), false, noMore, true));
      if (fits()) return;
    }
    count.querySelector(".cd-chip").remove();
  }
  const tries = poll ? [[true, true, false]] : [[false, false, true], [false, true, true], [false, false, false], [false, true, false], [true, true, false]];
  for (const [compact, noMore, named] of tries) {
    const html = R.countdownChip(list, now, zone(), compact, noMore, named);
    if (!html) return;
    after.insertAdjacentHTML("afterend", html);
    if (fits()) return;
    host.querySelector(".cd-chip").remove();
  }
}
/** `dayId`: the countdown whose day opened the sheet by itself (checkDayCard); without it, a tap did. */
async function openCountdowns(dayId = null) {
  const sh = { qr: null, dayId };
  state.cdSheet = sh;
  drawAdd();
  let r = null;
  try { r = await getJson("/api/countdowns/qr"); } catch { r = null; }
  if (state.cdSheet !== sh) return;
  sh.qr = r && r.state === "ok" && typeof r.qr === "string" ? r.qr : null;
  drawAdd();
}
function closeCountdowns() {
  // Closed on its day, it does not open by itself again, whoever opened it.
  const top = R.countdownsFor(state.countdowns, new Date(), zone(), state.cdSheet.dayId)[0];
  if (top && top.days === 0) rememberKey(CLOSED, top);
  state.cdSheet = null;
  drawAdd();
  // A second countdown on the same day shows next.
  setTimeout(checkReveal, 600);
}
// The sheet's clock (the path design, 2026-12-18): checked each second while the sheet is open. When the stage
// changes (a new day, the last day, the last hour, the moment itself) the sheet is drawn again; otherwise only a number
// that changed is swapped, and it flips in (reduced motion turns the flip off in CSS). Far out, nothing changes until
// midnight, so nothing moves.
setInterval(() => {
  if (!state.cdSheet || state.mode !== "panel") return;
  const el = document.querySelector(".countdowns-sheet");
  if (!el) return;
  const now = new Date();
  const top = R.countdownsFor(state.countdowns, now, zone(), state.cdSheet.dayId)[0];
  const clock = top ? R.countdownClock(top, now, zone()) : null;
  const key = top ? `${top.id}:${top.date}:${clock.stage}:${top.days}` : "none";
  if (el.dataset.stage !== key) { drawAdd(); return; }
  if (!clock) return;
  for (const t of clock.tiles) {
    const n = el.querySelector(`.cd-n[data-u="${t.u}"]`);
    const l = el.querySelector(`.cd-u[data-l="${t.u}"]`);
    if (l && l.textContent !== t.label) l.textContent = t.label;
    if (!n || n.textContent === t.v) continue;
    n.textContent = t.v;
    n.classList.remove("flip");
    void n.offsetWidth;
    n.classList.add("flip");
  }
}, 1000);
// The reveal on the day (David, 2026-12-17): once per countdown per day, the first time the wall is awake between
// 6 AM and 8 PM. Silent (it may be the first thing on in the morning). It waits for a ring or a timer going off.
// Which ones were shown is kept on this wall, so a reload does not show it again.
// Under it the Countdowns sheet opens by itself and stays until Close (checkDayCard).
const REVEALED = "mantel.revealed";
const CLOSED = "mantel.countdownsClosed";
let revealUp = null;
// Kept in memory too, so Close still holds when the page's storage is off.
const keptKeys = {};
function keysOf(name) {
  if (keptKeys[name]) return keptKeys[name];
  try { const v = JSON.parse(localStorage.getItem(name) || "[]"); return Array.isArray(v) ? v.slice(-40) : []; } catch { return []; }
}
function rememberKey(name, c) {
  keptKeys[name] = [...keysOf(name), `${c.date}:${c.id}`].slice(-40);
  try { localStorage.setItem(name, JSON.stringify(keptKeys[name])); } catch { /* shown again after a reload */ }
}
// The day's own sheet (David, 2027-01-01: "I want it to show countdown screen starting in the morning until I close
// it"). From 6 AM it opens by itself, over the photos too, and tick() holds the photos off while it is up. Only Close
// ends it: a reload, a ring, a timer or the dark screen brings it back. It waits while someone is using another page or
// sheet. A countdown taken off on a phone, the switch turned off, or the day ending takes it down.
function checkDayCard() {
  const due = countdownsOn() ? R.dayCardsDue(state.countdowns, new Date(), zone(), keysOf(CLOSED)) : [];
  const up = state.cdSheet && state.cdSheet.dayId;
  if (up && !due.some((c) => c.id === up)) { state.cdSheet = null; drawAdd(); }
  if (!due.length || state.cdSheet || state.mode === "sleep" || document.hidden || state.ding || state.timers.done.length) return;
  if (state.mode === "panel" && (state.view !== "calendar" || state.weekPick || !$("sheet").hidden)) return;
  if (state.mode === "show") {
    state.manualShow = false;
    state.view = "calendar"; state.weekOffset = 0; state.monthOffset = 0; state.calKeep = null; state.person = null;
    draw();
    void openCountdowns(due[0].id);
    setMode("panel");
    void syncScreen();
  } else void openCountdowns(due[0].id);
}
function checkReveal() {
  checkDayCard();
  if (revealUp || !countdownsOn() || state.mode === "sleep" || document.hidden) return;
  if (state.ding || state.timers.done.length) return;
  const due = R.revealsDue(state.countdowns, new Date(), zone(), keysOf(REVEALED));
  if (!due.length) return;
  const c = due[0];
  rememberKey(REVEALED, c);
  const box = document.createElement("div");
  box.id = "reveal";
  box.innerHTML = R.renderReveal(c);
  document.body.appendChild(box);
  revealUp = { box, timer: setTimeout(closeReveal, R.REVEAL_MS) };
}
function closeReveal() {
  if (!revealUp) return;
  clearTimeout(revealUp.timer);
  revealUp.box.remove();
  revealUp = null;
  // A second countdown on the same day shows next.
  setTimeout(checkReveal, 600);
}
// A tap only closes it: the touch never reaches what is under it (the close waits for the click, so nothing below gets it).
for (const type of ["pointerdown", "pointerup", "touchstart"]) {
  document.addEventListener(type, (e) => { if (revealUp && revealUp.box.contains(e.target)) e.stopPropagation(); }, true);
}
document.addEventListener("click", (e) => {
  if (revealUp && revealUp.box.contains(e.target)) { e.preventDefault(); e.stopPropagation(); closeReveal(); }
}, true);
// The texts and the polls, as one list of notes.
function allNotes() {
  return [...state.notes, ...R.pollNotes(state.polls, Date.now())];
}
function openPollSheet(id) {
  state.pollSheet = { id, pick: null, busy: false, flash: null, error: null };
  drawAdd();
  void loadPolls(true);
}
function closePollSheet() {
  state.pollSheet = null;
  drawAdd();
}
// One vote: the picked choice for the tapped name. The answer carries the poll, so the count changes at once.
async function votePoll(nameAt) {
  const sh = state.pollSheet;
  const p = sh && state.polls.find((x) => x.id === sh.id);
  if (!sh || !p || sh.busy || !Number.isInteger(sh.pick)) return;
  const name = Array.isArray(p.names) ? p.names[nameAt] : undefined;
  const choice = p.choices[sh.pick];
  if (typeof name !== "string" || !choice) return;
  sh.busy = true;
  sh.error = null;
  drawAdd();
  const r = await postJson("/api/room/vote", { id: p.id, choice: sh.pick, name });
  if (state.pollSheet !== sh) return;
  sh.busy = false;
  if (r && r.ok && r.poll) {
    state.polls = state.polls.map((x) => (x.id === r.poll.id ? r.poll : x));
    sh.pick = null;
    sh.flash = r.poll.open ? `Saved: ${name} voted ${choice.text}.` : `Saved: ${name} voted ${choice.text}. Everyone has voted, so the poll is closed.`;
    drawNotes();
  } else if (r && r.reason === "closed") {
    sh.pick = null;
    sh.flash = "This poll has closed.";
    void loadPolls(true);
  } else {
    sh.error = "The vote was not saved. Check the internet and try again.";
  }
  drawAdd();
}
setInterval(() => { if (state.pollSheet && state.mode === "panel" && !document.hidden) void loadPolls(true); }, 2000);
// On this week's Week view the texts are layered on today's card instead of the row (David, 2026-12-04).
// Today's texts float over today on the Calendar page, on Week or Month, only while today is on screen (David,
// 2026-12-04: "if i forward a week, then i shouldnt see notes, because they are for that day").
function notesOnToday() {
  return state.view === "calendar" && (monthShown() ? state.monthOffset === 0 : state.weekOffset === 0);
}
// The family's people and their colours, for each sender's note colour; none until the calendar has been read.
function noteProfiles() {
  const d = state.reading && state.reading.data;
  return d && d.profiles && Array.isArray(d.profiles.items) ? d.profiles.items : [];
}
// A text that lands while the page is up sticks on with a short drop and settle, once (David, 2026-12-05: "Stick on
// when it arrives"). The texts already there when the page loads do not move. The drop starts the first time the
// note is drawn where it can be seen (today's card on the panel, or the slideshow), not when the read brings it: a
// text that comes while the wall is dark, on the photos, or on another page drops in when the family next sees it
// (David, 2026-12-05: "the message just pops up"). A redraw during the drop carries on from where it was (a negative
// delay) instead of starting it again; after STICK_MS a note never moves again.
const STICK_MS = 1900;
const noteKnown = new Set();
const noteLanded = new Map(); // text id -> when its drop started, or 0 while it waits to be seen
let notesPrimed = false;
function noteArrivals(notes) {
  const ids = new Set();
  for (const n of notes) {
    if (!n || typeof n.id !== "string") continue;
    ids.add(n.id);
    if (noteKnown.has(n.id)) continue;
    noteKnown.add(n.id);
    if (notesPrimed) noteLanded.set(n.id, 0);
  }
  for (const id of noteLanded.keys()) if (!ids.has(id)) noteLanded.delete(id);
  notesPrimed = true;
}
// Where the notes in this layer can be seen right now: today's card while the panel is up, the slideshow's notes
// only while the photos show.
function notesSeen(root) {
  if (document.hidden) return false;
  if (root && root.id === "todaynotes") return state.mode === "panel";
  return state.mode === "show";
}
function stickOn(root) {
  if (!root || noteLanded.size === 0) return;
  const now = Date.now();
  for (const [id, at] of noteLanded) if (at > 0 && now - at >= STICK_MS) noteLanded.delete(id);
  const seen = notesSeen(root);
  for (const el of root.querySelectorAll("[data-note-id]")) {
    const id = el.dataset.noteId;
    let at = noteLanded.get(id);
    if (at === undefined) continue;
    if (at === 0) {
      if (!seen) continue;
      at = now;
      noteLanded.set(id, at);
    }
    // It falls from above the top of the screen: start it its own bottom edge (plus a little) higher than where it lands.
    // Measured before the class goes on, so the drop's own movement is never part of the measure.
    el.style.setProperty("--fall", `${-Math.round(el.getBoundingClientRect().bottom + 40)}px`);
    el.classList.add("stick-on");
    el.style.animationDelay = `-${now - at}ms`;
  }
}
let stackShown = "";
function drawNotes() {
  const now = Date.now();
  const notes = allNotes();
  const show = R.renderNotesShow(notes, now, "left", noteProfiles());
  const onToday = notesOnToday();
  const stack = onToday ? R.renderNotesStack(notes, now, noteProfiles()) : "";
  if ($("notes").innerHTML !== show) { $("notes").innerHTML = show; stickOn($("notes")); }
  const showRight = R.renderNotesShow(notes, now, "right", noteProfiles());
  if ($("notes-right").innerHTML !== showRight) { $("notes-right").innerHTML = showRight; stickOn($("notes-right")); }
  if (stack !== stackShown && state.mode === "panel" && state.view === "calendar") draw();
}
// Where each note was dragged to, by Week or Month and text id, in #pview's own pixels; held in memory only (a reload
// lays them out again). Week and Month keep their own places: the two layouts put today in different spots.
const notePos = new Map();
let noteDrag = null;
function placeTodayNotes() {
  const old = document.getElementById("todaynotes");
  if (old) old.remove();
  stackShown = notesOnToday() ? R.renderNotesStack(allNotes(), Date.now(), noteProfiles()) : "";
  if (!stackShown) return;
  const card = view.querySelector("button.day-today, .mday-today");
  const list = card && (card.querySelector(".evs, .mlist") || card);
  if (!list) { stackShown = ""; return; }
  const layer = document.createElement("div");
  layer.id = "todaynotes";
  layer.innerHTML = stackShown;
  view.appendChild(layer);
  // Laid over today's card a little right of its middle and hanging past its right edge, so the left of the day still
  // shows (mirrored when today is in the last column); one under another, just overlapping; each kept inside the calendar. A dragged note stays where it was put.
  const v = view.getBoundingClientRect();
  const c = card.getBoundingClientRect();
  const l = list.getBoundingClientRect();
  // No wider than a landscape Week card's notes (about 340 px): in portrait today's card is the whole width (2026-12-18).
  const w = Math.round(Math.max(Math.min(c.width * 0.8, 360), 220));
  const maxX = view.clientWidth - w - 6;
  const cardX = c.left - v.left + view.scrollLeft;
  // A wide card (portrait's Week rows) takes the notes at its right end, over dinner, so its events still show.
  const wide = c.width > 2.5 * w;
  let x = Math.min(wide ? cardX + c.width - w * 0.92 : cardX + c.width * 0.42, maxX);
  // Today in the last column (Saturday on Month) leaves no room to hang right, and kept inside the calendar the notes
  // would cover the whole day; hang them past its left edge instead, so the right of the day still shows.
  const flip = x - cardX < c.width * 0.3;
  if (flip) x = cardX + c.width * 0.58 - w;
  let y = l.top - v.top + view.scrollTop;
  // On a wide card the notes start under the day's dinner, which is never hidden (David, 2026-12-02).
  const dinner = wide && card.querySelector(".meals-line");
  if (dinner) y = Math.max(y, dinner.getBoundingClientRect().bottom - v.top + view.scrollTop + 6);
  const notes = [...layer.querySelectorAll(".snote")];
  notes.forEach((el, i) => {
    el.style.width = `${w}px`;
    el.style.setProperty("--tilt", i % 2 ? "1deg" : "-1.2deg");
    el.style.zIndex = String(notes.length - i);
    const at = notePos.get(posKey(el.dataset.noteId));
    const h = el.offsetHeight;
    const px = at ? at.x : x + (i % 2 ? (flip ? -22 : 22) : 0); // a little ragged, as if stuck on by hand
    const py = at ? at.y : y;
    el.style.left = `${clampX(px, w)}px`;
    el.style.top = `${clampY(py, h)}px`;
    if (!at) y += h - 6;
  });
  stickOn(layer);
  const more = layer.querySelector(".snote-more");
  if (more) { more.style.left = `${clampX(x + 12, w)}px`; more.style.top = `${clampY(y + 14, 30)}px`; }
}
function posKey(id) { return `${monthShown() ? "m" : "w"}:${id}`; }
function clampX(x, w) { return Math.max(4, Math.min(x, view.clientWidth - w - 6)); }
function clampY(y, h) { return Math.max(4, Math.min(y, view.clientHeight + view.scrollTop - h - 6)); }
// Drag a note anywhere on the calendar (a touch, or a mouse over Pi Connect). A small move is still a tap, so the x
// still works; a real drag swallows the click it ends with, and never swipes the week.
view.addEventListener("pointerdown", (e) => {
  const el = e.target.closest(".snote");
  if (!el || e.target.closest(".note-x") || !e.isPrimary) return;
  noteDrag = { id: el.dataset.noteId, x0: e.clientX, y0: e.clientY, left: parseFloat(el.style.left) || 0, top: parseFloat(el.style.top) || 0, moved: false };
});
document.addEventListener("pointermove", (e) => {
  if (!noteDrag) return;
  const dx = e.clientX - noteDrag.x0;
  const dy = e.clientY - noteDrag.y0;
  if (!noteDrag.moved && Math.hypot(dx, dy) < 8) return;
  noteDrag.moved = true;
  const el = view.querySelector(`.snote[data-note-id="${CSS.escape(noteDrag.id)}"]`);
  if (!el) return;
  el.classList.add("dragging");
  el.style.zIndex = "20";
  const x = clampX(noteDrag.left + dx, el.offsetWidth);
  const y = clampY(noteDrag.top + dy, el.offsetHeight);
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  notePos.set(posKey(noteDrag.id), { x, y });
});
function endNoteDrag() {
  if (!noteDrag) return;
  if (noteDrag.moved) state.swallowUntil = Date.now() + 400;
  const el = view.querySelector(".snote.dragging");
  if (el) el.classList.remove("dragging");
  noteDrag = null;
}
document.addEventListener("pointerup", endNoteDrag);
document.addEventListener("pointercancel", endNoteDrag);
async function dismissNote(id) {
  const poll = typeof id === "string" && id.startsWith("poll:") ? id.slice(5) : null;
  if (poll) state.polls = state.polls.filter((p) => p.id !== poll);
  else state.notes = state.notes.filter((n) => n.id !== id);
  notePos.delete(`w:${id}`);
  notePos.delete(`m:${id}`);
  drawNotes();
  // A poll's x hides it on this wall only; the Calendar's Polls button brings it back (David, 2026-12-13).
  if (poll) {
    await postJson("/api/room/dismiss", { id: poll });
    await loadPolls();
  }
  else await postJson("/api/texts/dismiss", { id });
}

// Today in history (David, 2026-12-12; live since 2026-12-14). The day's lines come from the Worker, which pulls them
// from Wikipedia and keeps every day it pulled (/api/history; src/history-live.ts). The page asks once per day, and
// again every 15 minutes while it has nothing. With no live lines it shows the bundled, hand-read snapshot, read once
// (a failed read is tried again on the hour); with neither, no card.
const history = { data: null, triedAt: 0, live: null, askedKey: null, askedAt: 0, asking: false };
async function loadHistory() {
  history.triedAt = Date.now();
  try {
    const r = await R.fetchWhole("/history/on-this-day.json", { cache: "no-store" });
    if (r.ok) history.data = await r.json();
  } catch { /* drawn as nothing; tried again later */ }
}
async function loadLiveHistory(key) {
  history.asking = true;
  history.askedKey = key;
  history.askedAt = Date.now();
  try {
    const r = await R.fetchWhole(`/api/history?day=${encodeURIComponent(key)}`, { cache: "no-store" });
    if (r.ok) history.live = { key, ...R.readLiveHistory(await r.json()) };
  } catch { /* the snapshot shows; asked again later */ }
  history.asking = false;
}
// Jokes and quotes take turns with the history line on the same card (David, 2026-12-14). Quotes: the page asks once a
// day, and every 15 minutes while it has none (/api/smiles; src/smiles-live.ts). Jokes: the bundled list below.
const smiles = { live: null, askedKey: null, askedAt: 0, asking: false };
// The jokes are a bundled, hand-picked list (David, 2026-12-14), read once; a failed read is tried again on the hour.
const jokes = { data: null, triedAt: 0 };
async function loadJokes() {
  jokes.triedAt = Date.now();
  try {
    const r = await R.fetchWhole("/jokes/jokes.json", { cache: "no-store" });
    if (r.ok) jokes.data = await r.json();
  } catch { /* no jokes this hour */ }
}
async function loadSmiles(key) {
  smiles.asking = true;
  smiles.askedKey = key;
  smiles.askedAt = Date.now();
  try {
    const r = await R.fetchWhole(`/api/smiles?date=${encodeURIComponent(key)}`, { cache: "no-store" });
    if (r.ok) smiles.live = { key, ...R.readSmiles(await r.json()) };
  } catch { /* asked again later */ }
  smiles.asking = false;
}
function drawHistory() {
  const el = $("history");
  if (!el) return;
  const s = state.settings;
  const on = !s || s.history !== false;
  const jokesOn = !s || s.jokes !== false;
  const quotesOn = !s || s.quotes !== false;
  const now = new Date();
  const key = R.monthDayKey(now, zone());
  const live = history.live && history.live.key === key && history.live.lines.length > 0 ? history.live : null;
  if (on && !history.asking && R.historyAskDue(history.askedKey, history.askedAt, live !== null, key, now.getTime())) void loadLiveHistory(key).then(drawHistory);
  // The hand-read snapshot is read when there are no live lines, or too few to fill the day (2026-12-14).
  if (on && (!live || live.lines.length < R.HISTORY_MIN_LIVE) && !history.data && Date.now() - history.triedAt > 3600000) void loadHistory().then(drawHistory);
  const date = R.dateKey(now, zone());
  // Yesterday's jokes stay up until today's arrive.
  const sm = smiles.live;
  const smHas = sm !== null && sm.key === date && sm.quotes.length > 0;
  if (quotesOn && !smiles.asking && R.historyAskDue(smiles.askedKey, smiles.askedAt, smHas, date, now.getTime())) void loadSmiles(date).then(drawHistory);
  if (jokesOn && !jokes.data && Date.now() - jokes.triedAt > 3600000) void loadJokes().then(drawHistory);
  const cdHtml = countdownsOn() ? R.renderCountdownCorner(state.countdowns, now, zone()) : "";
  const picked = R.pickCornerItem(
    on ? R.historyDayLines(live, history.data, now, zone()) : [],
    jokesOn ? R.jokesForDay(jokes.data, now, zone()) : [],
    quotesOn && sm ? sm.quotes : [],
    now,
    cdHtml ? { html: cdHtml } : null,
  );
  const html = R.renderCorner(picked);
  if (el.innerHTML !== html) el.innerHTML = html;
  el.hidden = html === "";
}

function drawUpcoming() {
  const s = state.settings;
  $("upnext").innerHTML = R.renderUpcomingTimers(state.timers, Date.now()) + R.renderUpcoming(state.reading.data, Date.now(), s
    ? { events: true, meals: true, shown: s.calendarMeals, times: s.mealTimes }
    : { events: true });
}

const ID = /^[0-9a-f]{16}$/;
// What fits on a page of Photos, measured on the wall (David, 2026-11-30: paged, never a scroll bar). The grid is
// columns of at least 9em with a 0.5em gap and the day heading is 2em tall, all read from the real page's size at
// this text size, not guessed. Null when the page has no
// size yet (then everything is one page).
function photosMeasure(items, now) {
  const em = parseFloat(getComputedStyle(view).fontSize);
  const w = view.clientWidth;
  const h = view.clientHeight;
  if (!(em > 0) || !(w > 0) || !(h > 0)) return null;
  const gap = 0.5 * em;
  const cols = Math.max(1, Math.floor((w + gap) / (9 * em + gap)));
  const tileH = (w - (cols - 1) * gap) / cols;
  // The holiday scene in the bottom-right corner (David, 2026-12-08): how far it reaches up into the grid and how many
  // tiles in from the right, so the pages leave that place empty (R.photoPages). Read from where it really is.
  let corner = null;
  const sc = panel.dataset.theme ? $("ptheme-right") : null;
  const a = sc ? sc.getBoundingClientRect() : null;
  if (a && a.width) {
    const v = view.getBoundingClientRect();
    const up = v.top + h - a.top;
    const across = v.left + w - a.left;
    if (up > 0 && across > 0) corner = { h: up, n: Math.ceil(across / (tileH + gap)) };
  }
  // 2 px of room so a rounding error never makes the last row scroll.
  return { cols, capacity: h - 2, tileH, headH: 2 * em, gap, corner };
}
// The Photos screen's state: the items in grid order and the measure. The list draws `state.photoLimit` photos and
// grows by about two screens each time it is scrolled near its end (David, 2026-12-18: endless scroll, no pages).
function photosState() {
  const items = show ? show.items() : [];
  const now = Date.now();
  const measure = photosMeasure(items, now);
  if (!state.photoLimit) state.photoLimit = photosStep(measure);
  return { items, now, measure };
}
// About two screens of photos (at least 24): what the list starts with and adds each time.
function photosStep(m) {
  if (!m) return 24;
  const rows = Math.max(1, Math.ceil(m.capacity / (m.tileH + m.gap)));
  return Math.max(24, 2 * rows * m.cols);
}
// The grid is measured from the real layout, so it is measured again when the layout settles: the first draw can run
// before the wall's font has arrived, and the window can resize (or the screen turn).
// Today's sticky stack is placed over today's card from the same real layout, so it moves with it: a draw while the
// panel is hidden measures nothing, and the note font can arrive after the first draw.
function remeasurePhotos() { if ((state.view === "photos" || (state.view === "calendar" && stackShown)) && state.mode === "panel") draw(); }
if (typeof ResizeObserver === "function") new ResizeObserver(remeasurePhotos).observe(view);
if (document.fonts) {
  if (typeof document.fonts.addEventListener === "function") document.fonts.addEventListener("loadingdone", remeasurePhotos);
  if (document.fonts.ready && typeof document.fonts.ready.then === "function") document.fonts.ready.then(remeasurePhotos);
}
function photosHtml(ph) {
  return R.renderPhotos(ph.items, { limit: state.photoLimit, measure: ph.measure, now: ph.now, weekStart: state.settings.calendar.weekStart });
}
// Near the end of the list (within a screen and a half), draw more. The draw keeps the scroll where it is.
function morePhotos() {
  if (state.view !== "photos" || state.mode !== "panel" || !view.querySelector("[data-photos-more]")) return;
  if (view.scrollTop + view.clientHeight < view.scrollHeight - 1.5 * view.clientHeight) return;
  state.photoLimit += photosStep(photosMeasure(show ? show.items() : [], Date.now()));
  draw();
}
view.addEventListener("scroll", morePhotos, { passive: true });

// Photos from a phone (David, 2026-11-29): the Pi says whether its upload listener is on; the button shows
// only when it is. The sheet reads the address each time it opens, so the code is never stale.
let uploadOn = false;
// A USB stick can add photos too (step 4): the Pi says so in the same answer. Off until it can.
let usbOn = false;
async function loadUploadInfo() {
  try {
    const r = await R.fetchWhole("/api/upload/info", { cache: "no-store" });
    const info = r.ok ? await r.json() : null;
    return info && typeof info === "object" ? info : null;
  } catch {
    return null;
  }
}
// + Add on Photos (David, 2026-11-29): with both ways on it opens a step naming them; with one it goes
// straight there, since a step with one choice is a wasted tap.
function openPhotosAdd() {
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  if (uploadOn && usbOn) { state.photosAdd = true; drawAdd(); }
  else if (uploadOn) void openPhone();
  else if (usbOn) void openUsb();
}
function onPhotosAdd(d) {
  if (d.photosAdd === "close") { state.photosAdd = false; drawAdd(); return; }
  if (d.photosAdd === "phone") { state.photosAdd = false; void openPhone(true); }
  if (d.photosAdd === "usb") { state.photosAdd = false; void openUsb(true); }
}

// From a USB stick (step 4, David 2026-11-29): nothing pops up when a stick goes in; + Add > From a USB stick opens
// a picker of the stick's photos. Every answer the page acts on is checked against the sheet still being this one,
// so a sheet closed mid-way drops what comes back (and an import in progress stops after the photo it is on).
async function usbGet(url) {
  try {
    const r = await R.fetchWhole(url, { cache: "no-store" });
    return { status: r.status, body: r.ok ? await r.json() : null };
  } catch {
    return { status: 0, body: null };
  }
}
const KEY16 = /^[0-9a-f]{16}$/;
async function openUsb(fromStep) {
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  const u = R.newUsbImport(fromStep === true);
  state.usb = u;
  drawAdd();
  await lookForSticks(u);
}
async function lookForSticks(u, keep) {
  u.status = "loading";
  u.note = null;
  drawAdd();
  const r = await usbGet("/api/usb/sticks");
  if (state.usb !== u) return;
  const list = r.body && Array.isArray(r.body.sticks) ? r.body.sticks.filter((k) => k && KEY16.test(k.key) && typeof k.label === "string") : null;
  if (!list) { u.status = "failed"; drawAdd(); return; }
  u.sticks = list;
  if (list.length === 0) { u.status = "none"; drawAdd(); watchForStick(u); return; }
  await readStick(u, list.some((k) => k.key === keep) ? keep : list[0].key);
}
// With no stick in, ask every 2 s while this sheet is open and still says "none" (David, 2026-12-01): putting a
// stick in shows its photos with no tap. Only while the sheet is open, so nothing pops up when a stick goes in.
const USB_WATCH_MS = 2000;
function watchForStick(u) {
  if (u.watching) return;
  u.watching = true;
  const tick = async () => {
    if (state.usb !== u || u.status !== "none") { u.watching = false; return; }
    const r = await usbGet("/api/usb/sticks");
    if (state.usb !== u || u.status !== "none") { u.watching = false; return; }
    const list = r.body && Array.isArray(r.body.sticks) ? r.body.sticks.filter((k) => k && KEY16.test(k.key) && typeof k.label === "string") : null;
    if (list && list.length) { u.watching = false; u.sticks = list; await readStick(u, list[0].key); return; }
    setTimeout(tick, USB_WATCH_MS);
  };
  setTimeout(tick, USB_WATCH_MS);
}
async function readStick(u, key) {
  u.stick = key;
  u.status = "reading";
  u.photos = [];
  u.page = 0;
  u.picked = [];
  u.marks = {};
  u.note = null;
  drawAdd();
  const r = await usbGet(`/api/usb/photos?stick=${key}`);
  if (state.usb !== u || u.stick !== key) return;
  const photos = r.body && Array.isArray(r.body.photos) ? r.body.photos.filter((p) => p && KEY16.test(p.id)) : null;
  if (r.status === 404) { await lookForSticks(u); return; }
  if (!photos) { u.status = "failed"; drawAdd(); return; }
  u.photos = photos.map((p) => ({ id: p.id, at: typeof p.at === "number" ? p.at : 0, added: p.added === true }));
  u.status = photos.length ? "ready" : "empty";
  drawAdd();
}
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
// One photo per request, so the button counts them; a busy wall (a phone upload converting) is waited for.
async function importPicked(u) {
  const ids = u.picked.slice();
  if (!ids.length || u.busy) return;
  u.busy = { done: 0, total: ids.length };
  u.note = null;
  drawAdd();
  let ok = 0;
  let bad = 0;
  let already = 0;
  let stop = null;
  const setAdded = (id) => { const p = u.photos.find((x) => x.id === id); if (p) p.added = true; u.picked = u.picked.filter((x) => x !== id); };
  for (const id of ids) {
    let reason = null;
    for (let tries = 0; ; tries++) {
      let r;
      try {
        r = await R.fetchWhole("/api/usb/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stick: u.stick, id }) });
      } catch {
        r = null;
      }
      if (state.usb !== u) return;
      if (r && r.status === 503 && tries < 60) { await sleepMs(1000); if (state.usb !== u) return; continue; }
      reason = r && r.ok ? null : r ? r.status : 0;
      break;
    }
    if (reason === null) { ok++; u.marks[id] = "done"; setAdded(id); }
    // Already on the wall (an old listing, or added from another sheet): not a failure; it is marked so.
    else if (reason === 409) { already++; setAdded(id); }
    else if (reason === 507) { stop = "There is no more room for photos. Nothing more was added."; break; }
    else if (reason === 404) { stop = "The USB stick was taken out. Put it back to add the rest."; break; }
    else { bad++; u.marks[id] = "bad"; }
    u.busy.done = ok + bad + already;
    // A long import is the wall working, not the wall left alone: it must not time out to the calendar mid-way.
    state.lastInput = Date.now();
    drawAdd();
  }
  u.busy = null;
  if (ok > 0 && show && show.refresh) show.refresh().then(() => { if (state.view === "photos" && state.mode === "panel" && !state.usb) draw(); }, () => {});
  const was = already === 0 ? "" : already === 1 ? " 1 was already here." : ` ${already} were already here.`;
  if (!stop && bad === 0) {
    closeUsb();
    toast(ok === 0 ? "Those photos are already here." : `Added ${ok === 1 ? "1 photo" : `${ok} photos`}.${was}`);
    return;
  }
  const added = `${ok === 1 ? "Added 1 photo." : ok > 1 ? `Added ${ok} photos.` : ""}${was}`.trim();
  const why = stop || `${bad === 1 ? "1 photo" : `${bad} photos`} could not be read. Tap them to try again, or Close.`;
  u.picked = stop ? u.picked : ids.filter((id) => u.marks[id] === "bad");
  u.note = { bad: true, text: `${added} ${why}`.trim() };
  drawAdd();
}
function onUsb(d) {
  const u = state.usb;
  if (d.usb === "close") { closeUsb(); return; }
  if (d.usb === "back" && u.back) { state.usb = null; state.photosAdd = true; drawAdd(); return; }
  if (u.busy) return;
  if (d.usb === "again") { void lookForSticks(u, u.stick); return; }
  if (d.usbStick && d.usbStick !== u.stick) { void readStick(u, d.usbStick); return; }
  if (d.usbPhoto) {
    const id = d.usbPhoto;
    // Already on the wall: refused, and the sheet says why (David, 2026-12-01).
    if (u.photos.some((p) => p.id === id && p.added)) { u.note = { bad: false, text: "That photo is already here." }; drawAdd(); return; }
    if (u.note && !u.note.bad) u.note = null;
    u.picked = u.picked.includes(id) ? u.picked.filter((x) => x !== id) : [...u.picked, id];
    if (u.marks[id] === "bad") delete u.marks[id];
    drawAdd();
    return;
  }
  if (d.usb === "all") { u.picked = u.photos.filter((p) => !p.added && u.marks[p.id] !== "done").map((p) => p.id); u.note = null; drawAdd(); return; }
  if (d.usb === "none") { u.picked = []; drawAdd(); return; }
  if (d.usb === "prev" || d.usb === "next") { u.page = Math.max(0, u.page + (d.usb === "next" ? 1 : -1)); drawAdd(); return; }
  if (d.usb === "add") void importPicked(u);
}
function closeUsb() {
  state.usb = null;
  drawAdd();
}
async function openPhone(fromStep) {
  // The button keeps the browser's focus ring once the sheet closes; let go of it (same look before and after).
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  const p = R.newPhoneUpload();
  if (fromStep === true) p.back = true;
  state.phone = p;
  drawAdd();
  const info = await loadUploadInfo();
  if (state.phone !== p) return;
  if (!info) p.status = "failed";
  else if (info.on !== true) { p.status = "off"; uploadOn = false; }
  else if (!info.url) p.status = "nonet";
  else { p.status = "ready"; p.url = info.url; p.qr = info.qr; p.wifi = typeof info.wifi === "string" ? info.wifi : null; }
  drawAdd();
}
// Uploads can be turned on or off while the page is open (the server restarts; the page does not
// reload): ask again each time Photos opens, so the button follows without a reload.
async function refreshUploads() {
  const info = await loadUploadInfo();
  if (!info) return;
  const on = info.on === true;
  const usb = info.usb === true;
  if (on !== uploadOn || usb !== usbOn) {
    uploadOn = on;
    usbOn = usb;
    if (state.view === "photos" && state.mode === "panel" && !state.phone && !state.photosAdd && !state.usb) draw();
  }
}
// Back from the phone sheet returns to the "Add photos" step it came from.
function backPhone() {
  state.phone = null;
  state.photosAdd = true;
  drawAdd();
}
function closePhone() {
  state.phone = null;
  drawAdd();
  // Photos added while the sheet was open show now, not within 10 minutes.
  if (show && show.refresh) show.refresh().then(() => { if (state.view === "photos" && state.mode === "panel") draw(); }, () => {});
}

function localNow() {
  const tz = zone();
  let parts;
  try {
    parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  } catch {
    parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  }
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return { today: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

function drawAdd() {
  drawTimerRail();
  const sheet = $("sheet");
  if (state.ding) { sheet.hidden = false; sheet.innerHTML = R.renderDoorbell(state.ding, zone(), `${RING}/ding/${state.ding.id}.jpg`); return; }
  if (state.pollSheet) { sheet.hidden = false; sheet.innerHTML = R.renderPollSheet(state.polls.find((p) => p.id === state.pollSheet.id) || null, state.pollSheet, Date.now()); return; }
  if (state.timers.done.length) { sheet.hidden = false; sheet.innerHTML = R.renderTimerDone(state.timers); return; }
  if (state.playingSheet) { sheet.hidden = false; sheet.innerHTML = R.renderPlayingSheet(state.viewer, volumeNow(), state.playingSheet); return; }
  if (state.timerSheet) { sheet.hidden = false; sheet.innerHTML = R.renderTimersSheet(state.timers, state.timerSheet.pick, Date.now(), state.timerSheet.name); return; }
  if (state.wifi) { sheet.hidden = false; sheet.innerHTML = R.renderWifi(state.wifi); return; }
  if (state.home) { sheet.hidden = false; sheet.innerHTML = R.renderHome(state.home); return; }
  if (state.calTime) { sheet.hidden = false; sheet.innerHTML = R.renderCalendarTime(state.calTime, state.settings && state.settings.sleep); return; }
  if (state.pollsQr) { sheet.hidden = false; sheet.innerHTML = R.renderPollsQr(state.pollsQr); return; }
  if (state.guideSheet) { sheet.hidden = false; drawGuide(sheet); return; }
  if (state.cdSheet) { sheet.hidden = false; sheet.innerHTML = R.renderCountdownsSheet(state.countdowns, new Date(), zone(), state.cdSheet.qr, state.cdSheet.dayId); return; }
  if (state.phone) { sheet.hidden = false; sheet.innerHTML = R.renderPhoneUpload(state.phone); return; }
  if (state.usb) { sheet.hidden = false; sheet.innerHTML = R.renderUsbImport(state.usb); return; }
  if (state.photosAdd) { sheet.hidden = false; sheet.innerHTML = R.renderPhotosAdd({ phone: uploadOn, usb: usbOn }); return; }
  if (state.gridDelete) { const g = state.gridDelete; sheet.hidden = false; sheet.innerHTML = R.renderPhotoDelete({ item: g.item, now: Date.now(), busy: g.busy, error: g.error, grid: true }); return; }
  sheet.hidden = !state.add && !state.day && !state.meal;
  const d = state.reading.data;
  const names = d && d.profiles && Array.isArray(d.profiles.items) ? d.profiles.items.map((p) => p && p.label).filter((n) => typeof n === "string") : [];
  if (state.add) {
    state.add.noFind = placesOff;
    if (state.add.mine === undefined) { state.add.mine = []; void loadMine(state.add); }
  }
  const wrote = sheet.querySelector("[data-meal-text]");
  const scrolled = wrote ? wrote.scrollTop : 0;
  sheet.innerHTML = state.add ? R.renderAdd(state.add, zone(), names) : state.meal ? R.renderMealSheet(state.meal, names, state.links, state.settings.textSize, state.linksAdd) : R.renderDay(state.day, zone());
  if (!state.add && !state.meal && state.day) pageList(sheet, state.day, () => { sheet.innerHTML = R.renderDay(state.day, zone()); });
  keepCaretSeen(sheet.querySelector("[data-meal-text]"), scrolled);
}

/** The Instructions page is drawn again on every key: its box stays where it was, moved only as far as the cursor needs. */
function keepCaretSeen(box, scrolled) {
  if (!box) return;
  box.scrollTop = scrolled;
  const at = box.querySelector(".caret").getBoundingClientRect();
  const b = box.getBoundingClientRect();
  const room = at.height / 2;
  if (at.top < b.top + room) box.scrollTop -= b.top + room - at.top;
  else if (at.bottom > b.bottom - room) box.scrollTop += at.bottom - (b.bottom - room);
}

/** A tap in the instructions puts the cursor there. A tap under the last line puts it at the end. */
function placeCaret(box, event) {
  const f = state.meal && state.meal.form;
  if (!f || state.meal.busy || state.meal.step !== "text") return;
  const hit = document.caretRangeFromPoint ? document.caretRangeFromPoint(event.clientX, event.clientY) : null;
  if (!hit || !box.contains(hit.startContainer)) return;
  const upTo = document.createRange();
  upTo.selectNodeContents(box);
  upTo.setEnd(hit.startContainer, hit.startOffset);
  f.caret = Math.min(upTo.toString().length, f.values.text.length);
  drawAdd();
}

/** One key on the Instructions page. */
function typeMealText(meal, key, shift) {
  const f = meal.form;
  const now = R.editText(f, key, shift);
  f.values = { ...f.values, text: now.text };
  f.caret = now.caret;
  f.textShift = now.text === "";
  meal.error = null;
}

/**
 * The day sheet's list, split into pages that fit (David, 2026-12-02): renderDay draws every row once, with the
 * page bar, when the pages are not known; this measures the rows and the room left for them, sets the pages and
 * draws again at the page holding the event last opened. A list that fits is one page, with no bar.
 */
function pageList(sheet, day, put) {
  const list = sheet.querySelector(".day-list[data-measure]");
  const box = sheet.querySelector(".sheet");
  if (!list || !box) return;
  const gap = parseFloat(getComputedStyle(list).rowGap) || 0;
  const heights = [...list.children].map((li) => li.getBoundingClientRect().height + gap);
  // Everything fits with the bar there: one page. Else the sheet is at its tallest, and the room is what is left of it.
  let room = box.scrollHeight <= box.clientHeight ? Infinity : box.clientHeight - (box.scrollHeight - list.getBoundingClientRect().height) + gap;
  for (let tries = 0; tries < 12; tries++) {
    day.pages = R.dayPages(heights, room);
    day.page = typeof day.from === "number" ? R.dayPageOf(day.pages, day.from) : Math.min(day.page | 0, day.pages.length - 1);
    put();
    const now = sheet.querySelector(".sheet");
    if (!now || now.scrollHeight <= now.clientHeight) return;
    room -= 8; // Rounding left the page a little over: take a row less where it is tight.
  }
}

// Home (Settings, Display; David 2026-11-28): type a town, pick it, Save. One request at a time; an answer
// for a sheet that was closed or moved on is dropped.
function openHome() { state.home = R.newHome(state.settings && state.settings.home); drawAdd(); }
async function homeSearch(h) {
  if (h.text.trim().length < 2) return;
  h.step = "pick"; h.status = "loading"; h.results = null; h.reason = null;
  const asked = h.text;
  drawAdd();
  const answer = await postJson("/api/home/search", { q: asked.trim() });
  if (state.home !== h || h.step !== "pick" || h.text !== asked) return;
  Object.assign(h, R.homeResults(answer));
  drawAdd();
}
async function homeSave(h) {
  if (!h.pick || h.busy) return;
  h.busy = true; h.reason = null;
  drawAdd();
  let ok = false;
  try {
    const r = await R.fetchWhole("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ home: { name: h.pick.name, lat: h.pick.lat, lon: h.pick.lon } }) });
    if (r.ok) {
      const body = await r.json();
      state.settings = body.settings;
      state.persistent = body.persistent === true;
      ok = true;
    }
  } catch {
    ok = false;
  }
  if (state.home !== h) return;
  if (!ok) { h.busy = false; h.reason = "not_saved"; drawAdd(); return; }
  state.home = null;
  drawAdd();
  draw();
  toast("Home saved.");
}
function onHome(d) {
  const h = state.home;
  if (!h) return;
  if (d.home === "close") { state.home = null; drawAdd(); return; }
  if (h.busy) return;
  if (d.home === "back") { if (h.step === "confirm") h.step = "pick"; else { h.step = "type"; h.results = null; h.status = "idle"; } h.reason = null; }
  else if (d.home === "search") { void homeSearch(h); return; }
  else if (d.home === "save") { void homeSave(h); return; }
  else if (d.homePick !== undefined) {
    const i = Number(d.homePick);
    if (h.step === "pick" && h.status === "ok" && Number.isInteger(i) && h.results[i]) { h.pick = h.results[i]; h.step = "confirm"; }
  }
  else if (h.step === "type" && d.keyAct === "shift") h.shift = !h.shift;
  else if (h.step === "type" && (d.key || d.keyAct)) {
    h.text = R.typeKey(h.text, d.keyAct || d.key, h.shift).slice(0, 60);
    if (d.key) h.shift = false;
    else if (d.keyAct === "back" && h.text === "") h.shift = true;
  }
  drawAdd();
}

// Wi-Fi (Settings > Display, src/wifi.ts). `wifiInfo` is the server's {available, current, busy}, or null when the
// wall has no Wi-Fi settings (MANTEL_WIFI off): then Settings shows no Wi-Fi line. The sheet's password lives only
// in `state.wifi.text`, goes out only in the join's body, and is dropped when the sheet closes.
let wifiInfo = null;
async function refreshWifi() {
  let info = null;
  try {
    const r = await R.fetchWhole("/api/wifi", { cache: "no-store" });
    // Read the body even on a 404 (Wi-Fi off), so the request finishes.
    const body = await r.json().catch(() => null);
    if (r.ok) info = body;
  } catch {
    info = null;
  }
  const next = info && typeof info === "object" ? info : null;
  if (JSON.stringify(next) !== JSON.stringify(wifiInfo)) {
    wifiInfo = next;
    if (state.view === "settings") draw();
  }
}
function openWifi() {
  if (!wifiInfo || wifiInfo.available === false) return;
  state.wifi = R.newWifi(wifiInfo.current);
  drawAdd();
  void wifiScan(state.wifi);
}
async function wifiScan(w) {
  w.step = "list"; w.status = "loading"; w.reason = null; w.pick = null; w.text = ""; w.result = null;
  drawAdd();
  let answer;
  try {
    answer = await (await R.fetchWhole("/api/wifi/networks", { cache: "no-store" })).json();
  } catch {
    answer = { ok: false, reason: "unavailable" };
  }
  if (state.wifi !== w || w.step !== "list") return;
  Object.assign(w, R.wifiResults(answer));
  const on = w.networks.find((n) => n.current);
  if (on) w.current = on.ssid;
  drawAdd();
}
async function wifiJoin(w) {
  if (!R.wifiCanJoin(w) || w.step !== "password") return;
  w.step = "joining";
  drawAdd();
  const result = await postJson("/api/wifi/join", { ssid: w.pick.ssid, password: w.pick.secure && !w.pick.saved ? w.text : "" });
  const ok = result && result.ok === true && typeof result.current === "string";
  w.result = ok ? { ok: true, current: result.current }
    : {
      ok: false,
      reason: reasonOf(result),
      back: result && typeof result.back === "string" ? result.back : null,
      tried: !!result && result.tried === true,
      previous: result && typeof result.previous === "string" ? result.previous : null,
    };
  // A wrong password stays to be fixed; anything else starts clean.
  if (ok || w.result.reason !== "wrong_password") w.text = "";
  // Refused before trying: the wall is where it was. Tried: wherever the undo left it (the Settings line reads it again).
  if (ok) w.current = result.current;
  else if (w.result.tried) w.current = w.result.back;
  void refreshWifi();
  if (state.wifi !== w) { if (ok) toast(`Now on ${result.current}.`); return; }
  w.step = "done";
  drawAdd();
}
function closeWifi() {
  if (!state.wifi || state.wifi.step === "joining") return;
  state.wifi = null;
  drawAdd();
  void refreshWifi();
}
function onWifi(d) {
  const w = state.wifi;
  if (!w || w.step === "joining") return;
  if (d.wifi === "close") { closeWifi(); return; }
  if (d.wifi === "list") { void wifiScan(w); return; }
  if (w.step === "list" && w.status === "ok") {
    const pages = Math.ceil(w.networks.length / R.WIFI_PAGE);
    if (d.wifi === "prev" && w.page > 0) w.page -= 1;
    else if (d.wifi === "next" && w.page < pages - 1) w.page += 1;
    else if (d.wifiPick !== undefined) {
      const n = w.networks[Number(d.wifiPick)];
      if (!n || n.current || n.enterprise) return;
      w.pick = n; w.text = ""; w.show = false; w.shift = false; w.sym = false;
      // A saved network joins with the password the Pi already has; only a new secured one asks for it.
      if (n.secure && !n.saved) w.step = "password";
      else { w.step = "password"; void wifiJoin(w); return; }
    }
  } else if (w.step === "password") {
    if (d.wifi === "back") { w.step = "list"; w.pick = null; w.text = ""; }
    else if (d.wifi === "join") { void wifiJoin(w); return; }
    else if (d.wifiShow) w.show = d.wifiShow === "on";
    else if (d.keyAct === "shift") w.shift = !w.shift;
    else if (d.keyAct === "sym") { w.sym = !w.sym; w.shift = false; }
    else if (d.key || d.keyAct) {
      w.text = R.typeKey(w.text, d.keyAct || d.key, w.shift && !w.sym).slice(0, 64);
      if (d.key) w.shift = false;
    }
  } else if (w.step === "done") {
    if (d.wifi === "retry") {
      // A saved network the router turned away by its password: ask for the password this time.
      if (w.pick.saved && w.result && w.result.reason === "wrong_password") w.pick = { ...w.pick, saved: false };
      w.step = "password"; w.result = null;
      if (!w.pick.secure || w.pick.saved) { void wifiJoin(w); return; }
    }
  }
  drawAdd();
}

// ---- Home: thermostats and lights (David, 2026-12-02) ----
// Read when the House screen opens and once a minute while it is open; otherwise once every 30 minutes, only to
// know whether to show the rail button (a feature not set up shows no control). The Worker also caps reads.
// A switch, a set point, Eco or a fan timer applies on one tap (David: "Direct tap, no preview"). The control
// shows the new state at once and holds it while the request is out; taps made meanwhile go as one follow-up.
const house = { read: null, pending: null, sending: false, timer: 0, setUp: false, open: null };
const HOUSE_FAIL = {
  offline: "That one is offline, so nothing changed.",
  eco: "Eco is on. Turn Eco off first.",
  off: "The thermostat is off. Pick a mode first.",
  no_fan: "This thermostat can't run its fan from here.",
  rate_limited: "Too many changes just now. Try again in a minute.",
  busy: "The lights have reached today's limit. They come back tomorrow.",
  lapsed: "Tuya's free plan has ended, so nothing changed. Renew it on the Tuya site.",
  quota: "Tuya's free plan has used up this month's calls, so nothing changed.",
  signed_out: "That is signed out. Set it up again on the setup page.",
};
const houseFailText = (reason) => HOUSE_FAIL[reason] || "That change didn't reach the device. Nothing changed.";

function drawHouseRail() {
  const btn = document.querySelector('#rail button[data-view="house"]');
  if (btn) btn.hidden = !house.setUp || !R.sectionShown(state.settings, "house");
  fitRail();
}

/**
 * The rail never scrolls: when its buttons and the art do not all fit (Large text with House and a running Timer, 2026-12-07),
 * the art gives way. It is decoration; every button stays.
 */
function fitRail() {
  const rail = $("rail");
  const art = $("rail-theme");
  if (!rail || !art) return;
  art.hidden = false;
  if (rail.scrollHeight > rail.clientHeight + 1) art.hidden = true;
}

async function loadHouse() {
  // House off in Settings: no read at all, and no button.
  if (!R.sectionShown(state.settings, "house")) return;
  let r;
  try {
    r = await getJson("/api/control");
  } catch {
    r = { ok: false, reason: "unavailable" };
  }
  // Turned off while the read was out: it counts for nothing.
  if (!R.sectionShown(state.settings, "house")) return;
  // A failed read keeps the button as it was: a passing failure must not hide the screen being used.
  if (r && r.ok === true) house.setUp = R.houseSetUp(r);
  else if (r && r.reason === "not_configured") house.setUp = false;
  house.read = r;
  drawHouseRail();
  if (state.view === "house" && state.mode === "panel") draw();
}

function houseItem(key) {
  const d = house.read && house.read.ok && house.read.data;
  if (!d) return null;
  return d.nest.thermostats.find((t) => t.key === key) || d.lights.devices.find((x) => x.key === key) || null;
}

function houseReplace(item) {
  const d = house.read && house.read.ok && house.read.data;
  if (!d) return;
  d.nest.thermostats = d.nest.thermostats.map((t) => (t.key === item.key ? item : t));
  d.lights.devices = d.lights.devices.map((x) => (x.key === item.key ? item : x));
}

async function sendHouse() {
  const p = house.pending;
  if (!p || house.sending) return;
  house.sending = true;
  const light = typeof p.on === "boolean";
  const body = light ? { key: p.key, on: p.on }
    : p.mode ? { key: p.key, mode: p.mode }
    : typeof p.eco === "boolean" ? { key: p.key, eco: p.eco }
    : p.fan !== undefined ? { key: p.key, fan: p.fan }
    : { key: p.key, ...(p.heat !== undefined ? { heat: p.heat } : {}), ...(p.cool !== undefined ? { cool: p.cool } : {}) };
  const r = await postJson(light ? "/api/control/switch" : "/api/control/thermostat", body);
  house.sending = false;
  // Taps that came in while this was out are a newer change: send that one next.
  const newer = house.pending !== p;
  if (r && r.ok === true) houseReplace(light ? r.light : r.thermostat);
  else toast(houseFailText(reasonOf(r)));
  if (!newer) house.pending = null;
  if (state.view === "house") draw();
  if (newer && house.pending) void sendHouse();
}

function onHouse(d) {
  if (d.houseRetry !== undefined) { house.read = null; draw(); void loadHouse(); return; }
  const key = d.houseKey;
  // More and Less on a thermostat: one card open at a time; nothing is sent.
  if (d.houseMore) { house.open = d.houseMore === "open" ? key : null; draw(); return; }
  const item = key && houseItem(key);
  if (!item) return;
  // One change at a time: a tap on another device waits for the one being sent.
  if (house.pending && house.pending.key !== key) return;
  if (d.houseLight) {
    const on = d.houseLight === "on";
    if ((house.pending ? house.pending.on : item.on) === on) return;
    house.pending = { key, on };
    draw();
    void sendHouse();
    return;
  }
  if (d.houseMode) {
    if (d.houseMode === (house.pending && house.pending.mode ? house.pending.mode : item.mode)) return;
    house.pending = { key, mode: d.houseMode };
    draw();
    void sendHouse();
    return;
  }
  if (d.houseEco) {
    const on = d.houseEco === "on";
    if (on === (house.pending && typeof house.pending.eco === "boolean" ? house.pending.eco : item.eco)) return;
    if (house.pending) return;
    house.pending = { key, eco: on };
    draw();
    void sendHouse();
    return;
  }
  if (d.houseFan !== undefined) {
    const fan = Number(d.houseFan);
    if (![0, 15, 30, 60].includes(fan) || house.pending) return;
    house.pending = { key, fan };
    draw();
    void sendHouse();
    return;
  }
  if (d.houseSet === "heat" || d.houseSet === "cool") {
    const to = Number(d.houseTo);
    if (!Number.isFinite(to)) return;
    // A run of + taps builds on the set point being sent; anything else being sent for this thermostat waits.
    if (house.pending && (house.pending.mode || house.pending.eco !== undefined || house.pending.fan !== undefined)) return;
    const base = house.pending && house.pending.key === key ? house.pending : { key };
    house.pending = { ...base, [d.houseSet]: to };
    draw();
    // Sent at once, like a switch (David, 2026-12-02: a wait reads as broken). Taps that land while it is out
    // become one follow-up change, so a run of taps on + is at most two commands.
    void sendHouse();
  }
}

/**
 * The guest Wi-Fi code beside the lights, always there (David, 2026-12-28: "a good place, not on calendar, to permanently
 * have guest wifi"). Asked for while House is open, forgotten when it is left. What is shown stays through a failed read.
 */
async function loadHouseWifi() {
  if (!state.guide || !state.guide.wifi) { house.wifi = null; return; }
  const visit = house.timer;
  let r = null;
  try { r = await getJson("/api/guide/wifi"); } catch { r = null; }
  if (house.timer !== visit) return;
  const next = r && r.state === "ok" ? { status: "ready", name: r.name, qr: r.qr } : r && r.state === "not_set" ? null : house.wifi && house.wifi.status === "ready" ? house.wifi : { status: "failed" };
  if (JSON.stringify(next) === JSON.stringify(house.wifi)) return;
  house.wifi = next;
  if (state.view === "house" && state.mode === "panel") draw();
}

function startHouse() {
  clearInterval(house.timer);
  house.open = null;
  house.timer = setInterval(() => { if (state.view === "house" && state.mode === "panel") { void loadHouse(); void loadHouseWifi(); } else stopHouse(); }, 60000);
  house.wifi = state.guide && state.guide.wifi ? { status: "loading" } : null;
  void loadHouse();
  void loadHouseWifi();
}
function stopHouse() {
  clearInterval(house.timer);
  house.timer = 0;
  house.wifi = null;
}

// ---- Daily word (David, 2026-12-12/13) ----
// The server keeps the games and the day's word (src/word-game.ts); the page sends guesses and shows the marks.
const WORD_IDLE_MS = 5 * 60_000;

function openWord() {
  state.appsOpen = "word";
  state.word = { player: null, game: null, typing: "", board: state.word.board, note: null, busy: false };
  draw();
  void loadWord();
}

/** Leaving the game forgets who was playing, so the next person never lands on someone else's board. */
function leaveWord() {
  state.word = { player: null, game: null, typing: "", board: state.word.board, note: null, busy: false };
}

async function loadWord() {
  const who = state.word.player;
  let r = null;
  try {
    r = await getJson(who === null ? "/api/word" : `/api/word?player=${encodeURIComponent(who)}`);
  } catch {
    r = null;
  }
  if (state.word.player !== who) return;
  if (r && r.ok) {
    state.word.board = r.board || null;
    state.word.game = r.game || null;
    state.word.note = null;
  } else if (who !== null) state.word.note = "unavailable";
  if (state.view === "apps" && state.appsOpen === "word") draw();
}

function pickWordPlayer(name) {
  if (typeof name !== "string" || !name) return;
  state.word.player = name;
  state.word.game = null;
  state.word.typing = "";
  state.word.note = null;
  draw();
  void loadWord();
}

function wordKey(k) {
  const w = state.word;
  if (!w.game || w.game.done || w.busy) return;
  if (k === "back") { w.typing = w.typing.slice(0, -1); w.note = null; draw(); return; }
  if (k === "check") { void checkWord(); return; }
  if (/^[a-z]$/.test(k) && w.typing.length < R.WORD_LEN) { w.typing += k; w.note = null; draw(); }
}

async function checkWord() {
  const w = state.word;
  if (w.typing.length < R.WORD_LEN) { w.note = "short"; draw(); return; }
  const who = w.player;
  w.busy = true;
  draw();
  const r = await postJson("/api/word/guess", { player: who, word: w.typing });
  if (state.word !== w || w.player !== who) return;
  w.busy = false;
  if (r && r.board) w.board = r.board;
  if (r && r.view) w.game = r.view;
  if (r && r.ok) { w.typing = ""; w.note = null; }
  else w.note = r && typeof r.reason === "string" ? r.reason : "unavailable";
  // A word that isn't in the list stays typed, so one letter can be changed.
  if (state.view === "apps" && state.appsOpen === "word") draw();
}

// ---- Lightkeeper (the games thread, David 2026-12-14) ----
// The rules and the drawing are public/sky-game.mjs; the page keeps one canvas while the game is open, runs it at
// about 30 frames a second only while it is being played and seen, and stops drawing whenever the game is hidden,
// the wall is asleep or on photos, or a ring, a timer's alarm, the Timers sheet or the viewer is on top. A game
// stopped that way stays paused until a tap. High scores are kept by the Pi server (src/arcade-scores.ts).
const SKY_FRAME_MS = 33;
const sky = { game: null, preview: null, canvas: null, ctx: null, backdrop: null, size: "", h: 900, timer: 0, raf: 0, last: 0, card: null };

function skyPick() {
  return { phase: "pick", player: null, board: state.sky.board, paused: false, result: null, note: null };
}

function openSky() {
  stopSky();
  sky.game = null;
  state.appsOpen = "sky";
  state.sky = skyPick();
  draw();
  void loadSkyBoard();
}

/** Leaving ends the game (an unfinished game keeps no score) and forgets who was playing. */
function leaveSky() {
  stopSky();
  sky.game = null;
  sky.canvas = null;
  state.sky = skyPick();
}

async function loadSkyBoard() {
  let r = null;
  try {
    r = await getJson("/api/arcade?game=sky");
  } catch {
    r = null;
  }
  if (r && r.ok && Array.isArray(r.board)) state.sky.board = r.board;
  if (state.view === "apps" && state.appsOpen === "sky") drawSky();
}

/** The game is on screen and nothing covers it. */
function skyShowing() {
  return state.view === "apps" && state.appsOpen === "sky" && state.mode === "panel" && !document.hidden && !state.ding && !state.timers.done.length && !state.timerSheet && !viewerUp();
}

/** Puts the canvas in the view once, and after that only the card over it changes. */
function drawSky() {
  let root = view.querySelector(".sky");
  if (!root || !sky.canvas || !root.contains(sky.canvas)) {
    view.innerHTML = R.renderSkyShell();
    root = view.querySelector(".sky");
    sky.canvas = root.querySelector("canvas");
    sky.ctx = sky.canvas.getContext("2d");
    sky.size = "";
    sky.card = null;
    sky.canvas.addEventListener("pointerdown", onSkyPointer);
  }
  fitSky();
  skyCard();
  paintSky();
  runSky();
}

function skyCard() {
  const root = view.querySelector(".sky");
  if (!root) return;
  const html = R.renderSkyCard(R.personChoices(state.reading.data), state.sky);
  if (html === sky.card) return;
  root.querySelector(".sky-card-layer").innerHTML = html;
  sky.card = html;
}

/** Sizes the canvas to its box (device pixels) and paints the still backdrop again when that changes. */
function fitSky() {
  const r = sky.canvas.getBoundingClientRect();
  if (r.width < 10 || r.height < 10) return;
  const dpr = window.devicePixelRatio || 1;
  const key = `${Math.round(r.width)}x${Math.round(r.height)}@${dpr}`;
  if (key === sky.size) return;
  sky.size = key;
  sky.canvas.width = Math.round(r.width * dpr);
  sky.canvas.height = Math.round(r.height * dpr);
  sky.h = (Sky.W * r.height) / r.width;
  sky.preview = Sky.newGame(sky.h, 1);
  const h = sky.game ? sky.game.h : sky.preview.h;
  const b = document.createElement("canvas");
  b.width = sky.canvas.width;
  b.height = sky.canvas.height;
  const bctx = b.getContext("2d");
  bctx.setTransform(b.width / Sky.W, 0, 0, b.height / h, 0, 0);
  Sky.paintBackdrop(bctx, h);
  sky.backdrop = b;
}

function paintSky() {
  if (!sky.canvas || !sky.ctx) return;
  const g = sky.game || sky.preview;
  if (!g) return;
  sky.ctx.setTransform(sky.canvas.width / Sky.W, 0, 0, sky.canvas.height / g.h, 0, 0);
  Sky.drawSky(sky.ctx, g, sky.backdrop);
  // What a check can read without the canvas's pixels.
  const root = sky.canvas.parentElement;
  if (root && sky.game) {
    const d = root.dataset;
    const put = (k, v) => { if (d[k] !== String(v)) d[k] = String(v); };
    put("score", g.score); put("wave", g.wave); put("light", Math.floor(g.light)); put("shields", g.shields.length); put("houses", Sky.housesUp(g)); put("phase", g.phase);
  }
}

function runSky() {
  if (sky.timer || sky.raf || !sky.game || state.sky.phase !== "play" || state.sky.paused) return;
  if (!skyShowing()) { pauseSky(); return; }
  sky.last = performance.now();
  sky.timer = setTimeout(nextSkyFrame, SKY_FRAME_MS);
}
function nextSkyFrame() {
  sky.timer = 0;
  sky.raf = requestAnimationFrame(skyFrame);
}
function stopSky() {
  clearTimeout(sky.timer);
  cancelAnimationFrame(sky.raf);
  sky.timer = 0;
  sky.raf = 0;
}
function pauseSky() {
  stopSky();
  if (!sky.game || state.sky.phase !== "play") return;
  sky.game.paused = true;
  state.sky.paused = true;
  if (skyShowing()) skyCard();
}

function skyFrame(now) {
  sky.raf = 0;
  if (!sky.game || state.sky.phase !== "play" || state.sky.paused) return;
  if (!skyShowing()) { pauseSky(); return; }
  const t = typeof now === "number" ? now : performance.now();
  Sky.step(sky.game, t - sky.last);
  sky.last = t;
  paintSky();
  if (sky.game.phase === "over") { void skyOver(); return; }
  sky.timer = setTimeout(nextSkyFrame, SKY_FRAME_MS);
}

function onSkyPointer(e) {
  if (!e.isPrimary && e.pointerType === "mouse") return;
  e.preventDefault();
  if (!sky.game || state.sky.phase !== "play") return;
  const r = sky.canvas.getBoundingClientRect();
  const x = ((e.clientX - r.left) / r.width) * Sky.W;
  const y = ((e.clientY - r.top) / r.height) * sky.game.h;
  if (Sky.tap(sky.game, x, y) === "resumed") { resumeSky(); return; }
  if (!sky.timer && !sky.raf) paintSky();
}

function resumeSky() {
  if (!sky.game || state.sky.phase !== "play") return;
  sky.game.paused = false;
  state.sky.paused = false;
  skyCard();
  runSky();
}

function startSky() {
  if (!state.sky.player) return;
  stopSky();
  if (!sky.canvas) { drawSky(); }
  sky.game = Sky.newGame(sky.h);
  // The backdrop was painted for the preview's height; the new game has the same.
  state.sky = { ...state.sky, phase: "play", paused: false, result: null, note: null };
  drawSky();
}

async function skyOver() {
  const g = sky.game;
  stopSky();
  const player = state.sky.player;
  state.sky = { ...state.sky, phase: "over", paused: false, result: { score: g.score, wave: g.wave, newBest: false, kept: false }, note: null };
  skyCard();
  const r = await postJson("/api/arcade/score", { game: "sky", player, score: g.score, wave: g.wave });
  if (state.appsOpen !== "sky" || state.sky.phase !== "over" || state.sky.player !== player) return;
  if (r && Array.isArray(r.board)) state.sky.board = r.board;
  if (r && r.ok) state.sky.result = { ...state.sky.result, newBest: !!r.newBest, kept: !!r.kept };
  else state.sky.note = "That score couldn't be saved.";
  if (state.view === "apps" && state.appsOpen === "sky") skyCard();
}

function onSky(d) {
  if (d.skyPlayer !== undefined) {
    if (typeof d.skyPlayer === "string" && d.skyPlayer && state.sky.phase === "pick") { state.sky.player = d.skyPlayer; skyCard(); }
    return;
  }
  const act = d.skyAct;
  if (act === "play" || act === "again") startSky();
  else if (act === "who") { stopSky(); sky.game = null; state.sky = { ...skyPick(), board: state.sky.board }; drawSky(); }
  else if (act === "resume") resumeSky();
}
// The card says Paused once whatever covered the game has gone.
setInterval(() => { if (state.appsOpen === "sky" && state.view === "apps" && skyShowing()) skyCard(); }, 1000);
document.addEventListener("visibilitychange", () => { if (document.hidden) pauseSky(); });

// ---- Duck Dash (the games thread, David 2026-12-14; named by David) ----
// The rules and the drawing are public/hop-game.mjs. Kept as Lightkeeper is kept: one canvas while the game is open,
// about 30 frames a second only while it is being played and seen, paused (until a tap) whenever the game is hidden,
// the wall is asleep or on photos, or a ring, a timer's alarm, the Timers sheet or the viewer is on top. Scores go
// to the Pi server's arcade board under "hop", with the level reached as its "wave".
const HOP_FRAME_MS = 33;
const HOP_KEYS = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
const hop = { game: null, preview: null, canvas: null, ctx: null, backdrop: null, size: "", h: 900, timer: 0, raf: 0, last: 0, card: null };

function hopPick() {
  return { phase: "pick", player: null, board: state.hop.board, paused: false, result: null, note: null };
}

function openHop() {
  stopHop();
  hop.game = null;
  state.appsOpen = "hop";
  state.hop = hopPick();
  draw();
  void loadHopBoard();
}

/** Leaving ends the game (an unfinished game keeps no score) and forgets who was playing. */
function leaveHop() {
  stopHop();
  hop.game = null;
  hop.canvas = null;
  state.hop = hopPick();
}

// ---- Chess (David 2026-12-20, thread "Build a 3D chess game for the wall") ----
// Chess is its own page (/chess/, a Three.js board) shown in a frame over the main area, the header included, so
// its own filled Close sits where every game's Close sits. The frame is told the wall's people (Skylight's names and
// colours; never stored by chess), the text size and the volume. Touches inside the frame never reach the wall, so the
// page sends a "touch" at most every 2 s to keep the wall from going idle. Every move is saved on the Pi as it is
// made, so taking the frame away (idle, the rail) loses nothing.
const CHESS_IDLE_MS = 20 * 60_000;
const chess = { frame: null };

function openChess() {
  state.appsOpen = "chess";
  draw();
}

function chessShown() {
  return state.view === "apps" && state.appsOpen === "chess";
}

/** Puts the frame up while chess is the screen, and takes it away otherwise. Called on every draw. */
function placeChess() {
  if (!chessShown()) {
    if (chess.frame) leaveChess();
    return;
  }
  if (chess.frame && chess.frame.isConnected) return;
  const f = document.createElement("iframe");
  f.className = "chess-frame";
  f.title = "Chess";
  f.src = "/chess/";
  f.addEventListener("load", sendChessInit);
  $("pmain").appendChild(f);
  chess.frame = f;
}

function sendChessInit() {
  const w = chess.frame && chess.frame.contentWindow;
  if (!w) return;
  const ts = TEXT[state.settings.textSize] || TEXT.medium;
  w.postMessage({ type: "mantel-chess-init", people: R.personChoices(state.reading.data), ts, volume: volumeNow() / 100 }, location.origin);
}

function leaveChess() {
  if (chess.frame) chess.frame.remove();
  chess.frame = null;
}

window.addEventListener("message", (e) => {
  if (e.origin !== location.origin || !chess.frame || e.source !== chess.frame.contentWindow) return;
  const m = e.data;
  if (!m || m.type !== "mantel-chess") return;
  if (m.act === "touch") state.lastInput = Date.now();
  else if (m.act === "ready") sendChessInit();
  else if (m.act === "close") {
    state.lastInput = Date.now();
    leaveChess();
    if (chessShown()) state.appsOpen = null;
    draw();
  }
});

async function loadHopBoard() {
  let r = null;
  try {
    r = await getJson("/api/arcade?game=hop");
  } catch {
    r = null;
  }
  if (r && r.ok && Array.isArray(r.board)) state.hop.board = r.board;
  if (state.view === "apps" && state.appsOpen === "hop") drawHop();
}

/** The game is on screen and nothing covers it. */
function hopShowing() {
  return state.view === "apps" && state.appsOpen === "hop" && state.mode === "panel" && !document.hidden && !state.ding && !state.timers.done.length && !state.timerSheet && !viewerUp();
}

/** Puts the canvas in the view once, and after that only the card over it changes. */
function drawHop() {
  let root = view.querySelector(".hop");
  if (!root || !hop.canvas || !root.contains(hop.canvas)) {
    view.innerHTML = R.renderHopShell();
    root = view.querySelector(".hop");
    hop.canvas = root.querySelector("canvas");
    hop.ctx = hop.canvas.getContext("2d");
    hop.size = "";
    hop.card = null;
    hop.canvas.addEventListener("pointerdown", onHopPointer);
  }
  fitHop();
  hopCard();
  paintHop();
  runHop();
}

function hopCard() {
  const root = view.querySelector(".hop");
  if (!root) return;
  const html = R.renderHopCard(R.personChoices(state.reading.data), state.hop);
  if (html === hop.card) return;
  root.querySelector(".sky-card-layer").innerHTML = html;
  hop.card = html;
}

/** Sizes the canvas to its box (device pixels) and paints the still backdrop again when that changes. */
function fitHop() {
  const r = hop.canvas.getBoundingClientRect();
  if (r.width < 10 || r.height < 10) return;
  const dpr = window.devicePixelRatio || 1;
  const key = `${Math.round(r.width)}x${Math.round(r.height)}@${dpr}`;
  if (key === hop.size) return;
  hop.size = key;
  hop.canvas.width = Math.round(r.width * dpr);
  hop.canvas.height = Math.round(r.height * dpr);
  hop.h = (Hop.W * r.height) / r.width;
  hop.preview = Hop.newGame(hop.h, 1);
  const h = hop.game ? hop.game.h : hop.preview.h;
  const b = document.createElement("canvas");
  b.width = hop.canvas.width;
  b.height = hop.canvas.height;
  const bctx = b.getContext("2d");
  bctx.setTransform(b.width / Hop.W, 0, 0, b.height / h, 0, 0);
  Hop.paintBackdrop(bctx, h);
  hop.backdrop = b;
}

function paintHop() {
  if (!hop.canvas || !hop.ctx) return;
  const g = hop.game || hop.preview;
  if (!g) return;
  hop.ctx.setTransform(hop.canvas.width / Hop.W, 0, 0, hop.canvas.height / g.h, 0, 0);
  Hop.drawHop(hop.ctx, g, hop.backdrop);
  // What a check can read without the canvas's pixels.
  const root = hop.canvas.parentElement;
  if (root && hop.game) {
    const d = root.dataset;
    const put = (k, v) => { if (d[k] !== String(v)) d[k] = String(v); };
    put("score", g.score); put("level", g.level); put("lives", g.lives); put("home", g.home); put("row", g.duck.row); put("x", Math.round(g.duck.x)); put("phase", g.phase);
  }
}

function runHop() {
  if (hop.timer || hop.raf || !hop.game || state.hop.phase !== "play" || state.hop.paused) return;
  if (!hopShowing()) { pauseHop(); return; }
  hop.last = performance.now();
  hop.timer = setTimeout(nextHopFrame, HOP_FRAME_MS);
}
function nextHopFrame() {
  hop.timer = 0;
  hop.raf = requestAnimationFrame(hopFrame);
}
function stopHop() {
  clearTimeout(hop.timer);
  cancelAnimationFrame(hop.raf);
  hop.timer = 0;
  hop.raf = 0;
}
function pauseHop() {
  stopHop();
  if (!hop.game || state.hop.phase !== "play") return;
  hop.game.paused = true;
  state.hop.paused = true;
  if (hopShowing()) hopCard();
}

function hopFrame(now) {
  hop.raf = 0;
  if (!hop.game || state.hop.phase !== "play" || state.hop.paused) return;
  if (!hopShowing()) { pauseHop(); return; }
  const t = typeof now === "number" ? now : performance.now();
  Hop.step(hop.game, t - hop.last);
  hop.last = t;
  paintHop();
  if (hop.game.phase === "over") { void hopOver(); return; }
  hop.timer = setTimeout(nextHopFrame, HOP_FRAME_MS);
}

/** A touch on the field hops toward it from the duckling. */
function onHopPointer(e) {
  if (!e.isPrimary && e.pointerType === "mouse") return;
  e.preventDefault();
  if (!hop.game || state.hop.phase !== "play") return;
  const r = hop.canvas.getBoundingClientRect();
  const x = ((e.clientX - r.left) / r.width) * Hop.W;
  const y = ((e.clientY - r.top) / r.height) * hop.game.h;
  if (Hop.tapAt(hop.game, x, y) === "resumed") { resumeHop(); return; }
  if (!hop.timer && !hop.raf) paintHop();
}

function hopKey(dir) {
  if (!hop.game || state.hop.phase !== "play") return;
  if (Hop.hop(hop.game, dir) === "resumed") { resumeHop(); return; }
  if (!hop.timer && !hop.raf) paintHop();
}

function resumeHop() {
  if (!hop.game || state.hop.phase !== "play") return;
  hop.game.paused = false;
  state.hop.paused = false;
  hopCard();
  runHop();
}

function startHop() {
  if (!state.hop.player) return;
  stopHop();
  if (!hop.canvas) { drawHop(); }
  hop.game = Hop.newGame(hop.h);
  state.hop = { ...state.hop, phase: "play", paused: false, result: null, note: null };
  drawHop();
}

async function hopOver() {
  const g = hop.game;
  stopHop();
  const player = state.hop.player;
  state.hop = { ...state.hop, phase: "over", paused: false, result: { score: g.score, level: g.level, newBest: false, kept: false }, note: null };
  hopCard();
  const r = await postJson("/api/arcade/score", { game: "hop", player, score: g.score, wave: g.level });
  if (state.appsOpen !== "hop" || state.hop.phase !== "over" || state.hop.player !== player) return;
  if (r && Array.isArray(r.board)) state.hop.board = r.board;
  if (r && r.ok) state.hop.result = { ...state.hop.result, newBest: !!r.newBest, kept: !!r.kept };
  else state.hop.note = "That score couldn't be saved.";
  if (state.view === "apps" && state.appsOpen === "hop") hopCard();
}

function onHop(d) {
  if (d.hopPlayer !== undefined) {
    if (typeof d.hopPlayer === "string" && d.hopPlayer && state.hop.phase === "pick") { state.hop.player = d.hopPlayer; hopCard(); }
    return;
  }
  const act = d.hopAct;
  if (act === "play" || act === "again") startHop();
  else if (act === "who") { stopHop(); hop.game = null; state.hop = { ...hopPick(), board: state.hop.board }; drawHop(); }
  else if (act === "resume") resumeHop();
}
// The card says Paused once whatever covered the game has gone.
setInterval(() => { if (state.appsOpen === "hop" && state.view === "apps" && hopShowing()) hopCard(); }, 1000);
document.addEventListener("visibilitychange", () => { if (document.hidden) pauseHop(); });

// ---- Family trivia (the games thread) ----
// The Worker's family room runs the game (src/trivia.ts on the Pi passes it on). The screen reads it about once a
// second while it is open and showing, and not at all otherwise: hidden, asleep, the screensaver, another screen, or
// a ring or a timer's alarm on top (those pause it; the game itself goes on on the phones).
const TRIVIA_READ_MS = 1000;
// Nobody touches the wall during a game (answers come from phones), so a game going on holds the screensaver off
// this long since the last touch: longer than a 20-question game with its lobby. Not for ever, in case reads stop.
const TRIVIA_IDLE_MS = 15 * 60_000;

function triviaShown() {
  return state.view === "apps" && state.appsOpen === "trivia" && state.mode === "panel" && !document.hidden && !state.ding && !state.timers.done.length;
}

/** A game is going on the Worker (lobby, question or reveal): the screensaver waits for it. */
function triviaLive() {
  const g = state.trivia.read && state.trivia.read.game;
  return !!g && (g.phase === "lobby" || g.phase === "question" || g.phase === "reveal");
}

function openTrivia() {
  state.appsOpen = "trivia";
  state.trivia = { ...state.trivia, busy: false, note: null, confirmEnd: false, setup: false };
  draw();
  void loadTrivia();
}

/** Leaving forgets only the screen's own questions; the game goes on in the Worker (a lobby times out by itself). */
function leaveTrivia() {
  state.trivia = { ...state.trivia, busy: false, note: null, confirmEnd: false, setup: false };
}

let triviaReading = false;
async function loadTrivia() {
  if (triviaReading) return;
  triviaReading = true;
  let r = null;
  try {
    r = await getJson("/api/trivia");
  } catch {
    r = null;
  } finally {
    triviaReading = false;
  }
  if (r && typeof r === "object") {
    takeTrivia(r);
  } else if (!state.trivia.read) state.trivia.read = { state: "unavailable", game: null, wins: [] };
  if (state.view === "apps" && state.appsOpen === "trivia") draw();
}

/** Keep what the server said; a new game ending makes the setup screen go. */
function takeTrivia(r) {
  const t = state.trivia;
  const before = t.read && t.read.game ? t.read.game.id : null;
  // The server's clock and the wall's are the same machine's; endsAt is already in this clock.
  t.read = { state: typeof r.state === "string" ? r.state : "unavailable", game: r.game || null, wins: Array.isArray(r.wins) ? r.wins : [] };
  if (typeof r.qr === "string" || r.qr === null) t.qr = r.qr;
  const after = t.read.game ? t.read.game.id : null;
  if (after !== before) { t.confirmEnd = false; if (after) t.setup = false; }
}

async function triviaAct(act) {
  const t = state.trivia;
  if (act === "cat") return;
  if (act === "end") { t.confirmEnd = true; draw(); return; }
  if (act === "end-no") { t.confirmEnd = false; draw(); return; }
  if (act === "again") { t.setup = true; t.note = null; draw(); return; }
  if (t.busy) return;
  const body = act === "new" ? { action: "new", cat: t.cat, count: t.count } : act === "start" ? { action: "start" } : act === "end-yes" ? { action: "end" } : null;
  if (!body) return;
  t.busy = true;
  t.note = null;
  draw();
  const r = await postJson("/api/trivia/act", body);
  t.busy = false;
  t.confirmEnd = false;
  if (r && typeof r === "object" && "game" in r) takeTrivia(r);
  if (act === "end-yes" && r && r.ok) t.setup = false;
  if (!(r && r.ok)) t.note = r && typeof r.reason === "string" ? r.reason : "unavailable";
  if (state.view === "apps" && state.appsOpen === "trivia") draw();
}

setInterval(() => { if (triviaShown()) void loadTrivia(); }, TRIVIA_READ_MS);

async function postJson(url, body) {
  try {
    const r = await R.fetchWhole(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return await r.json();
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

const reasonOf = (result) => (result && typeof result.reason === "string" ? result.reason : "unavailable");

/** Open one day's sheet and read its events fresh. `tapped` is {at, title} of a tapped event card. */
async function openDay(date, tapped) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
  const day = { date, tapped, step: "loading", items: [], index: null, error: null, busy: false };
  state.day = day;
  drawAdd();
  let result;
  try {
    const r = await R.fetchWhole("/api/events/day?date=" + date, { cache: "no-store" });
    result = await r.json();
  } catch {
    result = { ok: false, reason: "unavailable" };
  }
  if (state.day !== day) return; // Closed while waiting.
  day.step = "list";
  if (!(result && result.ok === true && Array.isArray(result.items))) { day.step = "failed"; day.error = reasonOf(result); }
  else {
    day.items = result.items;
    // A tapped event opens straight to that event, when the day's list names it once and it can be edited.
    const i = tapped ? R.pickTapped(day.items, tapped.at, tapped.title) : -1;
    if (i >= 0) { day.index = i; day.step = "event"; }
  }
  drawAdd();
}

function closeDay() {
  state.day = null;
  drawAdd();
}

async function previewDelete(scope) {
  const day = state.day;
  const item = day && day.items[day.index];
  if (!item || day.busy) return;
  day.busy = true;
  day.error = null;
  day.scope = scope;
  drawAdd();
  const result = await postJson("/api/events/delete/preview", { ref: { id: item.id, date: item.date, version: item.version }, ...(scope ? { scope } : {}) });
  if (state.day !== day) return;
  day.busy = false;
  if (result && result.ok === true && result.before) { day.step = "confirm"; day.action = "delete"; day.preview = result; }
  else { day.step = "event"; day.error = reasonOf(result); }
  drawAdd();
}

async function commitDelete() {
  const day = state.day;
  const item = day && day.items[day.index];
  if (!item || day.busy) return;
  day.busy = true;
  day.error = null;
  drawAdd();
  const result = await postJson("/api/events/delete/commit", { ref: { id: item.id, date: item.date, version: item.version }, ...(day.scope ? { scope: day.scope } : {}) });
  if (state.day !== day) return;
  day.busy = false;
  if (result && result.ok === true) { state.day = null; toast("Deleted."); forgetWeeks(); void loadWeek(); }
  else { day.step = "event"; day.error = reasonOf(result); }
  drawAdd();
}

function startEdit(scope) {
  const day = state.day;
  const item = day && day.items[day.index];
  if (!item) return;
  state.add = R.editAdd(item, scope, zone(), localNow().today);
  drawAdd();
}

function onDay(d) {
  const day = state.day;
  if (!day) return;
  const item = typeof day.index === "number" ? day.items[day.index] : null;
  if (d.dayPage !== undefined) {
    if (day.step !== "list" && day.index !== null) return;
    const pages = Array.isArray(day.pages) ? day.pages.length : 1;
    const next = (day.page | 0) + (Number(d.dayPage) > 0 ? 1 : -1);
    if (next < 0 || next >= pages) return;
    day.page = next; day.from = undefined;
  } else if (d.dayItem !== undefined) {
    const i = Number(d.dayItem);
    if (Number.isInteger(i) && day.items[i] && day.items[i].editable) { day.index = i; day.step = "event"; day.error = null; }
  } else if (d.dayScope) {
    const scope = ["one", "future", "all"].includes(d.dayScope) ? d.dayScope : null;
    if (!scope || !item) return;
    if (day.action === "edit" && scope !== "future") { startEdit(scope); return; }
    if (day.action === "delete") { previewDelete(scope); return; }
  } else if (d.dayAct === "close") { closeDay(); return; }
  else if (d.dayAct === "retry") { if (day.step === "failed") void openDay(day.date, day.tapped); return; }
  else if (d.dayAct === "back") {
    day.error = null;
    // Back to the list at the page holding this event; the pages are measured again (an error line may have gone).
    if (day.step === "event") { day.from = day.index; day.step = "list"; day.index = null; day.pages = null; }
    else day.step = "event";
  } else if (d.dayAct === "add") {
    const n = localNow();
    state.day = null;
    state.add = R.newAdd(n.today, n.minutes);
    if (day.date >= n.today) state.add.values.date = day.date;
    void loadCalendars(state.add);
  } else if (d.dayAct === "edit" && item) {
    if (item.recurring) { day.step = "scope"; day.action = "edit"; day.error = null; }
    else { startEdit(undefined); return; }
  } else if (d.dayAct === "delete" && item) {
    if (item.recurring) { day.step = "scope"; day.action = "delete"; day.error = null; }
    else { previewDelete(undefined); return; }
  } else if (d.dayAct === "delete-commit") { commitDelete(); return; }
  drawAdd();
}

/** Read the calendars this add may go to, fresh, each time the form opens; it opens on the default. No list, no add. */
async function loadCalendars(add) {
  add.calendars = { state: "loading" };
  drawAdd(); // Say so at once: Preview stays off while the list is read.
  let result;
  try {
    const r = await R.fetchWhole("/api/calendars", { cache: "no-store" });
    result = await r.json();
  } catch {
    result = { ok: false, reason: "unavailable" };
  }
  if (state.add !== add) return; // Closed while waiting.
  add.calendars = R.calendarsState(result);
  add.values = R.withDefaultCalendar(add.values, add.calendars);
  drawAdd();
  if (add.calendars.speak && (await hasMic()) && state.add === add) { add.canSpeak = true; drawAdd(); }
}

/**
 * Speak (David, 2026-12-28): listen, then fill in the form. The mic closes as soon as this step is not what is on the
 * screen: Back, Close, the idle clock, or a ring or a timer that covers it.
 */
let listening = null;
function startSpeak(add) {
  add.step = "speak";
  add.speak = "opening";
  add.error = null;
  add.picker = null;
  const mine = (add.speakTry = {});
  const here = () => state.add === add && add.speakTry === mine && add.step === "speak";
  const say = (reason) => { add.step = "form"; add.speak = null; add.error = R.speakProblem(reason); drawAdd(); };
  drawAdd();
  const levels = Array(R.SPEAK_BARS).fill(0);
  const ears = listen({
    onLevel: (level) => {
      if (!here() || state.mode !== "panel" || state.ding || state.timers.done.length) return false;
      if (add.speak !== "listening") { add.speak = "listening"; drawAdd(); }
      levels.push(level);
      levels.shift();
      // A voice near the mic is about 0.1; the root spreads the quiet end.
      $("sheet").querySelectorAll(".speak-bars i").forEach((bar, i) => { bar.style.height = `${Math.round(8 + 92 * Math.min(1, Math.sqrt(levels[i] * 6)))}%`; });
      return true;
    },
    onEnd: async (sound) => {
      if (listening === ears) listening = null;
      if (!here()) return;
      if (sound === "cancelled") { add.step = "form"; add.speak = null; drawAdd(); return; }
      if (sound === "nothing") return say("nothing_heard");
      if (sound === "no_mic") return say("no_mic");
      add.speak = "thinking";
      drawAdd();
      let r;
      try {
        r = await (await R.fetchWhole("/api/speak", { method: "POST", headers: { "Content-Type": "audio/wav" }, body: sound })).json();
      } catch {
        r = null;
      }
      if (!here()) return;
      state.lastInput = Date.now(); // The answer is new to look at.
      if (!r || r.ok !== true || !r.event) return say(reasonOf(r));
      const filled = R.fillSpoken(add, r.said, r.event);
      if (!filled) return say("unavailable");
      Object.assign(add, filled);
      drawAdd();
    },
  });
  listening = ears;
}
function stopSpeak(add) {
  add.speakTry = null;
  add.step = "form";
  add.speak = null;
  if (listening) listening.cancel();
}

/** Find: the addresses for what was typed in Where, as a step. A step closed while waiting drops the answer. */
// Where's type-ahead (David, 2026-11-28): the family's own places come from the Pi once per sheet; Google's
// for what is typed, 600 ms after the last key (on-screen typing is slow), at least 3 letters, one request at
// a time, only the answer for what is typed now kept. Nothing is cached across sheets (Google's terms).
const SUGGEST_WAIT_MS = 600;
let suggestTimer = null;
async function loadMine(add) {
  try {
    const r = await R.fetchWhole("/api/places/mine", { cache: "no-store" });
    const body = await r.json();
    if (state.add !== add) return;
    add.mine = body && body.ok && Array.isArray(body.places) ? body.places.filter((t) => typeof t === "string").slice(0, 200) : [];
    drawAdd();
  } catch {
    // No own places: Google's still come.
  }
}
function typedWhere(add) {
  add.suggestOff = false;
  if (suggestTimer) clearTimeout(suggestTimer);
  suggestTimer = null;
  const query = add.values.location.trim();
  if (placesOff || !R.placeQueryOk(query) || (add.gplaces && add.gplaces.query === query)) return;
  suggestTimer = setTimeout(() => { suggestTimer = null; void askGoogle(add, query); }, SUGGEST_WAIT_MS);
}
async function askGoogle(add, query) {
  if (state.add !== add || add.values.location.trim() !== query) return;
  const result = await postJson("/api/places", { input: query });
  if (result && result.ok === false && result.reason === "not_configured") placesOff = true;
  if (state.add !== add || add.values.location.trim() !== query) return;
  add.gplaces = { query, list: result && result.ok === true && Array.isArray(result.suggestions) ? result.suggestions : [] };
  drawAdd();
}

// Once the Worker says address search isn't set up, the wall stops offering Find until the page reloads
// (the nightly reload picks up a key added later).
let placesOff = false;
async function findPlaces(add) {
  const query = add.values.location.trim();
  if (!R.placeQueryOk(query)) return;
  const find = { query, status: "loading" };
  add.step = "find";
  add.find = find;
  add.picker = null;
  drawAdd();
  const result = await postJson("/api/places", { input: query });
  if (state.add !== add || add.find !== find) return;
  add.find = R.findState(query, result);
  if (add.find.status === "error" && add.find.reason === "not_configured") placesOff = true;
  drawAdd();
}

// One request at a time. The page sends the form; the server and the Worker decide.
async function sendAdd(step) {
  const add = state.add;
  if (!add || add.busy) return;
  add.busy = true;
  add.error = null;
  drawAdd();
  let result;
  if (add.edit) {
    const req = R.editRequest(add);
    result = req.ok ? await postJson("/api/events/edit/" + step, req.body) : { ok: false, reason: req.reason };
  } else {
    if (!R.calendarReady(add)) { add.busy = false; add.step = "form"; add.error = "wrong_calendar"; drawAdd(); return; }
    result = await postJson("/api/events/" + step, R.addRequest(add.values));
  }
  if (state.add !== add) return; // Cancelled while waiting.
  add.busy = false;
  if (add.edit) {
    if (!result || result.ok !== true) { add.step = "form"; add.error = reasonOf(result); }
    else if (step === "preview" && result.before) { add.step = "preview"; add.preview = result; }
    else if (step === "commit") { state.add = null; state.day = null; toast("Changed."); forgetWeeks(); void loadWeek(); }
    else { add.step = "form"; add.error = "unavailable"; }
    drawAdd();
    return;
  }
  if (!result || result.ok !== true || !result.event) {
    add.step = "form";
    add.error = result && typeof result.reason === "string" ? result.reason : "unavailable";
  } else if (step === "preview") {
    add.step = "preview";
    add.preview = result.event;
  } else {
    state.add = null;
    toast("Added to the calendar."); forgetWeeks();
    void loadWeek();
  }
  drawAdd();
}

function onAdd(d) {
  const add = state.add;
  if (d.add === "open") { const n = localNow(); state.add = R.newAdd(n.today, n.minutes); drawAdd(); void loadCalendars(state.add); return; }
  if (!add) return;
  if (d.add === "speak") { if (add.canSpeak && !add.edit && add.step === "form" && !add.busy) startSpeak(add); return; }
  if (d.add === "speak-done") { if (listening) listening.done(); return; }
  if (d.add === "speak-back") { stopSpeak(add); drawAdd(); return; }
  // The Repeats step (2026-11-28): the meal's step and taps; the form underneath comes back as it was left.
  if (add.step === "form" && !add.edit && onRepeatStep(add, d, "add")) { add.suggestOff = true; add.picker = null; drawAdd(); return; }
  // The type-ahead list closes on any tap but a key or a tap on Where itself; typing opens it again.
  if (!(d.key || d.keyAct || d.addField === "location")) add.suggestOff = true;
  // Close: out to the calendar, nothing changed, from the add sheet and from an edit alike.
  if (d.add === "cancel") { state.add = null; state.day = null; }
  else if (d.add === "edit") { add.step = "form"; add.preview = null; }
  else if (d.add === "allDay") add.values.allDay = d.value === "true";
  else if (d.addCalendar) add.values = R.chooseCalendar(add.values, add.calendars, d.addCalendar);
  else if (d.addPerson) {
    const data = state.reading.data;
    const names = data && data.profiles && Array.isArray(data.profiles.items) ? data.profiles.items.map((p) => p && p.label) : [];
    add.values = R.togglePerson(add.values, d.addPerson, names);
  }
  else if (d.add === "preview" || d.add === "commit") { sendAdd(d.add); return; }
  else if (d.add === "find") { if (!placesOff) void findPlaces(add); return; }
  else if (d.add === "find-back") { add.step = "form"; add.find = null; add.field = "location"; }
  else if (d.addPlace !== undefined) {
    const f = add.find;
    const i = Number(d.addPlace);
    if (add.step === "find" && f && f.status === "ok" && Number.isInteger(i) && typeof f.list[i] === "string") {
      add.values.location = f.list[i];
      add.step = "form";
      add.find = null;
      add.field = "location";
    }
  }
  else if (d.addSuggest !== undefined) {
    const list = R.suggestPlaces(add.values.location, add.mine, add.gplaces);
    const i = Number(d.addSuggest);
    if (add.step === "form" && add.field === "location" && Number.isInteger(i) && list[i]) add.values.location = list[i].text;
  }
  else if (d.addField) { add.field = d.addField === "location" ? "location" : "title"; add.picker = null; add.noKeys = false; }
  else if (d.addPick) {
    const pick = ["date", "start", "end"].includes(d.addPick) ? d.addPick : null;
    add.picker = add.picker === pick ? null : pick;
    add.typed = "";
    add.month = add.values.date.slice(0, 7);
    if (pick === "start" || pick === "end") add.pm = add.values[pick] >= 720;
  } else if (d.addMonth) {
    const next = R.addMonths(add.month, Number(d.addMonth) < 0 ? -1 : 1);
    if (next >= add.today.slice(0, 7)) add.month = next;
  } else if (d.addDay) {
    // A repeat is kept fitting the new day (its end, and a weekly repeat's weekday).
    if (/^\d{4}-\d{2}-\d{2}$/.test(d.addDay) && d.addDay >= add.today) { add.values = R.setEventDay(add.values, d.addDay); add.picker = null; }
  } else if (d.timeKey) {
    if (d.timeKey === "back") add.typed = add.typed.slice(0, -1);
    else if (/^\d$/.test(d.timeKey) && add.typed.length < 4) add.typed += d.timeKey;
  } else if (d.timePm) add.pm = d.timePm === "true";
  else if (d.timeSet) {
    const minutes = R.parseTyped(add.typed, add.pm);
    const next = minutes === null || !(add.picker === "start" || add.picker === "end") ? null : R.setTime(add.values, add.picker, minutes);
    if (next) { add.values = next; add.picker = null; }
    else { add.error = minutes === null ? "invalid_time" : "end_before_start"; drawAdd(); return; }
  }
  else if (d.addDate) {
    const next = R.addDays(add.values.date, Number(d.addDate) < 0 ? -1 : 1);
    if (next >= add.today) add.values = R.setEventDay(add.values, next);
  } else if (d.addTime) add.values = R.stepTime(add.values, d.addTime === "end" ? "end" : "start", Number(d.by) < 0 ? -15 : 15);
  else if (d.keyAct === "shift") add.shift = !add.shift;
  else if (d.key || d.keyAct) {
    const text = add.values[add.field];
    add.values[add.field] = R.typeKey(text, d.keyAct || d.key, add.shift);
    if (d.key) add.shift = false;
    else if (d.keyAct === "back" && add.values[add.field] === "") add.shift = true;
    if (add.field === "location") typedWhere(add);
  }
  if (add.error && state.add) add.error = null;
  drawAdd();
}

/**
 * Measure each day after drawing: when its cards do not fit, hide the last ones and say
 * "+N more", so no card is ever cut in half. Dinner and all-day cards come first and are
 * kept first, as drawn.
 */
/**
 * The bottom-right scene always shows on Calendar (David, 2026-12-08: "I always want the tree theme to show up on
 * the right bottom"). Before a list under it is fitted, the list gives up the strip the scene sits on, so its rows
 * (and Month's dinner) end above the scene and what no longer fits goes into "+N more", never under the art. Only
 * the list the scene actually reaches is touched: Week's Next week tile, Month's last day.
 */
function keepCornerClear(lists) {
  const s = $("ptheme-right");
  if (!panel.dataset.theme || !s) return;
  const a = s.getBoundingClientRect();
  if (!a.width) return;
  for (const list of lists) {
    const b = list.getBoundingClientRect();
    if (Math.min(a.right, b.right) - Math.max(a.left, b.left) <= 2) continue;
    const reserve = Math.ceil(b.bottom - a.top);
    if (reserve <= 0) continue;
    // Month's dinner is never hidden (David, 2026-12-02), so the day keeps room for it and a "+N more" line. Where
    // that leaves less than the scene needs (a six-week month at Large), the strip is cut to fit and the scene
    // gives way for that draw instead (clearTheme), as before.
    const gap = parseFloat(getComputedStyle(list).rowGap) || 0;
    const pinned = [...list.children].filter((c) => c.dataset.pin === "1");
    let keep = 0;
    if (pinned.length) {
      const probe = document.createElement("li");
      probe.className = "ev-more";
      probe.textContent = "+0 more";
      list.appendChild(probe);
      keep = pinned.reduce((t, c) => t + c.offsetHeight + gap, probe.offsetHeight + gap);
      probe.remove();
    }
    const give = Math.min(reserve, Math.max(0, Math.floor(b.height - keep)));
    if (give > 0) list.style.marginBottom = `${give}px`;
  }
}

function fitDays() {
  keepCornerClear(view.querySelectorAll("button.day-other .evs"));
  // The next-week tile too (rubric tracker row 24, seen on the Pi 2026-12-01): its eight rows did not fit at
  // Large and the last one and its "+1 more" were cut off. It keeps one-line rows and is cut from the end.
  for (const list of view.querySelectorAll("button.day .evs")) {
    const room = list.clientHeight;
    if (!room) continue;
    const other = Boolean(list.closest(".day-other"));
    // A day with room gets whole titles on up to two lines; a day without drops back to one
    // line before any card is hidden (David, 2026-11-19).
    if (!other) list.classList.add("two-line");
    if (list.scrollHeight > room) list.classList.remove("two-line");
    if (list.scrollHeight <= room) continue;
    // Every day of the week (UI review F1, 2026-12-02); the Next week tile keeps its own one-line rows below.
    if (!other) { fitDay(list, room); continue; }
    const old = list.querySelector(".ev-more");
    const already = old ? Number((/\d+/.exec(old.textContent) || ["0"])[0]) : 0;
    if (old) old.remove();
    const cards = [...list.children];
    const gap = parseFloat(getComputedStyle(list).rowGap) || 0;
    const heights = cards.map((c) => c.offsetHeight + gap);
    const more = document.createElement("li");
    more.className = "ev-more";
    more.textContent = "+0 more";
    list.appendChild(more);
    const keep = R.cardsThatFit(heights, room, more.offsetHeight + gap);
    cards.slice(keep).forEach((c) => c.remove());
    let hidden = cards.length - keep + already;
    if (hidden > 0) more.textContent = `+${hidden} more`;
    else more.remove();
    // The sum of heights can miss a little (a row's weather icon, rounding): drop one more until it fits.
    for (let k = keep - 1; k > 0 && list.scrollHeight > room; k--) {
      cards[k].remove();
      hidden++;
      more.textContent = `+${hidden} more`;
      if (!more.isConnected) list.appendChild(more);
    }
  }
}

/**
 * A day's list when it does not fit. Today hides what is over first, earliest first (rubric tracker row 4,
 * 2026-12-01); on every day, later events then become one-line rows, the latest first, keeping the first
 * one still to come a full card (UI review F1, 2026-12-02); only then is the end cut, with one note saying
 * which ("+2 earlier", "+3 more", or both). So on a busy morning the afternoon still shows, on a busy
 * afternoon the evening, and a busy Friday shows all of Friday.
 */
function fitDay(list, room) {
  const count = (re, el) => (el ? Number((re.exec(el.textContent) || [0, "0"])[1]) : 0);
  const old = list.querySelector(".ev-more");
  const had = { earlier: count(/\+(\d+) earlier/, old), more: count(/\+(\d+) more/, old) };
  if (old) old.remove();
  const cards = [...list.children];
  const gap = parseFloat(getComputedStyle(list).rowGap) || 0;
  const probe = document.createElement("li");
  probe.className = "ev-more";
  probe.textContent = "+0 more";
  list.appendChild(probe);
  const labelHeight = probe.offsetHeight + gap;
  probe.remove();
  // Margins count: the card under the now line has one.
  const height = (c) => { const st = getComputedStyle(c); return c.getBoundingClientRect().height + (parseFloat(st.marginTop) || 0) + (parseFloat(st.marginBottom) || 0) + gap; };
  const over = cards.map((c) => c.dataset.over === "1");
  const full = cards.map(height);
  // Each card measured once more as a one-line row, then put back.
  // A past day's cards are already one-line rows (ev-past) and stay as they are.
  const rows = cards.map((c, i) => { if (over[i] || c.classList.contains("ev-past")) return full[i]; c.classList.add("ev-later"); const h = height(c); c.classList.remove("ev-later"); return h; });
  const fit = R.todayCardsThatFit(full, over, room, labelHeight, had, rows);
  cards.forEach((c, i) => { if (!fit.kept[i]) c.remove(); else if (fit.compact[i] && !c.classList.contains("ev-past")) c.classList.add("ev-later"); });
  let more = fit.more;
  const note = () => R.hiddenNote(fit.earlier, more);
  let li = null;
  const put = () => {
    const n = note();
    if (!n) return;
    if (!li) li = document.createElement("li");
    li.className = n.top ? "ev-more ev-earlier" : "ev-more";
    li.textContent = n.text;
    if (n.top) list.prepend(li); else list.appendChild(li);
  };
  put();
  // The sum of heights can miss a little (rounding): drop the last one still to come until it fits.
  const left = () => cards.filter((c, i) => c.isConnected && !over[i]);
  while (list.scrollHeight > room + 1 && left().length > 1) {
    left().at(-1).remove();
    more++;
    put();
  }
}

/** The forecast by date (7 days, from the Pi), for an icon on each day of the week and the month. */
const weatherDays = () => R.weatherByDate(show && show.weather());

/** The month view: every week reading it needs, merged; read again at most every 15 minutes. */
function drawMonth() {
  // Other weeks: every 15 minutes while someone is using the wall, every hour when nobody has touched
  // it for 15 minutes (R.monthKeepMs); never while dark: the Pi reads nothing then, and nobody is looking.
  const keepMs = R.monthKeepMs(Date.now() - state.lastInput);
  const readings = monthOffsets().map((k) => {
    if (k === 0) return shownThisWeek();
    if (state.mode === "panel") ensureWeek(k, keepMs);
    const e = state.weeks.get(k);
    return e ? e.reading : null;
  });
  const missing = readings.some((r) => !r);
  const bad = readings.find((r) => r && r.state !== "ok");
  $("pbanner").innerHTML = R.monthBanner(readings);
  // This week and next always come from the wall's own 5-minute reading.
  const b = weekBasis();
  const now = shownThisWeek();
  const fresh = now && now.state === "ok" && now.data
    ? { data: now.data, from: R.weekDays(b.today, b.weekStart, 0)[0], to: R.weekDays(b.today, b.weekStart, 1)[6] } : null;
  // Draw what is in hand: each window that has a reading covers its two weeks; the rest are shaded as not read and
  // fill in as their readings arrive. Only when nothing at all is in hand does the month wait.
  const offsets = monthOffsets();
  const covered = [];
  readings.forEach((r, i) => {
    if (!r || r.state !== "ok" || !r.data) return;
    const k = offsets[i];
    covered.push({ from: R.weekDays(b.today, b.weekStart, k)[0], to: R.weekDays(b.today, b.weekStart, k + 1)[6] });
  });
  // This week and next are always in hand from the wall's own reading, whatever windows the month is cut into.
  if (fresh) covered.push({ from: fresh.from, to: fresh.to });
  const merged = covered.length ? R.mergeReadings(readings.map((r) => (r && r.state === "ok" ? r.data : null)), fresh) : null;
  view.innerHTML = merged ? R.renderMonth(R.forPerson(merged, state.person), state.settings, Date.now(), state.monthOffset, weatherDays(), missing || bad ? covered : null)
    : missing ? `<div class="empty">Reading the calendar...</div>`
    : R.emptyCalendar(bad ? bad.state : "unavailable");
  drawPollChip();
  placeTodayNotes();
  fitMonth();
  clearTheme();
}

/** A month day whose list does not fit shows "+N more" instead of the items cut in half. */
function fitMonth() {
  keepCornerClear(view.querySelectorAll(".mlist"));
  for (const list of view.querySelectorAll(".mlist")) {
    const room = list.clientHeight;
    if (!room || list.scrollHeight <= room) continue;
    const old = list.querySelector(".ev-more");
    const already = old ? Number((/\d+/.exec(old.textContent) || ["0"])[0]) : 0;
    if (old) old.remove();
    const all = [...list.children];
    const gap = parseFloat(getComputedStyle(list).rowGap) || 0;
    // Dinner is never hidden (David, 2026-12-02: "always show it, no hiding dinner"): it is taken out of
    // the fitting, its room kept, and put back last, after the note, so "+N more" counts events only.
    const pinned = all.filter((c) => c.dataset.pin === "1");
    const pinRoom = pinned.reduce((a, c) => a + c.offsetHeight + gap, 0);
    pinned.forEach((c) => c.remove());
    const items = all.filter((c) => !pinned.includes(c));
    const heights = items.map((c) => c.offsetHeight + gap);
    const left = Math.max(room - pinRoom, 0);
    if (list.closest(".mday-today")) fitMonthToday(list, items, heights, left, gap, already);
    else {
      const more = document.createElement("li");
      more.className = "ev-more";
      more.textContent = "+0 more";
      list.appendChild(more);
      const keep = R.cardsThatFit(heights, left, more.offsetHeight + gap);
      items.slice(keep).forEach((c) => c.remove());
      const hidden = items.length - keep + already;
      if (hidden > 0) more.textContent = `+${hidden} more`;
      else more.remove();
    }
    pinned.forEach((c) => list.appendChild(c));
  }
}

/**
 * Month's today follows the week's rule (UI review F2, 2026-12-02): what is over goes first, earliest first,
 * then the end is cut (dinner is never cut: `fitMonth` keeps it aside), with one note: "+2 earlier" at the top, or "+1 earlier · +3 more".
 * At Large it showed the 6 AM swim that was over and hid everything still to come.
 */
function fitMonthToday(list, items, heights, room, gap, already) {
  const probe = document.createElement("li");
  probe.className = "ev-more";
  probe.textContent = "+0 more";
  list.appendChild(probe);
  const labelHeight = probe.offsetHeight + gap;
  probe.remove();
  const fit = R.todayCardsThatFit(heights, items.map((c) => c.dataset.over === "1"), room, labelHeight, { earlier: 0, more: already });
  items.forEach((c, i) => { if (!fit.kept[i]) c.remove(); });
  const note = R.hiddenNote(fit.earlier, fit.more);
  if (!note) return;
  const li = document.createElement("li");
  li.className = note.top ? "ev-more ev-earlier" : "ev-more";
  li.textContent = note.text;
  if (note.top) list.prepend(li); else list.appendChild(li);
}

/**
 * The holiday theme (David, 2026-11-28): on Calendar, Meals, Apps (2026-12-03), House and Photos (2026-12-08), when the setting is on. Emoji in the
 * side rail (on every screen since 2026-12-04, with the season's art between holidays), a pale tint behind the cards, a drawn border along the bottom and a scene in the bottom corners
 * (both in Month, the right one only otherwise); nothing over an event or a control.
 */
/**
 * A theme's corner scene never sits on a card (ux-standards section 2; rubric tracker row 10): after the
 * page is laid out, a scene that would cover an event, a meal, a bar or a day's number is hidden for this
 * draw. The right one on Calendar, House and Photos has its place kept clear first (keepCornerClear, the House CSS,
 * R.photoPages), so it hides only where even that cannot make room (a six-week Month at Large with a busy last day).
 */
const THEME_CLEAR = ".evs li, .mlist li, .mbar, .mnum-n, .meals-line, .meal-list li, .day-head, .app-launch, .app-tile, .photo-tile, .house-card, .trivia button, .tv-ans, .tv-scores li, .tv-qr, .sky-canvas, .hop-canvas";
// The games' canvases count as content, so a corner scene never sits on a game (Duck Dash, 2026-12-14).
// Screens that show the theme: Calendar and Meals (2026-11-28), Apps (David, 2026-12-03: "like on calendar"),
// House and Photos (David, 2026-12-08: "House, Photos, should have themes as well"). Weather has its own touches.
const THEME_VIEWS = ["calendar", "meals", "apps", "house", "photos"];
function clearTheme() {
  const scenes = ["ptheme-left", "ptheme-right"].map((id) => $(id)).filter(Boolean);
  for (const s of scenes) s.classList.remove("ptheme-off");
  if (!panel.dataset.theme) return;
  const items = [...view.querySelectorAll(THEME_CLEAR)].map((e) => e.getBoundingClientRect());
  for (const s of scenes) {
    const a = s.getBoundingClientRect();
    if (!a.width) continue;
    const hit = items.some((b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2);
    if (hit) s.classList.add("ptheme-off");
  }
}

function drawTheme(today) {
  const t = state.settings.themes !== false && THEME_VIEWS.includes(state.view) ? R.themeFor(today) : null;
  if (t) {
    panel.dataset.theme = t.key;
    panel.style.setProperty("--t1", t.tint[0]);
    panel.style.setProperty("--t2", t.tint[1]);
    // The key is one of the fixed theme names, never anything typed.
    for (const part of ["left", "right", "edge"]) panel.style.setProperty(`--theme-${part}`, `url(/themes/${t.key}-${part}.svg)`);
  } else {
    delete panel.dataset.theme;
  }
  if (t && monthShown()) panel.dataset.themeMonth = "1"; else delete panel.dataset.themeMonth;
  // The rail's art shows on every screen (David, 2026-12-04: "i want this on all pages"), the holiday's or else
  // the season's ("for all seasons"); the tint, border and scenes stay on THEME_VIEWS.
  const rail = R.themeRail(state.settings.themes !== false ? R.railDecor(today) : null);
  if ($("rail-theme").innerHTML !== rail) { $("rail-theme").innerHTML = rail; fitRail(); }
}

/**
 * A month's name that does not fit the bar (at Large with Today showing) becomes its short form,
 * "Jan 2027", instead of being cut to "Januar…" (rubric tracker row 20). Measured, so it changes only
 * when the full name truly does not fit.
 */
function shortenMonthName() {
  const el = document.querySelector("#pweek .month-name[data-short]");
  if (el && el.scrollWidth > el.clientWidth + 1) el.textContent = el.dataset.short;
}

function draw() {
  placeChess();
  // The header's weather repeats the Weather screen's own "now" card there, so it is left out on that screen
  // (David, 2026-12-03: "seems redundant"); the date and time stay.
  $("pweather").hidden = state.view === "weather";
  // The week bar sits in the header on the calendar, so it takes no height from the grid.
  const b = weekBasis();
  // The theme first: Photos' measure reads where the corner scene is (David, 2026-12-08).
  drawTheme(b.today);
  // Photos is measured first, after the theme (its corner scene).
  const ph = state.view === "photos" && state.mode === "panel" ? photosState() : null;
  const picks = state.view === "apps" && state.appsOpen === "youtube" ? (state.apps ? state.apps.youtube : null) : null;
  const appsPages = picks ? R.appsPageCount(picks, state.appsPer) : 0;
  if (picks) state.appsPage = Math.min(Math.max(state.appsPage, 0), appsPages - 1);
  // The Meals screen moves through weeks with the same bar (David, 2026-11-24).
  // Week or Month, left of the bar, on the calendar only (David, 2026-11-27).
  const wordOpen = state.view === "apps" && (state.appsOpen === "word" || state.appsOpen === "trivia" || state.appsOpen === "sky" || state.appsOpen === "hop");
  $("pviews").innerHTML = state.view === "calendar" ? R.viewSwitch(calView()) : "";
  $("pweek").innerHTML = monthShown() ? R.monthBar(b.today, b.weekStart, state.monthOffset)
    : state.view === "calendar" || state.view === "meals" ? R.weekBar(b.today, b.weekStart, state.weekOffset, state.weekPick)
    : picks ? R.appsBar(state.appsPage, appsPages) + R.gameClose()
    : wordOpen ? R.gameClose() : "";
  shortenMonthName();
  // One header for both screens (David, 2026-11-24): the week bar and the add button sit in the same
  // places on Calendar and Meals; on Meals the same button adds a meal.
  const addbtn = $("addbtn");
  // On Photos it shows only while the Pi has a way to add (uploads or USB on), as Find address hides when
  // search is off (David, 2026-11-29).
  const mealsAdd = state.view === "meals";
  const photosAdd = state.view === "photos";
  addbtn.hidden = !(state.view === "calendar" || mealsAdd || (photosAdd && (uploadOn || usbOn)));
  drawPollChip();
  delete addbtn.dataset.add; delete addbtn.dataset.mealAddOpen; delete addbtn.dataset.photosAddOpen;
  if (mealsAdd) addbtn.dataset.mealAddOpen = "1"; else if (photosAdd) addbtn.dataset.photosAddOpen = "1"; else addbtn.dataset.add = "open";
  addbtn.setAttribute("aria-label", mealsAdd ? "Add meal" : photosAdd ? "Add photos" : "Add event");
  // The same "+ Add" on both, so the button and the week bar keep exactly the same places; the
  // screen says what it adds, and so does the button's spoken label.
  for (const b of document.querySelectorAll("#rail button[data-view]")) b.classList.toggle("on", b.dataset.view === state.view);
  const data = state.reading.data;
  // The people row under the header, on Calendar only (Week and Month alike).
  if (state.person && !R.personShown(data, state.person)) state.person = null;
  $("pwho").innerHTML = state.view === "calendar" ? R.whoRow(data, state.person) : "";
  drawGuideBand();
  if (monthShown()) { drawMonth(); return; }
  const away = (state.view === "calendar" || state.view === "meals") && state.weekOffset !== 0;
  const other = away ? state.weeks.get(state.weekOffset) : null;
  const shownReading = away ? (other && other.reading) || null : shownThisWeek();
  $("pbanner").innerHTML = state.view === "calendar" || state.view === "meals" ? (shownReading ? R.banner(shownReading) : "") : "";
  const keep = view.scrollTop;
  if (state.view === "calendar") {
    const body = !shownReading ? `<div class="empty">Reading the calendar...</div>`
      : shownReading.data ? R.renderCalendar(R.forPerson(shownReading.data, state.person), state.settings, Date.now(), state.weekOffset, weatherDays())
      : R.emptyCalendar(shownReading.state);
    view.innerHTML = body;
    drawPollChip();
    placeTodayNotes();
    fitDays();
    clearTheme();
  }
  else if (state.view === "meals") {
    view.innerHTML = state.weekOffset === 0 ? R.renderMeals(data, state.settings)
      : !shownReading ? `<div class="empty">Reading the meals...</div>`
      : shownReading.data ? R.renderMeals(shownReading.data, state.settings, state.weekOffset)
      : R.emptyCalendar(shownReading.state);
    clearTheme();
  }
  else if (state.view === "photos") { view.innerHTML = photosHtml(ph || photosState()); clearTheme(); }
  else if (state.view === "apps" && state.appsOpen === "word") { view.innerHTML = R.renderWord(R.personChoices(state.reading.data), state.word); clearTheme(); }
  else if (state.view === "apps" && state.appsOpen === "sky") { drawSky(); clearTheme(); }
  else if (state.view === "apps" && state.appsOpen === "hop") { drawHop(); clearTheme(); }
  else if (state.view === "apps" && state.appsOpen === "chess") { view.innerHTML = ""; clearTheme(); }
  else if (state.view === "apps" && state.appsOpen === "trivia") { view.innerHTML = R.renderTrivia(state.trivia, Date.now()); clearTheme(); }
  else if (state.view === "apps" && picks) { view.innerHTML = R.renderApps(picks, { page: state.appsPage, perPage: state.appsPer }); fitApps(); clearTheme(); }
  else if (state.view === "apps") { view.innerHTML = R.renderAppsHome(state.apps, state.viewer && state.viewer.hidden ? state.viewer.app : null, R.railTimerShown(state.timers) ? R.railTimerLabel(state.timers, Date.now()) : null, !!(state.settings && state.settings.polls), !!state.guide && state.guide.state !== "not_configured"); clearTheme(); }
  else if (state.view === "house") {
    $("pbanner").innerHTML = R.houseBanner(house.read);
    view.innerHTML = R.renderHouse(house.read, house.pending, { tz: zone(), now: Date.now(), open: house.open, wifi: house.wifi });
    clearTheme();
  }
  else if (state.view === "weather") {
    const d = state.reading.data;
    // Holiday touches on Weather (David, 2026-12-03), with the same switch and dates as Calendar and Meals.
    const today = d && typeof d.today === "string" ? d.today : nowHour().slice(0, 10);
    const on = state.settings.themes !== false;
    view.innerHTML = R.renderWeather(show && show.weather(), { placed: state.settings && state.settings.home ? true : show && show.placed ? show.placed() : null, selected: state.wxDay, nowHour: nowHour(), tz: zone(), theme: on ? R.themeFor(today) : null, scene: on ? R.holidayDay(today) : null });
  }
  else view.innerHTML = R.renderSettings(state.settings, { week: shownThisWeek(), photos: show ? show.items().length : 0, persistent: state.persistent, readingNow: readNow.busy === true, wifi: wifiInfo, doorbell: doorbellAnswer, pageWarning: state.pageWarning === true }, state.settingsTab);
  // Settings and the Photos list keep their place across a redraw (Photos redraws as it grows and as uploads arrive).
  view.scrollTop = state.view === "settings" || state.view === "photos" ? keep : 0;
  if (state.view === "photos") morePhotos(); // a list shorter than the screen fills it at once
}

function setMode(mode, fromId) {
  const from = state.mode;
  const changed = mode !== from;
  state.mode = mode;
  // Each time the wall goes dark it asks the screen service for off at least once (see R.screenAction).
  if (changed && mode === "sleep") state.screenOffSent = false;
  drawShowUi();
  // Waking in sleep hours: the Pi server reads nothing then, so the week shown may be hours old.
  // Ask it for one read (it reads only if the last is over three minutes old), then redraw.
  if (R.needsWakeRead(from, mode)) {
    postJson("/api/week/wake", {}).catch(() => undefined).then(() => loadWeek());
  }
  document.body.classList.toggle("mode-panel", mode === "panel");
  document.body.classList.toggle("mode-sleep", mode === "sleep");
  panel.hidden = mode !== "panel";
  // A text waiting to be seen drops in as the panel or the photos come up.
  if (mode === "panel") stickOn(document.getElementById("todaynotes"));
  if (mode === "show") { stickOn($("notes")); stickOn($("notes-right")); }
  // The day's countdown reveal waits for the wall to be awake (2026-12-17).
  if (mode !== "sleep") setTimeout(checkReveal, 800);
  // The photos or a dark screen never sit under the viewer: leaving the panel closes it.
  // An app still playing drops behind the wall instead (David, 2026-12-07); the screen service decides which.
  if (mode !== "panel" && viewerUp()) awayViewer();
  // A photo touched on the Photos page shows the photo alone; the idle screensaver keeps its extras.
  document.body.classList.toggle("clean-show", R.cleanShow(mode, state.manualShow));
  if (!show) return;
  // A photo touched on the Photos page restarts the slideshow from it, even if it is already running.
  if (mode === "show" && fromId && !changed) { show.start(fromId, R.PHOTO_HOLD_MS); return; }
  // Going dark lets the photos go (memory, 2026-11-21); an older app.js without release() just stops.
  const step = R.photoStep(from, mode);
  if (step === "start") show.start(fromId, fromId ? R.PHOTO_HOLD_MS : undefined);
  else if (step === "release") (show.release ? show.release() : show.stop());
  else if (step === "stop") show.stop();
}

function tick() {
  const now = new Date();
  const inWindow = R.inCalendarWindow(state.settings.schedule, now);
  const idleMs = Date.now() - state.lastInput;
  // While the viewer window is up the wall never sees a touch (they land in the other window), so it never
  // counts as left alone: the screen service closes the viewer after its own idle time instead.
  // A ring at the door stays up until Close or its own two minutes (pollDoorbell), whatever the idle time.
  // A game being played holds the screensaver off for at least WORD_IDLE_MS since the last touch (David, 2026-12-13),
  // then the wall goes back as usual.
  // The day's countdown sheet stays until Close (David, 2027-01-01); sleep hours still turn the screen off over it.
  const dayCard = Boolean(state.cdSheet && state.cdSheet.dayId) && !R.asleep(state.settings.sleep, now);
  const idleLimitMs = viewerUp() || state.ding || state.timers.done.length || dayCard ? Infinity
    : state.view === "apps" && state.appsOpen === "trivia" && triviaLive() ? Math.max(state.settings.idleSeconds * 1000, TRIVIA_IDLE_MS)
    : state.view === "apps" && (state.appsOpen === "word" || state.appsOpen === "trivia" || state.appsOpen === "sky" || state.appsOpen === "hop") ? Math.max(state.settings.idleSeconds * 1000, WORD_IDLE_MS)
    : chessShown() ? Math.max(state.settings.idleSeconds * 1000, CHESS_IDLE_MS)
    : state.settings.idleSeconds * 1000;
  const next = R.nextMode({
    mode: state.mode, manualShow: state.manualShow, manualSleep: state.manualSleep, inWindow, wasInWindow: state.wasInWindow, idleMs, idleLimitMs,
    asleep: R.asleep(state.settings.sleep, now),
  });
  state.wasInWindow = inWindow;
  // Left alone, the panel goes back to this week's calendar. An open Countdowns sheet is left open (David,
  // 2026-12-17: "do not auto close it"): the screensaver and sleep still come over it, and it is there after.
  // Week or Month stays as chosen (David, 2026-11-27); the month goes back to this one.
  if (state.mode === "panel" && idleMs >= idleLimitMs && (state.view !== "calendar" || state.weekOffset !== 0 || state.monthOffset !== 0 || state.weekPick || state.add || state.day || state.meal || state.usb || state.phone || state.photosAdd || state.person || state.timerSheet || state.gridDelete || state.pollSheet || state.pollsQr || state.guideSheet)) {
    state.weekPick = null;
    state.pollSheet = null;
    state.pollsQr = null;
    state.guideSheet = null;
    leaveWord();
    leaveTrivia();
    leaveSky();
    leaveHop();
    if (state.appsOpen === "chess") state.appsOpen = null;
    state.timerSheet = null;
    state.playingSheet = null;
    state.gridDelete = null;
    state.person = null;
    state.add = null;
    state.day = null;
    state.meal = null;
    // The Photos sheets go too, or they would stay up over the calendar (a USB import in progress keeps the wall awake, below).
    state.usb = null;
    state.phone = null;
    state.photosAdd = false;
    drawAdd();
    state.view = "calendar";
    state.weekOffset = 0;
    state.monthOffset = 0; state.calKeep = null;
    draw();
  }
  if (next.mode !== state.mode) {
    state.manualShow = next.manualShow;
    if (next.mode === "panel") { state.view = "calendar"; state.weekOffset = 0; state.monthOffset = 0; state.calKeep = null; state.person = null; draw(); }
    setMode(next.mode);
    void syncScreen();
  }
  // Once a night, while the screen is dark, the page reloads itself (a guard against slow growth).
  const busy = Boolean(state.add || state.day || state.meal || state.weekPick || state.usb);
  if (R.nightlyReloadDue(pageLoadedAt, now, state.mode, busy)) location.reload();
}

const setPath = (path, value) => path.split(".").reduceRight((acc, key) => ({ [key]: acc }), value);
const getPath = (path) => path.split(".").reduce((o, k) => o[k], state.settings);
// Whole numbers come back as numbers (the screensaver's start, 2026-12-09); every other value is a word.
const parse = (v) => (v === "true" ? true : v === "false" ? false : /^\d+$/.test(v) ? Number(v) : v);

/** The calendar's times, copied, for a change that saves the whole list (2026-12-09). */
const calendarTimes = () => ((state.settings.schedule || {}).times || []).map((w) => ({ from: w.from, to: w.to, days: [...(w.days || [])] }));

/**
 * A calendar time's sheet (2026-12-09): a copy of the time is changed there, and Save (or Add) writes the whole list.
 * Close changes nothing. A new time starts an hour after the last one ends (7 AM if none), on every day.
 */
function openCalendarTime(which) {
  const list = calendarTimes();
  if (which === "new") {
    if (list.length >= 8) return;
    const last = list.reduce((m, w) => Math.max(m, w.to), 0);
    const from = Math.min(last ? last + 60 : 420, 1380);
    state.calTime = { i: null, from, to: Math.min(from + 60, 1440), days: [0, 1, 2, 3, 4, 5, 6] };
  } else {
    const w = list[Number(which)];
    if (!w) return;
    state.calTime = { i: Number(which), ...w };
  }
  drawAdd();
}

function onCalendarTime(d) {
  const c = state.calTime;
  if (d.ct === "close") { state.calTime = null; drawAdd(); return; }
  if (d.ctEdge) {
    const v = c[d.ctEdge] + Number(d.by);
    if (d.ctEdge === "from" && (v < 0 || v >= c.to)) return;
    if (d.ctEdge === "to" && (v > 1440 || v <= c.from)) return;
    c[d.ctEdge] = v;
    drawAdd();
    return;
  }
  if (d.ctDay !== undefined) {
    const day = Number(d.ctDay);
    c.days = c.days.includes(day) ? c.days.filter((x) => x !== day) : [...c.days, day].sort((a, b) => a - b);
    drawAdd();
    return;
  }
  if (d.ct === "remove" && c.i !== null) {
    state.calTime = null;
    drawAdd();
    save({ schedule: { times: calendarTimes().filter((_w, i) => i !== c.i) } });
    return;
  }
  if (d.ct === "save" && c.days.length) {
    const list = calendarTimes();
    const w = { from: c.from, to: c.to, days: [...c.days] };
    if (c.i === null) list.push(w); else list[c.i] = w;
    state.calTime = null;
    drawAdd();
    save({ schedule: { times: list.slice(0, 8) } });
  }
}

// A USB tile says "Loading…" until its small copy arrives, and "No preview" if it cannot be made (rubric tracker
// row 21). Image load and error do not bubble, so listen while they go down.
function tileImage(event) {
  const img = event.target;
  if (!(img instanceof HTMLImageElement)) return;
  // A dish whose photo can't be read is shown without one.
  if (event.type === "error" && img.classList.contains("meal-photo")) return img.remove();
  const tile = img.closest(".usb-tile");
  if (!tile) return;
  tile.classList.remove("usb-loading");
  if (event.type === "error") tile.classList.add("usb-nopreview");
}
$("sheet").addEventListener("load", tileImage, true);
$("sheet").addEventListener("error", tileImage, true);

panel.addEventListener("click", (event) => {
  if (Date.now() < state.swallowUntil) return;
  // The viewer's Close bar sits over everything and takes its taps first.
  if (event.target.closest("[data-viewer=close]")) { closeViewer(); return; }
  if (event.target.closest("[data-viewer=back]")) { void awayViewer("/viewer/back"); return; }
  if (event.target.closest("[data-viewer=timers]")) { void timersOverViewer(); return; }
  const volTap = event.target.closest("[data-viewer=vol-down], [data-viewer=vol-up]");
  if (volTap) { if (!volTap.disabled) setVolume(R.volumeStep(volumeNow(), volTap.dataset.viewer === "vol-up" ? 1 : -1)); return; }
  // A text's Dismiss, in the row under the header, works whatever screen is open.
  const dismiss = event.target.closest("[data-note-dismiss]");
  if (dismiss && !state.weekPick) { void dismissNote(dismiss.dataset.noteDismiss); return; }
  // A text peeking out of today's stack comes to the front.
  // The week picker is a pop-over: a tap anywhere outside it only closes it, so nothing opens under it.
  if (state.weekPick && !event.target.closest(".week-picker, [data-week-pick]")) { state.weekPick = null; draw(); return; }
  const t = event.target.closest("button");
  // A ring at the door sits over everything and takes every tap; its one button is Close.
  if (state.ding) { if (t && panel.contains(t) && t.dataset.ding === "close") closeDing(); return; }
  // A poll's sheet takes every tap while it is open: Close, Vote by a choice, a name, or Back from the names.
  if (state.pollSheet) {
    if (!t || !panel.contains(t)) return;
    const sh = state.pollSheet;
    if (t.dataset.poll === "close") closePollSheet();
    else if (t.dataset.poll === "back") { sh.pick = null; sh.error = null; drawAdd(); }
    else if (t.dataset.pollVote !== undefined) { sh.pick = Number(t.dataset.pollVote); sh.flash = null; sh.error = null; drawAdd(); }
    else if (t.dataset.pollName !== undefined) void votePoll(Number(t.dataset.pollName));
    return;
  }
  // Today's countdown chip, like the Poll chip, sits inside the day's button.
  if (event.target.closest("[data-countdowns=open]") && !state.add && !state.day && !state.meal && !state.cdSheet) { void openCountdowns(); return; }
  // Today's Poll chip sits inside the day's button, so it is found before the day itself.
  if (event.target.closest("[data-polls-back]") && !state.add && !state.day && !state.meal) { void bringPollsBack(); return; }
  // A poll's note on today opens its sheet (a drag that moved is swallowed above).
  const pollNote = !t && !state.weekPick ? event.target.closest("[data-poll-open]") : null;
  if (pollNote && !state.add && !state.day && !state.meal) { openPollSheet(pollNote.dataset.pollOpen); return; }
  // A timer that has ended sits over everything else (below a ring) and takes every tap: Stop, or +1 min.
  if (state.timers.done.length) { if (t && panel.contains(t)) onTimer(t.dataset); return; }
  // The Apps screen's Timer tile, or the floating timer while one runs, opens the Timers sheet over whatever sheet is not open.
  if (t && t.dataset.timers === "open" && !state.wifi && !state.home && !state.calTime && !state.phone && !state.usb && !state.photosAdd && !state.gridDelete && !state.add && !state.day && (!state.meal || mealJustShown())) { openTimers(); return; }
  // Over a meal being read, a tap on the floating timer opens Timers over it, and Close comes back to the meal
  // (David, 2026-12-08). Over any other sheet the timer is still on top, but a tap on it does nothing there: a
  // half-filled form under it is never thrown away. It still drags.
  if (t && t.id === "timerfloat") return;
  // The Playing sheet (David, 2026-12-20) takes every tap while it is open.
  if (state.playingSheet) { if (t && panel.contains(t)) onPlaying(t.dataset); return; }
  // The Timers sheet takes every tap while it is open.
  if (state.timerSheet) { if (t && panel.contains(t)) onTimer(t.dataset); return; }
  // The Wi-Fi sheet takes every tap while it is open.
  if (state.wifi) { if (t && panel.contains(t)) onWifi(t.dataset); return; }
  // The Home sheet takes every tap while it is open.
  if (state.home) { if (t && panel.contains(t)) onHome(t.dataset); return; }
  // So does a calendar time's sheet (Settings > Display > Sleep, 2026-12-09).
  if (state.calTime) { if (t && panel.contains(t)) onCalendarTime(t.dataset); return; }
  // So does the Countdowns sheet; its one button is Close.
  if (state.cdSheet) {
    if (t && panel.contains(t) && t.dataset.countdowns === "close") closeCountdowns();
    return;
  }
  // So does the house guide's.
  if (state.guideSheet) { if (t && panel.contains(t)) onGuide(t.dataset); return; }
  // So does Apps > Polls' code sheet; its one button is Close.
  if (state.pollsQr) {
    if (t && panel.contains(t) && t.dataset.pollsQr === "close") closePollsQr();
    return;
  }
  // So does the phone-upload sheet; its one button is Close.
  if (state.phone) {
    if (t && panel.contains(t)) { if (t.dataset.phone === "close") closePhone(); else if (t.dataset.phone === "back" && state.phone.back) backPhone(); }
    return;
  }
  // So does the USB picker.
  if (state.usb) { if (t && panel.contains(t)) onUsb(t.dataset); return; }
  // So does the "Add photos" step.
  if (state.photosAdd) { if (t && panel.contains(t)) onPhotosAdd(t.dataset); return; }
  // So does "Delete this photo?" from a tile's X.
  if (state.gridDelete) { if (t && panel.contains(t)) onGridDelete(t.dataset.photoDel); return; }
  // A tap on the add sheet away from any button closes Where's type-ahead list.
  if (!t && state.add && !state.add.suggestOff) { state.add.suggestOff = true; drawAdd(); return; }
  const words = state.meal && !state.add ? event.target.closest("[data-meal-text]") : null;
  if (words) { placeCaret(words, event); return; }
  if (!t || !panel.contains(t)) return;
  const d = t.dataset;
  // The meal form has its own keyboard; its keys go to the meal, not to the add sheet.
  if (state.meal && !state.add) { onMeal(d); return; }
  if (d.mealAddOpen) { openMealAdd(); return; }
  // Away from this week, openMealSheet takes that week's reading itself.
  if (d.mealOpen) { openMealSheet(d.mealOpen, Number(d.mealAt), state.weekOffset === 0 ? state.reading.data : undefined); return; }
  // Every data-add-* button (the Repeats step's included), the keys and the time keys go to the add sheet.
  if (d.add || d.key || d.keyAct || d.timeKey || d.timePm || d.timeSet || Object.keys(d).some((k) => /^add[A-Z]/.test(k))) { onAdd(d); return; }
  if (state.add) return;
  if (d.dayItem !== undefined || d.dayPage !== undefined || d.dayScope || d.dayAct) { onDay(d); return; }
  if (state.day) return;
  // A tap on a day's meals opens the meal sheet, before the day's own tap.
  const meals = event.target.closest("[data-meals]");
  if (meals && d.day) { openMealSheet(meals.dataset.meals); return; }
  if (d.day) {
    const card = event.target.closest("[data-ev]");
    const title = card && card.querySelector(".ev-title");
    openDay(d.day, card && title ? { at: Number(card.dataset.ev), title: title.textContent } : undefined);
    return;
  }
  if (d.settingsTab) { state.settingsTab = R.settingsTab(d.settingsTab); view.scrollTop = 0; draw(); if (state.settingsTab === "general") void refreshWifi(); return; }
  if (d.sleepNow !== undefined) { sleepNow(); return; }
  if (d.readNow !== undefined) { void readNow(); return; }
  if (d.homeOpen !== undefined) { openHome(); return; }
  if (d.wifiOpen !== undefined) { openWifi(); return; }
  if (d.photosAddOpen !== undefined) { openPhotosAdd(); return; }
  if (state.view === "house" && Object.keys(d).some((k) => /^house[A-Z]/.test(k))) { onHouse(d); return; }
  // While music plays behind the wall the rail reads "Playing" (David, 2026-12-07); a tap opens the Playing sheet
  // (David, 2026-12-20), which has All apps for the Apps screen.
  if (d.view === "apps" && R.railAppsLabel(state.viewer) === "Playing") { openPlaying(); return; }
  if (d.view) { if (!R.sectionShown(state.settings, d.view)) return; if (state.appsOpen === "sky") leaveSky(); if (state.appsOpen === "hop") leaveHop(); if (d.view !== state.view) state.settingsTab = "display"; state.view = d.view; state.photoLimit = 0; view.scrollTop = 0; state.weekOffset = 0; state.monthOffset = 0; state.calKeep = null; state.weekPick = null; state.wxDay = null; draw(); if (d.view === "photos") void refreshUploads(); if (d.view === "house") startHouse(); else stopHouse(); if (d.view === "apps") { state.appsPage = 0; state.appsOpen = null; void loadApps(); } return; }
  if (d.wxDay) { if (state.view === "weather") { state.wxDay = d.wxDay; draw(); } return; }
  // One person's calendar, or everyone's. Tapping the chosen person again keeps them (David, 2026-12-04: a double tap
  // went back to Everyone); Everyone, or leaving the wall alone, goes back.
  if (d.personAll !== undefined) { state.person = null; draw(); return; }
  if (d.person !== undefined) { state.person = d.person; draw(); return; }
  if (d.calView) {
    state.weekPick = null;
    if (d.calView === calView()) { draw(); return; }
    // Keep the date being looked at across Week / Month (David, 2026-12-04); the week left is remembered for the way back.
    const b = weekBasis();
    const to = d.calView === "month" ? "month" : "week";
    const kept = to === "week" ? state.calKeep : null;
    if (to === "month") state.calKeep = { weekOffset: state.weekOffset, monthOffset: 0 };
    const next = R.calSwitch(b.today, b.weekStart, to, state.weekOffset, state.monthOffset, kept);
    if (to === "month") state.calKeep.monthOffset = next.monthOffset;
    else state.calKeep = null;
    state.weekOffset = next.weekOffset;
    state.monthOffset = next.monthOffset;
    if (to === "week" && next.weekOffset !== 0) ensureWeek(next.weekOffset);
    save({ calendar: { view: to } });
    return;
  }
  if (d.month) { goMonth(d.month === "today" ? "today" : Number(d.month)); return; }
  if (d.weekPick) {
    const b = weekBasis();
    state.weekPick = d.weekPick === "open" && state.weekPick === null ? R.weekPickerMonth(b.today, b.weekStart, state.weekOffset) : null;
    draw();
    return;
  }
  if (d.weekMonth && state.weekPick) { state.weekPick = R.addMonths(state.weekPick, Number(d.weekMonth)); draw(); return; }
  if (d.weekTo !== undefined) { goWeek(R.clampWeek(Number(d.weekTo)) - state.weekOffset); return; }
  if (d.week) { goWeek(d.week === "today" ? "today" : Number(d.week)); return; }
  if (d.appsPage !== undefined) { goAppsPage(Number(d.appsPage) === -1 ? -1 : 1); return; }
  if (d.youtube !== undefined) { openPick(Number(d.youtube), d.youtube); return; }
  if (d.guide === "open") { openGuide(); return; }
  if (d.pollsQr === "open") { void openPollsQr(); return; }
  if (d.appsOpen !== undefined) { if (d.appsOpen === "youtube") { state.appsOpen = "youtube"; state.appsPage = 0; draw(); } else if (d.appsOpen === "word") openWord(); else if (d.appsOpen === "trivia") openTrivia(); else if (d.appsOpen === "sky") openSky(); else if (d.appsOpen === "hop") openHop(); else if (d.appsOpen === "chess") openChess(); return; }
  if (d.appsBack !== undefined) { leaveWord(); leaveTrivia(); leaveSky(); leaveHop(); state.appsOpen = null; draw(); return; }
  if (d.skyAct !== undefined || d.skyPlayer !== undefined) { onSky(d); return; }
  if (d.hopAct !== undefined || d.hopPlayer !== undefined) { onHop(d); return; }
  if (d.triviaAct !== undefined) { void triviaAct(d.triviaAct); return; }
  if (d.triviaCat !== undefined) { if (R.TRIVIA_CATS.some(([k]) => k === d.triviaCat)) { state.trivia.cat = d.triviaCat; draw(); } return; }
  if (d.triviaCount !== undefined) { const n = Number(d.triviaCount); if (n === 10 || n === 20) { state.trivia.count = n; draw(); } return; }
  if (d.wordPlayer !== undefined) { pickWordPlayer(d.wordPlayer); return; }
  if (d.wordKey !== undefined) { wordKey(d.wordKey); return; }
  if (d.appShow !== undefined) { void showViewer(); return; }
  if (d.app !== undefined) { openWebApp(Number(d.app), d.app); return; }
  if (d.photoDel && ID.test(d.photoDel)) { openGridDelete(d.photoDel); return; }
  if (d.photo && ID.test(d.photo)) { state.manualShow = true; setMode("show", d.photo); return; }
  if (d.set) { save(setPath(d.set, parse(d.value))); return; }
  if (d.step) {
    const v = Math.min(Number(d.max), Math.max(Number(d.min), getPath(d.step) + Number(d.by)));
    if (v !== getPath(d.step)) save(setPath(d.step, v));
    return;
  }
  if (d.clock) {
    // A time of day wraps at midnight. Starting and ending at the same minute is refused by the server, so skip over it.
    const other = d.clock === "sleep.from" ? state.settings.sleep.to : state.settings.sleep.from;
    let v = (getPath(d.clock) + Number(d.by) + 1440) % 1440;
    if (v === other) v = (v + Number(d.by) + 1440) % 1440;
    save(setPath(d.clock, v));
    return;
  }
  if (d.winOpen !== undefined) { openCalendarTime(d.winOpen); return; }
});

// Any touch, click or key counts as someone being here. During the slideshow the first one
// only brings the panel back: it must not also press whatever appears under the finger.
// The question over a held photo (David, 2026-11-30): a long press on the photo opens "Delete this photo?" (Delete, Cancel).
// It lives outside the panel, which is hidden while a slideshow plays, and a touch on it never leaves the slideshow.
// There is no bar on the photo: a tap leaves, as it always did.
// The long press waiting to open the delete question; any lift, cancel, move past the slop or new touch ends it.
let pressTimer = 0;
function heldItem() {
  return state.heldId && show && show.items ? show.items().find((i) => i.id === state.heldId) || null : null;
}
function drawShowUi() {
  const held = state.mode === "show" && state.manualShow;
  if (!held) {
    state.heldId = null;
    state.photoDelete = null;
    cancelPress();
    showui.hidden = true;
    showui.innerHTML = "";
    return;
  }
  const pd = state.photoDelete;
  showui.innerHTML = pd ? `<div class="sheet-wrap">${R.renderPhotoDelete({ item: pd.item, now: Date.now(), busy: pd.busy, error: pd.error })}</div>` : "";
  showui.hidden = !pd;
}
document.addEventListener("mantel-photo", (e) => {
  const id = e && e.detail && e.detail.id;
  if (typeof id !== "string") return;
  // A question open over a photo keeps naming that photo: nothing advances while it is open.
  if (!state.photoDelete) state.heldId = id;
});
function openPhotoDelete() {
  const item = heldItem();
  // Only over a photo opened from Photos: in the wall's own slideshow nothing is held and nothing is drawn.
  if (!state.manualShow || !R.canDeletePhoto(item) || state.photoDelete) return false;
  state.photoDelete = { id: item.id, item, busy: false, error: false };
  if (show && show.pause) show.pause();
  drawShowUi();
  return true;
}
// The X on a Photos tile (David's card, 2026-12-07): the same question as the long press, asked over the grid.
function openGridDelete(id) {
  const item = show && show.items ? show.items().find((i) => i.id === id) || null : null;
  if (!R.canDeletePhoto(item)) return;
  state.gridDelete = { id, item, busy: false, error: false };
  drawAdd();
}
function onGridDelete(act) {
  if (act === "close") { state.gridDelete = null; drawAdd(); return; }
  if (act === "commit") void commitGridDelete();
}
async function commitGridDelete() {
  const g = state.gridDelete;
  if (!g || g.busy) return;
  g.busy = true;
  g.error = false;
  drawAdd();
  const r = await postJson("/api/photos/delete", { id: g.id });
  if (state.gridDelete !== g) return;
  if (r && (r.ok === true || r.error === "not_found")) {
    state.gridDelete = null;
    drawAdd();
    toast("Deleted.");
    // The grid reads the list again from the Pi (the slideshow is not running, so nothing is discarded from it).
    if (show && show.refresh) show.refresh().then(() => { if (state.view === "photos" && state.mode === "panel") draw(); }, () => {});
    return;
  }
  g.busy = false;
  g.error = true;
  drawAdd();
}
function closePhotoDelete() {
  if (!state.photoDelete) return;
  state.photoDelete = null;
  // The photo is held for the usual 20 seconds again, then the slideshow plays on.
  if (show && show.resume) show.resume(R.PHOTO_HOLD_MS);
  drawShowUi();
}
async function commitPhotoDelete() {
  const pd = state.photoDelete;
  if (!pd || pd.busy) return;
  pd.busy = true;
  pd.error = false;
  drawShowUi();
  const r = await postJson("/api/photos/delete", { id: pd.id });
  // Closed while the request was out: dropped. (The Pi's list catches up at its next read.)
  if (state.photoDelete !== pd) return;
  if (r && (r.ok === true || r.error === "not_found")) {
    state.photoDelete = null;
    const left = show && show.discard ? show.discard(pd.id, R.PHOTO_HOLD_MS) : 0;
    state.heldId = null;
    // The next photo coming up is the answer; the last one goes back to Photos and says so.
    if (left <= 0) { wakePanel(700, "photos"); toast("Deleted."); return; }
    drawShowUi();
    return;
  }
  pd.busy = false;
  pd.error = true;
  drawShowUi();
}
showui.addEventListener("click", (e) => {
  const b = e.target && e.target.closest ? e.target.closest("[data-show]") : null;
  if (!b) return;
  const act = b.dataset.show;
  if (act === "close") closePhotoDelete();
  else if (act === "delete-commit") void commitPhotoDelete();
});

function onInput(e) {
  const idleFor = Date.now() - state.lastInput;
  state.lastInput = Date.now();
  // Someone is back at a month left alone: read its other weeks now if they are older than 15 minutes.
  // Not a redraw here (that would move what is under the finger); a reading that arrives redraws.
  if (monthShown() && state.mode === "panel" && idleFor >= R.MONTH_KEEP_MS) for (const k of monthOffsets()) if (k !== 0) ensureWeek(k, R.MONTH_KEEP_MS);
  if (e && e.type === "pointerdown") cancelPress();
  // The question over a held photo takes its own touches: they never swipe or leave the slideshow.
  if (state.mode === "show" && e && e.target && typeof e.target.closest === "function" && e.target.closest("#showui")) { showFrom = null; return; }
  // With the question open, Escape closes it and no other key does anything (arrows never move the photo under it).
  if (state.mode === "show" && state.photoDelete && e && e.type === "keydown") {
    if (e.key === "Escape") closePhotoDelete();
    return;
  }
  // A text's x over the photos closes that text and nothing else: the slideshow stays up (David, 2026-12-06).
  const noteX = state.mode === "show" && e && e.type === "pointerdown" && e.target && typeof e.target.closest === "function"
    ? e.target.closest("#notes [data-note-dismiss], #notes-right [data-note-dismiss]") : null;
  if (noteX) { showFrom = null; void dismissNote(noteX.dataset.noteDismiss); return; }
  // In the slideshow a touch is decided when the finger lifts: a swipe moves through the photos, a tap
  // leaves (onShowUp). Arrow keys swipe; any other key leaves. Dark (sleep) still wakes on the first touch.
  if (state.mode === "show" && e && e.type === "pointerdown") {
    showFrom = e.isPrimary === false ? null : { x: e.clientX, y: e.clientY };
    // A finger held still on a photo opened from Photos asks to delete it (David, 2026-11-30). The lift after it is not a tap.
    if (showFrom && state.manualShow && !state.photoDelete) {
      pressTimer = setTimeout(() => {
        pressTimer = 0;
        if (!showFrom) return;
        showFrom = null;
        openPhotoDelete();
      }, R.LONG_PRESS_MS);
    }
    return;
  }
  if (state.mode === "show" && e && e.type === "keydown" && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
    if (show && show.step) show.step(e.key === "ArrowRight" ? 1 : -1, R.PHOTO_HOLD_MS);
    return;
  }
  if (state.mode === "show" || state.mode === "sleep") wakePanel(700, state.mode === "show" && state.manualShow ? "photos" : "calendar");
}

// Where a touch in the slideshow began; null when none is down.
let showFrom = null;
function cancelPress() { clearTimeout(pressTimer); pressTimer = 0; }
function onShowMove(e) {
  if (!pressTimer || !showFrom) return;
  if (Math.hypot(e.clientX - showFrom.x, e.clientY - showFrom.y) > R.LONG_PRESS_SLOP) cancelPress();
}
function onShowUp(e) {
  cancelPress();
  if (state.mode !== "show" || !showFrom) { showFrom = null; return; }
  const g = R.showGesture(e.clientX - showFrom.x, e.clientY - showFrom.y);
  showFrom = null;
  if (g !== "tap" && show && show.step) { show.step(g === "next" ? 1 : -1, R.PHOTO_HOLD_MS); return; }
  // A tap leaves the slideshow: back to Photos when it was started there, else to the calendar.
  wakePanel(700, state.manualShow ? "photos" : "calendar");
}

/**
 * Back from the slideshow or the dark screen: to this week's calendar, or to Photos when the slideshow was
 * started from a photo there (David, 2026-11-29). The first touch only wakes it.
 */
function wakePanel(swallowMs, toView = "calendar") {
  state.swallowUntil = Date.now() + swallowMs;
  state.manualShow = false;
  state.manualSleep = false;
  drawShowUi();
  state.add = null;
  state.day = null;
  drawAdd();
  state.view = toView === "photos" ? "photos" : "calendar";
  state.weekOffset = 0;
  state.monthOffset = 0; state.calKeep = null;
  draw();
  setMode("panel");
  void syncScreen();
}

// The doorbell (David, 2026-12-06). The `mantel-ring` service (src/ring-cli.ts) answers on 127.0.0.1; not installed
// or down: no answer, nothing shows, and Settings has no Doorbell line. Asked every 2 seconds (it is on this Pi).
const RING = "http://127.0.0.1:8790";
// The last ring shown or closed: a ring shows once.
let dingSeen = null;
// The service's last answer (Settings > Status), or null when it did not answer.
let doorbellAnswer = null;
let dingBusy = false;

async function pollDoorbell() {
  if (dingBusy) return;
  dingBusy = true;
  let answer = null;
  try {
    const r = await R.fetchWhole(RING + "/ding", { cache: "no-store" });
    answer = r.ok ? await r.json() : null;
  } catch {
    answer = null;
  } finally {
    dingBusy = false;
  }
  const had = Boolean(doorbellAnswer);
  doorbellAnswer = answer && typeof answer === "object" ? answer : null;
  if (had !== Boolean(doorbellAnswer) && state.view === "settings" && state.mode === "panel") draw();
  const now = Date.now();
  if (state.ding) {
    const d = doorbellAnswer && doorbellAnswer.ding;
    if (!R.dingStillUp(state.ding, now)) { closeDing(); return; }
    // Its picture came (or will not): draw it.
    if (d && d.id === state.ding.id && (d.picture === "ready" || d.picture === "none") && d.picture !== state.ding.picture) {
      state.ding.picture = d.picture;
      drawAdd();
    }
  }
  if (state.settings.doorbell === false) return;
  const next = R.dingToShow(doorbellAnswer, dingSeen, now);
  if (next) showDing(next);
}

// The chime (R.CHIME; David, 2026-12-07). Made with Web Audio, out of the monitor's speakers. Chromium lets a page play
// sound only after a touch unless the kiosk starts with --autoplay-policy=no-user-gesture-required
// (deploy/pi/mantel-kiosk.sh); any touch also lets it play, until the page reloads.
let chimeCtx = null;
function audio() {
  if (!chimeCtx) {
    const A = window.AudioContext || window.webkitAudioContext;
    if (!A) return null;
    chimeCtx = new A();
  }
  return chimeCtx;
}
document.addEventListener("pointerdown", () => { const c = audio(); if (c && c.state === "suspended") void c.resume(); }, { capture: true, passive: true });

function playChime(notes = R.CHIME) {
  const c = audio();
  if (!c) return;
  const play = () => {
    const t0 = c.currentTime + 0.05;
    for (const n of notes) {
      // A bell: the note and a quieter overtone, struck and fading away.
      for (const [mult, level] of [[1, 0.5], [2.76, 0.12]]) {
        const o = c.createOscillator();
        const g = c.createGain();
        o.type = "sine";
        o.frequency.value = n.hz * mult;
        g.gain.setValueAtTime(0.0001, t0 + n.at);
        g.gain.exponentialRampToValueAtTime(level, t0 + n.at + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + n.at + n.length);
        o.connect(g).connect(c.destination);
        o.start(t0 + n.at);
        o.stop(t0 + n.at + n.length + 0.05);
      }
    }
  };
  if (c.state === "suspended") c.resume().then(play, () => undefined);
  else play();
}

/** A ring: over whatever is on the wall, lit at any hour (David's card, 2026-12-06). */
function showDing(ding) {
  dingSeen = ding.id;
  if (R.chimeOn(state.settings)) {
    // A dark monitor takes a moment to wake, and its speakers with it: chime once it is lit.
    if (state.mode === "panel") doorChime();
    else setTimeout(doorChime, 2500);
  }
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  // The viewer window would sit over it: send it away (a music app still playing goes on behind the wall).
  if (viewerUp()) awayViewer();
  state.ding = ding;
  state.lastInput = Date.now();
  if (state.mode !== "panel") {
    // From the photos or a dark screen, as a touch would (wakePanel also asks the screen to come on).
    wakePanel(0, "calendar");
    return;
  }
  drawAdd();
  void syncScreen();
}

// Kitchen timers (David, 2026-12-07). Kept in the page's own storage, so a reload (nightly, or the watchdog) keeps them.
const TIMERS_KEY = "mantel.timers";
function saveTimers() {
  try { localStorage.setItem(TIMERS_KEY, JSON.stringify(state.timers)); } catch { /* storage off: they last until a reload */ }
}
function loadTimers() {
  let raw = null;
  try { raw = localStorage.getItem(TIMERS_KEY); } catch { raw = null; }
  state.timers = R.readTimers(raw, Date.now());
}
let timerSeq = 0;
const timerId = () => (Date.now().toString(36) + (timerSeq++).toString(36)).slice(-24);

/** A meal sheet that is only showing a meal (not a form, a preview or a write under way): Timers may open over it. */
function mealJustShown() {
  const m = state.meal;
  return Boolean(m && m.step === "view" && !m.busy);
}

function openTimers(name) {
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  state.weekPick = null;
  state.timerSheet = { pick: 10, name: typeof name === "string" ? name : undefined };
  drawAdd();
  drawTimerRail();
}

function setTimers(next) {
  const had = state.timers.done.length;
  state.timers = next;
  saveTimers();
  drawTimerRail();
  drawUpcoming();
  if (had && !next.done.length) bringBackHeld();
}

function onTimer(d) {
  const now = Date.now();
  const sheet = state.timerSheet;
  if (d.timer === "close") { state.timerSheet = null; drawAdd(); bringBackFromTimers(); return; }
  if (d.timer === "stop") { setTimers({ ...state.timers, done: [] }); drawAdd(); return; }
  if (d.timer === "again") { setTimers(R.timerMore(state.timers, d.id, now, Number(d.extra) || 1)); drawAdd(); return; }
  if (d.timer === "restart" && !sheet) { setTimers(R.restartTimer(state.timers, d.id, now)); drawAdd(); return; }
  if (!sheet) return;
  if (d.timer === "pick") sheet.pick = Number(d.minutes);
  else if (d.timer === "less" || d.timer === "plus") sheet.pick = R.timerStep(sheet.pick, d.timer === "plus" ? 1 : -1);
  else if (d.timer === "more") setTimers(R.timerMore(state.timers, d.id, now, Number(d.extra) || 1));
  else if (d.timer === "restart") setTimers(R.restartTimer(state.timers, d.id, now));
  else if (d.timer === "cancel") setTimers(R.cancelTimer(state.timers, d.id));
  else if (d.timer === "start") {
    const next = R.startTimer(state.timers, sheet.pick, now, timerId(), sheet.name);
    if (next !== state.timers) { setTimers(next); state.timerSheet = null; toast(`${R.timerLength(sheet.pick)} timer started.`); }
  }
  drawAdd();
  if (!state.timerSheet) bringBackFromTimers();
}

/**
 * A running timer floats over the wall (David, 2026-12-08: "like a floating movable timer"), in place of the rail's
 * countdown, above every other sheet ("timer should be on top of everything"): shown while one runs, except while
 * the Timers sheet or "Timer done" is up. The Apps tile's countdown
 * goes with it.
 */
function drawTimerRail() {
  drawTimerFloat();
  drawTimerTile();
  drawViewerTimer();
}

/**
 * The running timers in the viewer's Close bar while a recipe or video is open (the floating card would be behind
 * that window). Only the numbers change each second, so Close is never redrawn from under a finger.
 */
function drawViewerTimer() {
  const slot = document.querySelector("#viewerbar .viewer-timer");
  if (!slot) return;
  const now = Date.now();
  const running = state.timers.running;
  if (!running.length) { if (!slot.hidden) { slot.hidden = true; slot.innerHTML = ""; slot.dataset.key = ""; } return; }
  const key = running.map((t) => t.id).join(",");
  if (slot.dataset.key !== key || slot.hidden) {
    slot.innerHTML = R.renderViewerTimer(state.timers, now);
    slot.dataset.key = key;
    slot.hidden = false;
  } else {
    const cells = slot.querySelectorAll(".tf-left");
    running.forEach((t, i) => { const c = cells[i]; const v = R.clockLeft(R.timerLeftMs(t, now)); if (c && c.textContent !== v) c.textContent = v; });
  }
  slot.setAttribute("aria-label", R.timerFloatLabel(state.timers, now).replace(/ Tap to open, drag to move\.$/, ""));
}

// Where the floating timer was dragged to, kept in the page's storage so a reload keeps it (as the timers are kept).
const TIMER_FLOAT_KEY = "mantel.timerFloat";
let timerFloatAt = null;
try { timerFloatAt = JSON.parse(localStorage.getItem(TIMER_FLOAT_KEY) || "null"); } catch { timerFloatAt = null; }
let floatDrag = null;

function timerFloatBox(f) {
  const panelEl = $("panel");
  const rail = $("rail");
  return { w: panelEl.clientWidth, h: panelEl.clientHeight, fw: f.offsetWidth, fh: f.offsetHeight, railW: rail ? rail.offsetWidth : 0 };
}

function drawTimerFloat() {
  const f = $("timerfloat");
  if (!f) return;
  const show = R.railTimerShown(state.timers) && !state.timerSheet && !state.timers.done.length && !state.ding;
  if (!show) { if (!f.hidden) f.hidden = true; return; }
  const now = Date.now();
  // Only the numbers change each second; the card is redrawn when the timers themselves change, so a finger
  // dragging it is never redrawn from under it.
  const key = state.timers.running.map((t) => t.id).join(",");
  if (f.dataset.key !== key || f.hidden) {
    f.innerHTML = R.renderTimerFloat(state.timers, now);
    f.dataset.key = key;
    f.hidden = false;
  } else {
    const cells = f.querySelectorAll(".tf-left");
    state.timers.running.forEach((t, i) => { const c = cells[i]; const v = R.clockLeft(R.timerLeftMs(t, now)); if (c && c.textContent !== v) c.textContent = v; });
  }
  f.setAttribute("aria-label", R.timerFloatLabel(state.timers, now));
  if (floatDrag && floatDrag.moved) return;
  const at = R.timerFloatPlace(timerFloatAt, timerFloatBox(f));
  f.style.left = `${at.x}px`;
  f.style.top = `${at.y}px`;
}

// Drag it anywhere, as the notes drag (a touch, or a mouse over Pi Connect). A small move is still a tap, which opens
// the Timers sheet; a real drag swallows the click it ends with.
$("timerfloat")?.addEventListener("pointerdown", (e) => {
  if (!e.isPrimary) return;
  const f = e.currentTarget;
  floatDrag = { x0: e.clientX, y0: e.clientY, left: parseFloat(f.style.left) || 0, top: parseFloat(f.style.top) || 0, moved: false };
});
document.addEventListener("pointermove", (e) => {
  if (!floatDrag) return;
  const dx = e.clientX - floatDrag.x0;
  const dy = e.clientY - floatDrag.y0;
  if (!floatDrag.moved && Math.hypot(dx, dy) < 8) return;
  floatDrag.moved = true;
  const f = $("timerfloat");
  f.classList.add("dragging");
  const box = timerFloatBox(f);
  const spot = R.timerFloatPlace(R.timerFloatSave(floatDrag.left + dx, floatDrag.top + dy, box), box);
  f.style.left = `${spot.x}px`;
  f.style.top = `${spot.y}px`;
});
function endFloatDrag() {
  if (!floatDrag) return;
  const f = $("timerfloat");
  if (floatDrag.moved) {
    state.swallowUntil = Date.now() + 400;
    timerFloatAt = R.timerFloatSave(parseFloat(f.style.left) || 0, parseFloat(f.style.top) || 0, timerFloatBox(f));
    try { localStorage.setItem(TIMER_FLOAT_KEY, JSON.stringify(timerFloatAt)); } catch { /* storage off: it stays put until a reload */ }
  }
  f.classList.remove("dragging");
  floatDrag = null;
}
document.addEventListener("pointerup", endFloatDrag);
document.addEventListener("pointercancel", endFloatDrag);

/** The Apps screen's Timer tile: only its countdown changes each second, so a finger on it is never redrawn from under it. */
function drawTimerTile() {
  const tile = document.querySelector("#pview .app-timer");
  if (!tile) return;
  const left = R.railTimerShown(state.timers) ? R.railTimerLabel(state.timers, Date.now()) : null;
  const tag = tile.querySelector(".timer-tag");
  if (Boolean(tag) !== Boolean(left)) { tile.outerHTML = R.timerTile(left); return; }
  if (tag && tag.textContent !== left) { tag.textContent = left; tile.setAttribute("aria-label", `Timer, ${left} left`); }
}

/** Once a second: the countdowns on screen, and a timer that has just ended. */
function tickTimers() {
  if (!state.timers.running.length && !state.timers.done.length) return;
  const now = Date.now();
  const before = state.timers.done.length;
  const settled = R.settleTimers(state.timers, now);
  const ended = settled.done.length > before;
  const gone = settled.done.length < before;
  if (ended || gone || settled.running.length !== state.timers.running.length) { state.timers = settled; saveTimers(); }
  if (before && !settled.done.length) bringBackHeld();
  drawTimerRail();
  drawUpcoming();
  if (ended) { showTimerDone(); return; }
  ringTimer(now);
  if (gone) { drawAdd(); return; }
  // Only the numbers change, so a finger on a button is never redrawn from under it.
  if (state.timerSheet) {
    const cells = document.querySelectorAll("#sheet .timer-left");
    state.timers.running.forEach((t, i) => { if (cells[i]) cells[i].textContent = R.clockLeft(R.timerLeftMs(t, now)); });
  }
}

/** A timer ended: over whatever is on the wall, lit at any hour, as a ring at the door is. */
/** The alarm: R.TIMER_CHIME every few seconds while a done timer is up, for two minutes at most. */
function ringTimer(now) {
  if (!state.timers.done.length) { state.timerRing = null; return; }
  if (!R.timerSoundOn(state.settings) || !R.timerRingDue(state.timerRing, now)) return;
  state.timerRing.last = now;
  playChime(R.TIMER_CHIME);
}

function showTimerDone() {
  // A dark monitor takes a moment to wake, and its speakers with it (as for the doorbell).
  const now = Date.now();
  if (!state.timerRing || now - state.timerRing.from >= R.TIMER_RING_MS) state.timerRing = { from: now + (state.mode === "panel" ? 0 : 2500), last: null };
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  // A recipe open over the wall waits behind it for the alarm and comes back after (bringBackHeld).
  if (viewerUp()) awayViewer("/viewer/away?for=timer");
  state.lastInput = Date.now();
  if (state.mode !== "panel") { wakePanel(0, "calendar"); return; }
  drawAdd();
  void syncScreen();
}

/** A music app's sound down for the door chime, or back up to full. The service turns it up by itself if never asked. */
function quietViewer(on) {
  R.fetchWhole(SCREEN + "/viewer/quiet?on=" + (on ? "1" : "0"), { method: "POST", cache: "no-store" }).catch(() => undefined);
}

/** From asking the music down to the chime's first note: time for the service to turn it down. */
const DUCK_LEAD_MS = 300;
/**
 * The door chime over music (David, 2026-12-08: "only lower the music for a brief second for the Ring chime to work,
 * then go back playing the music at high volume"): a music app dips only while the chime sounds, then comes back up
 * to full, while the ring stays on the wall. No music open: the chime plays at once, as before.
 */
function doorChime() {
  if (!(state.viewer && state.viewer.status === "open")) { playChime(); return; }
  quietViewer(true);
  setTimeout(playChime, DUCK_LEAD_MS);
  setTimeout(() => quietViewer(false), DUCK_LEAD_MS + R.chimeMs() + 200);
}

function closeDing() {
  state.ding = null;
  drawAdd();
}

setInterval(() => void pollDoorbell(), 2000);
void pollDoorbell();

// The real screen (David, 2026-11-27). A small service in the desktop session turns it off and on, and
// wakes it at a touch (see src/screen.ts). Not installed or down: nothing is asked; dark stays a black page.
const SCREEN = "http://127.0.0.1:8788";
let screenBusy = false;
// Not before the page has settled its first mode: a reload at night must never light the screen.
let screenReady = false;
let screenAskedAt = 0;
// The last switch the page asked for: {request, at, ok}. A failed one waits SCREEN_RETRY_MS to be re-sent.
let screenLastAsk = null;

// Portrait or landscape (David, 2026-12-18): the screen service turns the picture (src/orientation.ts). The layout
// follows the screen's real shape through CSS, so this only asks; it does not change the page. Sent once per change;
// the service puts it back by itself after a compositor restart. Service not installed: nothing turns, and nothing is said.
let orientationSent = null;
async function syncOrientation() {
  const want = ["left", "right"].includes(state.settings.orientation) ? state.settings.orientation : "landscape";
  if (want === orientationSent) return;
  orientationSent = want;
  try {
    const r = await R.fetchWhole(SCREEN + "/orientation?to=" + want, { method: "POST", cache: "no-store" });
    if (r.status === 409 || r.status === 500) {
      orientationSent = null;
      toast("The screen did not turn. Try again in a moment.");
    }
  } catch {
    // No screen service on this machine (a desktop browser, the demo): nothing to turn.
  }
}

// The wall's volume (David, 2026-12-20; src/volume.ts). A wall setting, so it is kept across a reboot; the screen
// service sets it and puts it back when something else changes it. A tap is heard at once (the screen service is
// asked straight away) and saved a moment later, so quick taps make one save. Asked again every minute, so a screen
// service that restarted (a deploy) has the level again without a reload.
let volumeSent = null;
let volumePending = null;
let volumeSaveTimer = null;
function volumeNow() {
  return R.volumeLevel(volumePending !== null ? volumePending : state.settings.volume);
}
async function sendVolume(level) {
  try {
    const r = await R.fetchWhole(SCREEN + "/volume?level=" + level, { method: "POST", cache: "no-store" });
    if (r.status === 404) return true; // No volume control on this machine (an older screen service).
    return r.ok;
  } catch {
    return true; // No screen service (a desktop browser, the demo): nothing to set.
  }
}
async function syncVolume() {
  const want = volumeNow();
  if (want === volumeSent) return;
  volumeSent = want;
  if (!(await sendVolume(want)) && volumeSent === want) volumeSent = null;
}
setInterval(() => { volumeSent = null; void syncVolume(); }, 60_000);
// A phone's change (the House page) arrives as the wall setting: read it every 3 seconds (this server only, on the Pi).
async function readVolume() {
  if (volumePending !== null) return;
  try {
    const r = await getJson("/api/volume");
    const level = r && Number.isInteger(r.level) ? r.level : null;
    if (level === null || volumePending !== null || level === state.settings.volume) return;
    state.settings = { ...state.settings, volume: level };
    drawViewer();
    if (state.playingSheet) drawAdd();
    void syncVolume();
  } catch {
    /* Keep what we have. */
  }
}
setInterval(() => void readVolume(), 3_000);
function setVolume(level) {
  if (level === volumeNow()) return;
  volumePending = level;
  drawViewer();
  if (state.playingSheet) drawAdd();
  void syncVolume();
  clearTimeout(volumeSaveTimer);
  volumeSaveTimer = setTimeout(async () => {
    const want = volumePending;
    await save({ volume: want });
    // A tap after this save began keeps its own pending level; otherwise the saved one is the level now.
    if (volumePending === want) volumePending = null;
    void syncVolume();
  }, 700);
}

// Set from Mantel's bar over a full-screen video (src/viewer-guard.ts): already heard; the wall keeps and saves it.
// Asked back even when it is the level already here, so the service knows the wall has it.
function takeBarVolume(level) {
  setVolume(level);
  volumeSent = null;
  void syncVolume();
}

// The Playing sheet (David, 2026-12-20): what is playing behind the wall, its volume, Pause or Play, and the way back.
function openPlaying() {
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  const sheet = { playing: null, busy: false };
  state.playingSheet = sheet;
  drawAdd();
  void (async () => {
    try {
      const r = await R.fetchWhole(SCREEN + "/viewer/play", { cache: "no-store" });
      const j = r.ok ? await r.json() : null;
      if (state.playingSheet === sheet) { sheet.playing = j && typeof j.playing === "boolean" ? j.playing : null; drawAdd(); }
    } catch {
      /* Pause stays greyed */
    }
  })();
}
function closePlaying() {
  state.playingSheet = null;
  drawAdd();
}
async function onPlaying(d) {
  const sheet = state.playingSheet;
  if (!sheet) return;
  if (d.playing === "close") { closePlaying(); return; }
  if (d.playing === "vol-down" || d.playing === "vol-up") { setVolume(R.volumeStep(volumeNow(), d.playing === "vol-up" ? 1 : -1)); return; }
  if (d.playing === "show") { closePlaying(); await showViewer(); return; }
  if (d.playing === "apps") {
    closePlaying();
    if (state.appsOpen === "sky") leaveSky();
    if (state.appsOpen === "hop") leaveHop();
    if (state.view !== "apps") state.settingsTab = "display";
    state.view = "apps"; state.appsPage = 0; state.appsOpen = null; state.weekPick = null; view.scrollTop = 0;
    stopHouse();
    draw();
    void loadApps();
    return;
  }
  if ((d.playing === "pause" || d.playing === "play") && !sheet.busy) {
    sheet.busy = true;
    drawAdd();
    let playing = null;
    try {
      const r = await R.fetchWhole(SCREEN + "/viewer/play?to=" + d.playing, { method: "POST", cache: "no-store" });
      const j = r.ok ? await r.json() : null;
      playing = j && typeof j.playing === "boolean" ? j.playing : null;
    } catch {
      playing = null;
    }
    if (state.playingSheet !== sheet) return;
    sheet.busy = false;
    if (playing === null) toast(d.playing === "pause" ? "The music did not pause. Try again in a moment." : "The music did not start. Try again in a moment.");
    else sheet.playing = playing;
    drawAdd();
  }
}

async function syncScreen() {
  if (screenBusy || !screenReady) return;
  screenBusy = true;
  screenAskedAt = Date.now();
  try {
    const r = await R.fetchWhole(SCREEN + "/screen", { cache: "no-store" });
    if (!r.ok) return;
    const status = await r.json();
    // The first answer sets the count; a service that started again by itself sets it back to 0.
    state.screenWakes = R.screenSeen(state.screenWakes, status);
    const pageWarning = status.pageWarning === true;
    if (pageWarning !== (state.pageWarning === true)) {
      state.pageWarning = pageWarning;
      if (state.view === "settings" && state.mode === "panel") draw();
    }
    const act = R.screenAction(state.mode, status, state.screenWakes, state.screenOffSent === true);
    if (act.wake) {
      state.screenWakes = status.wakes;
      screenLastAsk = null;
      // A touch woke the screen; the browser may never have seen it. The next touch, a moment later,
      // must not press whatever is under the finger.
      state.lastInput = Date.now();
      if (state.mode === "show" || state.mode === "sleep") wakePanel(1500);
      return;
    }
    if (act.request && R.screenAskDue(screenLastAsk, act.request, Date.now())) {
      const q = act.request === "off" ? "?seen=" + state.screenWakes : "";
      if (act.request === "off") state.screenOffSent = true;
      const sent = await R.fetchWhole(SCREEN + "/screen/" + act.request + q, { method: "POST", cache: "no-store" });
      screenLastAsk = { request: act.request, at: Date.now(), ok: sent.ok };
    }
  } catch {
    // Not there: the black page is the fallback.
  } finally {
    screenBusy = false;
  }
}

// While dark, ask every second, so a touch brings the calendar back at once; otherwise every few seconds
// (each question also tells the service the page is alive).
setInterval(() => {
  if (state.mode === "sleep" || Date.now() - screenAskedAt >= 5000) void syncScreen();
}, 1000);

/** The Sleep button: dark now, until someone touches the screen. */
function sleepNow() {
  state.manualSleep = true;
  state.manualShow = false;
  state.add = null;
  state.day = null;
  state.meal = null;
  state.guideSheet = null;
  drawAdd();
  setMode("sleep");
  // A person pressed Sleep: ask now, even if an off failed a moment ago.
  screenLastAsk = null;
  void syncScreen();
}
document.addEventListener("pointerdown", onInput, true);
document.addEventListener("keydown", onInput, true);
document.addEventListener("pointerup", onShowUp, true);
document.addEventListener("pointermove", onShowMove, true);
document.addEventListener("pointercancel", () => { cancelPress(); showFrom = null; }, true);
// A long press must not bring up the browser's own menu over the photo.
document.addEventListener("contextmenu", (e) => { if (state.mode === "show") e.preventDefault(); }, true);
// A real keyboard (a USB one, or Pi Connect) types into the add sheet too.
document.addEventListener("keydown", (e) => {
  // A ring at the door: Escape is Close, and no other key does anything under it.
  if (state.ding && state.mode === "panel") { if (e.key === "Escape") { e.preventDefault(); closeDing(); } return; }
  // The Wi-Fi sheet: Escape goes back a step (or closes); on the password step Enter joins and a real keyboard types.
  if (state.wifi && state.mode === "panel" && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const w = state.wifi;
    if (e.key === "Escape") { e.preventDefault(); onWifi({ wifi: w.step === "password" ? "back" : "close" }); return; }
    if (w.step !== "password") return;
    if (e.key === "Enter") { e.preventDefault(); onWifi({ wifi: "join" }); return; }
    const key = e.key === "Backspace" ? "back" : e.key === " " ? "space" : Array.from(e.key).length === 1 ? e.key : null;
    if (key === null) return;
    e.preventDefault();
    w.text = R.typeKey(w.text, key, false).slice(0, 64);
    drawAdd();
    return;
  }
  // The Home sheet: Escape goes back a step (or closes), Enter searches, a real keyboard types the town.
  // Escape is Back on the phone sheet when it came from the "Add photos" step, else Close.
  if (state.pollSheet && state.mode === "panel") {
    if (e.key === "Escape") { e.preventDefault(); if (state.pollSheet.pick !== null) { state.pollSheet.pick = null; drawAdd(); } else closePollSheet(); }
    return;
  }
  if (state.pollsQr && state.mode === "panel") {
    if (e.key === "Escape") { e.preventDefault(); closePollsQr(); }
    return;
  }
  if (state.guideSheet && state.mode === "panel") {
    if (e.key === "Escape") { e.preventDefault(); onGuide({ guide: "close" }); }
    return;
  }
  // The Countdowns sheet closes only by its Close button (David, 2026-12-17).
  if (state.cdSheet && state.mode === "panel") return;
  if (state.phone && state.mode === "panel") {
    if (e.key === "Escape") { e.preventDefault(); if (state.phone.back) backPhone(); else closePhone(); }
    return;
  }
  if (state.photosAdd && state.mode === "panel") {
    if (e.key === "Escape") { e.preventDefault(); state.photosAdd = false; drawAdd(); }
    return;
  }
  // The USB picker: Escape is Back when it came from the "Add photos" step, else Close; the arrow keys turn its pages.
  if (state.usb && state.mode === "panel") {
    const u = state.usb;
    if (e.key === "Escape") { e.preventDefault(); onUsb({ usb: u.back ? "back" : "close" }); }
    else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && u.status === "ready" && !u.busy) {
      e.preventDefault();
      const pages = Math.ceil(u.photos.length / R.USB_PAGE);
      const next = u.page + (e.key === "ArrowRight" ? 1 : -1);
      if (next >= 0 && next < pages) { u.page = next; drawAdd(); }
    }
    return;
  }
  if (state.home && state.mode === "panel" && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const h = state.home;
    if (e.key === "Escape") { e.preventDefault(); onHome({ home: h.step === "type" ? "close" : "back" }); return; }
    if (h.step !== "type" || h.busy) return;
    if (e.key === "Enter") { e.preventDefault(); onHome({ home: "search" }); return; }
    const key = e.key === "Backspace" ? "back" : e.key === " " ? "space" : Array.from(e.key).length === 1 ? e.key : null;
    if (key === null) return;
    e.preventDefault();
    h.text = R.typeKey(h.text, key, false).slice(0, 60);
    h.shift = h.text === "";
    drawAdd();
    return;
  }
  if (!state.add && state.day && e.key === "Escape" && state.mode === "panel") { e.preventDefault(); closeDay(); return; }
  if (!state.add && state.day && (e.key === "ArrowLeft" || e.key === "ArrowRight") && state.mode === "panel") {
    e.preventDefault(); onDay({ dayPage: e.key === "ArrowRight" ? "1" : "-1" }); return;
  }
  // A real keyboard on a meal's Instructions page: Escape is Back, one step.
  if (!state.add && state.meal && state.meal.step === "text" && state.meal.form && state.mode === "panel" && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (e.key === "Escape") { e.preventDefault(); onMeal({ mealAct: "back" }); return; }
    const named = { Backspace: "back", Enter: "enter", ArrowLeft: "left", ArrowRight: "right", " ": "space" }[e.key];
    const key = named || (Array.from(e.key).length === 1 ? e.key : null);
    if (key === null || state.meal.busy) return;
    e.preventDefault();
    typeMealText(state.meal, key, false);
    drawAdd();
    return;
  }
  if (!state.add && state.meal && e.key === "Escape" && state.mode === "panel") { e.preventDefault(); state.meal = null; drawAdd(); return; }
  // A real keyboard types the meal's name on the meal form.
  const m = state.meal;
  const typing = m && ((m.step === "form" && m.form) || (m.step === "add" && m.add && !m.add.repeatOpen && !m.add.dayMonth));
  if (!state.add && typing && !m.busy && state.mode === "panel" && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (e.key === "Enter") { e.preventDefault(); onMeal({ mealAct: m.step === "add" ? "add-preview" : "preview" }); return; }
    const key = e.key === "Backspace" ? "back" : e.key === " " ? "space" : Array.from(e.key).length === 1 ? e.key : null;
    if (key === null) return;
    e.preventDefault();
    const f = m.step === "add" ? m.add : m.form;
    f.values = { ...f.values, title: R.typeKey(f.values.title, key, false) };
    f.shift = f.values.title === "";
    m.error = null;
    drawAdd();
    return;
  }
  // Arrow keys move the calendar a week, as a swipe does.
  if (!state.add && !state.day && !state.meal && state.mode === "panel" && state.view === "calendar" && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (e.key === "ArrowLeft") { e.preventDefault(); goWeek(-1); return; }
    if (e.key === "ArrowRight") { e.preventDefault(); goWeek(1); return; }
  }
  // On Apps they turn the page too.
  if (!viewerUp() && state.mode === "panel" && state.view === "apps" && state.appsOpen && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (e.key === "Escape") { e.preventDefault(); leaveWord(); leaveTrivia(); leaveSky(); leaveHop(); state.appsOpen = null; draw(); return; }
    // Duck Dash takes the arrow keys too.
    if (state.appsOpen === "hop" && HOP_KEYS[e.key]) { e.preventDefault(); hopKey(HOP_KEYS[e.key]); return; }
    // Daily word takes a real keyboard too (letters, Backspace, Enter), as its own pad does.
    if (state.appsOpen === "word") {
      if (/^[a-zA-Z]$/.test(e.key)) { e.preventDefault(); wordKey(e.key.toLowerCase()); return; }
      if (e.key === "Backspace") { e.preventDefault(); wordKey("back"); return; }
      if (e.key === "Enter") { e.preventDefault(); wordKey("check"); return; }
    }
    if (e.key === "ArrowLeft") { e.preventDefault(); goAppsPage(-1); return; }
    if (e.key === "ArrowRight") { e.preventDefault(); goAppsPage(1); return; }
  }
  const add = state.add;
  if (!add || state.mode !== "panel" || e.ctrlKey || e.metaKey || e.altKey) return;
  // On the Repeats step a real keyboard types nothing; Escape is Back, one level.
  if (add.repeatOpen && add.step === "form" && !add.edit) {
    if (e.key === "Escape") { e.preventDefault(); onAdd(add.untilMonth ? { addUntilClose: "" } : { addRepeatClose: "" }); }
    return;
  }
  if (e.key === "Escape") { e.preventDefault(); onAdd({ add: add.step === "find" ? "find-back" : add.step === "speak" ? "speak-back" : "cancel" }); return; }
  if (add.step !== "form" || add.busy) return;
  if (add.picker === "date") return;
  if (add.picker) {
    // Typing a time: digits, Backspace, a or p, Enter to set.
    const k = e.key.toLowerCase();
    const d = /^\d$/.test(k) ? { timeKey: k } : k === "backspace" ? { timeKey: "back" } : k === "a" ? { timePm: "false" } : k === "p" ? { timePm: "true" } : k === "enter" ? { timeSet: "1" } : null;
    if (d) { e.preventDefault(); onAdd(d); }
    return;
  }
  if (e.key === "Enter") { e.preventDefault(); onAdd({ add: "preview" }); return; }
  if (e.key === "Tab") { e.preventDefault(); onAdd({ addField: add.field === "title" ? "location" : "title" }); return; }
  const key = e.key === "Backspace" ? "back" : e.key === " " ? "space" : Array.from(e.key).length === 1 ? e.key : null;
  if (key === null) return;
  e.preventDefault();
  add.noKeys = false;
  add.values[add.field] = R.typeKey(add.values[add.field], key, false);
  add.shift = add.values[add.field] === "";
  add.error = null;
  if (add.field === "location") typedWhere(add);
  drawAdd();
});
// A swipe (a touch, or a mouse drag over Pi Connect) moves the calendar a week. The click that
// ends a swipe is swallowed, so it does not also open the day it ended on.
let swipeFrom = null;
view.addEventListener("pointerdown", (e) => {
  if (e.target.closest(".snote")) { swipeFrom = null; return; } // a note drags; it never swipes the week
  // Photos scrolls up and down now (David, 2026-12-18), so a sideways swipe there does nothing.
  const here = (state.view === "calendar" && !state.add && !state.day && !state.meal) || (state.view === "apps" && state.appsOpen === "youtube");
  swipeFrom = here && e.isPrimary ? { x: e.clientX, y: e.clientY } : null;
});
view.addEventListener("pointerup", (e) => {
  if (!swipeFrom) return;
  const by = R.swipeWeeks(e.clientX - swipeFrom.x, e.clientY - swipeFrom.y);
  swipeFrom = null;
  if (by === 0) return;
  state.swallowUntil = Date.now() + 400;
  if (state.view === "apps") goAppsPage(by);
  else if (monthShown()) goMonth(by);
  else goWeek(by);
});
view.addEventListener("pointercancel", () => { swipeFrom = null; });
document.addEventListener("contextmenu", (e) => e.preventDefault());
document.addEventListener("mantel-weather", () => { drawWeather(); drawHeader(); if ((state.view === "calendar" || state.view === "weather") && state.mode === "panel" && !state.add && !state.day && !state.meal) draw(); });

// A deploy changes the page's files; the wall reloads itself to show them, but only when nobody
// is in the middle of something.
let loadedBuild = null;
async function readBuild() {
  try {
    const r = await getJson("/api/version");
    return r && typeof r.build === "string" ? r.build : null;
  } catch {
    return null;
  }
}
async function checkBuild() {
  const now = await readBuild();
  if (loadedBuild === null) { loadedBuild = now; return; }
  // The viewer counts as busy: its touches never reach this page, and a reload under it lost the Close bar (2026-12-03).
  const busy = Boolean(state.add || state.day || state.meal || state.usb || viewerUp()) || Date.now() - state.lastInput < 30000;
  if (R.shouldReload(loadedBuild, now, busy)) location.reload();
}

/**
 * The meal sheet for one day. It opens at once from the week's reading; the day's meals are then
 * read fresh with what an edit must name, and Edit and Delete appear when that read names the meal.
 */
async function openMealSheet(date, at, from) {
  const other = state.weekOffset !== 0 ? state.weeks.get(state.weekOffset) : null;
  // The Meals screen draws this week and next from the regular reading, and passes it in.
  const data = from || (other && other.reading && other.reading.data) || state.reading.data;
  const items = R.mealsForSheet(data, date);
  // Opened from one meal on the Meals screen: straight to that meal's details.
  const index = Number.isInteger(at) && at >= 0 && at < items.length ? at : null;
  const meal = { date, items, index, live: "loading", step: "view", error: null, busy: false };
  state.meal = meal;
  drawAdd();
  let result;
  try {
    const r = await R.fetchWhole("/api/meals/day?date=" + date, { cache: "no-store" });
    result = await r.json();
  } catch {
    result = { ok: false };
  }
  if (state.meal !== meal) return; // Closed while waiting.
  meal.live = result && result.ok === true && Array.isArray(result.items) ? result.items : "failed";
  drawAdd();
}

/** The meal shown on the sheet now, and the fresh one it stands for. */
/**
 * A tapped link: the address is found again from the meal's own text (it is never in the markup), then the
 * screen service opens it in the viewer window over the wall, and the Close bar shows along the top.
 * The service checks the allowlist again; text/plain keeps the ask free of a CORS preflight.
 */
async function openLink(meal, field, n) {
  const { item } = shownMeal(meal);
  if (!item || (field !== "description" && field !== "note")) return;
  const link = R.nthLink(item[field], state.links, n);
  if (!link) return;
  await openViewer({ url: link.url }, link.host);
}

/** Apps > YouTube: a tile asks for its pick by its place in the list; the screen service finds what to play. */
function openPick(n, raw) {
  const list = state.apps ? state.apps.youtube : null;
  if (!Array.isArray(list) || !/^\d+$/.test(String(raw)) || !Number.isInteger(n) || n < 0 || n >= list.length) return;
  void openViewer({ youtube: n }, "YouTube");
}

/** An Apps web app (Plex): asked for by its place; the screen service finds the address and opens it signed in. */
function openWebApp(n, raw) {
  const list = state.apps ? state.apps.web : null;
  if (!Array.isArray(list) || !/^\d+$/.test(String(raw)) || !Number.isInteger(n) || n < 0 || n >= list.length) return;
  void openViewer({ app: n }, list[n].title);
}

async function openViewer(ask, host) {
  const v = { status: "opening", host };
  state.viewer = v;
  drawViewer();
  let ok = false;
  let opened = null;
  try {
    const r = await R.fetchWhole(SCREEN + "/viewer/open", { method: "POST", cache: "no-store", headers: { "Content-Type": "text/plain" }, body: JSON.stringify(ask) });
    ok = r.ok;
    opened = ok ? await r.json().catch(() => null) : null;
  } catch {
    ok = false;
  }
  if (state.viewer !== v) return; // Closed meanwhile.
  v.status = ok ? "open" : "failed";
  // What opened (a music app, a video, a page) decides the bar's buttons, so they are there from the start.
  if (opened) takeViewerStatus(v, opened);
  drawViewer();
  if (!ok) setTimeout(() => { if (state.viewer === v) { state.viewer = null; drawViewer(); } }, 5000);
}

/** The viewer window is over the wall (not closed, not playing on behind it). */
function viewerUp() {
  return Boolean(state.viewer && !state.viewer.hidden);
}

/** The Close bar, or nothing; and while an app plays behind the wall, the rail's Apps word and its tile. */
function drawViewer() {
  const bar = $("viewerbar");
  bar.innerHTML = viewerUp() ? R.renderViewerBar(state.viewer, volumeNow()) : "";
  bar.hidden = !viewerUp();
  drawViewerTimer();
  const apps = document.querySelector('#rail button[data-view="apps"]');
  const span = apps && apps.querySelector("span");
  const label = R.railAppsLabel(state.viewer);
  if (span && span.textContent !== label) span.textContent = label;
  if (apps) apps.classList.toggle("apps-playing", label === "Playing");
  // Music no longer playing behind the wall (closed, or brought back): its sheet has nothing to act on.
  if (state.playingSheet && label !== "Playing") { state.playingSheet = null; drawAdd(); }
  const playing = state.viewer && state.viewer.hidden && !state.viewer.held ? state.viewer.app : null;
  const shown = document.querySelector("#pview [data-app-show]");
  const shownAt = shown ? Number(shown.dataset.appShow) : null;
  if (state.mode === "panel" && state.view === "apps" && !state.appsOpen && shownAt !== playing) draw();
}

/** What the screen service says about the window, kept on the wall's own record of it. */
function takeViewerStatus(v, j) {
  v.hidden = j.hidden === true;
  v.app = Number.isInteger(j.app) ? j.app : null;
  v.music = j.music === true;
  v.sound = j.sound === true;
  // Held behind a timer's alarm (a recipe, David 2026-12-08): hidden, but not playing.
  v.held = j.held === true;
  if (typeof j.host === "string") v.host = j.host;
}

/**
 * The wall moves on (the slideshow, a ring, a timer): the screen service drops a music app that is still playing
 * behind the wall and closes anything else. Back to wall (`/viewer/back`) drops a music app behind the wall even
 * when paused. The bar goes at once either way.
 */
async function awayViewer(path = "/viewer/away") {
  const v = state.viewer;
  if (!v || v.hidden) return;
  if (v.status === "failed") { viewerGone(); return; }
  v.hidden = true;
  state.swallowUntil = Math.max(state.swallowUntil || 0, Date.now() + 500);
  drawViewer();
  try {
    const r = await R.fetchWhole(SCREEN + path, { method: "POST", cache: "no-store" });
    const j = r.ok ? await r.json() : null;
    if (state.viewer !== v) return;
    if (!j || j.open !== true) viewerGone();
    else {
      takeViewerStatus(v, j);
      drawViewer();
      // Stop was tapped before the service answered: the page comes straight back.
      if (v.held) bringBackHeld();
    }
  } catch {
    if (state.viewer === v) viewerGone();
  }
}

/**
 * The timer's alarm is over (Stop, +1 min, Restart, or it cleared itself): a page held behind the wall for it (a
 * recipe, David 2026-12-08: "yes") comes back over the wall, as it was.
 */
function bringBackHeld() {
  const v = state.viewer;
  // Not while the Timers sheet is up: one opened from the Close bar brings the page back itself when it closes.
  if (!v || !v.hidden || !v.held || state.timers.done.length || state.timerSheet || state.mode !== "panel") return;
  void showViewer();
}

/**
 * The countdown in the Close bar was tapped (David, 2026-12-08: change a timer with a recipe open): the page steps
 * behind the wall (a recipe is held, as for the alarm; a playing video plays on behind; anything else closes, as the
 * screen service decides), the Timers sheet opens, and closing it brings the page back.
 */
async function timersOverViewer() {
  if (!viewerUp()) return;
  state.timersFromViewer = true;
  // The sheet first: a held page that comes back with the service's answer would otherwise cover it (bringBackHeld).
  openTimers();
  await awayViewer("/viewer/away?for=timer");
}

/** The Timers sheet opened from the Close bar has closed: the page it stepped away from comes back, if it is still there. */
function bringBackFromTimers() {
  if (!state.timersFromViewer) return;
  state.timersFromViewer = false;
  const v = state.viewer;
  if (!v || !v.hidden || state.timers.done.length || state.mode !== "panel") return;
  void showViewer();
}

/** The playing app's tile: the screen service brings the window back over the wall. */
async function showViewer() {
  const v = state.viewer;
  if (!v || !v.hidden) return;
  try {
    const r = await R.fetchWhole(SCREEN + "/viewer/show", { method: "POST", cache: "no-store" });
    const j = r.ok ? await r.json() : null;
    if (state.viewer !== v) return;
    if (!j || j.open !== true) { viewerGone(); return; }
    takeViewerStatus(v, j);
  } catch {
    /* The service is down: the tile stays as it is. */
  }
  drawViewer();
}

/** The viewer is gone: the bar goes, and the next half second of taps is dropped, so a finger still down presses nothing under it. */
function viewerGone() {
  state.viewer = null;
  state.swallowUntil = Math.max(state.swallowUntil || 0, Date.now() + 500);
  // Back from a long read: count from now, so the calendar does not go idle at once.
  state.lastInput = Date.now();
  drawViewer();
}

/** Close tapped, or the wall leaving the panel. */
function closeViewer() {
  const was = state.viewer;
  viewerGone();
  if (!was || was.status === "failed") return;
  // Music kept on behind a recipe (David, 2026-12-20) is still there once the page has gone: the wall picks it up
  // again, so Apps shows Playing and the Playing sheet reaches it.
  R.fetchWhole(SCREEN + "/viewer/close", { method: "POST", cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => { if (j && j.open === true) void findOpenViewer(); })
    .catch(() => undefined);
}

/**
 * A page that loads while the viewer window is already up (a reload, a crash of this page) shows its Close bar again;
 * without it a touch screen has no way out (seen at the wall, 2026-12-03, after a deploy reloaded the page).
 */
async function findOpenViewer() {
  try {
    const r = await R.fetchWhole(SCREEN + "/viewer", { cache: "no-store" });
    const j = r.ok ? await r.json() : null;
    if (!j || j.open !== true || state.viewer) return;
    state.viewer = { status: "open", host: typeof j.host === "string" ? j.host : null, hidden: false, app: null };
    takeViewerStatus(state.viewer, j);
    drawViewer();
  } catch {
    /* The service is down: there is no viewer to show. */
  }
}

// The viewer can close without the wall (its own idle time, a crash): ask every few seconds while it is up.
setInterval(async () => {
  const v = state.viewer;
  if (!v || v.status !== "open") return;
  try {
    const r = await R.fetchWhole(SCREEN + "/viewer", { cache: "no-store" });
    const j = r.ok ? await r.json() : null;
    if (state.viewer !== v || !j) return;
    if (Number.isInteger(j.barVolume)) takeBarVolume(j.barVolume);
    if (j.open === false) { viewerGone(); return; }
    // The service drops a playing app behind the wall on its own after a while with no touch.
    const was = v.hidden;
    const had = `${v.music}|${v.sound}`;
    takeViewerStatus(v, j);
    if (v.hidden && !was) {
      state.swallowUntil = Math.max(state.swallowUntil || 0, Date.now() + 500);
      state.lastInput = Date.now();
    }
    if (v.hidden !== was || had !== `${v.music}|${v.sound}`) drawViewer();
  } catch {
    /* The service is down: the bar stays, and Close still clears it. */
  }
  // Every second: Close on the full-screen bar (src/viewer-guard.ts) is heard only here.
}, 1000);

function shownMeal(meal) {
  const item = typeof meal.index === "number" ? meal.items[meal.index] : meal.items.length === 1 ? meal.items[0] : null;
  return { item, live: R.liveFor(item, meal.live) };
}

/** The add form from the Meals screen: today, nothing behind it, so Back closes. */
function openMealAdd() {
  const today = localNow().today;
  state.meal = { date: today, items: [], index: null, live: "none", step: "add", add: R.mealAddStart(today, today), fromScreen: true, error: null, busy: false };
  drawAdd();
}

/** One add request at a time: the preview changes nothing; Add it is only ever sent from its preview. */
async function sendMealAdd(step) {
  const meal = state.meal;
  if (!meal || meal.busy || !meal.add) return;
  const req = R.mealAddRequest(meal.add);
  if (!req.ok) { meal.error = req.reason; drawAdd(); return; }
  meal.busy = true;
  meal.error = null;
  drawAdd();
  const result = await postJson("/api/meals/add/" + step, req.body);
  if (state.meal !== meal) return; // Closed while waiting.
  meal.busy = false;
  if (!result || result.ok !== true) { meal.error = reasonOf(result); meal.step = "add"; }
  else if (step === "preview" && result.meal) { meal.preview = result.meal; meal.step = "add-preview"; }
  else if (step === "commit") { mealDone("Added."); return; }
  else { meal.error = "unavailable"; meal.step = "add"; }
  drawAdd();
}

/**
 * A tap on the Repeats step or its end date, for a meal ("meal") or an event ("add"): the same step, so the
 * same taps (2026-11-28). Every change goes through the page functions, which keep the rule fitting its
 * first day; the page never builds a rule itself. On starts as Skylight does, every week; Off is no repeat;
 * a unit keeps the interval and end. Returns whether the tap was one of these.
 */
function onRepeatStep(a, d, p) {
  const has = (n) => p + n in d;
  const get = (n) => d[p + n];
  if (has("RepeatOpen")) { a.repeatOpen = true; a.untilMonth = null; a.dayMonth = null; return true; }
  if (has("RepeatClose")) { a.repeatOpen = false; a.untilMonth = null; return true; }
  if (get("Repeat")) {
    const v = get("Repeat");
    const unit = v === "none" ? null : v === "on" ? (a.values.repeat ? a.values.repeat.every : "week") : v;
    a.values = R.setRepeatUnit(a.values, unit);
    a.untilMonth = null;
    return true;
  }
  if (has("NoEnd")) { a.values = R.setRepeatNoEnd(a.values, true); a.untilMonth = null; return true; }
  if (get("IntervalStep")) { a.values = R.stepRepeatInterval(a.values, Number(get("IntervalStep"))); return true; }
  if (get("RepeatDay")) { a.values = R.toggleRepeatDay(a.values, get("RepeatDay")); return true; }
  if (get("Monthly")) { a.values = R.setRepeatMonthlyOn(a.values, get("Monthly")); return true; }
  if (has("UntilOpen") && a.values.repeat && a.values.repeat.every !== "year") {
    // A monthly repeat with no end gets the default end first, then its month opens.
    if (a.values.repeat.until === null) a.values = R.setRepeatNoEnd(a.values, false);
    a.untilMonth = a.untilMonth ? null : a.values.repeat.until.slice(0, 7);
    return true;
  }
  if (has("UntilClose")) { a.untilMonth = null; return true; }
  if (get("UntilMonth") && a.untilMonth) { a.untilMonth = R.addMonths(a.untilMonth, Number(get("UntilMonth")) < 0 ? -1 : 1); return true; }
  if (get("Until")) { a.values = R.setRepeatEnd(a.values, get("Until")); a.untilMonth = null; return true; }
  return false;
}

function onMealAdd(d) {
  const meal = state.meal;
  const a = meal.add;
  if (d.mealAct === "back") {
    meal.error = null;
    if (meal.step === "add-preview") { meal.step = "add"; meal.preview = null; }
    else if (meal.fromScreen) { state.meal = null; }
    else { meal.step = "view"; meal.add = null; }
  } else if (d.mealAct === "add-preview" && meal.step === "add") { sendMealAdd("preview"); return; }
  else if (d.mealAct === "add-commit" && meal.step === "add-preview") { sendMealAdd("commit"); return; }
  else if (meal.step !== "add") return;
  else if (d.mealField === "title") a.typing = true;
  // The Repeats step (2026-11-24): opened from its one line, closed by its Back; the form underneath,
  // keyboard included, comes back as it was left.
  else if (onRepeatStep(a, d, "meal")) { /* The Repeats step: see onRepeatStep. */ }
  else if (d.mealDay) meal.add = { ...R.stepMealDay(a, Number(d.mealDay)), untilMonth: null, typing: false };
  // The day from a month (2026-11-22): its own step, opened from the day, closed by Back or a pick.
  else if ("mealDayOpen" in d) { a.dayMonth = a.values.date.slice(0, 7); a.untilMonth = null; a.typing = false; }
  else if ("mealDayClose" in d) a.dayMonth = null;
  else if (d.mealDayMonth && a.dayMonth) a.dayMonth = R.addMonths(a.dayMonth, Number(d.mealDayMonth) < 0 ? -1 : 1);
  else if (d.mealDayPick) meal.add = { ...R.setMealDay(a, d.mealDayPick), dayMonth: null, untilMonth: null, typing: false };
  else if (d.mealKind) a.values = { ...a.values, category: d.mealKind };
  else if (d.mealPerson) {
    const data = state.reading.data;
    const names = data && data.profiles && Array.isArray(data.profiles.items) ? data.profiles.items.map((p) => p && p.label) : [];
    a.values = R.toggleMealPerson(a.values, d.mealPerson, names);
  } else if (d.keyAct === "shift") { a.shift = !a.shift; drawAdd(); return; }
  else if (d.key || d.keyAct) {
    a.values = { ...a.values, title: R.typeKey(a.values.title, d.keyAct || d.key, a.shift) };
    if (d.key) a.shift = false;
    else if (d.keyAct === "back" && a.values.title === "") a.shift = true;
    meal.error = null;
    drawAdd();
    return;
  } else return;
  // Any tap that isn't typing puts the keyboard away, except taps on the Repeats step, which keep the
  // form as it was left.
  const repeatTap = "mealRepeatOpen" in d || "mealRepeatClose" in d || (meal.add && meal.add.repeatOpen);
  if (d.mealField !== "title" && meal.add && !repeatTap) meal.add.typing = false;
  if (state.meal) meal.error = null;
  drawAdd();
}

function mealDone(message) {
  state.meal = null;
  drawAdd();
  toast(message);
  forgetWeeks();
  void loadWeek();
}

/** One request at a time. A preview changes nothing; a commit is only ever sent from its preview. */
async function sendMeal(kind, step) {
  const meal = state.meal;
  if (!meal || meal.busy) return;
  const req = kind === "edit" ? R.mealEditRequest(meal) : R.mealRemoveRequest(meal);
  if (!req.ok) { meal.error = req.reason; drawAdd(); return; }
  meal.busy = true;
  meal.error = null;
  drawAdd();
  const result = await postJson(`/api/meals/${kind === "edit" ? "edit" : "delete"}/${step}`, req.body);
  if (state.meal !== meal) return; // Closed while waiting.
  meal.busy = false;
  if (!result || result.ok !== true) {
    meal.error = reasonOf(result);
    if (step === "preview") meal.step = kind === "edit" ? meal.from || "form" : "view";
  } else if (step === "preview" && result.before) {
    meal.preview = result;
    meal.step = kind === "edit" ? "preview" : "confirm";
  } else if (step === "commit") {
    mealDone(kind === "edit" ? "Changed." : "Deleted.");
    return;
  } else meal.error = "unavailable";
  drawAdd();
}

/** Add it on "Add <site>?" (David, 2026-12-24): the site joins the list, and the meal's link is a button at once. */
async function addSite() {
  const meal = state.meal;
  if (!meal || meal.busy || meal.step !== "site" || !meal.site) return;
  meal.busy = true;
  meal.siteFailed = false;
  drawAdd();
  const result = await postJson("/api/links/add", { host: meal.site });
  const ok = Boolean(result && result.ok === true);
  if (ok) { await loadLinks(); toast("Added."); }
  if (state.meal !== meal) return; // Closed while waiting.
  meal.busy = false;
  if (ok) { meal.step = "view"; meal.site = null; } else meal.siteFailed = true;
  drawAdd();
}

function startMeal(action, scope) {
  const meal = state.meal;
  const { live } = shownMeal(meal);
  if (!live) return;
  meal.action = action;
  meal.target = live;
  meal.scope = scope;
  meal.error = null;
  if (action === "edit") { meal.form = R.mealEditStart(live); meal.step = "form"; drawAdd(); }
  else sendMeal("delete", "preview");
}

function onMeal(d) {
  const meal = state.meal;
  if (d.mealAct === "close") { state.meal = null; drawAdd(); return; }
  if (meal.busy) return;
  // A timer for this meal: the Timers sheet, with the meal's name on the new timer.
  if (d.mealAct === "timer") {
    const items = Array.isArray(meal.items) ? meal.items : [];
    const item = typeof meal.index === "number" ? items[meal.index] : items.length === 1 ? items[0] : null;
    // The meal stays under the Timers sheet: Close comes back to it (David, 2026-12-08).
    openTimers(item && item.title);
    return;
  }
  if (d.mealLink !== undefined) { openLink(meal, d.mealLinkField, Number(d.mealLink)); return; }
  if (d.mealAct === "site" && d.mealSite) { meal.step = "site"; meal.site = d.mealSite; meal.siteFailed = false; meal.error = null; drawAdd(); return; }
  if (d.mealAct === "site-add") { void addSite(); return; }
  if (meal.step === "add" || meal.step === "add-preview") { onMealAdd(d); return; }
  if (d.mealAct === "add") {
    meal.add = R.mealAddStart(meal.date, localNow().today);
    meal.step = "add";
    meal.error = null;
    drawAdd();
    return;
  }
  const { live } = shownMeal(meal);
  if (d.mealPick !== undefined) {
    const i = Number(d.mealPick);
    if (Number.isInteger(i) && meal.items[i]) { meal.index = i; meal.step = "view"; meal.error = null; }
  } else if (d.mealAct === "back") {
    meal.error = null;
    if (meal.step === "preview") meal.step = meal.from || "form";
    else if (meal.step === "text") meal.step = "form";
    else if (meal.step === "form" || meal.step === "scope" || meal.step === "confirm" || meal.step === "site") { meal.step = "view"; meal.preview = null; meal.form = null; meal.scope = undefined; }
    else meal.index = null;
  } else if ((d.mealAct === "edit" || d.mealAct === "delete") && live) {
    if (R.needsScope(live)) { meal.step = "scope"; meal.action = d.mealAct; meal.error = null; }
    else { startMeal(d.mealAct, undefined); return; }
  } else if (d.mealScope && meal.step === "scope") {
    const scope = ["one", "future", "all"].includes(d.mealScope) ? d.mealScope : null;
    if (scope) { startMeal(meal.action, scope); return; }
  } else if (d.mealAct === "text" && meal.step === "form" && meal.form && !meal.form.textLong) { meal.step = "text"; meal.error = null; }
  // Preview is on both pages of the form; Back from it, or a refusal, returns to the one it was tapped on.
  else if (d.mealAct === "preview" && (meal.step === "form" || meal.step === "text")) { meal.from = meal.step; sendMeal("edit", "preview"); return; }
  else if (meal.step === "text" && meal.form) {
    const f = meal.form;
    if (d.mealAct === "text-line") {
      const now = R.removeTextLine(f);
      f.values = { ...f.values, text: now.text };
      f.caret = now.caret;
      f.textShift = now.text === "";
      meal.error = null;
    } else if (d.keyAct === "shift") f.textShift = !f.textShift;
    else if (d.keyAct === "sym") f.sym = !f.sym;
    else if (d.key || d.keyAct) typeMealText(meal, d.keyAct || d.key, f.textShift && !f.sym);
    else return;
  }
  else if (d.mealAct === "save" && meal.step === "preview") { sendMeal("edit", "commit"); return; }
  else if (d.mealAct === "delete-commit" && meal.step === "confirm") { sendMeal("delete", "commit"); return; }
  else if (meal.step === "form" && meal.form) {
    const f = meal.form;
    if (d.mealKind) f.values = { ...f.values, category: d.mealKind };
    else if (d.mealPerson) {
      const data = state.reading.data;
      const names = data && data.profiles && Array.isArray(data.profiles.items) ? data.profiles.items.map((p) => p && p.label) : [];
      f.values = R.toggleMealPerson(f.values, d.mealPerson, names);
    } else if (d.keyAct === "shift") f.shift = !f.shift;
    else if (d.key || d.keyAct) {
      f.values = { ...f.values, title: R.typeKey(f.values.title, d.keyAct || d.key, f.shift) };
      if (d.key) f.shift = false;
      else if (d.keyAct === "back" && f.values.title === "") f.shift = true;
    } else return;
    meal.error = null;
  } else return;
  drawAdd();
}

async function begin() {
  await loadSettings();
  await loadLinks();
  state.wasInWindow = R.inCalendarWindow(state.settings.schedule, new Date());
  // Loaded in sleep hours (a deploy at night, or the nightly reload): start dark and count as left
  // alone, so the room is not lit for the idle time. A touch wakes it as usual.
  const first = R.startMode(state.settings.sleep, new Date());
  if (first === "sleep") state.lastInput = Date.now() - state.settings.idleSeconds * 1000;
  setMode(first);
  if (first === "panel") void findOpenViewer();
  screenReady = true;
  void syncScreen();
  // Timers kept from before a reload; one that ended while the page was away shows now (it lights the screen).
  loadTimers();
  drawTimerRail();
  drawUpcoming();
  drawHistory();
  if (state.timers.done.length) showTimerDone();
  drawHeader();
  drawWeather();
  draw();
  await loadWeek();
  // Off unless the Pi says measuring is on; see public/measure.mjs.
  startMeasuring(() => state.view);
  setInterval(drawHeader, 1000);
  setInterval(tickTimers, 1000);
  setInterval(tick, 5000);
  setInterval(loadWeek, 60000);
  // The grid and its now line change on the minute, as the header clock does.
  const onMinute = () => {
    if ((state.view === "calendar" || state.view === "weather") && state.mode === "panel") draw();
    drawUpcoming();
    drawNotes();
    drawHistory();
    drawPollChip();
    checkReveal();
    setTimeout(onMinute, R.msToNextMinute(Date.now()));
  };
  setTimeout(onMinute, R.msToNextMinute(Date.now()));
  setInterval(loadSettings, 300000);
  void loadNotes();
  void loadCountdowns();
  setInterval(() => void loadCountdowns(), 60000);
  void loadGuide();
  setInterval(() => void loadGuide(), 30000);
  setInterval(loadNotes, 15000);
  void loadPolls();
  setInterval(() => void loadPolls(), 15000);
  void checkBuild();
  setInterval(checkBuild, 60000);
  void refreshWifi();
  void loadHouse();
  setInterval(() => { if (state.view !== "house") void loadHouse(); }, 30 * 60000);
  const up = await loadUploadInfo();
  uploadOn = !!(up && up.on === true);
  if (uploadOn && state.view === "photos") draw();
}
begin();
// A resize (or the font arriving late) changes what fits.
window.addEventListener("resize", () => { if (state.view === "calendar") draw(); });
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (state.view === "calendar") draw(); });

