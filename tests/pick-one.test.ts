/**
 * One way to "pick one", one way to "pick from a list", and no switches (ux-standards section 6, rewritten
 * 2026-12-01; rubric tracker rows 8 and 9). The wall had three looks for a single choice (Week / Month and
 * Text size joined, Settings' tabs as separate buttons, Meals' Show as pills in each kind's colour) and
 * switches for on/off. Now: a joined `.seg` for one of a few fixed words (views, tabs, Text size, AM / PM,
 * Off / On, a repeat's unit and day), and chips for picking from a list (people, kinds, calendars,
 * weekdays, Meals' Show), the chosen ones filled with the accent.
 *
 * Also the plain-word fixes of the audit (tracker C5): the wall is "the wall" in every sentence, an empty
 * day says "Nothing planned" on both day sheets, and the phone sheet no longer talks about an address.
 *
 * Each test names the production change that would make it fail.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/settings.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const CSS = readFileSync(new URL("../public/panel.css", import.meta.url), "utf8");
const SRC = readFileSync(new URL("../public/panel-render.mjs", import.meta.url), "utf8");
const STATUS = { week: { state: "ok", fetchedAt: null }, photos: 3, persistent: true };
const TABS = ["display", "calendar", "meals", "general"];
const allSettings = (s = DEFAULTS) => TABS.map((t) => R.renderSettings(s, STATUS, t) as string).join("");
const TZ = "America/Los_Angeles";

/** Every `<div class="seg ...">` group: its buttons' text and which are chosen. */
function segs(html: string) {
  return [...html.matchAll(/<div class="seg[^"]*"[^>]*>([\s\S]*?)<\/div>/g)].map((m) => {
    const buttons = [...m[1]!.matchAll(/<button[^>]*class="seg-btn( on)?[^"]*"[^>]*?(?:aria-pressed="(true|false)"|aria-selected="(true|false)")[^>]*>([^<]*)<\/button>/g)];
    return { html: m[0], words: buttons.map((b) => b[4]), on: buttons.map((b) => Boolean(b[1])), pressed: buttons.map((b) => (b[2] ?? b[3]) === "true") };
  });
}

