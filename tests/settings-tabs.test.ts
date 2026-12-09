/**
 * Settings in six tabs (David, 2026-11-22; Sections 2026-12-03; Schedule 2026-12-09): Schedule (Sleep, the calendar's
 * times, the screensaver's start), Calendar, Meals, Slideshow (with what shows over the photos), Display (Home,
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
const TABS = ["schedule", "calendar", "meals", "slideshow", "display", "sections"] as const;

// What each tab must hold, as markup the wall's wiring depends on (a switch, a stepper, a segment).
const OWN: Record<(typeof TABS)[number], string[]> = {
  schedule: ['data-set="sleep.enabled"', 'data-clock="sleep.from"', 'data-clock="sleep.to"', 'data-step="idleSeconds"', 'data-set="schedule.enabled"', 'data-win-add="weekdays"', 'data-win-add="weekends"', "What the screen does"],
  calendar: ['data-set="calendar.weekStart"', 'data-set="calendar.dimPast"', 'data-set="calendar.shadeWeekends"'],
  meals: ['data-set="calendarMeals.breakfast"', 'data-set="calendarMeals.lunch"', 'data-set="calendarMeals.snack"', 'data-set="calendarMeals.dinner"', 'data-step="mealTimes.breakfast"', 'data-step="mealTimes.dinner"'],
  slideshow: ['data-set="slideshow.order"', 'data-set="slideshow.fit"', 'data-set="slideshow.blur"', 'data-step="slideshow.seconds"', 'data-set="screensaver.weather"', 'data-set="screensaver.clock"', 'data-set="screensaver.events"', 'data-set="screensaver.meals"'],
  display: ['data-set="textSize"', "Kept when the wall restarts", "Check now", "3 on the wall"],
  sections: ['data-set="sections.meals"', 'data-set="sections.weather"', 'data-set="sections.photos"', 'data-set="sections.house"', 'data-set="sections.apps"'],
};

describe("the tab bar", () => {
  it("is one row of six tabs, in this order, with these names (fails if a tab were added, dropped or reordered)", () => {
    const html = page();
    const bar = /<div class="seg set-tabs" role="tablist">([\s\S]*?)<\/div>/.exec(html);
    expect(bar).not.toBeNull();
    const tabs = [...bar![1]!.matchAll(/<button[^>]*data-settings-tab="(\w+)"[^>]*>([^<]*)<\/button>/g)].map((m) => [m[1], m[2]]);
    expect(tabs).toEqual([["schedule", "Schedule"], ["calendar", "Calendar"], ["meals", "Meals"], ["slideshow", "Slideshow"], ["display", "Display"], ["sections", "Sections"]]);
  });

  it("marks the shown tab and only that one (fails if the selection ignored the tab)", () => {
    for (const t of TABS) {
      const html = page(t);
      const selected = [...html.matchAll(/data-settings-tab="(\w+)"[^>]*aria-selected="true"/g)].map((m) => m[1]);
      expect(selected).toEqual([t]);
      expect(html.match(/aria-selected="false"/g)?.length).toBe(TABS.length - 1);
    }
  });

  it("opens on Schedule when no tab is named, or one that does not exist (fails if the default moved or a bad name were drawn)", () => {
    const first = page("schedule");
    expect(page()).toBe(first);
    expect(page("nonsense")).toBe(first);
    expect(page("__proto__")).toBe(first);
    expect(page("")).toBe(first);
    expect(R.settingsTab(undefined)).toBe("schedule");
    expect(R.settingsTab("meals")).toBe("meals");
    expect(R.settingsTab("constructor")).toBe("schedule");
    expect(R.settingsTab("screensaver")).toBe("schedule");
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

  it("Display shows Home, Text size, then Status (Home 2026-11-28; Sleep moved to Schedule 2026-12-09)", () => {
    const html = page("display");
    const heads = [...html.matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(heads).toEqual(["Home", "Text", "Status"]);
  });

  it("Schedule shows now and next, then Sleep, then the screensaver's start with the calendar's times (David, 2026-12-09)", () => {
    const heads = [...page("schedule").matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(heads).toEqual(["What the screen does", "Sleep", "Screensaver"]);
  });

  it("Slideshow shows how the photos run, then what shows over them (moved from Screensaver, 2026-12-09)", () => {
    const heads = [...page("slideshow").matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(heads).toEqual(["Slideshow", "Over the photos"]);
  });

  it("Schedule is the grid, the calendar's times full width with Weekdays beside Weekends; no other tab is (fails if the grid class or the day wrappers went)", () => {
    expect(page("schedule")).toContain('<div class="set-body set-grid">');
    expect(page("schedule")).toContain('<section class="set-plan">');
    expect(page("schedule")).toContain('<section class="set-keep">');
    expect(page("schedule")).toMatch(/<div class="set-sub set-days[^"]*"><div><h3>Weekdays<\/h3>[\s\S]*?<\/div><div><h3>Weekends<\/h3>/);
    for (const t of TABS) if (t !== "schedule") expect(page(t), t).toContain('<div class="set-body">');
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
    expect(page("slideshow")).toContain('class="seg-btn on" data-set="screensaver.meals" data-value="true" aria-pressed="true">On');
    expect(page("schedule")).toContain('class="seg-btn on" data-set="sleep.enabled" data-value="true" aria-pressed="true">On');
    expect(page("schedule")).toContain('data-clock="sleep.to" data-by="30"');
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
    expect(page("schedule")).toMatch(/<span class="step-value">5 min<\/span>/);
    expect(page("slideshow")).toMatch(/<span class="step-value">10<\/span>/);
  });
});
