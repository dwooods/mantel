/**
 * One person's view (David, 2026-12-03: "tap a person, see only their day"). The properties that matter:
 * only events the person is on show; labels never count as a person; dinner still shows; the row offers
 * Everyone plus each person once, escaped; a person Skylight no longer lists falls back to everyone.
 */
import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/settings.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const TZ = "America/Los_Angeles";
const TODAY = "2026-12-03";
const tag = (label: string, person: boolean, color = "#3a6fc4") => ({ label, color, person });
const ev = (title: string, hh: string, tags: ReturnType<typeof tag>[] | null, profiles: string[] = []) => ({
  title, start: `${TODAY}T${hh}:00:00-08:00`, end: `${TODAY}T${hh}:30:00-08:00`, allDay: false, location: null,
  profiles, labels: [], tags, recurring: false, seriesId: null, source: "skylight", editable: true,
});
const EVENTS = [
  ev("Swim practice", "07", [tag("Alex", true)], ["Alex"]),
  ev("Dentist", "09", [tag("Sam", true)], ["Sam"]),
  ev("Both of them", "11", [tag("Alex", true), tag("Sam", true)], ["Alex", "Sam"]),
  // A label named like a person is not that person.
  ev("School concert", "13", [tag("Alex", false)]),
  ev("Nobody on it", "15", []),
  // An older Worker: names only, no tags.
  ev("Old shape", "17", null, ["Alex"]),
];
const data = {
  generatedAt: "", timezone: TZ, today: TODAY, range: { from: "2026-11-29", to: "2026-12-12" }, sources: { skylight: "ok", google: "ok" },
  profiles: { status: "ok", items: [{ label: "Alex", color: "#3a6fc4" }, { label: "Sam", color: "#e0405f" }, { label: "Alex", color: "#000000" }, { label: "  ", color: null }] },
  events: { status: "ok", items: EVENTS },
  meals: { status: "ok", items: [{ dates: [TODAY], title: "Tofu baked ziti", category: "Dinner", recurring: false, profiles: [] }] },
};
const titles = (d: typeof data) => d.events.items.map((e: { title: string }) => e.title);

describe("forPerson: only the events that person is on", () => {
  it("Alex: their own, the shared one and the old-shape one; not the label, not Sam's, not nobody's", () => {
    expect(titles(R.forPerson(data, "Alex"))).toEqual(["Swim practice", "Both of them", "Old shape"]);
  });
  it("Sam", () => {
    expect(titles(R.forPerson(data, "Sam"))).toEqual(["Dentist", "Both of them"]);
  });
  it("everyone (null) is the reading unchanged", () => {
    expect(R.forPerson(data, null)).toBe(data);
  });
  it("meals are untouched, so dinner still shows on the person's day", () => {
    const html = R.renderCalendar(R.forPerson(data, "Sam"), DEFAULTS, Date.parse(`${TODAY}T08:00:00-08:00`));
    const day = new RegExp(`data-day="${TODAY}"[\\s\\S]*?</button>`).exec(html)![0];
    expect(day).toContain("Tofu baked ziti");
    expect(day).toContain("Dentist");
    expect(day).not.toContain("Swim practice");
    expect(day).toContain("2 events");
  });
  it("does not change the reading it was given", () => {
    R.forPerson(data, "Alex");
    expect(data.events.items).toHaveLength(6);
  });
});

describe("the row under the header", () => {
  it("Everyone, then each named person once, in Skylight's order", () => {
    const html = R.whoRow(data, null);
    const chips = [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1]!.replace(/<b class="pdot"[^>]*>([^<]*)<\/b>/, "$1 ").replace(/<[^>]+>/g, ""));
    // Each person's chip leads with their initial in their colour, as on the event cards.
    expect(chips).toEqual(["Everyone", "A Alex", "S Sam"]);
    expect(html).toMatch(/data-person-all aria-pressed="true"/);
  });
  it("the chosen person is pressed, Everyone is not", () => {
    const html = R.whoRow(data, "Sam");
    expect(html).toMatch(/data-person-all aria-pressed="false"/);
    expect(html).toMatch(/data-person="Sam" aria-pressed="true"/);
    expect(html).toMatch(/data-person="Alex" aria-pressed="false"/);
  });
  it("a person Skylight no longer lists falls back to everyone", () => {
    expect(R.personShown(data, "Pat")).toBeNull();
    expect(R.whoRow(data, "Pat")).toMatch(/data-person-all aria-pressed="true"/);
  });
  it("no row with fewer than two people", () => {
    expect(R.whoRow({ ...data, profiles: { status: "ok", items: [{ label: "Alex", color: null }] } }, null)).toBe("");
    expect(R.whoRow(null, null)).toBe("");
  });
  it("names are family text: escaped in the label and the attribute; a bad colour gets the plain grey", () => {
    const evil = { ...data, profiles: { status: "ok", items: [{ label: `<img src=x onerror=alert(1)>"`, color: "red;background:url(x)" }, { label: "Sam", color: "#e0405f" }] } };
    const html = R.whoRow(evil, null);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;&quot;");
    expect(html).not.toContain("url(x)");
    expect(html).toContain("--c:#8a8f98");
    // The initial is escaped too.
    expect(html).toContain(">&lt;</b>");
  });
});
