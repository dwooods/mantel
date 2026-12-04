/**
 * The panel's day sheet and the edit form, as pure HTML and data. No DOM. Family-typed text must
 * never become markup, ids must never reach the page's HTML, and a scope is never chosen for the
 * person.
 *
 * Each test names the production change that would make it fail.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TZ = "America/Los_Angeles";
const LUNCH = {
  id: "700", date: "2026-11-12", version: "0123456789abcdef", title: "Lunch <b>", start: "2026-11-12T12:00:00-08:00", end: "2026-11-12T13:30:00-08:00",
  allDay: false, location: "Cafe", profiles: ["Parent One"], recurring: false, editable: true,
};
const PRACTICE = { ...LUNCH, id: "501-1794268800", title: "Practice", recurring: true };
const FEED = { title: "Game", start: "2026-11-12T18:00:00-08:00", end: "2026-11-12T19:00:00-08:00", allDay: false, location: null, profiles: [], recurring: false, editable: false };

describe("the day sheet", () => {
  it("lists the day's events by position, escaped, with no id, date or version in the HTML (fails if a ref reached the page)", () => {
    const html = R.renderDay({ date: "2026-11-12", step: "list", items: [LUNCH, FEED] }, TZ);
    expect(html).toContain('data-day-item="0"');
    expect(html).toContain("Lunch &lt;b&gt;");
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("700");
    expect(html).not.toContain("0123456789abcdef");
    expect(html).toMatch(/data-day-item="1"[^>]*disabled/);
  });

  it("an event shows Edit and Delete only when it can be changed", () => {
    const open = R.renderDay({ date: "2026-11-12", step: "event", items: [LUNCH], index: 0 }, TZ);
    expect(open).toContain('data-day-act="edit"');
    expect(open).toContain('data-day-act="delete"');
    expect(R.renderDay({ date: "2026-11-12", step: "event", items: [FEED], index: 0 }, TZ)).not.toMatch(/data-day-act="(edit|delete)"/);
  });

  it("a repeating event asks which ones, and offers 'this and later' for a delete only (fails if a scope were preselected)", () => {
    const edit = R.renderDay({ date: "2026-11-12", step: "scope", action: "edit", items: [PRACTICE], index: 0 }, TZ);
    expect(edit).toContain('data-day-scope="one"');
    expect(edit).toContain('data-day-scope="all"');
    expect(edit).not.toContain('data-day-scope="future"');
    // Nothing is shown as already chosen.
    expect(edit).not.toMatch(/class="btn[^"]* on"|aria-pressed="true"|btn-primary/);
    const del = R.renderDay({ date: "2026-11-12", step: "scope", action: "delete", items: [PRACTICE], index: 0 }, TZ);
    expect(del).toContain('data-day-scope="future"');
  });

  it("a delete asks for a confirmation that names the event and what the scope reaches", () => {
    const html = R.renderDay({ date: "2026-11-12", step: "confirm", action: "delete", scope: "all", items: [PRACTICE], index: 0, preview: { before: PRACTICE, scope: "all", google: true } }, TZ);
    expect(html).toContain("Practice");
    expect(html).toMatch(/every repeat/i);
    expect(html).toContain('data-day-act="delete-commit"');
    // No plumbing on the wall (David, 2026-11-18): every writable calendar here is Google-backed,
    // so a Google line would show on every change and stop being read.
    expect(html).not.toMatch(/Google|shares it/);
  });

  it("explains a refusal in fixed words, never the reason text itself", () => {
    const html = R.renderDay({ date: "2026-11-12", step: "event", items: [LUNCH], index: 0, error: "stale" }, TZ);
    expect(html).toMatch(/changed since/i);
    expect(R.editProblem("<script>")).toBe(R.editProblem("unavailable"));
    expect(R.editProblem("constructor")).toBe(R.editProblem("unavailable"));
    for (const r of ["stale", "not_found", "not_editable", "unsupported", "refused", "nothing_changed", "scope_required"]) expect(R.editProblem(r)).not.toBe(R.editProblem("unavailable"));
  });

  it("a day it could not read shows only why, never \"Nothing planned\" or Add an event (UI review F4)", () => {
    const html = R.renderDay({ date: "2026-11-12", step: "failed", items: [], index: null, error: "unavailable" }, TZ);
    expect(html).toContain("The wall couldn&#39;t read this day. Try again.");
    expect(html).toMatch(/class="btn btn-primary" data-day-act="retry">Try again</);
    expect(html).toContain('data-day-act="close"');
    expect(html).not.toContain("Nothing planned");
    expect(html).not.toContain('data-day-act="add"');
    expect(html).not.toContain("Nothing was changed");
    // Signed out or not set up: said plainly, and no Try again, which could not help.
    for (const r of ["signed_out", "not_configured", "not_allowed"]) {
      const h = R.renderDay({ date: "2026-11-12", step: "failed", items: [], error: r }, TZ);
      expect(h).toContain(R.dayReadProblem(r).text.replace(/'/g, "&#39;"));
      expect(h).not.toContain("retry");
      expect(h).not.toContain("Nothing planned");
    }
    // A network failure, a timeout or anything unknown reads as "couldn't read", never as "not set up".
    expect(R.dayReadProblem("unavailable")).toEqual({ text: "The wall couldn't read this day. Try again.", retry: true });
    expect(R.dayReadProblem("<b>")).toEqual(R.dayReadProblem("unavailable"));
    expect(R.dayReadProblem("constructor")).toEqual(R.dayReadProblem("unavailable"));
    // A day that was read and is empty still says "Nothing planned".
    expect(R.renderDay({ date: "2026-11-12", step: "list", items: [] }, TZ)).toContain("Nothing planned");
  });
});

describe("editing", () => {
  it("fills the form from the event in the household's zone", () => {
    const add = R.editAdd(LUNCH, undefined, TZ, "2026-11-17");
    expect(add.values).toEqual({ title: "Lunch <b>", location: "Cafe", date: "2026-11-12", allDay: false, start: 720, end: 810, people: ["Parent One"] });
    // An event in the past can still be edited: the date floor is the event's own date.
    expect(add.today).toBe("2026-11-12");
    expect(add.edit.ref).toEqual({ id: "700", date: "2026-11-12", version: "0123456789abcdef" });
  });

  it("sends only what changed (fails if unchanged fields were sent, which a series refuses)", () => {
    const add = R.editAdd(PRACTICE, "one", TZ, "2026-11-10");
    expect(R.editRequest(add)).toEqual({ ok: false, reason: "nothing_changed" });
    add.values = { ...add.values, title: "Training" };
    expect(R.editRequest(add)).toEqual({ ok: true, body: { ref: { id: "501-1794268800", date: "2026-11-12", version: "0123456789abcdef" }, scope: "one", changes: { title: "Training" } } });
    add.values = { ...add.values, start: 780, end: 840 };
    expect(R.editRequest(add).body.changes).toEqual({ title: "Training", date: "2026-11-12", startTime: "13:00", endTime: "14:00" });
  });

  it("people: removing everyone sends an empty list; the same people in another order is no change", () => {
    const add = R.editAdd({ ...LUNCH, profiles: ["A", "B"] }, undefined, TZ, "2026-11-10");
    add.values = { ...add.values, people: ["B", "A"] };
    expect(R.editRequest(add)).toEqual({ ok: false, reason: "nothing_changed" });
    add.values = { ...add.values, people: [] };
    expect(R.editRequest(add).body.changes).toEqual({ people: [] });
  });

  it("turning a timed event into all day sends the date and allDay, and back again sends the times", () => {
    const add = R.editAdd(LUNCH, undefined, TZ, "2026-11-10");
    add.values = { ...add.values, allDay: true };
    expect(R.editRequest(add).body.changes).toEqual({ date: "2026-11-12", allDay: true });
    const day = R.editAdd({ ...LUNCH, allDay: true, start: "2026-11-12T00:00:00-08:00", end: "2026-11-13T00:00:00-08:00" }, undefined, TZ, "2026-11-10");
    day.values = { ...day.values, allDay: false };
    expect(R.editRequest(day).body.changes).toMatchObject({ allDay: false, date: "2026-11-12", startTime: expect.any(String), endTime: expect.any(String) });
  });

  it("the edit sheet says Edit and Save, and its preview shows was and now, escaped", () => {
    const add = R.editAdd(LUNCH, undefined, TZ, "2026-11-10");
    expect(R.renderAdd(add, TZ)).toContain("Edit event");
    expect(R.renderAdd(add, TZ)).not.toContain("Change event");
    add.step = "preview";
    add.preview = { before: LUNCH, after: { title: "Late <i>" }, scope: null, google: false };
    const html = R.renderAdd(add, TZ);
    expect(html).toContain("Save this change?");
    expect(html).toContain("Late &lt;i&gt;");
    expect(html).toContain("Lunch &lt;b&gt;");
    expect(html).toContain('data-add="commit"');
    expect(html).not.toContain("0123456789abcdef");
  });
});

/**
 * One rule on every sheet (David, 2026-11-18): Back goes one step back and keeps what was typed;
 * Close goes out to the calendar and changes nothing; at most one primary action at the bottom.
 */
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]!.trim()).filter((t) => t !== "");
const headButtons = (html: string) => buttons(/<header[\s\S]*?<\/header>/.exec(html)?.[0] ?? "");
const footButtons = (html: string) => buttons(html.slice(html.lastIndexOf('class="sheet-actions"', html.length)));

