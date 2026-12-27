/**
 * The house guide on the Pi and on Mantel's page (2026-12-26), against a fake Worker. What matters: a failed read keeps
 * the last good guide; what comes back is rebuilt field by field; the guest Wi-Fi's password leaves this server only as a
 * picture and is asked for only when the code is opened; today's list is right for each kind of item and
 * for whoever is here, who leaves on time even from an old copy; words are escaped.
 */
import type http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain JS module without types
import * as R from "../public/panel-render.mjs";
import { GUIDE_ICONS, readItem, WallGuide } from "../src/guide.js";
import { qrSvg } from "../src/qr.js";
import { createServer } from "../src/server.js";
import { checkWifi, wifiText } from "../worker/guide";
import { GUIDE_ICONS as WORKER_ICONS } from "../worker/guide-icons";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {} }));

const id = (n: number) => `0f00000${n}-aaaa-4bbb-8ccc-dddddddddddd`;
const item = (n: number, over: Record<string, unknown> = {}) => ({ id: id(n), title: `Item ${n}`, icon: "dog", text: "", who: ["babysitter", "housesitter"], when: "daily", ...over });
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
    const good = answer({ status: "ok", guide: { babysitter: "2026-12-28T06:00", housesitter: { from: "2026-12-27", to: "2026-12-29", x: 1 }, guest: true, wifi: true, items: [item(1)] } });
    const { guide, asked } = wall([good, new Error("offline"), answer({}, 503), answer({ status: "ok" }), new Response(null, { status: 302 })]);
    await guide.poll();
    const first = guide.current();
    expect(first).toMatchObject({ state: "ok", babysitter: "2026-12-28T06:00", housesitter: { from: "2026-12-27", to: "2026-12-29" }, guest: true, wifi: true });
    for (const state of ["unavailable", "unavailable", "unavailable", "not_allowed"]) {
      await guide.poll();
      expect(guide.current()).toEqual({ ...first, state });
    }
    expect(asked[0]!.url).toBe("https://mantel.example.com/app/room?parts=guide");
    expect(asked[0]!.init.redirect).toBe("manual");
    expect(asked.map((a) => a.url).join()).not.toContain("client-secret");
  });

  it("rebuilds an item field by field, dropping one whose day can't be read", () => {
    expect(readItem(item(1, { title: " A\u202Eb ", text: "one\u0007\n two ", when: "weekly", days: [1, 9, "2"], time: "07:30", extra: 1 }))).toEqual({ id: id(1), title: "A b", icon: "dog", text: "one\ntwo", who: ["babysitter", "housesitter"], when: "weekly", days: [1], time: "07:30" });
    expect(readItem(item(1, { icon: "dragon" }))?.icon).toBe("note");
    expect(readItem(item(1, { who: ["housesitter", "cat"] }))?.who).toEqual(["housesitter"]);
    expect(readItem(item(1, { who: "?" }))?.who).toEqual(["babysitter", "housesitter"]);
    expect(readItem(item(1, { when: "any", time: "07:30" }))?.time).toBeUndefined();
    for (const bad of [{ id: "x" }, { title: "" }, { when: "weekly", days: [] }, { when: "once" }, { when: "once", date: "soon" }, { when: "never" }]) expect(readItem(item(1, bad)), JSON.stringify(bad)).toBeNull();
  });
});

