/**
 * The wall page's side of the real screen-off (David, 2026-11-27). The rules are pure functions in
 * panel-render.mjs; the wiring is checked in jsdom by scripts/screen-wiring.mjs (not in `npm test`).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error the page's own module has no types
import * as R from "../public/panel-render.mjs";

const base = { mode: "panel", manualShow: false, manualSleep: false, inWindow: false, wasInWindow: false, idleMs: 0, idleLimitMs: 300_000, asleep: false };

describe("the Sleep button", () => {
  it("keeps the screen dark outside sleep hours, however long nobody touches it", () => {
    for (const idleMs of [0, 299_000, 300_000, 4 * 3600_000]) {
      expect(R.nextMode({ ...base, mode: "sleep", manualSleep: true, idleMs }).mode).toBe("sleep");
    }
  });
  it("is not ended by a calendar window starting (stays off until touched)", () => {
    expect(R.nextMode({ ...base, mode: "sleep", manualSleep: true, inWindow: true, wasInWindow: false }).mode).toBe("sleep");
  });
  it("without it, a dark screen outside sleep hours comes back as before", () => {
    expect(R.nextMode({ ...base, mode: "sleep", inWindow: true, wasInWindow: false }).mode).toBe("panel");
  });

  const html = readFileSync("public/index.html", "utf8");
  const rail = html.slice(html.indexOf('<nav id="rail"'), html.indexOf("</nav>"));
  it("sits at the bottom of the side rail, after Settings, named in everyday words", () => {
    expect(rail.indexOf("data-sleep-now")).toBeGreaterThan(rail.indexOf('data-view="settings"'));
    expect(rail).toMatch(/data-sleep-now aria-label="Turn the screen off"/);
    expect(rail).toMatch(/<span>Sleep<\/span><\/button>\s*$/);
  });
  it("Settings keeps its place at the bottom of the rail", () => {
    const css = readFileSync("public/panel.css", "utf8");
    expect(css).toContain('#rail button[data-view="settings"] { margin-top: auto; }');
    expect(css).not.toContain("#rail button:last-child { margin-top: auto; }");
  });
});

describe("what the page asks of the screen", () => {
  it("asks for nothing when the screen service cannot be reached (dark stays a black page)", () => {
    expect(R.screenAction("sleep", null, 0)).toEqual({ wake: false, request: null });
    expect(R.screenAction("sleep", {}, 0)).toEqual({ wake: false, request: null });
  });
  it("dark means off; anything else means on", () => {
    expect(R.screenAction("sleep", { power: "on", wakes: 0 }, 0)).toEqual({ wake: false, request: "off" });
    expect(R.screenAction("panel", { power: "off", wakes: 0 }, 0)).toEqual({ wake: false, request: "on" });
    expect(R.screenAction("show", { power: "off", wakes: 0 }, 0)).toEqual({ wake: false, request: "on" });
    expect(R.screenAction("panel", { power: "unknown", wakes: 0 }, 0)).toEqual({ wake: false, request: "on" });
  });
  it("asks nothing when the screen already matches", () => {
    expect(R.screenAction("sleep", { power: "off", wakes: 0 }, 0)).toEqual({ wake: false, request: null });
    expect(R.screenAction("panel", { power: "on", wakes: 0 }, 0)).toEqual({ wake: false, request: null });
  });
  it("a wake it has not seen (a touch) brings the panel back instead of turning the screen off again", () => {
    expect(R.screenAction("sleep", { power: "on", wakes: 3 }, 2)).toEqual({ wake: true, request: null });
  });
  it("a request that failed is not sent again for a minute; a different or successful one is", () => {
    const t = 1_000_000;
    const failedOn = { request: "on", at: t, ok: false };
    expect(R.screenAskDue(null, "on", t)).toBe(true);
    expect(R.screenAskDue(failedOn, "on", t + 5_000)).toBe(false);
    expect(R.screenAskDue(failedOn, "on", t + R.SCREEN_RETRY_MS - 1)).toBe(false);
    expect(R.screenAskDue(failedOn, "on", t + R.SCREEN_RETRY_MS)).toBe(true);
    expect(R.screenAskDue(failedOn, "off", t + 5_000)).toBe(true);
    expect(R.screenAskDue({ request: "on", at: t, ok: true }, "on", t + 5_000)).toBe(true);
  });
  it("each sleep asks for off once even when the screen reads off (a Connect viewer makes a lit screen read off)", () => {
    expect(R.screenAction("sleep", { power: "off", wakes: 0 }, 0, false)).toEqual({ wake: false, request: "off" });
    expect(R.screenAction("sleep", { power: "off", wakes: 0 }, 0, true)).toEqual({ wake: false, request: null });
    // Only for off: an awake wall that reads on asks nothing, sent or not.
    expect(R.screenAction("panel", { power: "on", wakes: 0 }, 0, false)).toEqual({ wake: false, request: null });
    // A touch it has not seen still wins.
    expect(R.screenAction("sleep", { power: "off", wakes: 3 }, 2, false)).toEqual({ wake: true, request: null });
  });
  it("the page resets the ask on every change into sleep and marks it when it sends off", () => {
    const page = readFileSync("public/panel.mjs", "utf8");
    expect(page).toContain('if (changed && mode === "sleep") state.screenOffSent = false;');
    expect(page).toContain("R.screenAction(state.mode, status, state.screenWakes, state.screenOffSent === true)");
    expect(page).toContain('if (act.request === "off") state.screenOffSent = true;');
  });
  it("on its first answer it has seen nothing yet, so it does not wake", () => {
    expect(R.screenAction("sleep", { power: "off", wakes: 5 }, null)).toEqual({ wake: false, request: null });
  });
});

describe("the wakes count the page holds", () => {
  it("is set by the first answer, and kept while the service's count is the same or higher", () => {
    expect(R.screenSeen(null, { power: "off", wakes: 5 })).toBe(5);
    expect(R.screenSeen(2, { power: "on", wakes: 2 })).toBe(2);
    expect(R.screenSeen(2, { power: "on", wakes: 3 })).toBe(2);
  });
  it("goes back to 0 when the service's count is lower (the service started again by itself)", () => {
    expect(R.screenSeen(3, { power: "off", wakes: 0 })).toBe(0);
    expect(R.screenSeen(3, { power: "on", wakes: 1 })).toBe(0);
  });
  it("a touch after the service started again wakes the panel, and is not answered with an off", () => {
    // The page held 3 from the old service; the new one has counted one touch.
    const status = { power: "on", wakes: 1 };
    expect(R.screenAction("sleep", status, R.screenSeen(3, status))).toEqual({ wake: true, request: null });
  });
  it("an answer with no count changes nothing", () => {
    expect(R.screenSeen(3, null)).toBe(3);
    expect(R.screenSeen(null, {})).toBe(null);
  });
});

describe("the page's wiring (source checks; behaviour in scripts/screen-wiring.mjs)", () => {
  const src = readFileSync("public/panel.mjs", "utf8");
  it("asks nothing of the screen before the first mode is set, so a night reload never lights the room", () => {
    expect(src).toMatch(/if \(screenBusy \|\| !screenReady\) return;/);
    const first = src.indexOf("setMode(first);");
    expect(first).toBeGreaterThan(-1);
    expect(src.indexOf("screenReady = true;", first)).toBeGreaterThan(first);
  });
  it("takes its wakes count through screenSeen on every answer", () => {
    expect(src).toContain("state.screenWakes = R.screenSeen(state.screenWakes, status);");
  });
  it("every off carries the wakes the page has seen, so a touch is never undone", () => {
    expect(src).toContain('act.request === "off" ? "?seen=" + state.screenWakes : ""');
  });
  it("only ever calls the screen service on this Pi", () => {
    expect(src).toContain('const SCREEN = "http://127.0.0.1:8788";');
  });
});