describe("back and close on every sheet", () => {
  const ADD_PREVIEW = { title: "Book club", start: "2026-11-13T19:00:00-08:00", end: "2026-11-13T20:00:00-08:00", allDay: false, location: null, calendar: "Our calendar" };

  it("the day list has Close and one action", () => {
    const html = R.renderDay({ date: "2026-11-12", step: "list", items: [LUNCH] }, TZ);
    expect(headButtons(html)).toEqual(["Close"]);
  });

  it("an event's details have Back and Close, then Delete and Edit (fails if Change came back)", () => {
    const html = R.renderDay({ date: "2026-11-12", step: "event", items: [LUNCH], index: 0 }, TZ);
    expect(headButtons(html)).toEqual(["Back", "Close"]);
    expect(footButtons(html)).toEqual(["Delete", "Edit"]);
    expect(html).toContain('data-day-act="edit"');
  });

  it("the delete confirmation has Back and Close and one Delete, and no Keep it", () => {
    const html = R.renderDay({ date: "2026-11-12", step: "confirm", action: "delete", items: [LUNCH], index: 0, preview: { before: LUNCH, scope: null, google: true } }, TZ);
    expect(headButtons(html)).toEqual(["Back", "Close"]);
    expect(footButtons(html)).toEqual(["Delete"]);
    expect(html).not.toContain("Keep it");
  });

  it("both previews have Back (to the form) and Close, and one primary action; no Change it", () => {
    const n = R.newAdd("2026-11-12", 600);
    n.step = "preview";
    n.preview = ADD_PREVIEW;
    const add = R.renderAdd(n, TZ);
    const e = R.editAdd(LUNCH, undefined, TZ, "2026-11-10");
    e.step = "preview";
    e.preview = { before: LUNCH, after: { title: "Late" }, scope: null, google: false };
    const edit = R.renderAdd(e, TZ);
    for (const [html, primary] of [[add, "Add it"], [edit, "Save"]] as const) {
      expect(headButtons(html)).toEqual(["Back", "Close"]);
      expect(footButtons(html)).toEqual([primary]);
      expect(html).toContain('data-add="edit"');
      expect(html).toContain('data-add="cancel"');
      expect(html).not.toContain("Change it");
    }
  });

  it("the add and edit forms close with Close, not Cancel", () => {
    for (const a of [R.newAdd("2026-11-12", 600), R.editAdd(LUNCH, undefined, TZ, "2026-11-10")]) {
      const html = R.renderAdd(a, TZ);
      expect(headButtons(html)).toEqual(["Close"]);
    }
  });

  it("the edit preview says nothing about Google, even for an event on a Google calendar", () => {
    const e = R.editAdd(LUNCH, undefined, TZ, "2026-11-10");
    e.step = "preview";
    e.preview = { before: LUNCH, after: { title: "Late" }, scope: null, google: true };
    expect(R.renderAdd(e, TZ)).not.toMatch(/Google|shares it/);
  });

  it("the add preview does not say where the event is saved (fails if the Skylight line came back)", () => {
    const n = R.newAdd("2026-11-12", 600);
    n.step = "preview";
    n.preview = ADD_PREVIEW;
    expect(R.renderAdd(n, TZ)).not.toMatch(/Skylight|family calendar|within a few minutes/i);
  });

  it("rows that can be changed say so: a mark and one hint; rows that cannot carry neither", () => {
    const html = R.renderDay({ date: "2026-11-12", step: "list", items: [LUNCH, FEED] }, TZ);
    expect(html).toContain("Tap an event to edit or delete it.");
    expect(html.match(/class="row-go"/g)).toHaveLength(1);
    const none = R.renderDay({ date: "2026-11-12", step: "list", items: [FEED] }, TZ);
    expect(none).not.toContain("Tap an event to edit or delete it.");
    expect(none).not.toContain('class="row-go"');
  });
});


