/**
 * Settings in six tabs (David, 2026-11-22; Sections 2026-12-03): Screensaver, Calendar, Meals, Slideshow, Display (Sleep,
 * Text size, Status). One group shows at a time, and Settings always opens on Screensaver. Same
 * controls and same saving: only the layout changes. The meal-time steppers share the clock width.
 *
 * Each test names the production change that would make it fail.
 */
import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/settings.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const STATUS = { week: { state: "ok", fetchedAt: null }, photos: 3, persistent: true };
const page = (tab?: string) => R.renderSettings(DEFAULTS, STATUS, tab) as string;
const TABS = ["screensaver", "calendar", "meals", "slideshow", "display", "sections"] as const;

// What each tab must hold, as markup the wall's wiring depends on (a switch, a stepper, a segment).
const OWN: Record<(typeof TABS)[number], string[]> = {
  screensaver: ['data-set="screensaver.weather"', 'data-set="screensaver.clock"', 'data-set="screensaver.events"', 'data-set="screensaver.meals"', 'data-step="idleSeconds"', 'data-set="schedule.enabled"', 'data-win-add="weekdays"', 'data-win-add="weekends"'],
  calendar: ['data-set="calendar.weekStart"', 'data-set="calendar.dimPast"', 'data-set="calendar.shadeWeekends"'],
  meals: ['data-set="calendarMeals.breakfast"', 'data-set="calendarMeals.lunch"', 'data-set="calendarMeals.snack"', 'data-set="calendarMeals.dinner"', 'data-step="mealTimes.breakfast"', 'data-step="mealTimes.dinner"'],
  slideshow: ['data-set="slideshow.order"', 'data-set="slideshow.fit"', 'data-set="slideshow.blur"', 'data-step="slideshow.seconds"'],
  display: ['data-set="sleep.enabled"', 'data-clock="sleep.from"', 'data-clock="sleep.to"', 'data-set="textSize"', "Kept when the wall restarts", "Check now", "3 on the wall"],
  sections: ['data-set="sections.meals"', 'data-set="sections.weather"', 'data-set="sections.photos"', 'data-set="sections.house"', 'data-set="sections.apps"'],
};

describe("the tab bar", () => {
  it("is one row of six tabs, in this order, with these names (fails if a tab were added, dropped or reordered)", () => {
    const html = page();
    const bar = /<div class="seg set-tabs" role="tablist">([\s\S]*?)<\/div>/.exec(html);
    expect(bar).not.toBeNull();
    const tabs = [...bar![1]!.matchAll(/<button[^>]*data-settings-tab="(\w+)"[^>]*>([^<]*)<\/button>/g)].map((m) => [m[1], m[2]]);
    expect(tabs).toEqual([["screensaver", "Screensaver"], ["calendar", "Calendar"], ["meals", "Meals"], ["slideshow", "Slideshow"], ["display", "Display"], ["sections", "Sections"]]);
  });

  it("marks the shown tab and only that one (fails if the selection ignored the tab)", () => {
    for (const t of TABS) {
      const html = page(t);
      const selected = [...html.matchAll(/data-settings-tab="(\w+)"[^>]*aria-selected="true"/g)].map((m) => m[1]);
      expect(selected).toEqual([t]);
      expect(html.match(/aria-selected="false"/g)?.length).toBe(TABS.length - 1);
    }
  });

  it("opens on Screensaver when no tab is named, or one that does not exist (fails if the default moved or a bad name were drawn)", () => {
    const first = page("screensaver");
    expect(page()).toBe(first);
    expect(page("nonsense")).toBe(first);
    expect(page("__proto__")).toBe(first);
    expect(page("")).toBe(first);
    expect(R.settingsTab(undefined)).toBe("screensaver");
    expect(R.settingsTab("meals")).toBe("meals");
    expect(R.settingsTab("constructor")).toBe("screensaver");
    expect(R.SETTINGS_TABS.map((t: { key: string }) => t.key)).toEqual([...TABS]);
  });
});

describe("what each tab holds", () => {
  for (const t of TABS) {
    it(`${t}: its own controls are there, and no other tab's (fails if a control sat on the wrong tab)`, () => {
      const html = page(t);
      for (const own of OWN[t]) expect(html, own).toContain(own);
      for (const other of TABS) {
        if (other === t) continue;
        for (const theirs of OWN[other]) expect(html, `${theirs} on ${t}`).not.toContain(theirs);
      }
    });
  }

  it("Display shows Sleep, Home, Text size, then Status (David: Sleep under Display; Home 2026-11-28)", () => {
    const html = page("display");
    const heads = [...html.matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(heads).toEqual(["Sleep", "Home", "Text", "Status"]);
  });

  it("Screensaver shows its switches, then the schedule that keeps the calendar up (David, 2026-12-06)", () => {
    const heads = [...page("screensaver").matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(heads).toEqual(["Screensaver", "Keep the calendar up"]);
  });

  it("Screensaver is one column, the schedule under it, Weekdays beside Weekends; no other tab is (David, 2026-12-07; fails if the stack class or the day wrappers went)", () => {
    expect(page("screensaver")).toContain('<div class="set-body set-stack">');
    expect(page("screensaver")).toMatch(/<div class="set-sub set-days[^"]*"><div><h3>Weekdays<\/h3>[\s\S]*?<\/div><div><h3>Weekends<\/h3>/);
    for (const t of TABS) if (t !== "screensaver") expect(page(t), t).toContain('<div class="set-body">');
  });

  it("Calendar shows only its own switches", () => {
    const heads = [...page("calendar").matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(heads).toEqual(["Calendar"]);
  });

  it("Meals shows the calendar's four kinds, then the meal times", () => {
    const heads = [...page("meals").matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(heads).toEqual(["Meals on the calendar", "Meal times"]);
  });

  it("keeps the saving as it was: the same data attributes on the same controls (fails if a control lost its path)", () => {
    expect(page("screensaver")).toContain('class="seg-btn on" data-set="screensaver.meals" data-value="true" aria-pressed="true">On');
    expect(page("display")).toContain('class="seg-btn on" data-set="sleep.enabled" data-value="true" aria-pressed="true">On');
    expect(page("display")).toContain('data-clock="sleep.to" data-by="30"');
    expect(page("display")).toContain('data-set="textSize" data-value="medium" aria-pressed="true"');
    expect(page("meals")).toContain('data-step="mealTimes.dinner" data-by="-15" data-min="15" data-max="1440"');
  });

  it("never draws unexpected status text as markup, on any tab", () => {
    const html = R.renderSettings(DEFAULTS, { week: { state: "<b>", fetchedAt: "x" }, photos: "<i>", persistent: true }, "display") as string;
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<i>");
  });
});

describe("the meal-time steppers", () => {
  it("all four use the clock's fixed width, so Breakfast's wider 10:00 AM does not push its stepper left (fails if the width class went)", () => {
    const html = page("meals");
    const sec = html.slice(html.indexOf("<h2>Meal times</h2>"));
    const values = [...sec.matchAll(/<span class="step-value( step-clock)?">([^<]*)<\/span>/g)];
    expect(values.map((m) => m[2])).toEqual(["10:00 AM", "2:00 PM", "5:00 PM", "8:00 PM"]);
    for (const m of values) expect(m[1], m[2]).toBe(" step-clock");
  });

  it("Start after and Seconds until next keep their own width (fails if every stepper got the clock width)", () => {
    expect(page("screensaver")).toMatch(/<span class="step-value">5 min<\/span>/);
    expect(page("slideshow")).toMatch(/<span class="step-value">10<\/span>/);
  });
});
