/**
 * Family polls, the Pi and the page (2026-12-12): the Pi's client of GET /app/room (src/room.ts), its /api/room routes,
 * the Settings switch, and the notes and sheet the page draws (public/panel-render.mjs). The Worker is a fake here.
 * How they look on the wall is checked in Chrome (scripts/sheet-fit.mjs and a render of the demo wall), not here.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { FRESH_MS, readPoll, WallRoom } from "../src/room.js";
import { createServer } from "../src/server.js";
import { qrSvg } from "../src/qr.js";
import { applyPatch, DEFAULTS } from "../src/settings.js";
// @ts-expect-error plain JS module shared with the browser
import * as R from "../public/panel-render.mjs";

const TOKEN = { clientId: "id.access", clientSecret: "test-secret-never-out" };
const NOW = new Date(2026, 11, 12, 19, 30).getTime();
const id = (n: number) => `0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`;
const poll = (n: number, over: Record<string, unknown> = {}) => ({
  id: id(n),
  question: `Question ${n}?`,
  by: "Mom",
  at: NOW - n * 60_000,
  open: true,
  closesAt: NOW + 3600_000,
  closedAt: null,
  choices: [
    { text: "Tacos", votes: 2, who: ["Gran", "Mom"] },
    { text: "Pizza", votes: 1, who: ["Alex"] },
  ],
  voted: 3,
  of: 4,
  names: ["Mom", "Gran", "Alex", "Sam"],
  winners: [],
  ...over,
});

function fakeWorker(answer: (url: string) => { status: number; body: unknown } | Error) {
  const seen: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    const a = answer(url);
    if (a instanceof Error) throw a;
    return new Response(JSON.stringify(a.body), { status: a.status });
  }) as unknown as typeof fetch;
  return { seen, fetchFn };
}

function client(answer: (url: string) => { status: number; body: unknown } | Error, opts: { file?: string | null; enabled?: () => boolean; now?: () => number } = {}) {
  const w = fakeWorker(answer);
  const room = new WallRoom({ baseUrl: "https://worker.example.com", ...TOKEN, dismissedFile: opts.file ?? null, enabled: opts.enabled ?? (() => true), fetchFn: w.fetchFn, now: opts.now ?? (() => NOW) });
  return { ...w, room };
}

describe("the Pi's room client", () => {
  it("reads polls with the service token, no redirects, and the secret never in the address", async () => {
    const { seen, room } = client(() => ({ status: 200, body: { status: "ok", polls: [poll(1)] } }));
    await room.poll();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("https://worker.example.com/app/room?parts=polls");
    expect(seen[0]!.init.redirect).toBe("manual");
    expect((seen[0]!.init.headers as Record<string, string>)["CF-Access-Client-Secret"]).toBe(TOKEN.clientSecret);
    expect(room.current()).toMatchObject({ state: "ok", polls: [{ id: id(1), question: "Question 1?" }] });
  });

  it("rebuilds each poll field by field and drops a malformed one", () => {
    expect(readPoll(poll(1, { extra: "x", question: "a‮b\u0000c" }), NOW)).toEqual({ ...poll(1, { question: "a b c" }) });
    expect(readPoll(poll(1, { id: "nope" }), NOW)).toBeNull();
    expect(readPoll(poll(1, { choices: [{ text: "only", votes: 0, who: [] }] }), NOW)).toBeNull();
    expect(readPoll(poll(1, { open: true, closedAt: NOW }), NOW)).toBeNull();
    expect(readPoll(poll(1, { voted: -1 }), NOW)).toBeNull();
    expect(readPoll(poll(1, { question: "x".repeat(200) }), NOW)!.question).toHaveLength(80);
    // A name that does not come back clean is left out of the wall's name step, never shown changed.
    expect(readPoll(poll(1, { names: ["Mom", "G\u200Bran", 7, "x".repeat(60)] }), NOW)!.names).toEqual(["Mom"]);
    expect(readPoll(poll(1, { names: undefined }), NOW)!.names).toEqual([]);
    // Winners outside the choices are dropped; an open poll has none.
    expect(readPoll(poll(1, { open: false, closedAt: NOW, winners: [0, 7] }), NOW)!.winners).toEqual([0]);
    expect(readPoll(poll(1, { winners: [0] }), NOW)!.winners).toEqual([]);
  });

  it("keeps the last good list when a read fails, and says why", async () => {
    let answer: { status: number; body: unknown } | Error = { status: 200, body: { status: "ok", polls: [poll(1)] } };
    const { room } = client(() => answer);
    await room.poll();
    answer = new Error("offline");
    await room.poll();
    expect(room.current()).toMatchObject({ state: "unavailable", polls: [{ id: id(1) }] });
    answer = { status: 302, body: {} };
    await room.poll();
    expect(room.current().state).toBe("not_allowed");
  });

  it("Polls Off reads nothing and shows nothing", async () => {
    const { seen, room } = client(() => ({ status: 200, body: { status: "ok", polls: [poll(1)] } }), { enabled: () => false });
    await room.poll();
    expect(seen).toHaveLength(0);
    expect(room.current()).toEqual({ state: "off", polls: [], hidden: 0 });
  });

  it("a fresh read asks the Worker at most once every two seconds, however often the page asks", async () => {
    let t = NOW;
    const { seen, room } = client(() => ({ status: 200, body: { status: "ok", polls: [] } }), { now: () => t });
    await room.fresh();
    for (let i = 0; i < 5; i++) await room.fresh();
    expect(seen).toHaveLength(1);
    t += FRESH_MS;
    await Promise.all([room.fresh(), room.fresh()]);
    expect(seen).toHaveLength(2);
  });

  it("a dismissed poll stays hidden here (kept in a 600 file) and is forgotten once the Worker drops it", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mantel-room-"));
    const file = path.join(dir, "room-dismissed.json");
    let polls = [poll(1), poll(2)];
    const { room } = client(() => ({ status: 200, body: { status: "ok", polls } }), { file });
    await room.poll();
    expect(await room.dismiss(id(1))).toBe(true);
    expect(await room.dismiss(id(9))).toBe(false);
    expect(room.current().polls.map((p) => p.id)).toEqual([id(2)]);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual([id(1)]);
    polls = [poll(2)];
    await room.poll();
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual([]);
  });
});

describe("the Pi's /api/room routes", () => {
  let server: http.Server | null = null;
  afterEach(() => server?.close());

  async function boot(room?: WallRoom) {
    const dir = await mkdtemp(path.join(tmpdir(), "mantel-room-srv-"));
    server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir, SCREENSAVER_PORT: "0" }), new MediaLibrary(dir), undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, room);
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    return (server.address() as AddressInfo).port;
  }
  function req(port: number, method: string, p: string, body?: string, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const r = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
      });
      r.on("error", reject);
      r.end(body);
    });
  }

  it("lists, reads fresh on ?fresh=1, and dismisses only from this server's own page as JSON", async () => {
    let port = await boot();
    expect(JSON.parse((await req(port, "GET", "/api/room")).body)).toEqual({ state: "not_configured", polls: [], hidden: 0 });
    server!.close();
    let t = NOW;
    const { seen, room } = client(() => ({ status: 200, body: { status: "ok", polls: [poll(1)] } }), { now: () => t });
    await room.poll();
    port = await boot(room);
    expect(JSON.parse((await req(port, "GET", "/api/room")).body).polls).toHaveLength(1);
    expect(seen).toHaveLength(1);
    t += FRESH_MS;
    await req(port, "GET", "/api/room?fresh=1");
    expect(seen).toHaveLength(2);
    const body = JSON.stringify({ id: id(1) });
    const origin = `http://127.0.0.1:${port}`;
    expect((await req(port, "POST", "/api/room/dismiss", body, { "Content-Type": "application/json", Origin: "http://evil.example" })).status).toBe(403);
    expect((await req(port, "GET", "/api/room/dismiss")).status).toBe(405);
    const ok = await req(port, "POST", "/api/room/dismiss", body, { "Content-Type": "application/json", Origin: origin, Host: `127.0.0.1:${port}` });
    expect(JSON.parse(ok.body)).toEqual({ ok: true });
    expect(JSON.parse((await req(port, "GET", "/api/room")).body)).toMatchObject({ polls: [], hidden: 1 });
    // The Calendar's Polls button brings it back (David, 2026-12-13).
    const back = await req(port, "POST", "/api/room/restore", "{}", { "Content-Type": "application/json", Origin: origin, Host: `127.0.0.1:${port}` });
    expect(JSON.parse(back.body)).toEqual({ id: id(1) });
    expect(JSON.parse((await req(port, "GET", "/api/room")).body)).toMatchObject({ polls: [{ id: id(1) }], hidden: 0 });
  });

  it("Apps > Polls: a code to the phones' Polls page, made from the Worker's address; nothing without the room", async () => {
    let port = await boot();
    expect(JSON.parse((await req(port, "GET", "/api/room/qr")).body)).toEqual({ state: "not_configured", qr: null });
    server!.close();
    const { seen, room } = client(() => ({ status: 200, body: { status: "ok", polls: [] } }));
    port = await boot(room);
    const r = JSON.parse((await req(port, "GET", "/api/room/qr")).body);
    expect(r.state).toBe("ok");
    expect(r.qr).toBe(qrSvg("https://worker.example.com/app/polls"));
    expect(R.safeQr(r.qr)).toBe(r.qr);
    expect(seen).toHaveLength(0);
    expect((await req(port, "POST", "/api/room/qr", "{}")).status).toBe(405);
  });

  it("a vote goes to the Worker with the token, checked here first; the answer's poll replaces the kept one", async () => {
    let t = NOW;
    const after = poll(1, { choices: [{ text: "Tacos", votes: 3, who: ["Gran", "Mom", "Sam"] }, { text: "Pizza", votes: 1, who: ["Alex"] }], voted: 4 });
    const { seen, room } = client((url) => (url.endsWith("/app/room/vote") ? { status: 200, body: { status: "ok", poll: after } } : { status: 200, body: { status: "ok", polls: [poll(1)] } }), { now: () => t });
    await room.poll();
    const port = await boot(room);
    const origin = `http://127.0.0.1:${port}`;
    const headers = { "Content-Type": "application/json", Origin: origin, Host: `127.0.0.1:${port}` };
    // Refused here, with no request: a name or choice this wall does not have, or another origin.
    for (const bad of [{ id: id(1), choice: 0, name: "Stranger" }, { id: id(1), choice: 5, name: "Sam" }, { id: id(9), choice: 0, name: "Sam" }]) {
      expect(JSON.parse((await req(port, "POST", "/api/room/vote", JSON.stringify(bad), headers)).body)).toEqual({ ok: false, reason: "bad_input" });
    }
    expect((await req(port, "POST", "/api/room/vote", JSON.stringify({ id: id(1), choice: 0, name: "Sam" }), { ...headers, Origin: "http://evil.example" })).status).toBe(403);
    expect(seen).toHaveLength(1);
    const ok = JSON.parse((await req(port, "POST", "/api/room/vote", JSON.stringify({ id: id(1), choice: 0, name: "Sam" }), headers)).body);
    expect(ok.ok).toBe(true);
    expect(ok.poll.voted).toBe(4);
    const sent = seen[1]!;
    expect(sent.url).toBe("https://worker.example.com/app/room/vote");
    expect(sent.init.method).toBe("POST");
    expect(sent.init.redirect).toBe("manual");
    expect(JSON.parse(String(sent.init.body))).toEqual({ id: id(1), choice: 0, name: "Sam" });
    expect(sent.url).not.toContain(TOKEN.clientSecret);
    expect(JSON.parse((await req(port, "GET", "/api/room")).body).polls[0].voted).toBe(4);
  });
});

describe("the Polls switch", () => {
  it("defaults on, takes only true or false, and sits on Settings' Calendar tab", () => {
    expect(DEFAULTS.polls).toBe(true);
    expect(applyPatch(DEFAULTS, { polls: false })).toMatchObject({ ok: true, settings: { polls: false } });
    expect(applyPatch(DEFAULTS, { polls: "off" }).ok).toBe(false);
    const status = { week: { state: "ok", fetchedAt: null }, photos: 0, persistent: true };
    expect(R.renderSettings({ ...DEFAULTS, polls: false }, status, "calendar")).toContain('aria-checked="false" aria-label="Family polls" data-set="polls" data-value="true"');
    expect(R.renderSettings(DEFAULTS, status, "general")).not.toContain('data-set="polls"');
  });
});

describe("the page's poll notes and sheet", () => {
  it("open polls are notes today whatever day they were asked; closed ones only on the day they closed", () => {
    const yesterday = NOW - 24 * 3600_000;
    const notes = R.pollNotes([poll(1, { at: yesterday }), poll(2, { open: false, closedAt: NOW - 60_000, winners: [0] }), poll(3, { open: false, closedAt: yesterday, winners: [0] })], NOW);
    expect(notes.map((n: any) => n.id)).toEqual([`poll:${id(1)}`, `poll:${id(2)}`]);
    expect(R.notesToday(notes, NOW)).toHaveLength(2);
  });

  it("share the four-then-'+N more' count with the texts", () => {
    const texts = [1, 2, 3, 4].map((n) => ({ id: `t${n}`, at: NOW - n * 1000, from: "Mom", text: `text ${n}` }));
    const html = R.renderNotesStack([...texts, ...R.pollNotes([poll(1)], NOW)], NOW, []);
    expect(html.match(/class="snote[ "]/g)).toHaveLength(4);
    expect(html).toContain("+1 more");
  });

  it("a poll note shows the question, a bar per choice and how many voted, escaped; its x names the poll", () => {
    const html = R.renderNotesStack(R.pollNotes([poll(1, { question: "<img src=x>?", choices: [{ text: "<b>A</b>", votes: 1, who: ["Mom"] }, { text: "B", votes: 0, who: [] }], voted: 1 })], NOW), NOW, []);
    expect(html).toContain("&lt;img src=x&gt;?");
    expect(html).not.toContain("<img src=x>");
    expect(html).toContain("&lt;b&gt;A&lt;/b&gt;");
    expect(html).toContain("1 of 4 voted");
    expect(html).toContain(`data-poll-open="${id(1)}"`);
    expect(html).toContain(`data-note-dismiss="poll:${id(1)}"`);
    expect(html).toContain('aria-label="Remove the poll from Mom"');
  });

  it("a closed poll's note names the winner, or every choice in a tie", () => {
    const won = R.pollNotes([poll(1, { open: false, closedAt: NOW, winners: [0] })], NOW);
    expect(R.renderNotesShow(won, NOW, "left", [])).toContain("Winner: Tacos");
    const tie = { ...poll(1, { open: false, closedAt: NOW, winners: [0, 1] }) };
    expect(R.pollResult(tie)).toBe("Tie: Tacos and Pizza");
    expect(R.pollResult({ ...tie, winners: [] })).toBe("No votes");
  });

  it("the sheet shows who voted, a Vote by each choice while open, then the names; nothing to vote once closed", () => {
    const open = R.renderPollSheet(poll(1), null, NOW);
    expect(open).toContain("Gran, Mom");
    expect(open).toContain("3 of 4 voted");
    expect(open).toContain("Closes tonight at 8:30 PM");
    expect(open.match(/data-poll-vote="\d"/g)).toHaveLength(2);
    expect(open).not.toContain("QR");
    const names = R.renderPollSheet(poll(1), { pick: 1 }, NOW);
    expect(names).toContain("Who is voting for Pizza?");
    expect(names.match(/data-poll-name="\d"/g)).toHaveLength(4);
    expect(names).toContain("Now: Tacos");
    expect(names).toContain("Voted this");
    expect(names).toContain('data-poll="back"');
    const busy = R.renderPollSheet(poll(1), { pick: 1, busy: true }, NOW);
    expect(busy.match(/ disabled/g)).toHaveLength(4);
    const closed = R.renderPollSheet(poll(1, { open: false, closedAt: NOW, winners: [1] }), { pick: 1 }, NOW);
    expect(closed).toContain("Winner: Pizza");
    expect(closed).not.toContain("data-poll-vote");
    expect(closed).not.toContain("data-poll-name");
    const evil = R.renderPollSheet(poll(1, { names: ["<img src=x onerror=1>"] }), { pick: 0 }, NOW);
    expect(evil).not.toContain("<img");
    expect(R.renderPollSheet(null, null, NOW)).toContain("This poll is gone.");
  });

});

describe("Apps > Polls (David, 2026-12-13)", () => {
  const names = (html: string) => [...html.matchAll(/class="app-name">([^<]*)</g)].map((m) => m[1]);
  it("the tile shows only while Family polls is on, before Timer", () => {
    expect(names(R.renderAppsHome({ youtube: [], web: [] }) as string)).not.toContain("Polls");
    const on = R.renderAppsHome({ youtube: [], web: [] }, null, null, true) as string;
    expect(names(on)).toEqual(["Daily word", "Trivia", "Lightkeeper", "Duck Dash", "Chess", "Polls", "Timer"]);
    expect(on).toContain('data-polls-qr="open"');
  });
  it("the sheet: Close, the code only when it is the Pi's own shape, and where voting happens", () => {
    const qr = qrSvg("https://worker.example.com/app/polls");
    const ready = R.renderPollsQr({ status: "ready", qr }) as string;
    expect(ready).toContain('data-polls-qr="close"');
    expect(ready).toContain(qr);
    expect(ready).toContain("Vote here: tap the poll");
    const forged = R.renderPollsQr({ status: "ready", qr: '<svg onload="x()"></svg>' }) as string;
    expect(forged).not.toContain("onload");
    expect(forged).toContain("isn't ready");
    expect(R.renderPollsQr({ status: "loading" })).toContain("Getting the code ready");
    expect(R.renderPollsQr({ status: "not_configured" })).toContain("not set up");
    expect(R.renderPollsQr({ status: "failed" })).toContain("isn't ready");
  });
});

describe("today's Poll chip (David, 2026-12-13)", () => {
  it("a span inside the day's button, with the count when more than one is hidden", () => {
    expect(R.pollChip(1)).toBe('<span class="poll-chip" data-polls-back="1" role="button" aria-label="Show the hidden poll">Poll</span>');
    expect(R.pollChip(3)).toContain(">Poll (3)<");
    expect(R.pollChip(3)).toContain("hidden polls");
    expect(R.pollChip(1)).not.toContain("<button");
  });
});
