/**
 * The house guide on the Pi and on Mantel's page (2026-12-27), against a fake Worker. What matters: a failed read keeps
 * the last good guide; what comes back is rebuilt field by field; the guest Wi-Fi's password leaves this server only as a
 * picture and is asked for only when the guide is opened; today's list is right for each kind of
 * task, and yesterday's ticks count for nothing, even from an old copy; a tick isn't undone by a read that began before it;
 * a restart without internet still has the guide; whoever is here leaves on time; words are escaped.
 */
import type http from "node:http";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain JS module without types
import * as R from "../public/panel-render.mjs";
import { readTask, WallGuide } from "../src/guide.js";
import { qrSvg } from "../src/qr.js";
import { createServer } from "../src/server.js";
import { checkWifi, wifiText } from "../worker/guide";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {} }));

const id = (n: number) => `0f00000${n}-aaaa-4bbb-8ccc-dddddddddddd`;
const task = (n: number, over: Record<string, unknown> = {}) => ({ id: id(n), title: `Task ${n}`, when: "daily", ...over });
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const PASSWORD = "your_password";

function wall(answers: (Response | Error)[]) {
  const asked: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    asked.push({ url, init });
    const next = answers.shift();
    if (!next || next instanceof Error) throw next ?? new Error("no answer");
    return next;
  }) as unknown as typeof fetch;
  return { asked, guide: new WallGuide({ baseUrl: "https://mantel.example.com", clientId: "id", clientSecret: "client-secret", fetchFn }) };
}

let server: http.Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())).then(() => void (server = undefined)));

describe("reading the guide", () => {
  it("keeps the last good guide, who is here included, through failures and an older Worker", async () => {
    const good = answer({ status: "ok", guide: { babysitter: "2026-12-28T06:00", housesitter: { from: "2026-12-27", to: "2026-12-29", x: 1 }, wifi: true, contacts: "A\u202E\n b ", notes: "N", tasks: [task(1)], day: "2026-12-27", done: [id(1), "x"] } });
    const { guide, asked } = wall([good, new Error("offline"), answer({}, 503), answer({ status: "ok", guide: { items: [] } }), new Response(null, { status: 302 })]);
    await guide.poll();
    const first = guide.current();
    expect(first).toMatchObject({ state: "ok", babysitter: "2026-12-28T06:00", housesitter: { from: "2026-12-27", to: "2026-12-29" }, wifi: true, contacts: "A\nb", notes: "N", day: "2026-12-27", done: [id(1)] });
    for (const state of ["unavailable", "unavailable", "unavailable", "not_allowed"]) {
      await guide.poll();
      expect(guide.current()).toEqual({ ...first, state });
    }
    expect(asked[0]!.url).toBe("https://mantel.example.com/app/room?parts=guide");
    expect(asked[0]!.init.redirect).toBe("manual");
    expect(asked.map((a) => a.url).join()).not.toContain("client-secret");
  });

  it("rebuilds a task field by field, dropping one whose day can't be read", () => {
    expect(readTask(task(1, { title: " A\u202Eb ", when: "weekly", days: [1, 9, "2"], time: "07:30", extra: 1 }))).toEqual({ id: id(1), title: "A b", when: "weekly", days: [1], time: "07:30" });
    expect(readTask(task(1, { time: "soon", days: [1] }))).toEqual({ id: id(1), title: "Task 1", when: "daily" });
    for (const bad of [{ id: "x" }, { title: "" }, { when: "weekly", days: [] }, { when: "once" }, { when: "once", date: "soon" }, { when: "any" }]) expect(readTask(task(1, bad)), JSON.stringify(bad)).toBeNull();
  });
});

