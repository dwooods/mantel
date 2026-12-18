/**
 * Settings in four tabs (David, 2026-12-09, after 2026-11-22's six): Display, Calendar, Meals, General.
 * Display comes first and holds everything that changes what the wall shows, Sleep first ("make sleep primary"):
 * Sleep with the calendar's times inside it, the screensaver's start, the slideshow, the sections and the text.
 * General holds Home, Wi-Fi, Alerts and sounds, and Status. One group shows at a time, and Settings
 * always opens on Display. The meal-time steppers share the clock width.
 *
 * Each test names the production change that would make it fail.
 */
import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/settings.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const STATUS = { week: { state: "ok", fetchedAt: null }, photos: 3, persistent: true };
const page = (tab?: string) => R.renderSettings(DEFAULTS, STATUS, tab) as string;
const TABS = ["display", "calendar", "meals", "general"] as const;

// What each tab must hold, as markup the wall's wiring depends on (a switch, a stepper, a segment).
const OWN: Record<(typeof TABS)[number], string[]> = {
  display: [
    'data-set="sleep.enabled"', 'data-clock="sleep.from"', 'data-clock="sleep.to"', 'data-win-open="0"', 'data-win-open="new"',
    'data-set="idleSeconds"', 'data-set="slideshow.order"', 'data-set="slideshow.fit"', 'data-set="slideshow.blur"', 'data-step="slideshow.seconds"',
    'data-set="sections.meals"', 'data-set="sections.weather"', 'data-set="sections.photos"', 'data-set="sections.house"', 'data-set="sections.apps"',
    'data-set="textSize"', 'data-set="themes"',
  ],
  calendar: ['data-set="calendar.weekStart"', 'data-set="calendar.dimPast"', 'data-set="calendar.shadeWeekends"'],
  meals: ['data-set="calendarMeals.breakfast"', 'data-set="calendarMeals.lunch"', 'data-set="calendarMeals.snack"', 'data-set="calendarMeals.dinner"', 'data-step="mealTimes.breakfast"', 'data-step="mealTimes.dinner"'],
  general: ["data-home-open", 'data-set="texts"', 'data-set="timerSound"', "Kept when the wall restarts", "Check now", "3 on the wall"],
};