describe("moving between weeks", () => {
  const TODAY = "2026-11-18";
  const SETTINGS = { calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false }, calendarMeals: { dinner: true }, textSize: "medium" };
  const data = (from: string) => ({
    timezone: TZ, today: TODAY, range: { from, to: from }, sources: { skylight: "ok", google: "ok" },
    profiles: { status: "ok", items: [] }, events: { status: "ok", items: [] }, meals: { status: "ok", items: [] },
  });
  const NOW = Date.parse("2026-11-18T12:00:00-08:00");

  it("draws the week at the offset, with its range in the bar (fails if the offset were ignored)", () => {
    const html = R.renderCalendar(data("2026-12-06"), SETTINGS, NOW, 3);
    expect(html).toContain('data-day="2026-12-06"');
    expect(html).toContain('data-day="2026-12-12"');
    expect(html).not.toContain('data-day="2026-11-18"');
    expect(R.weekBar(TODAY, "sunday", 3)).toContain("Dec 6 – 12");
  });

  it("this week has no Today button; any other week has one (fails if Today always showed)", () => {
    expect(R.weekBar(TODAY, "sunday", 0)).not.toContain('data-week="today"');
    expect(R.weekBar(TODAY, "sunday", -1)).toContain('data-week="today"');
    expect(R.weekBar(TODAY, "sunday", 2)).toContain('data-week="today"');
  });

  it("stops at four weeks back and 52 forward (David, 2026-11-21; fails if the arrows went past the limits)", () => {
    expect(R.weekBar(TODAY, "sunday", -4)).toMatch(/data-week="-1"[^>]*disabled/);
    expect(R.weekBar(TODAY, "sunday", -3)).not.toMatch(/data-week="-1"[^>]*disabled/);
    expect(R.weekBar(TODAY, "sunday", 52)).toMatch(/data-week="1"[^>]*disabled/);
    expect(R.weekBar(TODAY, "sunday", 51)).not.toMatch(/data-week="1"[^>]*disabled/);
    expect(R.weekBar(TODAY, "sunday", 8)).not.toMatch(/data-week="1"[^>]*disabled/);
    expect(R.clampWeek(-9)).toBe(-4);
    expect(R.clampWeek(60)).toBe(52);
    expect(R.clampWeek(12)).toBe(12);
    expect(R.clampWeek(3)).toBe(3);
  });

  it("the corner tile shows the week after the one shown and moves forward; at the last week it does nothing", () => {
    const html = R.renderCalendar(data("2026-11-22"), SETTINGS, NOW, 1);
    expect(html).toContain('data-week="1"');
    expect(html).toContain("Nov 29 – Dec 5");
    const last = R.renderCalendar(data("2026-01-10"), SETTINGS, NOW, 52);
    expect(last).not.toMatch(/class="day day-other"[^>]*data-week=/);
    const before = R.renderCalendar(data("2026-01-10"), SETTINGS, NOW, 51);
    expect(before).toMatch(/class="day day-other"[^>]*data-week="1"/);
  });

  it("a swipe is a long, mostly sideways drag: left goes forward, right goes back, anything else is not a swipe", () => {
    expect(R.swipeWeeks(-120, 10)).toBe(1);
    expect(R.swipeWeeks(140, -20)).toBe(-1);
    expect(R.swipeWeeks(-40, 0)).toBe(0);
    expect(R.swipeWeeks(-120, 110)).toBe(0);
  });
});