describe("ticking a task off", () => {
  const TODAY = "2026-12-27";
  const read = (done: string[] = []) => answer({ status: "ok", guide: { tasks: [task(1), task(2)], day: TODAY, done } });

  it("sends it to the Worker and keeps the Worker's answer; what the Worker doesn't take changes nothing", async () => {
    const { guide, asked } = wall([read(), answer({ status: "ok", done: [id(1)] }), new Error("offline"), answer({ status: "not_found", done: [] }, 404)]);
    await guide.poll();
    expect(await guide.tick(id(1), true, TODAY)).toEqual({ ok: true, day: TODAY, done: [id(1)] });
    expect([asked[1]!.url, asked[1]!.init.method, asked[1]!.init.body]).toEqual(["https://mantel.example.com/app/room/guide", "POST", JSON.stringify({ id: id(1), on: true, date: TODAY })]);
    expect(await guide.tick(id(2), true, TODAY)).toEqual({ ok: false });
    expect(await guide.tick(id(2), true, TODAY)).toEqual({ ok: false });
    expect(guide.current().done).toEqual([id(1)]);
    for (const [a, b, c] of [[id(3), true, TODAY], [id(1), "yes", TODAY], [id(1), true, "today"]] as const) expect(await guide.tick(a, b, c)).toEqual({ ok: false });
    expect(asked).toHaveLength(4);
  });

  it("is not undone by a read that began before it", async () => {
    let late!: (r: Response) => void;
    const answers = [Promise.resolve(read()), new Promise<Response>((r) => (late = r)), Promise.resolve(answer({ status: "ok", done: [id(1)] })), Promise.resolve(read([]))];
    const guide = new WallGuide({ baseUrl: "https://mantel.example.com", clientId: "id", clientSecret: "client-secret", fetchFn: (() => answers.shift()) as unknown as typeof fetch });
    await guide.poll();
    const slow = guide.poll();
    await guide.tick(id(1), true, TODAY);
    late(read([]));
    await slow;
    expect(guide.current().done).toEqual([id(1)]);
    await guide.poll();
    expect(guide.current().done).toEqual([]);
  });
});

describe("the copy on disk", () => {
  const good = (over = {}) => answer({ status: "ok", guide: { babysitter: "2026-12-28T06:00", wifi: true, contacts: "Vet 555-0123", notes: "The key.", tasks: [task(1)], day: "2026-12-27", done: [], ...over } });
  const opts = { baseUrl: "https://mantel.example.com", clientId: "id", clientSecret: "client-secret" };
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "guide-")); });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("a restart without internet still has the guide and its ticks, in a file only the service can read", async () => {
    const file = path.join(dir, "house-guide.json");
    const answers = [good(), answer({ status: "ok", done: [id(1)] })];
    const first = new WallGuide({ ...opts, file, fetchFn: (async () => answers.shift()) as unknown as typeof fetch });
    await first.poll();
    await first.tick(id(1), true, "2026-12-27");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readFile(file, "utf8")).not.toMatch(/client-secret|WIFI:/);
    const down = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    const again = new WallGuide({ ...opts, file, fetchFn: down });
    await again.load();
    await again.poll();
    expect(again.current()).toEqual({ ...first.current(), state: "unavailable" });
    expect(again.current()).toMatchObject({ contacts: "Vet 555-0123", notes: "The key.", done: [id(1)] });
    expect(await readdir(dir)).toEqual(["house-guide.json"]);
  });

  it("the Worker's guide replaces the copy; a copy that can't be read, or read late, does no harm", async () => {
    const file = path.join(dir, "house-guide.json");
    await writeFile(file, "{ half");
    const guide = new WallGuide({ ...opts, file, fetchFn: (async () => good({ contacts: "New" })) as unknown as typeof fetch });
    await guide.load();
    expect(guide.current().tasks).toEqual([]);
    await guide.poll();
    expect(JSON.parse(await readFile(file, "utf8")).contacts).toBe("New");
    await writeFile(file, JSON.stringify({ contacts: "Old", tasks: [] }));
    await guide.load();
    expect(guide.current()).toMatchObject({ state: "ok", contacts: "New" });
  });
});