describe("the tab bar", () => {
  it("is one row of four tabs, in this order, with these names (fails if a tab were added, dropped or reordered)", () => {
    const html = page();
    const bar = /<div class="seg set-tabs" role="tablist">([\s\S]*?)<\/div>/.exec(html);
    expect(bar).not.toBeNull();
    const tabs = [...bar![1]!.matchAll(/<button[^>]*data-settings-tab="(\w+)"[^>]*>([^<]*)<\/button>/g)].map((m) => [m[1], m[2]]);
    expect(tabs).toEqual([["display", "Display"], ["calendar", "Calendar"], ["meals", "Meals"], ["general", "General"]]);
  });

  it("marks the shown tab and only that one (fails if the selection ignored the tab)", () => {
    for (const t of TABS) {
      const html = page(t);
      const selected = [...html.matchAll(/data-settings-tab="(\w+)"[^>]*aria-selected="true"/g)].map((m) => m[1]);
      expect(selected).toEqual([t]);
      expect(html.match(/aria-selected="false"/g)?.length).toBe(TABS.length - 1);
    }
  });

  it("opens on Display when no tab is named, or one that does not exist or is gone (fails if the default moved or a bad name were drawn)", () => {
    const first = page("display");
    expect(page()).toBe(first);
    expect(page("nonsense")).toBe(first);
    expect(page("__proto__")).toBe(first);
    expect(page("")).toBe(first);
    for (const gone of ["screensaver", "slideshow", "sections", "notifications", "display "]) expect(page(gone), gone).toBe(first);
    expect(R.settingsTab(undefined)).toBe("display");
    expect(R.settingsTab("meals")).toBe("meals");
    expect(R.settingsTab("constructor")).toBe("display");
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

  it("Display shows Sleep first, then Screensaver, Slideshow, Sections, and Screen and text (2026-12-18), in three set columns (David, 2026-12-09: 'make sleep primary')", () => {
    const html = page("display");
    const heads = [...html.matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(heads).toEqual(["Sleep", "Screensaver", "Slideshow", "Sections", "Screen and text"]);
    expect(html).toContain('<div class="set-body set-three">');
    expect(html.match(/<div class="set-col">/g)?.length).toBe(3);
    for (const t of TABS) if (t !== "display") expect(page(t), t).toContain('<div class="set-body">');
  });

  it("has no Off and On for what the screensaver shows: it always shows (David, 2026-12-09; fails if the switches came back)", () => {
    for (const t of TABS) expect(page(t), t).not.toMatch(/data-set="screensaver\./);
  });

  it("Sleep's calendar times: one line each, + Add a time, and nothing else when there are none (David: 'if you dont add, then nothing shows')", () => {
    const html = page("display");
    const rows = [...html.matchAll(/data-win-open="(\d+)">([^<]*)</g)].map((m) => [m[1], m[2]]);
    expect(rows).toEqual([
      ["0", "6:30 to 8:30 AM, weekdays ›"],
      ["1", "4:00 to 7:00 PM, weekdays ›"],
      ["2", "7:30 to 10:00 AM, weekends ›"],
      ["3", "5:00 to 7:00 PM, weekends ›"],
    ]);
    const none = R.renderSettings({ ...DEFAULTS, schedule: { times: [] } }, STATUS, "display") as string;
    expect(none).not.toContain('class="wins"');
    expect(none).toContain('data-win-open="new">+ Add a time<');
    const full = R.renderSettings({ ...DEFAULTS, schedule: { times: Array.from({ length: 8 }, (_v, i) => ({ from: i * 60, to: i * 60 + 30, days: [1] })) } }, STATUS, "display") as string;
    expect(full).not.toContain('data-win-open="new"');
  });

  it("Calendar shows only its own switches", () => {
    const heads = [...page("calendar").matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(heads).toEqual(["Calendar"]);
  });

  it("Meals shows the calendar's four kinds, then the meal times", () => {
    const heads = [...page("meals").matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(heads).toEqual(["Meals on the calendar", "Meal times"]);
  });

  it("General shows Home, Alerts and sounds, then Status (Wi-Fi only where the wall has it; David, 2026-12-09)", () => {
    const heads = [...page("general").matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(heads).toEqual(["Home", "Alerts and sounds", "Status"]);
  });

  it("keeps the saving as it was: the same data attributes on the same controls (fails if a control lost its path)", () => {
    expect(page("display")).toContain('class="seg-btn on" data-set="sleep.enabled" data-value="true" aria-pressed="true">On');
    expect(page("display")).toContain('data-clock="sleep.to" data-by="30"');
    expect(page("display")).toContain('data-set="textSize" data-value="medium" aria-pressed="true"');
    expect(page("display")).toContain('data-set="idleSeconds" data-value="300" aria-pressed="true"');
    expect(page("meals")).toContain('data-step="mealTimes.dinner" data-by="-15" data-min="15" data-max="1440"');
  });

  it("keeps an idle time saved before the fixed choices, as one more choice (fails if the wall showed nothing chosen)", () => {
    const html = R.renderSettings({ ...DEFAULTS, idleSeconds: 240 }, STATUS, "display") as string;
    expect(html).toContain('data-set="idleSeconds" data-value="240" aria-pressed="true">4 min<');
  });

  it("never draws unexpected status text as markup, on any tab", () => {
    const html = R.renderSettings(DEFAULTS, { week: { state: "<b>", fetchedAt: "x" }, photos: "<i>", persistent: true }, "general") as string;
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

  it("Seconds per photo keeps its own width (fails if every stepper got the clock width)", () => {
    expect(page("display")).toMatch(/<span class="step-value">10<\/span>/);
  });
});
