/**
 * Demo mode's wall (src/demo/wall.ts, David 2026-12-09): the real Pi server with a made-up household behind it, for
 * screen recordings. What must hold: it shows only the made-up people, a dinner on every day, texts that can be
 * dropped on, House taps that stick, music that can go behind the wall, a clock that can be moved to a holiday, and
 * it never reaches the network. The page itself is driven in Chrome by scripts/demo-wiring.mjs.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { clockOffset, clockScript, startDemoWall, type DemoWall } from "../src/demo/wall";
import { PEOPLE } from "../src/demo/fixtures";

const PORT = 8840 + Math.floor(Math.random() * 40);
const SCREEN = PORT + 50;
const base = `http://127.0.0.1:${PORT}`;
let demo: DemoWall;
let outward: string[] = [];
const realFetch = globalThis.fetch;

beforeAll(async () => {
  // Every fetch this process makes from here on is recorded; the test's own calls go to 127.0.0.1 only.
  vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("http://127.0.0.1:")) outward.push(url);
    return realFetch(input, init);
  });
  demo = await startDemoWall({ port: PORT, screenPort: SCREEN, photoSize: { w: 64, h: 36 }, offsetMs: clockOffset({ DEMO_TIME: "17:30" }) });
}, 30_000);
afterAll(async () => {
  await demo?.close();
  vi.restoreAllMocks();
});

const get = async (path: string) => (await realFetch(base + path)).json() as Promise<any>;
const post = async (path: string, body: unknown, at = base) =>
  realFetch(at + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify(body) });

describe("the demo wall", () => {
  it("shows only the made-up people, and a dinner on every one of the fourteen days", async () => {
    const week = await get("/api/week");
    expect(week.state).toBe("ok");
    const names = PEOPLE.map((p) => p.label);
    expect(week.data.profiles.items.map((p: { label: string }) => p.label)).toEqual(names);
    for (const e of week.data.events.items) for (const who of e.profiles) expect(names).toContain(who);
    const dinners = week.data.meals.items.filter((m: { category: string }) => m.category === "Dinner").map((m: { dates: string[] }) => m.dates[0]);
    const { from, to } = week.data.range;
    const days: string[] = [];
    for (let d = new Date(from + "T12:00:00"); days.length < 14; d.setDate(d.getDate() + 1)) days.push(d.toISOString().slice(0, 10));
    expect(days.at(-1)).toBe(to);
    expect(dinners).toEqual(days);
    // Any other week the wall moves to is made up the same way.
    const later = await get("/api/week/at?offset=5");
    expect(later.data.meals.items).toHaveLength(14);
    expect(later.data.events.items.length).toBeGreaterThan(10);
  });

  it("has made-up photos for the slideshow, and weather", async () => {
    const media = await get("/api/media");
    expect(media.items.length).toBeGreaterThanOrEqual(6);
    expect(media.settings.photoSeconds).toBeGreaterThan(0);
    const img = await realFetch(base + media.items[0].url);
    expect(img.headers.get("content-type")).toBe("image/png");
    expect((await get("/api/weather")).weather.days).toHaveLength(7);
  });

  it("drops a new text on when asked, and lets it be dismissed", async () => {
    const before = (await get("/api/texts")).notes.length;
    const r = await realFetch(base + "/demo/text");
    expect(r.status).toBe(200);
    const after = (await get("/api/texts")).notes;
    expect(after).toHaveLength(before + 1);
    const fresh = after.at(-1);
    expect(PEOPLE.map((p) => p.label)).toContain(fresh.from);
    expect(await (await post("/api/texts/dismiss", { id: fresh.id })).json()).toEqual({ ok: true });
    expect((await get("/api/texts")).notes).toHaveLength(before);
  });

  it("keeps a thermostat tap: the next read has the new set point", async () => {
    const read = await get("/api/control");
    const t = read.data.nest.thermostats[0];
    const r = await (await post("/api/control/thermostat", { key: t.key, heat: t.heat + 2 })).json();
    expect(r.ok).toBe(true);
    expect(r.thermostat.heat).toBe(t.heat + 2);
    expect((await get("/api/control")).data.nest.thermostats[0].heat).toBe(t.heat + 2);
  });

  it("opens a music app with no window, and Back to Mantel leaves it playing behind the wall", async () => {
    const apps = await get("/api/apps");
    const spotify = apps.web.findIndex((w: { title: string }) => w.title === "Spotify");
    expect(spotify).toBeGreaterThanOrEqual(0);
    const screen = `http://127.0.0.1:${SCREEN}`;
    const ask = (path: string, body?: string) => realFetch(screen + path, { method: "POST", headers: { Origin: base, "Content-Type": "text/plain" }, ...(body ? { body } : {}) });
    const opened = await (await ask("/viewer/open", JSON.stringify({ app: spotify }))).json();
    expect(opened).toMatchObject({ open: true, music: true, hidden: false });
    const back = await (await ask("/viewer/back")).json();
    expect(back).toMatchObject({ open: true, music: true, hidden: true });
    expect(await (await ask("/viewer/close")).json()).toMatchObject({ open: false });
  });

  it("puts an event added on the phone demo on the week", async () => {
    const week = await get("/api/week");
    const date = week.data.today;
    expect((await realFetch(base + "/demo/event", { method: "POST", body: JSON.stringify({ title: "Haircut", date, from: "16:00", to: "16:30", who: [3] }) })).status).toBe(200);
    const items = (await get("/api/week")).data.events.items;
    expect(items.some((e: { title: string; profiles: string[] }) => e.title === "Haircut" && e.profiles.includes("Drew"))).toBe(true);
  });

  it("with the clock moved, puts the demo clock on the page before any of its own scripts", async () => {
    const html = await (await realFetch(base + "/")).text();
    const clock = html.indexOf('<script src="/demo/clock.js">');
    expect(clock).toBeGreaterThan(0);
    expect(clock).toBeLessThan(html.indexOf('<script src="/app.js">'));
    expect(await (await realFetch(base + "/demo/clock.js")).text()).toContain("const delta =");
  });

  it("adds an event from the wall's own form, through its preview", async () => {
    const date = (await get("/api/week")).data.today;
    const ask = { title: "Book fair", date, startTime: "10:00", endTime: "11:00", allDay: false, location: "", people: ["Blake"], calendarKey: "aaaaaaaaaaaaaaaaaaaaaaaa" };
    const preview = await (await post("/api/events/preview", ask)).json();
    expect(preview).toMatchObject({ ok: true, event: { title: "Book fair", profiles: ["Blake"], calendar: "Family" } });
    expect((await get("/api/week")).data.events.items.some((e: { title: string }) => e.title === "Book fair")).toBe(false);
    expect((await (await post("/api/events/commit", ask)).json()).ok).toBe(true);
    expect((await get("/api/week")).data.events.items.some((e: { title: string }) => e.title === "Book fair")).toBe(true);
  });

  it("has Daily word with made-up streaks, and takes a guess", async () => {
    const r = await get("/api/word?player=" + PEOPLE[0].label);
    expect(r.ok).toBe(true);
    expect(r.game.guesses).toEqual([]);
    const rows = Object.fromEntries(r.board.players.map((p: { name: string; streak: number }) => [p.name, p.streak]));
    expect(rows[PEOPLE[1].label]).toBe(4);
    expect(rows[PEOPLE[2].label]).toBe(3);
    const g = await (await post("/api/word/guess", { player: PEOPLE[0].label, word: "plant" })).json();
    expect(g.ok).toBe(true);
    expect(g.view.guesses).toHaveLength(1);
  });

  it("has best scores on the arcade board", async () => {
    const r = await get("/api/arcade?game=sky");
    expect(r.ok).toBe(true);
    expect(r.board.map((x: { name: string }) => x.name)).toEqual([PEOPLE[1].label, PEOPLE[3].label, PEOPLE[0].label]);
  });

  it("has Today in history from the bundled snapshot, credited like a live pull", async () => {
    const r = await get("/api/history?day=12-14");
    expect(r.state).toBe("ok");
    expect(r.lines.length).toBeGreaterThan(0);
    expect(r.credit).toBe("Wikipedia, CC BY-SA 4.0");
  });

  it("plays trivia: three phones join a new game, answer, and the question is revealed with points", async () => {
    const act = async (body: unknown) => (await post("/api/trivia/act", body)).json();
    const fresh = await act({ action: "new", cat: "mix", count: 10 });
    expect(fresh.ok).toBe(true);
    expect(fresh.game.phase).toBe("lobby");
    expect(fresh.qr).toContain("<svg");
    let r = fresh;
    for (let i = 0; i < 80 && r.game.players.length < 3; i++) { await new Promise((ok) => setTimeout(ok, 100)); r = await get("/api/trivia"); }
    expect(r.game.players.map((p: { name: string }) => p.name).sort()).toEqual(PEOPLE.slice(1, 4).map((p) => p.label).sort());
    const started = await act({ action: "start" });
    expect(started.game.phase).toBe("question");
    expect(started.game.right).toBeNull();
    for (let i = 0; i < 150 && r.game.phase !== "reveal"; i++) { await new Promise((ok) => setTimeout(ok, 100)); r = await get("/api/trivia"); }
    // Everyone answered before the bell, so the reveal came early.
    expect(r.game.phase).toBe("reveal");
    expect(r.game.right).not.toBeNull();
    expect(r.game.players.every((p: { picked: number | null }) => p.picked !== null)).toBe(true);
    expect(r.game.players.some((p: { gained: number }) => p.gained >= 50)).toBe(true);
    expect((await act({ action: "end" })).ok).toBe(true);
  }, 30_000);

  it("never reaches the network", () => {
    expect(outward).toEqual([]);
  });
});

describe("the demo clock", () => {
  it("moves to DEMO_DATE and DEMO_TIME, and refuses anything else", () => {
    const real = new Date(2026, 11, 9, 7, 13, 21).getTime();
    const to = new Date(real + clockOffset({ DEMO_DATE: "2027-07-04", DEMO_TIME: "09:00" }, real));
    expect([to.getFullYear(), to.getMonth() + 1, to.getDate(), to.getHours(), to.getMinutes()]).toEqual([2027, 7, 4, 9, 0]);
    expect(clockOffset({}, real)).toBe(0);
    expect(() => clockOffset({ DEMO_DATE: "July 4" })).toThrow(/YYYY-MM-DD/);
    expect(() => clockOffset({ DEMO_TIME: "9am" })).toThrow(/HH:MM/);
    expect(clockScript(1234)).toContain("const delta = 1234");
  });
});
