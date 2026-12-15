/**
 * Kitchen timers on the wall page (public/panel-render.mjs; David, 2026-12-07). Properties: at most three run; a
 * timer that ended while the page was away comes back as done, and a done one goes after fifteen minutes; stored
 * junk is dropped; the stepper stays between 1 minute and 4 hours; a meal's name is kept and escaped everywhere it
 * shows; the countdown never reads 0:00 while time is left; more time comes only in 1, 5 or 10 minutes and never past
 * 4 hours; Restart starts a timer over at its own length.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const NOW = 1_765_000_000_000;
type T = { id: string; minutes: number; endsAt: number; name?: string };
const t = (id: string, minutes: number, endsIn: number, name?: string): T => ({ id, minutes, endsAt: NOW + endsIn, ...(name ? { name } : {}) });
const none = () => ({ running: [] as T[], done: [] as T[] });

describe("the minutes stepper", () => {
  it("steps by 1 up to 10, by 5 up to 60, then by 15", () => {
    expect(R.timerStep(1, 1)).toBe(2);
    expect(R.timerStep(9, 1)).toBe(10);
    expect(R.timerStep(10, 1)).toBe(15);
    expect(R.timerStep(55, 1)).toBe(60);
    expect(R.timerStep(60, 1)).toBe(75);
    expect(R.timerStep(75, -1)).toBe(60);
    expect(R.timerStep(60, -1)).toBe(55);
    expect(R.timerStep(15, -1)).toBe(10);
    expect(R.timerStep(10, -1)).toBe(9);
  });
  it("never goes below 1 minute or above 4 hours", () => {
    expect(R.timerStep(1, -1)).toBe(1);
    expect(R.timerStep(240, 1)).toBe(240);
    expect(R.timerStep(235, 1)).toBe(240);
  });
});

describe("the countdown", () => {
  it("rounds up, so it reads 0:00 only once the timer has ended", () => {
    expect(R.clockLeft(1)).toBe("0:01");
    expect(R.clockLeft(0)).toBe("0:00");
    expect(R.clockLeft(-500)).toBe("0:00");
    expect(R.clockLeft(4 * 60_000 + 31_200)).toBe("4:32");
    expect(R.clockLeft(3_725_000)).toBe("1:02:05");
  });
  it("names lengths in hours and minutes", () => {
    expect(R.timerLength(10)).toBe("10 min");
    expect(R.timerLength(60)).toBe("1 hr");
    expect(R.timerLength(90)).toBe("1 hr 30 min");
  });
  it("the rail says Timer, or the soonest timer's time left", () => {
    expect(R.railTimerLabel(none(), NOW)).toBe("Timer");
    const ts = R.settleTimers({ running: [t("b", 10, 9 * 60_000), t("a", 5, 4 * 60_000)], done: [] }, NOW);
    expect(R.railTimerLabel(ts, NOW)).toBe("4:00");
  });
});

describe("reading the timers back after a reload", () => {
  it("drops malformed storage and malformed timers", () => {
    expect(R.readTimers("not json", NOW)).toEqual(none());
    expect(R.readTimers(null, NOW)).toEqual(none());
    const raw = JSON.stringify({ running: [
      t("good1", 5, 60_000),
      { id: "BAD ID", minutes: 5, endsAt: NOW + 60_000 },
      { id: "x1", minutes: 0, endsAt: NOW + 60_000 },
      { id: "x2", minutes: 241, endsAt: NOW + 60_000 },
      { id: "x3", minutes: 5, endsAt: "soon" },
      { id: "x4", minutes: 2.5, endsAt: NOW + 60_000 },
    ], done: "nope" });
    expect(R.readTimers(raw, NOW)).toEqual({ running: [t("good1", 5, 60_000)], done: [] });
  });
  it("a timer that ended while the page was away comes back as done", () => {
    const raw = JSON.stringify({ running: [t("a", 5, -30_000), t("b", 10, 60_000)], done: [] });
    const r = R.readTimers(raw, NOW);
    expect(r.running.map((x: T) => x.id)).toEqual(["b"]);
    expect(r.done.map((x: T) => x.id)).toEqual(["a"]);
  });
  it("a done timer goes after fifteen minutes", () => {
    const raw = JSON.stringify({ running: [t("old", 5, -15 * 60_000)], done: [t("older", 5, -20 * 60_000), t("fresh", 5, -14 * 60_000)] });
    expect(R.readTimers(raw, NOW).done.map((x: T) => x.id)).toEqual(["fresh"]);
  });
  it("keeps a meal's name, trimmed and cut to 60 characters", () => {
    const raw = JSON.stringify({ running: [t("a", 5, 60_000, `  ${"x".repeat(80)}  `)], done: [] });
    expect(R.readTimers(raw, NOW).running[0].name).toBe("x".repeat(60));
  });
  it("keeps at most three", () => {
    const raw = JSON.stringify({ running: ["a", "b", "c", "d"].map((id, i) => t(id, 5, (i + 1) * 60_000)), done: [] });
    expect(R.readTimers(raw, NOW).running).toHaveLength(3);
  });
});

describe("starting, more time and cancel", () => {
  it("starts at most three", () => {
    let ts = none();
    for (const id of ["a", "b", "c", "d"]) ts = R.startTimer(ts, 5, NOW, id);
    expect(ts.running.map((x: T) => x.id)).toEqual(["a", "b", "c"]);
  });
  it("refuses a length outside 1 minute to 4 hours", () => {
    expect(R.startTimer(none(), 0, NOW, "a").running).toHaveLength(0);
    expect(R.startTimer(none(), 241, NOW, "a").running).toHaveLength(0);
    expect(R.startTimer(none(), 240, NOW, "a").running[0].endsAt).toBe(NOW + 240 * 60_000);
  });
  it("names a timer started from a meal", () => {
    expect(R.startTimer(none(), 20, NOW, "a", "Roast chicken").running[0].name).toBe("Roast chicken");
    expect(R.startTimer(none(), 20, NOW, "a", "   ").running[0]).not.toHaveProperty("name");
  });
  it("+1 min adds a minute to a running timer", () => {
    const ts = R.startTimer(none(), 5, NOW, "a");
    expect(R.timerOneMore(ts, "a", NOW).running[0].endsAt).toBe(NOW + 6 * 60_000);
  });
  it("+1 min on a done timer runs it again for a minute, keeping its name", () => {
    const ts = { running: [], done: [t("a", 5, -1000, "Pasta")] };
    const r = R.timerOneMore(ts, "a", NOW);
    expect(r.done).toEqual([]);
    expect(r.running).toEqual([{ id: "a", minutes: 5, endsAt: NOW + 60_000, name: "Pasta" }]);
  });
  it("+1 min on a done timer does nothing when three are running", () => {
    const ts = { running: [t("b", 5, 60_000), t("c", 5, 60_000), t("d", 5, 60_000)], done: [t("a", 5, -1000)] };
    expect(R.timerOneMore(ts, "a", NOW)).toBe(ts);
  });
  it("+5 and +10 add that many minutes, never past 4 hours from now, and nothing else is allowed", () => {
    const ts = R.startTimer(none(), 5, NOW, "a");
    expect(R.timerMore(ts, "a", NOW, 5).running[0].endsAt).toBe(NOW + 10 * 60_000);
    expect(R.timerMore(ts, "a", NOW, 10).running[0].endsAt).toBe(NOW + 15 * 60_000);
    expect(R.timerMore(ts, "a", NOW, 7)).toBe(ts);
    const long = R.startTimer(none(), 238, NOW, "b");
    expect(R.timerMore(long, "b", NOW, 10).running[0].endsAt).toBe(NOW + 240 * 60_000);
  });
  it("Restart starts a running timer over at its full length", () => {
    const ts = { running: [t("a", 20, 3 * 60_000)], done: [] };
    expect(R.restartTimer(ts, "a", NOW).running[0].endsAt).toBe(NOW + 20 * 60_000);
  });
  it("Restart on a done timer runs it again at its full length, keeping its name, if there is room", () => {
    const r = R.restartTimer({ running: [], done: [t("a", 20, -1000, "Pasta")] }, "a", NOW);
    expect(r).toEqual({ running: [{ id: "a", minutes: 20, endsAt: NOW + 20 * 60_000, name: "Pasta" }], done: [] });
    const full = { running: [t("b", 5, 60_000), t("c", 5, 60_000), t("d", 5, 60_000)], done: [t("a", 5, -1000)] };
    expect(R.restartTimer(full, "a", NOW)).toBe(full);
  });
  it("Cancel removes only that timer", () => {
    const ts = { running: [t("a", 5, 60_000), t("b", 5, 120_000)], done: [] };
    expect(R.cancelTimer(ts, "a").running.map((x: T) => x.id)).toEqual(["b"]);
  });
});

describe("what the wall shows", () => {
  const evil = `<img src=x onerror=alert(1)>`;
  it("escapes a meal's name on the sheet, the alert and the screensaver", () => {
    const running = { running: [t("a", 5, 60_000, evil)], done: [] };
    const done = { running: [], done: [t("a", 5, -1000, evil)] };
    for (const html of [R.renderTimersSheet(running, 10, NOW), R.renderTimersSheet(none(), 10, NOW, evil), R.renderTimerDone(done), R.renderUpcomingTimers(running, NOW)]) {
      expect(html).not.toContain("<img");
      expect(html).toContain("&lt;img");
    }
  });
  it("each running timer has +1, +5, +10, Restart and Cancel", () => {
    const html = R.renderTimersSheet({ running: [t("a", 5, 60_000)], done: [] }, 10, NOW);
    for (const m of [1, 5, 10]) expect(html).toContain(`data-timer="more" data-extra="${m}" data-id="a"`);
    expect(html).toContain('data-timer="restart" data-id="a"');
    expect(html).toContain('data-timer="cancel" data-id="a"');
  });
  it("the sheet offers Start until three run, then says to cancel one", () => {
    expect(R.renderTimersSheet(none(), 10, NOW)).toContain('data-timer="start"');
    const full = { running: [t("a", 5, 60_000), t("b", 5, 60_000), t("c", 5, 60_000)], done: [] };
    const html = R.renderTimersSheet(full, 10, NOW);
    expect(html).not.toContain('data-timer="start"');
    expect(html).toContain("Cancel one to start another");
  });
  it("the alert offers +1 min, +5 min and Restart only for one done timer with room, and always Stop", () => {
    const one = R.renderTimerDone({ running: [], done: [t("a", 5, -1000)] });
    expect(one).toContain('data-timer="again" data-extra="1"');
    expect(one).toContain('data-timer="again" data-extra="5"');
    expect(one).toContain('data-timer="restart"');
    const two = R.renderTimerDone({ running: [], done: [t("a", 5, -2000), t("b", 5, -1000)] });
    expect(two).toContain("2 timers done");
    expect(two).not.toContain('data-timer="again"');
    expect(two).not.toContain('data-timer="restart"');
    expect(two).toContain('data-timer="stop"');
  });
});

describe("the timer alarm", () => {
  it("beeps at once, then every 4 seconds, and goes quiet after two minutes", () => {
    const ring = { from: NOW, last: null as number | null };
    expect(R.timerRingDue(ring, NOW - 1)).toBe(false);
    expect(R.timerRingDue(ring, NOW)).toBe(true);
    ring.last = NOW;
    expect(R.timerRingDue(ring, NOW + 3999)).toBe(false);
    expect(R.timerRingDue(ring, NOW + 4000)).toBe(true);
    ring.last = NOW + 116_000;
    expect(R.timerRingDue(ring, NOW + 120_000)).toBe(false);
    expect(R.timerRingDue(null, NOW)).toBe(false);
  });
  it("Timer sound is on unless switched off, and the setting saves", async () => {
    const { applyPatch, DEFAULTS } = await import("../src/settings.js");
    expect(DEFAULTS.timerSound).toBe(true);
    expect(R.timerSoundOn(DEFAULTS)).toBe(true);
    const off = applyPatch(DEFAULTS, { timerSound: false });
    expect(off.ok && off.settings.timerSound).toBe(false);
    expect(R.timerSoundOn({ ...DEFAULTS, timerSound: false })).toBe(false);
    expect(applyPatch(DEFAULTS, { timerSound: "no" }).ok).toBe(false);
    expect(R.renderSettings(DEFAULTS, { week: {}, photos: 0, persistent: true, readingNow: false, wifi: null, doorbell: null }, "general")).toContain('data-set="timerSound"');
  });
});

describe("Timer is an Apps tile; the rail shows only a running countdown (David, 2026-12-08)", () => {
  const names = (html: string) => [...html.matchAll(/class="app-name">([^<]*)</g)].map((m) => m[1]);
  it("the rail's timer shows only while a timer runs, not for one that has ended", () => {
    expect(R.railTimerShown(none())).toBe(false);
    expect(R.railTimerShown({ running: [], done: [t("d", 5, -1000)] })).toBe(false);
    expect(R.railTimerShown({ running: [t("a", 5, 60_000)], done: [] })).toBe(true);
    expect(R.railTimerShown(null)).toBe(false);
  });
  it("Apps always has the Timer tile, last, even while the list is read or with no apps file", () => {
    // Daily word and Trivia (2026-12-13) are the wall's other own apps, just before Timer.
    expect(names(R.renderAppsHome(null))).toEqual(["Daily word", "Trivia", "Lightkeeper", "Duck Dash", "Timer"]);
    expect(names(R.renderAppsHome({ youtube: [], web: [] }))).toEqual(["Daily word", "Trivia", "Lightkeeper", "Duck Dash", "Timer"]);
    expect(names(R.renderAppsHome({ youtube: [], web: [{ title: "Plex", icon: "plex" }] }))).toEqual(["Plex", "Daily word", "Trivia", "Lightkeeper", "Duck Dash", "Timer"]);
    expect(R.renderAppsHome({ youtube: [], web: [] })).toContain('data-timers="open"');
  });
  it("the tile carries the countdown while one runs, and nothing extra otherwise", () => {
    const idle = R.renderAppsHome({ youtube: [], web: [] }, null, null) as string;
    expect(idle).not.toContain("timer-tag");
    expect(idle).toContain('aria-label="Timer"');
    const running = R.renderAppsHome({ youtube: [], web: [] }, null, "4:00") as string;
    expect(running).toContain('<span class="app-playing-tag timer-tag">4:00</span>');
    expect(running).toContain('aria-label="Timer, 4:00 left"');
  });
  it("the Timer and the games' tiles count toward the grid's size: those five alone are rows of four, a ninth tile makes rows of five", () => {
    expect(R.renderAppsHome({ youtube: [], web: [] })).toContain("apps-some");
    expect(R.renderAppsHome({ youtube: [], web: [{ title: "A" }, { title: "B" }, { title: "C" }] })).toContain("apps-some");
    expect(R.renderAppsHome({ youtube: [], web: [{ title: "A" }, { title: "B" }, { title: "C" }, { title: "D" }] })).toContain("apps-many");
  });
});

describe("the floating timer (David, 2026-12-08: \"like a floating movable timer\")", () => {
  const box = { w: 1920, h: 1080, fw: 300, fh: 60, railW: 160 };
  it("starts at the bottom right, right of the rail; a saved place is kept as a share of the room, inside the panel", () => {
    expect(R.timerFloatPlace(null, box)).toEqual({ x: 1920 - 300 - 8, y: 1080 - 60 - 8 });
    expect(R.timerFloatPlace({ fx: 0, fy: 0 }, box)).toEqual({ x: 168, y: 8 });
    expect(R.timerFloatPlace({ fx: 5, fy: -3 }, box)).toEqual({ x: 1612, y: 8 });
    expect(R.timerFloatPlace({ fx: "x", fy: 0 }, box)).toEqual({ x: 1612, y: 1012 });
  });
  it("a spot it is dragged to is saved and comes back to the same spot; past an edge it stops at the edge", () => {
    for (const [x, y] of [[700, 400], [168, 8], [1612, 1012]]) expect(R.timerFloatPlace(R.timerFloatSave(x, y, box), box)).toEqual({ x, y });
    expect(R.timerFloatPlace(R.timerFloatSave(-500, 5000, box), box)).toEqual({ x: 168, y: 1012 });
    // Larger text (a taller card) keeps it on screen in the same corner.
    const saved = R.timerFloatSave(1612, 1012, box);
    expect(R.timerFloatPlace(saved, { ...box, fh: 200, fw: 500 })).toEqual({ x: 1920 - 500 - 8, y: 1080 - 200 - 8 });
  });
  it("shows each running timer's time left and its name, escaped", () => {
    const ts = R.settleTimers({ running: [t("a", 5, 4 * 60_000, "<b>Soup</b>"), t("b", 10, 9 * 60_000)], done: [] }, NOW);
    const html = R.renderTimerFloat(ts, NOW) as string;
    expect([...html.matchAll(/class="tf-left">([^<]*)</g)].map((m) => m[1])).toEqual(["4:00", "9:00"]);
    expect(html).toContain("&lt;b&gt;Soup&lt;/b&gt;");
    expect(html).not.toContain("<b>Soup");
    expect(R.timerFloatLabel(ts, NOW)).toContain("4:00 left");
  });
});

describe("the timer in the viewer's Close bar (David, 2026-12-08: \"timer should be on top of everything\")", () => {
  it("shows each running timer's time left and escaped name, and nothing when none runs", () => {
    const ts = { running: [t("a", 30, 9 * 60_000 + 26_000, "<b>Chicken fajitas</b>"), t("b", 5, 3 * 60_000, "Rice")], done: [] };
    const html = R.renderViewerTimer(ts, NOW) as string;
    expect(html).toContain("9:26");
    expect(html).toContain("3:00");
    expect(html).toContain("&lt;b&gt;Chicken fajitas&lt;/b&gt;");
    expect(html).not.toContain("<b>");
    expect(html).toContain("Rice");
    expect(R.renderViewerTimer(none(), NOW)).toBe("");
    expect(R.renderViewerTimer(null, NOW)).toBe("");
  });

  it("the bar has a slot for it before Close, hidden until the page fills it; a tap on it is the bar's own (data-viewer), not the wall's Timers tile", () => {
    const html = R.renderViewerBar({ status: "open", host: "example.org" }) as string;
    expect(html).toMatch(/<button type="button" class="viewer-timer" data-viewer="timers" hidden><\/button>.*data-viewer="close"/);
    expect(R.renderViewerTimer({ running: [t("a", 30, 60_000, "Soup")], done: [] }, NOW)).not.toMatch(/<button|data-timers/);
  });
});
