/**
 * Demo mode's phone site (scripts/demo-phone.ts, David 2026-12-09): the real Worker in workerd with a made-up
 * Skylight behind it and a stand-in sign-in. What must hold: nothing opens without signing in, the made-up week shows,
 * an event added goes through the preview and is written to the fake (never anywhere else), and every request the
 * Worker makes goes to the fake Skylight or the fake sign-in keys. The pages in Chrome: scripts/demo-wiring.mjs.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCESS_HOST, PINNED_HOST } from "./helpers/workerd";
// @ts-ignore a .ts path, as Node's own TypeScript support runs it
import { startDemoPhone, type DemoPhone } from "../scripts/demo-phone.ts";

const PORT = 8900 + Math.floor(Math.random() * 50);
const base = `http://127.0.0.1:${PORT}`;
let demo: DemoPhone;
let cookie = "";

beforeAll(async () => {
  demo = await startDemoPhone({ port: PORT, wallPort: null });
}, 120_000);
afterAll(async () => {
  await demo?.close();
});

const go = (path: string, init: RequestInit = {}) => fetch(base + path, { redirect: "manual", ...init, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(init.headers as Record<string, string> | undefined) } });
const form = (fields: Record<string, string>) => ({ method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: base }, body: new URLSearchParams(fields).toString() });

describe("the demo phone site", () => {
  it("sends anyone not signed in to the demo sign-in, which names only the made-up people", async () => {
    const r = await go("/app/calendar");
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/");
    const page = await (await go("/")).text();
    for (const name of ["Avery", "Blake", "Casey", "Drew"]) expect(page).toContain(`/demo/signin?as=${name}`);
    expect((await go("/demo/signin?as=Somebody")).headers.get("location")).toBe("/");
  });

  it("signs in and shows the made-up week, with nothing needing attention", async () => {
    const r = await go("/demo/signin?as=Avery");
    expect(r.status).toBe(302);
    cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]!;
    expect(cookie).toBe("mantel_demo_who=Avery");
    const cal = await go("/app/calendar");
    expect(cal.status).toBe(200);
    const html = await cal.text();
    expect(html).toMatch(/Swim practice|Soccer practice|Carpool|Movie night|Farmers market/);
    expect(html).not.toMatch(/needs attention/);
  });

  it("adds an event through its preview, written to the fake Skylight only", async () => {
    const date = new Date(Date.now() + 2 * 864e5);
    const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    // The form opens on the default calendar ("Family", set when the demo starts); a browser sends its key.
    const add = await (await go("/app/add")).text();
    const calendar = /name="calendar" value="([0-9a-f]+)"[^>]*checked/.exec(add)?.[1] ?? "";
    expect(calendar).not.toBe("");
    const fields = { title: "Haircut", date: day, startTime: "16:00", endTime: "16:30", location: "", people: "Drew", calendar };
    const preview = await go("/app/add/preview", form(fields));
    expect(preview.status).toBe(200);
    const shown = await preview.text();
    expect(shown).toContain("Add this event?");
    expect(shown).toContain("Haircut");
    expect(demo.fake.creates).toHaveLength(0);
    const commit = await go("/app/add/commit", form(fields));
    expect(commit.status).toBe(200);
    expect(demo.fake.creates).toHaveLength(1);
    expect(demo.fake.creates[0]!).toMatchObject({ summary: "Haircut" });
  });

  it("never lets the Worker reach anything but the fakes", () => {
    const hosts = new Set(demo.fake.seen.map((s) => s.host));
    for (const h of hosts) expect([PINNED_HOST, ACCESS_HOST]).toContain(h);
  });
});
