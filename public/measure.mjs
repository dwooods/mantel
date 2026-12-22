// Measuring the wall (2026-11-20). Off unless the Pi says measuring is on (a flag only sudo can set).
// While on, records, every ten seconds:
//   frames - the gaps between frames while a swipe, tap or key is being answered, from the first
//            input until a second after the last;
//   events - the browser's tap-to-screen times (Event Timing: input to the next paint);
//   loaf   - freezes (long animation frames: duration and blocking time).
// Numbers and fixed names only. Nothing from the page's text, titles or targets is read.

const SWIPE_PX = 30;
const SETTLE_MS = 1000;
const MAX_GROUPS = 50;
const MAX_DELTAS = 600;
const MAX_ITEMS = 500;

/**
 * The recorder, with the browser's parts passed in so it can be tested:
 * now(), raf(cb), post(batch) -> Promise, observe(type, cb) -> whether supported, view() -> the screen.
 */
export function createRecorder(deps) {
  let groups = [];
  let events = [];
  let loaf = [];
  let current = null; // { k, d, until, last }
  let looping = false;
  let down = null;

  function loop(ts) {
    if (!current) { looping = false; return; }
    if (current.last !== null && current.d.length < MAX_DELTAS) current.d.push(Math.round((ts - current.last) * 10) / 10);
    current.last = ts;
    if (deps.now() > current.until) {
      if (current.d.length && groups.length < MAX_GROUPS) groups.push({ k: current.k, d: current.d });
      current = null;
      looping = false;
      return;
    }
    deps.raf(loop);
  }
  function open(kind) {
    const until = deps.now() + SETTLE_MS;
    if (current) {
      current.until = until;
      if (kind === "swipe") current.k = "swipe";
    } else current = { k: kind, d: [], until, last: null };
    if (!looping) { looping = true; deps.raf(loop); }
  }

  deps.observe("event", (entries) => {
    for (const e of entries) if (events.length < MAX_ITEMS && typeof e.name === "string") events.push({ n: e.name, d: e.duration });
  });
  deps.observe("long-animation-frame", (entries) => {
    for (const e of entries) if (loaf.length < MAX_ITEMS) loaf.push({ d: e.duration, b: e.blockingDuration || 0 });
  });

  return {
    pointerDown(x, y) { down = { x, y }; open("tap"); },
    pointerMove(x, y) { if (down && Math.hypot(x - down.x, y - down.y) > SWIPE_PX) open("swipe"); },
    pointerUp() { down = null; if (current) current.until = deps.now() + SETTLE_MS; },
    key() { open("key"); },
    async flush() {
      if (!groups.length && !events.length && !loaf.length) return;
      const batch = { v: 1, view: deps.view(), frames: groups, events, loaf };
      groups = [];
      events = [];
      loaf = [];
      try { await deps.post(batch); } catch { /* A lost batch is only a gap in the numbers. */ }
    },
  };
}

/** Asks the Pi whether to measure; if so, wires the recorder to this page. Does nothing otherwise. */
export async function startMeasuring(view) {
  let on = false;
  try {
    const r = await fetch("/api/measure", { cache: "no-store" });
    on = (await r.json()).on === true;
  } catch { on = false; }
  if (!on) return false;
  const rec = createRecorder({
    now: () => performance.now(),
    raf: (cb) => requestAnimationFrame(cb),
    post: (batch) => fetch("/api/measure", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(batch) }).then((r) => r.text()), // read, so Chromium lets go of the reply
    observe: (type, cb) => {
      try {
        const o = new PerformanceObserver((list) => cb(list.getEntries()));
        o.observe(type === "event" ? { type, durationThreshold: 16, buffered: false } : { type, buffered: false });
        return true;
      } catch { return false; }
    },
    view,
  });
  addEventListener("pointerdown", (e) => rec.pointerDown(e.clientX, e.clientY), { capture: true, passive: true });
  addEventListener("pointermove", (e) => rec.pointerMove(e.clientX, e.clientY), { capture: true, passive: true });
  addEventListener("pointerup", () => rec.pointerUp(), { capture: true, passive: true });
  addEventListener("keydown", () => rec.key(), { capture: true, passive: true });
  setInterval(() => rec.flush(), 10_000);
  return true;
}