describe("no switches anywhere (fails if a switch came back)", () => {
  it("Settings, every tab: no switch markup", () => {
    const html = allSettings();
    expect(html).not.toContain('role="switch"');
    expect(html).not.toMatch(/class="switch/);
  });

  it("the add-event form: All day is Off and On, not a switch", () => {
    const html = R.renderAdd(R.newAdd("2026-11-20", 14 * 60), TZ, ["Alex"]) as string;
    expect(html).not.toContain('role="switch"');
    const allDay = segs(html).find((g) => g.html.includes('aria-label="All day"'));
    expect(allDay?.words).toEqual(["Off", "On"]);
    expect(allDay?.pressed).toEqual([true, false]);
    expect(allDay?.html).toContain('data-add="allDay" data-value="true"');
  });

  it("the stylesheet has no switch rule left", () => {
    expect(CSS).not.toMatch(/\.switch\b/);
  });
});

describe("every on/off in Settings is Off then On, exactly one chosen, saving its path", () => {
  const ONOFF = ["calendar.dimPast", "calendar.shadeWeekends", "sections.meals", "sections.weather", "texts", "timerSound",
    "calendarMeals.breakfast", "calendarMeals.lunch", "calendarMeals.snack", "calendarMeals.dinner", "slideshow.blur", "sleep.enabled", "themes"];

  it.each(ONOFF)("%s (fails if one were a switch, had one button, or saved the wrong value)", (path) => {
    for (const html of [allSettings(), allSettings({ ...DEFAULTS, themes: false, calendarMeals: { breakfast: true, lunch: true, snack: true, dinner: true } } as typeof DEFAULTS)]) {
      const group = segs(html).find((g) => g.html.includes(`data-set="${path}"`));
      expect(group, path).toBeDefined();
      expect(group!.words).toEqual(["Off", "On"]);
      expect(group!.pressed.filter(Boolean)).toHaveLength(1);
      expect(group!.on).toEqual(group!.pressed);
      expect(group!.html).toContain(`data-set="${path}" data-value="false"`);
      expect(group!.html).toContain(`data-set="${path}" data-value="true"`);
    }
  });

  it("the chosen one follows the setting (fails if Off and On were swapped)", () => {
    const off = segs(allSettings({ ...DEFAULTS, themes: false })).find((g) => g.html.includes('data-set="themes"'))!;
    const on = segs(allSettings({ ...DEFAULTS, themes: true })).find((g) => g.html.includes('data-set="themes"'))!;
    expect(off.pressed).toEqual([true, false]);
    expect(on.pressed).toEqual([false, true]);
  });
});

describe("one look for pick one", () => {
  it("the Settings tabs are a .seg like Week / Month and Text size (fails if the tabs went back to separate buttons)", () => {
    const html = R.renderSettings(DEFAULTS, STATUS, "display") as string;
    const tabs = segs(html).find((g) => g.html.includes('role="tablist"'));
    expect(tabs?.words).toEqual(["Display", "Calendar", "Meals", "General"]);
    expect(tabs?.pressed).toEqual([true, false, false, false]);
    // The screensaver's start is one joined control of fixed times (David, 2026-12-09: tiles that always show).
    const idle = segs(html).find((g) => g.html.includes('data-set="idleSeconds"'));
    expect(idle?.words).toEqual(["1 min", "2 min", "5 min", "10 min", "15 min", "30 min", "1 hr"]);
    expect(idle?.pressed).toEqual([false, false, true, false, false, false, false]);
    expect(html).not.toMatch(/class="btn set-tab/);
    expect(segs(html).find((g) => g.html.includes('data-set="textSize"'))?.words).toEqual(["Small", "Medium", "Large"]);
    expect(segs(R.viewSwitch("month") as string)[0]?.pressed).toEqual([false, true]);
  });

  it("the Week / Month control has no look of its own (fails if its tint came back)", () => {
    expect(CSS).not.toMatch(/\.view-seg \.seg-btn:not\(\.on\)/);
    expect(CSS).not.toMatch(/\.btn\.set-tab/);
  });

  it("the Repeats step: Off / On, the unit and the monthly day are each one .seg (fails if any went back to chips)", () => {
    const add = R.newAdd("2026-11-20", 14 * 60);
    add.values = R.setRepeatUnit(add.values, "month");
    const html = R.renderAdd({ ...add, repeatOpen: true }, TZ, ["Alex"]) as string;
    const g = segs(html);
    expect(g.find((x) => x.html.includes('aria-label="Repeats"'))?.pressed).toEqual([false, true]);
    expect(g.find((x) => x.html.includes('aria-label="Every"'))?.words.length).toBe(4);
    expect(g.find((x) => x.html.includes('aria-label="Every"'))?.pressed.filter(Boolean)).toHaveLength(1);
    expect(g.find((x) => x.html.includes('aria-label="On"'))?.words).toEqual(["On the 20th", "On the third Friday"]);
    expect(html).not.toMatch(/class="chip"[^>]*data-add-repeat="(none|on|day|week|month|year)"/);
    expect(html).not.toMatch(/class="chip"[^>]*data-add-monthly=/);
  });
});

describe("one look for pick from a list", () => {
  const data = { today: "2026-11-22", timezone: TZ, meals: { status: "ok", items: [] } };
  const show = (f: Record<string, boolean>) => R.renderMeals(data, { mealsFilter: f, calendar: { weekStart: "sunday" } }) as string;

  it("Meals' Show chips are the meal form's kind chips: no colour of their own, chosen by aria-pressed (fails if the coloured pills came back)", () => {
    const html = show({ breakfast: true, lunch: false, dinner: true, snack: false });
    const chips = [...html.matchAll(/<button type="button" class="([^"]*)"[^>]*data-set="mealsFilter\.(\w+)"[^>]*aria-pressed="(true|false)"[^>]*>/g)];
    expect(chips).toHaveLength(4);
    for (const c of chips) expect(c[1]).toBe("chip chip-kind");
    expect(Object.fromEntries(chips.map((c) => [c[2], c[3]]))).toEqual({ breakfast: "true", lunch: "false", dinner: "true", snack: "false" });
    expect(html).not.toMatch(/data-set="mealsFilter[^>]*style=/);
    expect(html).not.toMatch(/style="--mc:[^"]*" data-set="mealsFilter/);
    expect(html).toContain('class="mk" data-kind="breakfast"');
  });

  it("the stylesheet has one chip look (fails if the coloured .chip.on rule came back)", () => {
    expect(CSS).not.toMatch(/\.chip\.on\b/);
    expect(CSS.match(/#panel \.chip \{/g)).toHaveLength(1);
  });
});

describe("plain words (tracker C5)", () => {
  it("no sentence calls Mantel 'this display' or 'the wall' (David, 2026-12-24; fails if one came back)", () => {
    const sentences = [...SRC.matchAll(/"([A-Z][^"]{8,}[.?!])"/g)].map((m) => m[1]!);
    expect(sentences.length).toBeGreaterThan(40);
    expect(sentences.filter((t) => /\bthis display\b|\bthe display\b|\b(the|this) wall\b/i.test(t))).toEqual([]);
    expect(R.homeLabel(null)).toBe("Set during setup");
  });

  it("an empty day says Nothing planned on the event and the meal day sheets alike (fails on 'Nothing on this day')", () => {
    expect(R.renderDay({ date: "2026-11-12", step: "list", items: [] }, TZ)).toContain('<p class="sheet-note">Nothing planned</p>');
    expect(R.renderMealSheet({ date: "2026-11-22", items: [], index: null, live: "none", step: "view" })).toContain('<p class="sheet-note">Nothing planned</p>');
  });

  it("the phone sheet talks about the code, not an address", () => {
    for (const status of ["loading", "failed"]) {
      const html = R.renderPhoneUpload({ status }) as string;
      expect(html).not.toMatch(/address/i);
      expect(html).toMatch(/code/);
    }
  });

  it("the repeat end step is titled with Skylight's words, Repeats until", () => {
    const add = R.newAdd("2026-11-20", 14 * 60);
    add.values = R.setRepeatUnit(add.values, "week");
    expect(R.renderAdd({ ...add, repeatOpen: true, untilMonth: "2026-12" }, TZ, [])).toContain("<h2>Repeats until</h2>");
  });
});
