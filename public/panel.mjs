/**
 * The panel's wiring: reads this server only (/api/week, /api/settings, /api/media), draws the
 * views from panel-render.mjs, and decides between the panel and the slideshow.
 *
 * Everything drawn from the week goes through the renderer, which escapes it. This file adds
 * no family text to the page itself.
 */
import * as R from "/panel-render.mjs";
import { startMeasuring } from "/measure.mjs";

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
  schedule: { enabled: false, weekdays: [], weekends: [] },
  sleep: { enabled: false, from: 1200, to: 420 },
  idleSeconds: 300,
  slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 },
  calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false, view: "week" },
  calendarMeals: { breakfast: false, lunch: false, dinner: true, snack: false },
  mealsFilter: { breakfast: true, lunch: true, dinner: true, snack: true },
  textSize: "medium",
  themes: true,
};
const TEXT = { small: 1.75, medium: 2, large: 2.3 };

const state = {
  settings: DEFAULTS,
  persistent: false,
  reading: { state: "starting", fetchedAt: null, data: null },
  // When reads began failing (the page's own start counts), or null while they succeed. A
  // can't-reach shorter than a minute shows as starting up.
  failingSince: Date.now(),
  view: "calendar",
  // The Settings tab shown. Settings always opens on the first (David, 2026-11-22), so it is reset on entry.
  settingsTab: "screensaver",
  // Weeks from this one shown on the calendar (-4 to 52), and the other weeks read on demand.
  weekOffset: 0,
  weeks: new Map(),
  // The week picker's month ("YYYY-MM") while it is open, else null (David, 2026-11-21).
  weekPick: null,
  // Months from this one in the month view (David, 2026-11-27).
  monthOffset: 0,
  // The day tapped on the Weather screen (YYYY-MM-DD), or null for today (David, 2026-11-28).
  wxDay: null,
  mode: "panel",
  manualShow: false,
  // The photo on screen in a slideshow started from Photos (null until it is up), the "Delete this photo?" question
  // open over it ({id, item, busy, error}), and a short line on the bar after a delete.
  heldId: null,
  photoDelete: null,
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
  photoPage: 0,
  phone: null,
  // The USB picker (Photos > + Add > From a USB stick), or null.
  usb: null,
  // The "Add photos" step (Photos > + Add, when there is more than one way), or false.
  photosAdd: false,
  // The day sheet: one day's events, read fresh when it opens. Each event's ref (id, date,
  // version) lives here only while the sheet is open; it is never written into the page.
  day: null,
};

async function getJson(url) {
  const r = await fetch(url, { cache: "no-store" });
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
  document.body.classList.toggle("no-clock", !s.screensaver.clock);
  document.body.classList.toggle("no-weather", !s.screensaver.weather);
  document.body.classList.toggle("no-events", !s.screensaver.events);
  if (show) show.configure({ ...s.slideshow, textSize: s.textSize });
  drawUpcoming();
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
    const r = await fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const body = await r.json();
    const weekStartChanged = body.settings.calendar.weekStart !== state.settings.calendar.weekStart;
    state.settings = body.settings;
    state.persistent = body.persistent === true;
    applySettings();
    draw();
    if (weekStartChanged) { state.weeks.clear(); state.weekOffset = 0; setTimeout(loadWeek, 500); }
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
  if (state.view === "calendar" || state.view === "meals" || state.view === "weather") draw();
  drawUpcoming();
}

/**
 * "Read now" in Settings (David, 2026-11-27): ask the Pi for a fresh read (it reads at most once in
 * 30 s however often this is tapped), then drop the other weeks kept here and redraw from the new one.
 */