describe("the guest Wi-Fi", () => {
  it("is asked for only when opened, and leaves as a picture and a name, never the password", async () => {
    const text = `WIFI:T:WPA;S:Example Guest;P:${PASSWORD};;`;
    const { guide, asked } = wall([answer({ status: "ok", guide: { babysitter: "soon", housesitter: { from: "2026-12-27" }, guest: "yes", wifi: true, items: [] } }), answer({ status: "ok", name: "Example Guest", text })]);
    const args: unknown[] = Array(28).fill(undefined);
    args[0] = { allowedHosts: [], mediaDir: "/tmp", photoSeconds: 10, videoMaxSeconds: 60, rescanSeconds: 600, quiet: null };
    args[1] = { list: () => [], resolve: () => null, refresh: async () => 0 };
    args[27] = guide;
    server = (createServer as (...a: unknown[]) => http.Server)(...args);
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
    await guide.poll();
    expect(await (await fetch(`${base}/api/guide`)).json()).toEqual({ state: "ok", babysitter: null, housesitter: null, guest: false, wifi: true, items: [] });
    expect(asked).toHaveLength(1);
    const body = await (await fetch(`${base}/api/guide/wifi`)).text();
    expect(asked[1]!.url).toBe("https://mantel.example.com/app/room/wifi");
    expect(JSON.parse(body)).toEqual({ state: "ok", name: "Example Guest", qr: qrSvg(text) });
    expect(body).not.toContain(PASSWORD);
    expect(JSON.stringify(guide)).not.toContain(PASSWORD);
    expect(R.safeQr(JSON.parse(body).qr)).not.toBeNull();
    expect((await fetch(`${base}/api/guide/wifi`, { method: "POST" })).status).toBe(405);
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

describe("on the page", () => {
  const SUN = "2026-12-27";
  const items = [
    item(1, { title: "Any", when: "any" }), item(2, { title: "Late", time: "18:00" }), item(3, { title: "Early", time: "07:30" }),
    item(4, { title: "Sundays", when: "weekly", days: [0] }), item(5, { title: "Mondays", when: "weekly", days: [1] }),
    item(6, { title: "Today only", when: "once", date: SUN }), item(7, { title: "Tomorrow", when: "once", date: "2026-12-28" }), item(8, { title: "Yesterday", when: "once", date: "2026-12-26" }),
  ];
  const events = [
    { title: "Lunch", start: "2026-12-27T12:00:00-08:00", end: "2026-12-27T13:00:00-08:00", allDay: false },
    { title: "Next day", start: "2026-12-28T12:00:00-08:00", end: "2026-12-28T13:00:00-08:00", allDay: false },
  ];

  it("has the same icons as the phone, in all three copies", () => {
    expect(WORKER_ICONS.map((i) => i.key)).toEqual([...GUIDE_ICONS]);
    expect(Object.entries(R.GUIDE_EMOJI)).toEqual(WORKER_ICONS.map((i) => [i.key, i.emoji]));
  });

  it("puts today's items and events in one order of time, then other days, then the rest; yesterday's is gone", () => {
    const rows = R.guideRows(items, events, SUN, "America/Los_Angeles");
    expect(rows.map((r: any) => [r.head ?? "", r.item ? r.item.title : r.title])).toEqual([
      ["Today", "Sundays"], ["", "Today only"], ["", "Early"], ["", "Lunch"], ["", "Late"],
      ["Other days", "Mondays"], ["", "Tomorrow"], ["Good to know", "Any"],
    ]);
    expect(rows.map((r: any) => r.when)).toEqual(["", "", "7:30 AM", "12 \u2013 1 PM", "6 PM", "Monday", "Mon, Dec 28", ""]);
  });

  const none = { babysitter: null, housesitter: null, guest: false, wifi: true, items };
  const titles = (band: string) => [...band.matchAll(/gb-item( gb-past)?">.*?gb-name">([^<]*)/g)].map((m) => [m[2], !!m[1]]);

  it("the line on Calendar shows only while someone is here: today's items, marking what is over, then what is good to know", () => {
    expect(R.guideBand(none, SUN, 720)).toBe("");
    expect(R.guideBand(null, SUN, 720)).toBe("");
    const band = R.guideBand({ ...none, babysitter: "2026-12-28T06:00" }, SUN, 720) as string;
    expect(titles(band)).toEqual([["Sundays", false], ["Today only", false], ["Early", true], ["Late", false], ["Any", false]]);
    expect(band).not.toContain("Guest Wi-Fi");
  });

  it("each sitter is here for their own time and sees their own items; both together see all", () => {
    const g = { ...none, babysitter: "2026-12-28T06:00", housesitter: { from: "2026-12-28", to: "2026-12-29" } };
    const at = (date: string, minutes: number) => R.guideSitters(g, date, minutes);
    expect([at(SUN, 720), at("2026-12-28", 359), at("2026-12-28", 360), at("2026-12-29", 1439), at("2026-12-30", 0)]).toEqual([["babysitter"], ["babysitter", "housesitter"], ["housesitter"], ["housesitter"], []]);
    const two = { ...g, items: [item(1, { title: "Bedtime", who: ["babysitter"] }), item(2, { title: "Trash", who: ["housesitter"] }), item(3, { title: "Dog" })] };
    const seen = (sitters: string[]) => R.guideItems(two, sitters).map((i: any) => i.title);
    expect([seen(["babysitter"]), seen(["housesitter"]), seen(["babysitter", "housesitter"]), seen([])]).toEqual([["Bedtime", "Dog"], ["Trash", "Dog"], ["Bedtime", "Trash", "Dog"], ["Bedtime", "Trash", "Dog"]]);
    expect(titles(R.guideBand(two, SUN, 720)).map((t) => t[0])).toEqual(["Bedtime", "Dog"]);
  });

  it("a guest gets the Wi-Fi code and no way into the guide, and nothing without a network", () => {
    const band = R.guideBand({ ...none, guest: true }, SUN, 720) as string;
    expect(band).toContain('data-guide="guest"');
    expect(band).not.toMatch(/data-guide="open"|Late/);
    expect(R.guideBand({ ...none, guest: true, wifi: false }, SUN, 720)).toBe("");
    const code = { status: "ready", name: "x", qr: qrSvg("WIFI:") };
    expect(R.renderGuide(none, { step: "wifi", guest: true, wifi: code }, [])).not.toContain('data-guide="back"');
    expect(R.renderGuide(none, { step: "wifi", wifi: code }, [])).toContain('data-guide="back"');
  });

  it("escapes what the family typed, in the line, the list and the instructions", () => {
    const g = { ...none, state: "ok", babysitter: "2026-12-28T06:00", guest: true, items: [item(1, { title: "<b>x</b>", text: "<img src=x>" })] };
    const rows = R.guideRows(g.items, [], SUN, "UTC");
    const all = [R.guideBand(g, SUN, 0), R.renderGuide(g, { step: "list" }, rows), R.renderGuide(g, { step: "item", item: g.items[0] }, rows), R.renderGuide(g, { step: "wifi", wifi: { status: "ready", name: "<b>x</b>", qr: qrSvg("WIFI:") } }, rows)].join("");
    expect(all).not.toMatch(/<b>x|<img/);
    expect(R.renderGuide(g, { step: "wifi", wifi: { status: "ready", name: "x", qr: "<svg onload=1>" } }, rows)).not.toContain("onload");
  });
});