describe("the guest Wi-Fi", () => {
  it("is asked for only when opened, and leaves as a picture and a name, never the password", async () => {
    const text = `WIFI:T:WPA;S:Example Guest;P:${PASSWORD};;`;
    const { guide, asked } = wall([answer({ status: "ok", guide: { babysitter: "soon", housesitter: { from: "2026-12-27" }, wifi: true, tasks: [task(1)] } }), answer({ status: "ok", name: "Example Guest", text }), answer({ status: "ok", done: [id(1)] })]);
    const args: unknown[] = Array(28).fill(undefined);
    args[0] = { allowedHosts: [], mediaDir: "/tmp", photoSeconds: 10, videoMaxSeconds: 60, rescanSeconds: 600, quiet: null };
    args[1] = { list: () => [], resolve: () => null, refresh: async () => 0 };
    args[27] = guide;
    server = (createServer as (...a: unknown[]) => http.Server)(...args);
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
    await guide.poll();
    expect(await (await fetch(`${base}/api/guide`)).json()).toEqual({ state: "ok", babysitter: null, housesitter: null, wifi: true, contacts: "", notes: "", tasks: [task(1)], day: "", done: [] });
    expect(asked).toHaveLength(1);
    const body = await (await fetch(`${base}/api/guide/wifi`)).text();
    expect(asked[1]!.url).toBe("https://mantel.example.com/app/room/wifi");
    expect(JSON.parse(body)).toEqual({ state: "ok", name: "Example Guest", qr: qrSvg(text) });
    expect(body).not.toContain(PASSWORD);
    expect(JSON.stringify(guide)).not.toContain(PASSWORD);
    expect(R.safeQr(JSON.parse(body).qr)).not.toBeNull();
    expect((await fetch(`${base}/api/guide/wifi`, { method: "POST" })).status).toBe(405);
    // A tick: this page's own request, as JSON, and nobody else's.
    const tick = (headers: Record<string, string>, body = JSON.stringify({ id: id(1), on: true, date: "2026-12-27" })) => fetch(`${base}/api/guide/tick`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body });
    expect((await tick({ Origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await tick({ Origin: base, "Content-Type": "text/plain" })).status).toBe(403);
    expect((await tick({ Origin: base }, "nope")).status).toBe(400);
    expect(asked).toHaveLength(2);
    expect(await (await tick({ Origin: base })).json()).toEqual({ ok: true, day: "2026-12-27", done: [id(1)] });
  });

  it("the longest network Wi-Fi allows still fits a code, every letter escaped", () => {
    const checked = checkWifi({ name: ";".repeat(32), password: ":".repeat(63), open: false });
    expect(checked.ok && qrSvg(wifiText(checked.value))).toMatch(/^<svg/);
  });

  it("says when it can't, and refuses anything that isn't a Wi-Fi code", async () => {
    const { guide } = wall([answer({ status: "not_set" }), new Error("offline"), answer({ status: "ok", name: "x", text: "https://example.com" })]);
    expect(await guide.wifi()).toEqual({ state: "not_set" });
    expect(await guide.wifi()).toEqual({ state: "unavailable" });
    expect(await guide.wifi()).toEqual({ state: "unavailable" });
  });
});

describe("bold, headings and links", () => {
  const g = { state: "ok", contacts: "**Vet** https://vet.example.com/book", notes: "# Dog\nOne **big** scoop, see www.example.org/food.", tasks: [], wifi: false };
  const draw = (sites: unknown, sh: any = {}, canAdd = true) => R.renderGuide(g, sh, [], "2026-12-27", sites, canAdd) as string;

  it("shows them, with a link as a button only for a site on the Pi's list, and never its address", () => {
    const html = draw([{ host: "vet.example.com", kind: "recipe" }]);
    expect(html).toContain("<h4>Dog</h4>");
    expect(html).toContain("One <b>big</b> scoop");
    expect(html).toContain('data-guide-link="0" data-guide-field="contacts">Open vet.example.com');
    expect(html).toMatch(/Can't open example.org yet<\/span><button[^>]*data-guide-site="example.org"/);
    // Where the Pi takes no new sites, the address itself is there to read.
    expect(draw([], {}, false)).toMatch(/see www\.example\.org\/food\.(?!.*Add site)/s);
    expect(html).not.toMatch(/https:|\/book|\/food|\*\*|# Dog/);
  });

  it("a tap finds the address again, only for a site on the list", () => {
    const sites = [{ host: "example.org", kind: "recipe" }];
    expect(R.guideLink(g.notes, sites, 0)?.url).toBe("https://www.example.org/food");
    expect([R.guideLink(g.notes, sites, 1), R.guideLink(g.contacts, sites, 0), R.guideLink(g.notes, [], 0)]).toEqual([null, null, null]);
  });

  it("asks before a site joins the list", () => {
    const html = draw([], { site: "example.org", siteFailed: true });
    expect(html).toContain("Add example.org?");
    expect(html).toContain("Couldn't add example.org");
    expect(html).toMatch(/data-guide="back".*data-guide="site-add"/s);
  });
});

describe("on the page", () => {
  const SUN = "2026-12-27";
  const tasks = [
    task(2, { title: "Late", time: "18:00" }), task(3, { title: "Early", time: "07:30" }),
    task(4, { title: "Sundays", when: "weekly", days: [0] }), task(5, { title: "Mondays", when: "weekly", days: [1] }),
    task(6, { title: "Today only", when: "once", date: SUN }), task(7, { title: "Tomorrow", when: "once", date: "2026-12-28" }), task(8, { title: "Yesterday", when: "once", date: "2026-12-26" }),
  ];
  const events = [
    { title: "Lunch", start: "2026-12-27T12:00:00-08:00", end: "2026-12-27T13:00:00-08:00", allDay: false },
    { title: "Next day", start: "2026-12-28T12:00:00-08:00", end: "2026-12-28T13:00:00-08:00", allDay: false },
  ];
  const none = { state: "ok", babysitter: null, housesitter: null, wifi: true, contacts: "Vet 555-0123", notes: "The key.", tasks, day: SUN, done: [] as string[] };
  const draw = (g: any, today = SUN, sh: any = {}) => R.renderGuide(g, sh, R.guideToday(g.tasks, events, today, "America/Los_Angeles"), today) as string;

  it("puts today's tasks and events in one order of time", () => {
    const rows = R.guideToday(tasks, events, SUN, "America/Los_Angeles");
    expect(rows.map((r: any) => [r.task ? r.task.title : r.title, r.when])).toEqual([["Sundays", ""], ["Today only", ""], ["Early", "7:30 AM"], ["Lunch", "12 \u2013 1 PM"], ["Late", "6 PM"]]);
  });

  it("is one page: contacts and instructions on the left, Wi-Fi and tasks on the right; yesterday's task is gone; only a task has a box", () => {
    const html = draw(none);
    const order = ["Contacts", "Vet 555-0123", "Instructions", "The key.", "Guest Wi-Fi", "Today", "Sundays", "Lunch", "Other days", "Mondays", "Tomorrow"].map((w) => html.indexOf(`>${w}<`));
    expect(order.every((at, i) => at > (order[i - 1] ?? -1)), order.join()).toBe(true);
    const [left, right] = html.split('class="guide-half"').slice(1) as [string, string];
    expect(left).toContain("The key.");
    expect(left).not.toMatch(/Guest Wi-Fi|Today/);
    expect(right).toContain("Guest Wi-Fi");
    // With nothing typed there is one half, not an empty one beside it.
    expect(draw({ ...none, contacts: "", notes: "" }).match(/guide-half/g)).toHaveLength(1);
    expect(html).not.toMatch(/Yesterday|Next day/);
    expect(html).toContain("Monday</span>");
    expect(html.match(/role="checkbox"/g)).toHaveLength(4);
    expect(draw({ ...none, contacts: "", notes: "", tasks: [] })).toContain("Nothing added yet");
    expect(draw({ ...none, notes: "" })).not.toContain("Instructions");
  });

  it("a tick shows for its own day only", () => {
    const g = { ...none, babysitter: "2026-12-29T06:00", done: [id(3)] };
    const ticked = (html: string) => [...html.matchAll(/aria-checked="true" data-guide-tick="([^"]+)"/g)].map((m) => m[1]);
    expect(ticked(draw(g))).toEqual([id(3)]);
    expect(ticked(draw(g, "2026-12-28"))).toEqual([]);
    expect(R.guideBand(g, SUN, 0)).toContain('aria-label="Done"');
    expect(R.guideBand(g, "2026-12-28", 0)).not.toContain('aria-label="Done"');
  });

  const titles = (band: string) => [...band.matchAll(/gb-item( gb-past)?">.*?gb-name">([^<]*)/g)].map((m) => [m[2], !!m[1]]);

  it("the line on Calendar shows only while someone is here: today's tasks, marking what is ticked or over", () => {
    expect(R.guideBand(none, SUN, 720)).toBe("");
    expect(R.guideBand(null, SUN, 720)).toBe("");
    const band = R.guideBand({ ...none, babysitter: "2026-12-28T06:00", done: [id(4)] }, SUN, 720) as string;
    expect(titles(band)).toEqual([["Sundays", true], ["Today only", false], ["Early", true], ["Late", false]]);
    expect(band).not.toContain("Guest Wi-Fi");
  });

  it("each sitter is here for their own time", () => {
    const g = { ...none, babysitter: "2026-12-28T06:00", housesitter: { from: "2026-12-28", to: "2026-12-29" } };
    const at = (date: string, minutes: number) => R.guideSitters(g, date, minutes);
    expect([at(SUN, 720), at("2026-12-28", 359), at("2026-12-28", 360), at("2026-12-29", 1439), at("2026-12-30", 0)]).toEqual([["babysitter"], ["babysitter", "housesitter"], ["housesitter"], ["housesitter"], []]);
  });

  it("House has the guest Wi-Fi code beside the lights, also without lights, and nothing without a network", () => {
    const lights = { state: "ok", devices: [{ key: "3".repeat(16), label: "Porch", online: true, on: true, canSwitch: true, kind: "light" }] };
    const house = (wifi: unknown, over = {}) => R.renderHouse({ ok: true, data: { nest: { state: "ok", thermostats: [] }, lights, ...over } }, null, { wifi }) as string;
    const code = { status: "ready", name: "<b>x</b>", qr: qrSvg("WIFI:") };
    expect(house(code)).toMatch(/house-lower.*Porch.*Guest Wi-Fi.*<svg xmlns.*&lt;b&gt;x/s);
    expect(house(code, { lights: { state: "not_set_up" } })).toMatch(/No thermostats found.*house-lower.*<svg xmlns/s);
    expect(house({ status: "ready", name: "x", qr: "<svg onload=1>" })).not.toContain("onload");
    expect(house({ status: "failed" })).toContain("tries again");
    expect(house(null)).not.toMatch(/Guest Wi-Fi|house-lower/);
    expect(R.guideBand({ ...none, guest: true }, SUN, 720)).toBe("");
  });

  it("a sitter's page holds the Wi-Fi code itself, with nothing to tap, and only when a network is set", () => {
    const html = draw(none, SUN, { wifi: { status: "ready", name: "Example Guest", qr: qrSvg("WIFI:") } });
    expect(html).toMatch(/The key\..*<svg xmlns.*Example Guest.*Sundays/s);
    expect(html).not.toContain('data-guide="wifi"');
    expect(draw(none, SUN, { wifi: { status: "failed" } })).toContain("can't be read just now");
    expect(draw({ ...none, wifi: false })).not.toContain("Guest Wi-Fi");
  });

  it("is called what it is, whoever is here", () => {
    const here = { ...none, tasks: [], babysitter: "2026-12-28T06:00" };
    expect(R.guideBand(here, SUN, 720)).toContain(">House instructions and contacts<");
    expect(R.guideBand(here, SUN, 720)).not.toContain("Babysitter");
    expect(draw(here)).toContain("<h2>House instructions and contacts</h2>");
  });

  it("escapes what the family typed, in the line and on the page", () => {
    const g = { ...none, babysitter: "2026-12-28T06:00", contacts: "<b>x</b>", notes: "<img src=x>\n# <b>x</b>\n**<b>x</b>**", tasks: [task(1, { title: "<b>x</b>" }), task(2, { title: "<b>x</b>", when: "weekly", days: [1] })] };
    const all = [R.guideBand(g, SUN, 0), draw(g), draw(g, SUN, { wifi: { status: "ready", name: "<b>x</b>", qr: qrSvg("WIFI:") } })].join("");
    expect(all).not.toMatch(/<b>x|<img/);
    expect(draw(g, SUN, { wifi: { status: "ready", name: "x", qr: "<svg onload=1>" } })).not.toContain("onload");
  });
});
