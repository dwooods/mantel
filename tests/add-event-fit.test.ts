/**
 * The wall's add-event form fits the 1080p screen at Large text with the calendar row and every note
 * (2026-11-25: it was up to 180 px over). The layout itself is measured in Chrome by scripts/sheet-fit.mjs;
 * these pin the two changes that make it fit, since the tests cannot lay out.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const key = (n: number) => String(n).repeat(24);
const form = () => {
  const add = R.newAdd("2027-03-01", 600);
  add.calendars = R.calendarsState({
    ok: true, picker: true, defaultKey: null, defaultState: "missing", sameLabels: true,
    choices: [{ key: key(1), label: "Family", kind: "google" }, { key: key(2), label: "Google calendar", kind: "google" }, { key: key(3), label: "Google calendar", kind: "google" }, { key: "skylight", label: "No calendar", kind: "skylight" }],
  });
  add.values = R.chooseCalendar(add.values, add.calendars, "skylight");
  return R.renderAdd(add, "America/Los_Angeles", ["Alex", "Sam"]);
};
/** Each <div class="add-row…">…</div>, whole. */
const rows = (html: string) => {
  const out: string[] = [];
  const start = /<div class="add-row[ "]/g;
  for (let m = start.exec(html); m; m = start.exec(html)) {
    const tag = /<div\b|<\/div>/g;
    tag.lastIndex = m.index;
    let depth = 0;
    for (let t = tag.exec(html); t; t = tag.exec(html)) {
      depth += t[0] === "</div>" ? -1 : 1;
      if (depth === 0) { out.push(html.slice(m.index, tag.lastIndex)); break; }
    }
  }
  return out;
};

describe("the add-event form's rows, so it fits at Large text", () => {
  it("Title and Where share one row", () => {
    expect(rows(form()).some((r) => r.includes('data-add-field="title"') && r.includes('data-add-field="location"'))).toBe(true);
  });
  it("the calendar notes are one paragraph, all of them kept", () => {
    const html = form();
    const part = html.slice(html.indexOf('<span class="field-label">Calendar</span>'));
    const notes = part.slice(0, part.indexOf("</div></div>") + 12).match(/<p class="sheet-note">/g) ?? [];
    expect(notes.length).toBe(1);
    for (const said of ["The default calendar is gone.", "Two calendars have the same name.", "Stays in Skylight only. It does not reach Google."]) expect(html).toContain(said);
  });
});
