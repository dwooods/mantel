/**
 * Memory at night (David, 2026-11-21, "build both"): the 24-hour run showed Chromium on a flat
 * plateau (about 770 MB) through sleep. Sleep stopped the slideshow but kept its last photos and
 * their blurred copies; now it lets them go. The page also reloads itself once a night while the
 * screen is dark, as a guard against slow growth over days. A page that loads during sleep hours
 * (a deploy at 9 PM, or that nightly reload) starts dark instead of lighting the room for minutes.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const SLEEP = { enabled: true, from: 20 * 60, to: 7 * 60 }; // 8 PM to 7 AM
const at = (iso: string) => new Date(iso); // no zone: the display's own clock, as R.asleep reads it

describe("the photos while the screen is dark", () => {
  it("going dark lets the photos go; waking to the slideshow starts it; the panel only stops it", () => {
    expect(R.photoStep("show", "sleep")).toBe("release");
    expect(R.photoStep("panel", "sleep")).toBe("release");
    expect(R.photoStep("sleep", "show")).toBe("start");
    expect(R.photoStep("panel", "show")).toBe("start");
    expect(R.photoStep("show", "panel")).toBe("stop");
    expect(R.photoStep("sleep", "panel")).toBe(null);
    expect(R.photoStep("panel", "panel")).toBe(null);
    expect(R.photoStep("sleep", "sleep")).toBe(null);
  });
});

describe("a page that loads in sleep hours", () => {
  it("starts dark", () => {
    expect(R.startMode(SLEEP, at("2026-11-21T21:00:00"))).toBe("sleep");
    expect(R.startMode(SLEEP, at("2026-11-22T03:00:30"))).toBe("sleep");
    expect(R.startMode(SLEEP, at("2026-11-22T06:59:00"))).toBe("sleep");
  });
  it("starts on the calendar otherwise, or when sleep is off", () => {
    expect(R.startMode(SLEEP, at("2026-11-22T07:00:00"))).toBe("panel");
    expect(R.startMode(SLEEP, at("2026-11-21T19:59:00"))).toBe("panel");
    expect(R.startMode({ ...SLEEP, enabled: false }, at("2026-11-21T23:00:00"))).toBe("panel");
    expect(R.startMode(null, at("2026-11-21T23:00:00"))).toBe("panel");
  });
});

describe("the nightly reload", () => {
  const loaded = at("2026-11-21T09:00:00").getTime();
  it("happens once the screen is dark after 3 AM, if the page loaded before that 3 AM", () => {
    expect(R.nightlyReloadDue(loaded, at("2026-11-22T03:00:00"), "sleep", false)).toBe(true);
    expect(R.nightlyReloadDue(loaded, at("2026-11-22T05:30:00"), "sleep", false)).toBe(true);
  });
  it("not before 3 AM", () => {
    expect(R.nightlyReloadDue(loaded, at("2026-11-22T02:59:59"), "sleep", false)).toBe(false);
    expect(R.nightlyReloadDue(loaded, at("2026-11-21T23:00:00"), "sleep", false)).toBe(false);
  });
  it("not twice: a page loaded after this morning's 3 AM waits for tomorrow's", () => {
    const reloaded = at("2026-11-22T03:00:05").getTime();
    expect(R.nightlyReloadDue(reloaded, at("2026-11-22T05:00:00"), "sleep", false)).toBe(false);
    expect(R.nightlyReloadDue(reloaded, at("2026-11-23T03:00:00"), "sleep", false)).toBe(true);
  });
  it("only while dark and nobody is in the middle of something", () => {
    expect(R.nightlyReloadDue(loaded, at("2026-11-22T03:00:00"), "panel", false)).toBe(false);
    expect(R.nightlyReloadDue(loaded, at("2026-11-22T03:00:00"), "show", false)).toBe(false);
    expect(R.nightlyReloadDue(loaded, at("2026-11-22T03:00:00"), "sleep", true)).toBe(false);
  });
  it("a late sleep catches up: a screen dark only after 3 AM reloads then", () => {
    expect(R.nightlyReloadDue(loaded, at("2026-11-22T23:30:00"), "sleep", false)).toBe(true);
  });
  it("anything unreadable never reloads", () => {
    expect(R.nightlyReloadDue(Number.NaN, at("2026-11-22T03:00:00"), "sleep", false)).toBe(false);
    expect(R.nightlyReloadDue(loaded, new Date(Number.NaN), "sleep", false)).toBe(false);
  });
});
