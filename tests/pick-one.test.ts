/**
 * One way to "pick one", one way to "pick from a list" (ux-standards section 6, rewritten 2026-12-01; rubric tracker
 * rows 8 and 9), and one switch for on or off, as on the phone (David, 2026-12-24, replacing Off and On side by side).
 * A joined `.seg` for one of a few fixed words (views, tabs, Text size, AM / PM, a repeat's unit and day), and chips
 * for picking from a list (people, kinds, calendars, weekdays, Meals' Show), the chosen ones filled with the accent.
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

/** The switch that asks for `ask`, as it stands: the whole button. */
const switchFor = (html: string, ask: string) => [...html.matchAll(/<button type="button" class="switch[^>]*>[\s\S]*?<\/button>/g)].map((m) => m[0]).filter((b) => b.includes(ask));

describe("on or off is one switch (David, 2026-12-24), and a pair of Off and On is nowhere", () => {
  const ONOFF = ["calendar.dimPast", "calendar.shadeWeekends", "polls", "countdowns", "sections.meals", "sections.weather", "sections.photos", "sections.house",
    "sections.apps", "texts", "doorbell", "doorbellSound", "timerSound", "calendarMeals.breakfast", "calendarMeals.lunch", "calendarMeals.snack", "calendarMeals.dinner",
    "slideshow.blur", "history", "jokes", "quotes", "sleep.enabled", "themes"];
  const withDoorbell = (s: unknown) => TABS.map((t) => R.renderSettings(s, { ...STATUS, doorbell: { state: "ok" } }, t) as string).join("");
  const set = (path: string, value: boolean) => {
    const s = structuredClone(DEFAULTS) as any;
    const keys = path.split(".");
    const last = keys.pop()!;
    keys.reduce((o, k) => (o[k] ??= {}), s)[last] = value;
    return withDoorbell(s);
  };

  it.each(ONOFF)("%s: shows how it stands and asks for the opposite (fails if a tap saved what already shows)", (path) => {
    for (const value of [true, false]) {
      // With Meals off its tab is gone and shows Display again, so one switch may be drawn twice here: all alike.
      const found = [...new Set(switchFor(set(path, value), `data-set="${path}"`))];
      expect(found, path).toHaveLength(1);
      expect(found[0]).toContain('role="switch"');
      expect(found[0]).toContain(`aria-checked="${value}"`);
      expect(found[0]).toContain(`data-set="${path}" data-value="${!value}"`);
      // The row is the target, not only the knob.
      expect(found[0]).toMatch(/class="switch set-row".*<span class="set-label">/);
      expect(found[0]).toMatch(/aria-label="[^"]+"/);
    }
  });

  it("no Settings tab, sheet or card keeps the pair (fails if one were missed)", () => {
    const add = R.newAdd("2026-11-20", 14 * 60);
    const html = withDoorbell(DEFAULTS) + R.renderAdd(add, TZ, ["Alex"]) + R.renderAdd({ ...add, repeatOpen: true }, TZ, ["Alex"]);
    expect(segs(html).filter((g) => g.words.includes("Off") || g.words.includes("On")).map((g) => g.html)).toEqual([]);
    expect(SRC).not.toMatch(/\[false, "Off"\]/);
  });

  it("the add-event form: All day", () => {
    const add = R.newAdd("2026-11-20", 14 * 60);
    const html = (allDay: boolean) => R.renderAdd({ ...add, values: { ...add.values, allDay } }, TZ, ["Alex"]) as string;
    expect(switchFor(html(false), 'data-add="allDay" data-value="true"')[0]).toContain('aria-checked="false"');
    expect(switchFor(html(true), 'data-add="allDay" data-value="false"')[0]).toContain('aria-checked="true"');
  });

  it("the switch's look: at least 48 px tall, and Off is not told by colour alone (the knob moves)", () => {
    expect(CSS).toMatch(/#panel \.switch \{[^}]*min-height: max\(48px, 2\.6em\)/);
    expect(CSS).toMatch(/\.switch\[aria-checked="true"\] \.knob::after \{ left:/);
    // Long, not stubby (David, 2026-12-24), and On leaves the same gap at the right as Off does at the left.
    const em = (re: RegExp) => Number(re.exec(CSS)![1]);
    const [track, tall, off, knob, on] = [em(/\.knob \{[^}]*width: ([\d.]+)em/), em(/\.knob \{[^}]*height: ([\d.]+)em/), em(/\.knob::after \{[^}]*left: ([\d.]+)em/), em(/\.knob::after \{[^}]*width: ([\d.]+)em/), em(/aria-checked="true"\] \.knob::after \{ left: ([\d.]+)em/)];
    expect(track / tall).toBeGreaterThan(2);
    expect(track - on - knob).toBeCloseTo(off);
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

  it("the Repeats step: a switch, then the unit and the monthly day are each one .seg (fails if any went back to chips)", () => {
    const add = R.newAdd("2026-11-20", 14 * 60);
    add.values = R.setRepeatUnit(add.values, "month");
    const html = R.renderAdd({ ...add, repeatOpen: true }, TZ, ["Alex"]) as string;
    const g = segs(html);
    expect(switchFor(html, 'data-add-repeat="none"')[0]).toContain('aria-checked="true"');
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
