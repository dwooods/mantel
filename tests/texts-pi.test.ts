/**
 * Texts to the wall, the Pi and the page: the Pi's client of GET /app/texts (src/texts.ts), its /api/texts routes,
 * the Settings switch, and the cards the page draws (public/panel-render.mjs). The Worker is a fake here.
 * What the cards look like on the wall is checked in Chrome (scripts/texts-wiring.mjs), not here.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";
import { applyPatch, DEFAULTS, SettingsStore } from "../src/settings.js";
import { WallTexts } from "../src/texts.js";
// @ts-expect-error plain JS module shared with the browser
import * as R from "../public/panel-render.mjs";

const TOKEN = { clientId: "id.access", clientSecret: "pi-secret-never-out" };
const NOW = new Date(2026, 11, 3, 19, 30).getTime();
const id = (n: number) => `0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`;
const note = (n: number, over: Record<string, unknown> = {}) => ({ id: id(n), at: NOW - n * 60_000, from: "Mom", text: `note ${n}`, ...over });

function fakeWorker(answer: () => { status: number; body: unknown } | Error) {
  const seen: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    const a = answer();
    if (a instanceof Error) throw a;
    return new Response(JSON.stringify(a.body), { status: a.status });
  }) as unknown as typeof fetch;
  return { seen, fetchFn };
}

async function client(answer: () => { status: number; body: unknown } | Error, opts: { file?: string | null; enabled?: () => boolean } = {}) {
  const w = fakeWorker(answer);
  const texts = new WallTexts({ baseUrl: "https://worker.example.com", ...TOKEN, dismissedFile: opts.file ?? null, enabled: opts.enabled ?? (() => true), fetchFn: w.fetchFn, now: () => NOW });
  return { ...w, texts };
}

describe("the Pi's texts client", () => {
  it("reads with the service token, no redirects, and rebuilds each note", async () => {
    const { seen, texts } = await client(() => ({
      status: 200,
      body: {
        status: "ok",
        notes: [
          note(1, { text: "a‮b\u0000c\n\n\n\nd", extra: "x" }),
          note(2, { from: "M​om ".repeat(10) }),
          note(3, { id: "not-an-id" }),
          note(4, { at: NOW + 3_600_000 }),
          note(5, { text: "x".repeat(500) }),
          note(6, { text: "   " }),
        ],
      },
    }));
    await texts.poll();
    const r = texts.current();
    expect(r.state).toBe("ok");
    expect(r.notes.map((n) => n.id)).toEqual([id(1), id(2), id(5)]);
    expect(r.notes[0]).toEqual({ id: id(1), at: NOW - 60_000, from: "Mom", text: "abc\n\nd" });
    expect(Array.from(r.notes[1]!.from).length).toBe(24);
    expect(Array.from(r.notes[2]!.text).length).toBe(300);
    expect(seen[0]!.url).toBe("https://worker.example.com/app/texts");
    expect(seen[0]!.init.redirect).toBe("manual");
    expect(new Headers(seen[0]!.init.headers as Record<string, string>).get("CF-Access-Client-Secret")).toBe(TOKEN.clientSecret);
    expect(JSON.stringify(r)).not.toContain(TOKEN.clientSecret);
  });

  it("keeps the last good list when a read fails, and clears it when the Worker is not set up", async () => {
    let answer: { status: number; body: unknown } | Error = { status: 200, body: { status: "ok", notes: [note(1)] } };
    const { texts } = await client(() => answer);
    await texts.poll();
    answer = new Error("offline");
    await texts.poll();
    expect(texts.current()).toMatchObject({ state: "unavailable", notes: [{ id: id(1) }] });
    // An error status or an odd body never replaces the list, even if it looks like one.
    answer = { status: 500, body: { status: "ok", notes: [] } };
    await texts.poll();
    expect(texts.current()).toMatchObject({ state: "unavailable", notes: [{ id: id(1) }] });
    answer = { status: 200, body: { status: "ok", notes: "none" } };
    await texts.poll();
    expect(texts.current()).toMatchObject({ state: "unavailable", notes: [{ id: id(1) }] });
    answer = { status: 302, body: {} };
    await texts.poll();
    expect(texts.current()).toMatchObject({ state: "not_allowed", notes: [{ id: id(1) }] });
    answer = { status: 200, body: { status: "not_configured", notes: [] } };
    await texts.poll();
    expect(texts.current()).toEqual({ state: "not_configured", notes: [] });
  });

  it("reads nothing and shows nothing while Settings has Texts off", async () => {
    let on = false;
    const { seen, texts } = await client(() => ({ status: 200, body: { status: "ok", notes: [note(1)] } }), { enabled: () => on });
    await texts.poll();
    expect(seen).toHaveLength(0);
    expect(texts.current()).toEqual({ state: "off", notes: [] });
    on = true;
    await texts.poll();
    expect(texts.current().notes).toHaveLength(1);
    on = false;
    expect(texts.current()).toEqual({ state: "off", notes: [] });
  });

  it("dismisses on this wall only, keeps it across a restart in a private file, and forgets it when the text is gone", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mantel-texts-"));
    const file = path.join(dir, "texts-dismissed.json");
    let notes = [note(1), note(2)];
    const a = await client(() => ({ status: 200, body: { status: "ok", notes } }), { file });
    await a.texts.poll();
    expect(await a.texts.dismiss(id(1))).toBe(true);
    expect(await a.texts.dismiss(id(9))).toBe(false);
    expect(await a.texts.dismiss({ id: id(2) })).toBe(false);
    expect(a.texts.current().notes.map((n) => n.id)).toEqual([id(2)]);
    expect((await stat(file)).mode & 0o777).toBe(0o600);

    const b = await client(() => ({ status: 200, body: { status: "ok", notes } }), { file });
    await b.texts.poll();
    expect(b.texts.current().notes.map((n) => n.id)).toEqual([id(2)]);

    notes = [note(2)];
    await b.texts.poll();
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual([]);
  });

  it("asks the Worker once when two reads start together", async () => {
    const { seen, texts } = await client(() => ({ status: 200, body: { status: "ok", notes: [] } }));
    await Promise.all([texts.poll(), texts.poll()]);
    expect(seen).toHaveLength(1);
  });
});

describe("the Pi's /api/texts routes", () => {
  let server: http.Server | null = null;
  afterEach(() => server?.close());

  async function boot(texts?: WallTexts) {
    const dir = await mkdtemp(path.join(tmpdir(), "mantel-texts-srv-"));
    server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir, SCREENSAVER_PORT: "0" }), new MediaLibrary(dir), undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, texts);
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

  it("lists, and dismisses only from this server's own page as JSON", async () => {
    let port = await boot();
    expect(JSON.parse((await req(port, "GET", "/api/texts")).body)).toEqual({ state: "not_configured", notes: [] });
    server!.close();
    const { texts } = await client(() => ({ status: 200, body: { status: "ok", notes: [note(1)] } }));
    await texts.poll();
    port = await boot(texts);
    expect(JSON.parse((await req(port, "GET", "/api/texts")).body).notes).toHaveLength(1);
    const body = JSON.stringify({ id: id(1) });
    const origin = `http://127.0.0.1:${port}`;
    expect((await req(port, "POST", "/api/texts/dismiss", body, { "Content-Type": "application/json", Origin: "http://evil.example" })).status).toBe(403);
    expect((await req(port, "POST", "/api/texts/dismiss", body, { "Content-Type": "text/plain", Origin: origin })).status).toBe(403);
    expect((await req(port, "GET", "/api/texts/dismiss")).status).toBe(405);
    expect(JSON.parse((await req(port, "GET", "/api/texts")).body).notes).toHaveLength(1);
    const ok = await req(port, "POST", "/api/texts/dismiss", body, { "Content-Type": "application/json", Origin: origin, Host: `127.0.0.1:${port}` });
    expect(JSON.parse(ok.body)).toEqual({ ok: true });
    expect(JSON.parse((await req(port, "GET", "/api/texts")).body).notes).toEqual([]);
  });
});

describe("the Settings switch", () => {
  it("is on by default, takes only true or false, and an older settings file loads with it on", async () => {
    expect(DEFAULTS.texts).toBe(true);
    expect(applyPatch(DEFAULTS, { texts: false })).toMatchObject({ ok: true, settings: { texts: false } });
    expect(applyPatch(DEFAULTS, { texts: "off" }).ok).toBe(false);
    const store = new SettingsStore(null);
    await store.load();
    expect(store.current().texts).toBe(true);
  });

  it("shows on the General tab as a switch", () => {
    const html = R.renderSettings({ ...DEFAULTS, texts: false }, { week: { state: "ok", fetchedAt: null }, photos: 0, persistent: true }, "general");
    expect(html).toMatch(/aria-checked="false" aria-label="Texts" data-set="texts" data-value="true"/);
  });
});

describe("the cards", () => {
  const today = (min: number, over: Record<string, unknown> = {}) => ({ id: id(min), at: NOW - min * 60_000, from: "Mom", text: `t${min}`, ...over });

  it("show today's texts only, newest first, three and then +N more", () => {
    const yesterday = { ...today(0), id: id(9), at: NOW - 21 * 3_600_000 };
    const list = [today(30), today(1), yesterday, today(5), today(60), today(90)];
    expect(R.notesToday(list, NOW).map((n: { id: string }) => n.id)).toEqual([id(1), id(5), id(30), id(60), id(90)]);
    const show = R.renderNotesShow(list, NOW);
    expect(show.match(/class="note[ "]/g)).toHaveLength(5);
    // Each has its own x, naming that text (David, 2026-12-06: close a text from the photos).
    expect(show.match(/data-note-dismiss="/g)).toHaveLength(5);
    expect(show).toContain(`data-note-dismiss="${id(1)}"`);
    expect(show).not.toContain("more");
    expect(R.renderNotesShow(list, NOW, "right")).toBe("");
    expect(R.renderNotesStack([], NOW)).toBe("");
  });

  it("over the slideshow: five down the left, the next five down the right, then +N more on the right", () => {
    const list = Array.from({ length: 12 }, (_v, i) => today(i + 1));
    const ids = (html: string) => (html.match(/note-from">Mom</g) || []).length;
    const left = R.renderNotesShow(list, NOW);
    const right = R.renderNotesShow(list, NOW, "right");
    expect(ids(left)).toBe(5);
    expect(ids(right)).toBe(5);
    expect(left).toContain("t1<");
    expect(left).toContain("t5<");
    expect(left).not.toContain("t6<");
    expect(right).toContain("t6<");
    expect(right).toContain("t10<");
    expect(right).not.toContain("t11<");
    expect(left).not.toContain("more");
    expect(right).toContain("+2 more");
  });

  it("turn a typed <3 into a heart, keep emoji, and still escape the rest", () => {
    expect(R.noteWords("love you <3 🍕")).toBe("love you \u2764\uFE0F 🍕");
    expect(R.noteWords("<3<b>")).toBe("\u2764\uFE0F&lt;b&gt;");
    const html = R.renderNotesStack([today(1, { text: "home <3" })], NOW);
    expect(html).toContain("home \u2764\uFE0F");
    expect(R.renderNotesShow([today(1, { text: "home <3" })], NOW)).toContain("home \u2764\uFE0F");
  });

  it("are large for a text's first 10 minutes, then small", () => {
    expect(R.renderNotesShow([today(9)], NOW)).toContain('class="note note-big"');
    expect(R.renderNotesShow([today(11)], NOW)).not.toContain("note-big");
  });

  it("lie over today's card: newest on top, each with its words and Dismiss, four, then +N more", () => {
    const list = [today(30), today(1), today(5), today(60), today(90), today(120)];
    const html = R.renderNotesStack(list, NOW);
    expect([...html.matchAll(/data-note-dismiss="([^"]+)"/g)].map((m) => m[1])).toEqual([id(1), id(5), id(30), id(60)]);
    expect(html).toContain("t1<");
    expect(html).toContain("t60<");
    expect(html).not.toContain("t90<");
    expect(html).toContain("+2 more");
    expect(R.renderNotesStack(list.slice(0, 4), NOW)).not.toContain("more");
    expect(R.renderNotesStack([], NOW)).toBe("");
  });

  it("carry a small x (no Dismiss word) and no time", () => {
    const list = [today(1), today(5)];
    for (const html of [R.renderNotesStack(list, NOW), R.renderNotesShow(list, NOW)]) {
      expect(html).not.toContain(">Dismiss<");
      expect(html).not.toContain("note-time");
      expect(html).not.toMatch(/\d:\d\d [AP]M/);
    }
    expect(R.renderNotesStack(list, NOW).match(/class="note-x" data-note-dismiss/g)).toHaveLength(2);
    expect(R.renderNotesStack(list, NOW)).toContain(`data-note-id="${id(1)}"`);
  });

  it("give each sender their own paper: a person's own colour, pale, or a steady sticky-note colour, ink 7:1 or more", () => {
    const profiles = [{ label: "Mom", color: "#1f4fd1" }, { label: "Dad", color: "#e11d48" }];
    const mom = R.noteColors("mom", profiles);
    const dad = R.noteColors("Dad", profiles);
    expect(mom.paper).not.toBe(dad.paper);
    expect(R.NOTE_PAPERS).not.toContain(mom.paper);
    expect(R.noteColors("Alex", profiles).paper).toBe(R.noteColors("Alex", []).paper);
    expect(R.NOTE_PAPERS).toContain(R.noteColors("Alex", profiles).paper);
    const names = ["Alex", "Sam", "Jo", "Grandma", "Coach", "Nana", "Pat"];
    expect(new Set(names.map((n) => R.noteColors(n, []).paper)).size).toBeGreaterThan(2);
    for (let i = 0; i < 200; i++) {
      const c = "#" + Math.floor((i * 2654435761) % 0xffffff).toString(16).padStart(6, "0");
      expect(R.contrastOf("#33290a", R.noteColors("x", [{ label: "x", color: c }]).paper)).toBeGreaterThanOrEqual(7);
    }
    for (const p of R.NOTE_PAPERS) expect(R.contrastOf("#33290a", p)).toBeGreaterThanOrEqual(7);
    expect(R.noteColors("Mom", [{ label: "Mom", color: "red;}" }]).paper).toMatch(/^#[0-9a-f]{6}$/);
    const list = [today(1, { from: "Mom" }), today(2, { from: "Dad" })];
    for (const html of [R.renderNotesStack(list, NOW, profiles), R.renderNotesShow(list, NOW, "left", profiles)]) {
      expect(html).toContain(`--sticky:${mom.paper}`);
      expect(html).toContain(`--sticky:${dad.paper}`);
    }
  });

  it("escape the words and the name, keep links as text, and carry an x on the panel and over the photos", () => {
    const evil = today(1, { from: '<b>"x"</b>', text: '<img src=x onerror=alert(1)> https://example.com/a' });
    for (const html of [R.renderNotesShow([evil], NOW), R.renderNotesStack([evil, today(2, { from: '<b>"y"</b>' })], NOW)]) {
      expect(html).not.toContain("<img");
      expect(html).not.toContain("<b>");
      expect(html).not.toContain("<a ");
      expect(html).toContain("https://example.com/a");
    }
    expect(R.renderNotesShow([evil], NOW)).toContain(`data-note-dismiss="${id(1)}"`);
    expect(R.renderNotesShow([evil], NOW).match(/<button/g)).toHaveLength(1);
    expect(R.renderNotesStack([evil], NOW)).toContain(`data-note-dismiss="${id(1)}"`);
    expect(R.noteTime(new Date(2026, 11, 3, 7, 5).getTime())).toBe("7:05 AM");
    expect(R.noteTime(new Date(2026, 11, 3, 0, 0).getTime())).toBe("12:00 AM");
  });
});