async function readNow() {
  if (readNow.busy) return;
  readNow.busy = true;
  if (state.view === "settings") draw();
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
/** How long a week whose read failed waits before it is asked again. */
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
  if (kept && (kept.loading || (kept.reading && kept.reading.state === "ok" && Date.now() - kept.at < keepMs))) return;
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
  if (entry.reading.state !== "ok") {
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

/** The Weather screen's event list: hide the rows that do not fit, last first, and count them in "+N more". */
function fitWeatherEvents() {
  const ul = view.querySelector(".wx-events ul");
  if (!ul) return;
  const rows = [...ul.querySelectorAll(".wx-ev")];
  const more = ul.querySelector(".wx-evmore");
  const total = Number(ul.dataset.total) || rows.length;
  let shown = rows.length;
  while (shown > 1 && ul.scrollHeight > ul.clientHeight + 1) {
    rows[--shown].hidden = true;
    if (more) { more.hidden = false; more.textContent = `+${total - shown} more`; }
  }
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

function drawUpcoming() {
  const s = state.settings;
  $("upnext").innerHTML = R.renderUpcoming(state.reading.data, Date.now(), s
    ? { events: s.screensaver.events, meals: s.screensaver.meals !== false, shown: s.calendarMeals, times: s.mealTimes }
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
  // 2 px of room so a rounding error never makes the last row scroll.
  return { cols, capacity: h - 2, tileH, headH: 2 * em, gap };
}
// The Photos screen's state: the items in grid order, the measure, the page (kept inside the pages there are)
// and the page count. One place, so the header's bar and the grid always agree.
function photosState() {
  const items = show ? show.items() : [];
  const now = Date.now();
  const measure = photosMeasure(items, now);
  const pages = R.photosPageCount(items, { now, measure, weekStart: state.settings.calendar.weekStart });
  state.photoPage = Math.min(Math.max(state.photoPage, 0), pages - 1);
  return { items, now, measure, pages };
}
// The grid is measured from the real layout, so it is measured again when the layout settles: the first draw can run
// before the wall's font has arrived (the Pi's Chrome showed "Page 1 of 7" where the real count was 5), and the window can resize.
function remeasurePhotos() { if (state.view === "photos" && state.mode === "panel") draw(); }
if (typeof ResizeObserver === "function") new ResizeObserver(remeasurePhotos).observe(view);
if (document.fonts) {
  if (typeof document.fonts.addEventListener === "function") document.fonts.addEventListener("loadingdone", remeasurePhotos);
  if (document.fonts.ready && typeof document.fonts.ready.then === "function") document.fonts.ready.then(remeasurePhotos);
}
function photosHtml(ph) {
  return R.renderPhotos(ph.items, { page: state.photoPage, measure: ph.measure, now: ph.now, weekStart: state.settings.calendar.weekStart });
}
// Turn the page (the bar's arrows, a swipe, the arrow keys): +1 is older photos, -1 newer.
function goPhotosPage(by) {
  state.photoPage += by;
  draw();
}

// Photos from a phone (David, 2026-11-29): the Pi says whether its upload listener is on; the button shows
// only when it is. The sheet reads the address each time it opens, so the code is never stale.
let uploadOn = false;
// A USB stick can add photos too (step 4): the Pi says so in the same answer. Off until it can.
let usbOn = false;
async function loadUploadInfo() {
  try {
    const r = await fetch("/api/upload/info", { cache: "no-store" });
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
    const r = await fetch(url, { cache: "no-store" });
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
        r = await fetch("/api/usb/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stick: u.stick, id }) });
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
    else if (reason === 507) { stop = "The wall is out of room for photos. Nothing more was added."; break; }
    else if (reason === 404) { stop = "The USB stick was taken out. Put it back to add the rest."; break; }
    else { bad++; u.marks[id] = "bad"; }
    u.busy.done = ok + bad + already;
    // A long import is the wall working, not the wall left alone: it must not time out to the calendar mid-way.
    state.lastInput = Date.now();
    drawAdd();
  }
  u.busy = null;
  if (ok > 0 && show && show.refresh) show.refresh().then(() => { if (state.view === "photos" && state.mode === "panel" && !state.usb) draw(); }, () => {});
  const was = already === 0 ? "" : already === 1 ? " 1 was already on the wall." : ` ${already} were already on the wall.`;
  if (!stop && bad === 0) {
    closeUsb();
    toast(ok === 0 ? "Those photos are already on the wall." : `Added ${ok === 1 ? "1 photo" : `${ok} photos`}.${was}`);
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
    if (u.photos.some((p) => p.id === id && p.added)) { u.note = { bad: false, text: "That photo is already on the wall." }; drawAdd(); return; }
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
  const sheet = $("sheet");
  if (state.home) { sheet.hidden = false; sheet.innerHTML = R.renderHome(state.home); return; }
  if (state.phone) { sheet.hidden = false; sheet.innerHTML = R.renderPhoneUpload(state.phone); return; }
  if (state.usb) { sheet.hidden = false; sheet.innerHTML = R.renderUsbImport(state.usb); return; }
  if (state.photosAdd) { sheet.hidden = false; sheet.innerHTML = R.renderPhotosAdd({ phone: uploadOn, usb: usbOn }); return; }
  sheet.hidden = !state.add && !state.day && !state.meal;
  const d = state.reading.data;
  const names = d && d.profiles && Array.isArray(d.profiles.items) ? d.profiles.items.map((p) => p && p.label).filter((n) => typeof n === "string") : [];
  if (state.add) {
    state.add.noFind = placesOff;
    if (state.add.mine === undefined) { state.add.mine = []; void loadMine(state.add); }
  }
  sheet.innerHTML = state.add ? R.renderAdd(state.add, zone(), names) : state.meal ? R.renderMealSheet(state.meal, names) : R.renderDay(state.day, zone());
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
    const r = await fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ home: { name: h.pick.name, lat: h.pick.lat, lon: h.pick.lon } }) });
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

async function postJson(url, body) {
  try {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return await r.json();
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

const reasonOf = (result) => (result && typeof result.reason === "string" ? result.reason : "unavailable");

/** Open one day's sheet and read its events fresh. `tapped` is {at, title} of a tapped event card. */
async function openDay(date, tapped) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
  const day = { date, step: "loading", items: [], index: null, error: null, busy: false };
  state.day = day;
  drawAdd();
  let result;
  try {
    const r = await fetch("/api/events/day?date=" + date, { cache: "no-store" });
    result = await r.json();
  } catch {
    result = { ok: false, reason: "unavailable" };
  }
  if (state.day !== day) return; // Closed while waiting.
  day.step = "list";
  if (result && result.ok === true && Array.isArray(result.items)) {
    day.items = result.items;
    // A tapped event opens straight to that event, when the day's list names it once and it can be edited.
    const i = tapped ? R.pickTapped(day.items, tapped.at, tapped.title) : -1;
    if (i >= 0) { day.index = i; day.step = "event"; }
  } else day.error = reasonOf(result);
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
  if (d.dayItem !== undefined) {
    const i = Number(d.dayItem);
    if (Number.isInteger(i) && day.items[i] && day.items[i].editable) { day.index = i; day.step = "event"; day.error = null; }
  } else if (d.dayScope) {
    const scope = ["one", "future", "all"].includes(d.dayScope) ? d.dayScope : null;
    if (!scope || !item) return;
    if (day.action === "edit" && scope !== "future") { startEdit(scope); return; }
    if (day.action === "delete") { previewDelete(scope); return; }
  } else if (d.dayAct === "close") { closeDay(); return; }
  else if (d.dayAct === "back") {
    day.error = null;
    if (day.step === "event") { day.step = "list"; day.index = null; }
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
    const r = await fetch("/api/calendars", { cache: "no-store" });
    result = await r.json();
  } catch {
    result = { ok: false, reason: "unavailable" };
  }
  if (state.add !== add) return; // Closed while waiting.
  add.calendars = R.calendarsState(result);
  add.values = R.withDefaultCalendar(add.values, add.calendars);
  drawAdd();
}

/** Find: the addresses for what was typed in Where, as a step. A step closed while waiting drops the answer. */
// Where's type-ahead (David, 2026-11-28): the family's own places come from the Pi once per sheet; Google's
// for what is typed, 600 ms after the last key (on-screen typing is slow), at least 3 letters, one request at
// a time, only the answer for what is typed now kept. Nothing is cached across sheets (Google's terms).
const SUGGEST_WAIT_MS = 600;
let suggestTimer = null;
async function loadMine(add) {
  try {
    const r = await fetch("/api/places/mine", { cache: "no-store" });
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
  else if (d.addField) { add.field = d.addField === "location" ? "location" : "title"; add.picker = null; }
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
function fitDays() {
  for (const list of view.querySelectorAll("button.day:not(.day-other) .evs")) {
    const room = list.clientHeight;
    if (!room) continue;
    // A day with room gets whole titles on up to two lines; a day without drops back to one
    // line before any card is hidden (David, 2026-11-19).
    list.classList.add("two-line");
    if (list.scrollHeight > room) list.classList.remove("two-line");
    if (list.scrollHeight <= room) continue;
    if (list.closest(".day-today")) { fitToday(list, room); continue; }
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
    const hidden = cards.length - keep + already;
    if (hidden > 0) more.textContent = `+${hidden} more`;
    else more.remove();
  }
}

/**
 * Today's list when it does not fit (rubric tracker row 4, 2026-12-01): hide what is over first, earliest
 * first, and only then cut from the end, with one note saying which ("+2 earlier", "+3 more", or both).
 * So on a busy afternoon the evening still shows.
 */
function fitToday(list, room) {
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
  const fit = R.todayCardsThatFit(cards.map(height), cards.map((c) => c.dataset.over === "1"), room, labelHeight, had);
  cards.forEach((c, i) => { if (!fit.kept[i]) c.remove(); });
  const note = R.hiddenNote(fit.earlier, fit.more);
  if (!note) return;
  const li = document.createElement("li");
  li.className = note.top ? "ev-more ev-earlier" : "ev-more";
  li.textContent = note.text;
  if (note.top) list.prepend(li); else list.appendChild(li);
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
  $("pbanner").innerHTML = bad ? R.banner(bad) : "";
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
  view.innerHTML = merged ? R.renderMonth(merged, state.settings, Date.now(), state.monthOffset, weatherDays(), missing || bad ? covered : null)
    : missing ? `<div class="empty">Reading the calendar...</div>`
    : R.emptyCalendar(bad ? bad.state : "unavailable");
  fitMonth();
  clearTheme();
}

/** A month day whose list does not fit shows "+N more" instead of the items cut in half. */
function fitMonth() {
  for (const list of view.querySelectorAll(".mlist")) {
    const room = list.clientHeight;
    if (!room || list.scrollHeight <= room) continue;
    const old = list.querySelector(".ev-more");
    const already = old ? Number((/\d+/.exec(old.textContent) || ["0"])[0]) : 0;
    if (old) old.remove();
    const items = [...list.children];
    const gap = parseFloat(getComputedStyle(list).rowGap) || 0;
    const heights = items.map((c) => c.offsetHeight + gap);
    const more = document.createElement("li");
    more.className = "ev-more";
    more.textContent = "+0 more";
    list.appendChild(more);
    const keep = R.cardsThatFit(heights, room, more.offsetHeight + gap);
    items.slice(keep).forEach((c) => c.remove());
    const hidden = items.length - keep + already;
    if (hidden > 0) more.textContent = `+${hidden} more`;
    else more.remove();
  }
}

/**
 * The holiday theme (David, 2026-11-28): on Calendar and Meals only, when the setting is on. Emoji in the
 * side rail, a pale tint behind the cards, a drawn border along the bottom and a scene in the bottom corners
 * (both in Month, the right one only otherwise); nothing over an event or a control.
 */
/**
 * A theme's corner scene never sits on a card (ux-standards section 2; rubric tracker row 10): after the
 * page is laid out, a scene that would cover an event, a meal, a bar or a day's number is hidden for this
 * draw. On a full Next week box in Week view the tree goes; in Month it never covers anything at 8.5em.
 */
const THEME_CLEAR = ".evs li, .mlist li, .mbar, .mnum-n, .meals-line, .meal-list li, .day-head";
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
  const t = state.settings.themes !== false && (state.view === "calendar" || state.view === "meals") ? R.themeFor(today) : null;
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
  const rail = R.themeRail(t);
  if ($("rail-theme").innerHTML !== rail) $("rail-theme").innerHTML = rail;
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
  // The week bar sits in the header on the calendar, so it takes no height from the grid.
  const b = weekBasis();
  // Photos is measured first: its page bar is in the header and its grid is cut into pages to fit.
  const ph = state.view === "photos" && state.mode === "panel" ? photosState() : null;
  // The Meals screen moves through weeks with the same bar (David, 2026-11-24).
  // Week or Month, left of the bar, on the calendar only (David, 2026-11-27).
  $("pviews").innerHTML = state.view === "calendar" ? R.viewSwitch(calView()) : "";
  $("pweek").innerHTML = monthShown() ? R.monthBar(b.today, b.weekStart, state.monthOffset)
    : state.view === "calendar" || state.view === "meals" ? R.weekBar(b.today, b.weekStart, state.weekOffset, state.weekPick)
    : ph ? R.photosBar(state.photoPage, ph.pages) : "";
  shortenMonthName();
  // One header for both screens (David, 2026-11-24): the week bar and the add button sit in the same
  // places on Calendar and Meals; on Meals the same button adds a meal.
  const addbtn = $("addbtn");
  // On Photos it shows only while the Pi has a way to add (uploads or USB on), as Find address hides when
  // search is off (David, 2026-11-29).
  const mealsAdd = state.view === "meals";
  const photosAdd = state.view === "photos";
  addbtn.hidden = !(state.view === "calendar" || mealsAdd || (photosAdd && (uploadOn || usbOn)));
  delete addbtn.dataset.add; delete addbtn.dataset.mealAddOpen; delete addbtn.dataset.photosAddOpen;
  if (mealsAdd) addbtn.dataset.mealAddOpen = "1"; else if (photosAdd) addbtn.dataset.photosAddOpen = "1"; else addbtn.dataset.add = "open";
  addbtn.setAttribute("aria-label", mealsAdd ? "Add meal" : photosAdd ? "Add photos" : "Add event");
  // The same "+ Add" on both, so the button and the week bar keep exactly the same places; the
  // screen says what it adds, and so does the button's spoken label.
  for (const b of document.querySelectorAll("#rail button")) b.classList.toggle("on", b.dataset.view === state.view);
  drawTheme(b.today);
  const data = state.reading.data;
  if (monthShown()) { drawMonth(); return; }
  const away = (state.view === "calendar" || state.view === "meals") && state.weekOffset !== 0;
  const other = away ? state.weeks.get(state.weekOffset) : null;
  const shownReading = away ? (other && other.reading) || null : shownThisWeek();
  $("pbanner").innerHTML = state.view === "calendar" || state.view === "meals" ? (shownReading ? R.banner(shownReading) : "") : "";
  const keep = view.scrollTop;
  if (state.view === "calendar") {
    const body = !shownReading ? `<div class="empty">Reading the calendar...</div>`
      : shownReading.data ? R.renderCalendar(shownReading.data, state.settings, Date.now(), state.weekOffset, weatherDays())
      : R.emptyCalendar(shownReading.state);
    view.innerHTML = body;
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
  else if (state.view === "photos") view.innerHTML = photosHtml(ph || photosState());
  else if (state.view === "weather") {
    const d = state.reading.data;
    const events = d && d.events && Array.isArray(d.events.items) ? d.events.items : [];
    view.innerHTML = R.renderWeather(show && show.weather(), { selected: state.wxDay, nowHour: nowHour(), events, tz: zone(), now: Date.now() });
    fitWeatherEvents();
  }
  else view.innerHTML = R.renderSettings(state.settings, { week: shownThisWeek(), photos: show ? show.items().length : 0, persistent: state.persistent, readingNow: readNow.busy === true }, state.settingsTab);
  view.scrollTop = state.view === "settings" ? keep : 0;
}

function setMode(mode, fromId) {
  const from = state.mode;
  const changed = mode !== from;
  state.mode = mode;
  drawShowUi();
  // Waking in sleep hours: the Pi server reads nothing then, so the week shown may be hours old.
  // Ask it for one read (it reads only if the last is over three minutes old), then redraw.
  if (R.needsWakeRead(from, mode)) {
    postJson("/api/week/wake", {}).catch(() => undefined).then(() => loadWeek());
  }
  document.body.classList.toggle("mode-panel", mode === "panel");
  document.body.classList.toggle("mode-sleep", mode === "sleep");
  panel.hidden = mode !== "panel";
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
  const idleLimitMs = state.settings.idleSeconds * 1000;
  const next = R.nextMode({
    mode: state.mode, manualShow: state.manualShow, manualSleep: state.manualSleep, inWindow, wasInWindow: state.wasInWindow, idleMs, idleLimitMs,
    asleep: R.asleep(state.settings.sleep, now),
  });
  state.wasInWindow = inWindow;
  // Left alone, the panel goes back to this week's calendar.
  // Week or Month stays as chosen (David, 2026-11-27); the month goes back to this one.
  if (state.mode === "panel" && idleMs >= idleLimitMs && (state.view !== "calendar" || state.weekOffset !== 0 || state.monthOffset !== 0 || state.weekPick || state.add || state.day || state.meal || state.usb || state.phone || state.photosAdd)) {
    state.weekPick = null;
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
    state.monthOffset = 0;
    draw();
  }
  if (next.mode !== state.mode) {
    state.manualShow = next.manualShow;
    if (next.mode === "panel") { state.view = "calendar"; state.weekOffset = 0; state.monthOffset = 0; draw(); }
    setMode(next.mode);
    void syncScreen();
  }
  // Once a night, while the screen is dark, the page reloads itself (a guard against slow growth).
  const busy = Boolean(state.add || state.day || state.meal || state.weekPick || state.usb);
  if (R.nightlyReloadDue(pageLoadedAt, now, state.mode, busy)) location.reload();
}

const setPath = (path, value) => path.split(".").reduceRight((acc, key) => ({ [key]: acc }), value);
const getPath = (path) => path.split(".").reduce((o, k) => o[k], state.settings);
const parse = (v) => (v === "true" ? true : v === "false" ? false : v);

function changeWindow(kind, i, edge, by) {
  const list = state.settings.schedule[kind].map((w) => ({ ...w }));
  const w = list[i];
  if (!w) return;
  const v = w[edge] + by;
  if (edge === "from" && (v < 0 || v >= w.to)) return;
  if (edge === "to" && (v > 1440 || v <= w.from)) return;
  w[edge] = v;
  save({ schedule: { [kind]: list } });
}

panel.addEventListener("click", (event) => {
  if (Date.now() < state.swallowUntil) return;
  // The week picker is a pop-over: a tap anywhere outside it only closes it, so nothing opens under it.
  if (state.weekPick && !event.target.closest(".week-picker, [data-week-pick]")) { state.weekPick = null; draw(); return; }
  const t = event.target.closest("button");
  // The Home sheet takes every tap while it is open.
  if (state.home) { if (t && panel.contains(t)) onHome(t.dataset); return; }
  // So does the phone-upload sheet; its one button is Close.
  if (state.phone) {
    if (t && panel.contains(t)) { if (t.dataset.phone === "close") closePhone(); else if (t.dataset.phone === "back" && state.phone.back) backPhone(); }
    return;
  }
  // So does the USB picker.
  if (state.usb) { if (t && panel.contains(t)) onUsb(t.dataset); return; }
  // So does the "Add photos" step.
  if (state.photosAdd) { if (t && panel.contains(t)) onPhotosAdd(t.dataset); return; }
  // A tap on the add sheet away from any button closes Where's type-ahead list.
  if (!t && state.add && !state.add.suggestOff) { state.add.suggestOff = true; drawAdd(); return; }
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
  if (d.dayItem !== undefined || d.dayScope || d.dayAct) { onDay(d); return; }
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
  if (d.settingsTab) { state.settingsTab = R.settingsTab(d.settingsTab); view.scrollTop = 0; draw(); return; }
  if (d.sleepNow !== undefined) { sleepNow(); return; }
  if (d.readNow !== undefined) { void readNow(); return; }
  if (d.homeOpen !== undefined) { openHome(); return; }
  if (d.photosAddOpen !== undefined) { openPhotosAdd(); return; }
  if (d.view) { if (d.view !== state.view) state.settingsTab = "screensaver"; state.view = d.view; state.photoPage = 0; state.weekOffset = 0; state.monthOffset = 0; state.weekPick = null; state.wxDay = null; draw(); if (d.view === "photos") void refreshUploads(); return; }
  if (d.wxDay) { if (state.view === "weather") { state.wxDay = d.wxDay; draw(); } return; }
  if (d.calView) { state.weekPick = null; state.monthOffset = 0; state.weekOffset = 0; if (d.calView !== calView()) save({ calendar: { view: d.calView === "month" ? "month" : "week" } }); else draw(); return; }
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
  if (d.photosPage !== undefined) { goPhotosPage(Number(d.photosPage) === -1 ? -1 : 1); return; }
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
  if (d.win) { changeWindow(d.win, Number(d.i), d.edge, Number(d.by)); return; }
  if (d.winDel) {
    save({ schedule: { [d.winDel]: state.settings.schedule[d.winDel].filter((_w, i) => i !== Number(d.i)) } });
    return;
  }
  if (d.winAdd) {
    const list = state.settings.schedule[d.winAdd];
    const last = list.reduce((m, w) => Math.max(m, w.to), 0);
    const from = Math.min(last ? last + 60 : 420, 1380);
    save({ schedule: { [d.winAdd]: [...list, { from, to: Math.min(from + 60, 1440) }] } });
  }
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
  state.monthOffset = 0;
  draw();
  setMode("panel");
  void syncScreen();
}

// The real screen (David, 2026-11-27). A small service in the desktop session turns it off and on, and
// wakes it at a touch (see src/screen.ts). Not installed or down: nothing is asked; dark stays a black page.
const SCREEN = "http://127.0.0.1:8788";
let screenBusy = false;
// Not before the page has settled its first mode: a reload at night must never light the screen.
let screenReady = false;
let screenAskedAt = 0;
// The last switch the page asked for: {request, at, ok}. A failed one waits SCREEN_RETRY_MS to be re-sent.
let screenLastAsk = null;

async function syncScreen() {
  if (screenBusy || !screenReady) return;
  screenBusy = true;
  screenAskedAt = Date.now();
  try {
    const r = await fetch(SCREEN + "/screen", { cache: "no-store" });
    if (!r.ok) return;
    const status = await r.json();
    // The first answer sets the count; a service that started again by itself sets it back to 0.
    state.screenWakes = R.screenSeen(state.screenWakes, status);
    const act = R.screenAction(state.mode, status, state.screenWakes);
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
      const sent = await fetch(SCREEN + "/screen/" + act.request + q, { method: "POST", cache: "no-store" });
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
  // The Home sheet: Escape goes back a step (or closes), Enter searches, a real keyboard types the town.
  // Escape is Back on the phone sheet when it came from the "Add photos" step, else Close.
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
  // And on Photos they turn the page.
  if (!state.add && !state.phone && !state.photosAdd && !state.usb && state.mode === "panel" && state.view === "photos" && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (e.key === "ArrowLeft") { e.preventDefault(); goPhotosPage(-1); return; }
    if (e.key === "ArrowRight") { e.preventDefault(); goPhotosPage(1); return; }
  }
  const add = state.add;
  if (!add || state.mode !== "panel" || e.ctrlKey || e.metaKey || e.altKey) return;
  // On the Repeats step a real keyboard types nothing; Escape is Back, one level.
  if (add.repeatOpen && add.step === "form" && !add.edit) {
    if (e.key === "Escape") { e.preventDefault(); onAdd(add.untilMonth ? { addUntilClose: "" } : { addRepeatClose: "" }); }
    return;
  }
  if (e.key === "Escape") { e.preventDefault(); onAdd({ add: add.step === "find" ? "find-back" : "cancel" }); return; }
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
  const here = (state.view === "calendar" && !state.add && !state.day && !state.meal) || (state.view === "photos" && !state.phone && !state.photosAdd && !state.usb);
  swipeFrom = here && e.isPrimary ? { x: e.clientX, y: e.clientY } : null;
});
view.addEventListener("pointerup", (e) => {
  if (!swipeFrom) return;
  const by = R.swipeWeeks(e.clientX - swipeFrom.x, e.clientY - swipeFrom.y);
  swipeFrom = null;
  if (by === 0) return;
  state.swallowUntil = Date.now() + 400;
  if (state.view === "photos") goPhotosPage(by);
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
  const busy = Boolean(state.add || state.day || state.meal || state.usb) || Date.now() - state.lastInput < 30000;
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
    const r = await fetch("/api/meals/day?date=" + date, { cache: "no-store" });
    result = await r.json();
  } catch {
    result = { ok: false };
  }
  if (state.meal !== meal) return; // Closed while waiting.
  meal.live = result && result.ok === true && Array.isArray(result.items) ? result.items : "failed";
  drawAdd();
}

/** The meal shown on the sheet now, and the fresh one it stands for. */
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
    if (step === "preview") meal.step = kind === "edit" ? "form" : "view";
  } else if (step === "preview" && result.before) {
    meal.preview = result;
    meal.step = kind === "edit" ? "preview" : "confirm";
  } else if (step === "commit") {
    mealDone(kind === "edit" ? "Changed." : "Deleted.");
    return;
  } else meal.error = "unavailable";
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
    if (meal.step === "preview") meal.step = "form";
    else if (meal.step === "form" || meal.step === "scope" || meal.step === "confirm") { meal.step = "view"; meal.preview = null; meal.form = null; meal.scope = undefined; }
    else meal.index = null;
  } else if ((d.mealAct === "edit" || d.mealAct === "delete") && live) {
    if (R.needsScope(live)) { meal.step = "scope"; meal.action = d.mealAct; meal.error = null; }
    else { startMeal(d.mealAct, undefined); return; }
  } else if (d.mealScope && meal.step === "scope") {
    const scope = ["one", "future", "all"].includes(d.mealScope) ? d.mealScope : null;
    if (scope) { startMeal(meal.action, scope); return; }
  } else if (d.mealAct === "preview" && meal.step === "form") { sendMeal("edit", "preview"); return; }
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
  state.wasInWindow = R.inCalendarWindow(state.settings.schedule, new Date());
  // Loaded in sleep hours (a deploy at night, or the nightly reload): start dark and count as left
  // alone, so the room is not lit for the idle time. A touch wakes it as usual.
  const first = R.startMode(state.settings.sleep, new Date());
  if (first === "sleep") state.lastInput = Date.now() - state.settings.idleSeconds * 1000;
  setMode(first);
  screenReady = true;
  void syncScreen();
  drawHeader();
  drawWeather();
  draw();
  await loadWeek();
  // Off unless the Pi says measuring is on; see public/measure.mjs.
  startMeasuring(() => state.view);
  setInterval(drawHeader, 1000);
  setInterval(tick, 5000);
  setInterval(loadWeek, 60000);
  // The grid and its now line change on the minute, as the header clock does.
  const onMinute = () => {
    if ((state.view === "calendar" || state.view === "weather") && state.mode === "panel") draw();
    drawUpcoming();
    setTimeout(onMinute, R.msToNextMinute(Date.now()));
  };
  setTimeout(onMinute, R.msToNextMinute(Date.now()));
  setInterval(loadSettings, 300000);
  void checkBuild();
  setInterval(checkBuild, 60000);
  const up = await loadUploadInfo();
  uploadOn = !!(up && up.on === true);
  if (uploadOn && state.view === "photos") draw();
}
begin();
// A resize (or the font arriving late) changes what fits.
window.addEventListener("resize", () => { if (state.view === "calendar") draw(); });
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (state.view === "calendar") draw(); });

