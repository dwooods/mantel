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
  it("on its first answer it has seen nothing yet, so it does not wake", () => {
    expect(R.screenAction("sleep", { power: "off", wakes: 5 }, null)).toEqual({ wake: false, request: null });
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
  it("every off carries the wakes the page has seen, so a touch is never undone", () => {
    expect(src).toContain('act.request === "off" ? "?seen=" + state.screenWakes : ""');
  });
  it("only ever calls the screen service on this Pi", () => {
    expect(src).toContain('const SCREEN = "http://127.0.0.1:8788";');
  });
});
