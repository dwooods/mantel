/**
 * Speak in the kitchen: when listening ends, the sound's file, what the Pi sends on and keeps of the answer, its
 * route's guards, and the form filled in. The mic itself is tried in Chrome (scripts/speak-wiring.mjs); the Worker's own
 * rules are in speak-worker.test.ts.
 */
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as R from "../public/panel-render.mjs";
import { endOfSpeech, toWav } from "../public/speak.mjs";
import { loadConfig } from "../src/config.js";
import { MAX_SPEAK_BYTES, WorkerEventWriter, type EventWriter } from "../src/events.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";

const BASE = "https://mantel.example.com";
const SOUND = Buffer.from(toWav([new Float32Array(1600).fill(0.5)]));
const EVENT = { title: "Dentist", date: "2027-03-02", startTime: "15:00", endTime: "16:00", allDay: false, location: "", people: ["Avery"], repeats: false, every: "week", interval: 1, weekdays: [], until: "" };
const OK = { status: "ok", said: "Dentist for Avery on Tuesday at 3", event: EVENT };

/** The tenth-of-a-second at which it ends, and why. */
function ends(levels: number[]): [number, string] | null {
  const hear = endOfSpeech();
  for (const [i, level] of levels.entries()) {
    const now = hear(level);
    if (now) return [i + 1, now];
  }
  return null;
}
const run = (n: number, level: number): number[] => Array<number>(n).fill(level);
/** Talking has gaps between words. */
const talk = (n: number, level: number, room: number): number[] => Array.from({ length: n }, (_, i) => (i % 5 === 4 ? room : level));

describe("the end of what is said", () => {
  it("is 1.8 seconds after the last word, in a quiet room and in a hissing one", () => {
    for (const hiss of [0.0005, 0.01]) {
      const heard = [...run(10, hiss), ...talk(19, 0.1, hiss), ...run(100, hiss)];
      expect(ends(heard)).toEqual([10 + 19 + 18, "done"]);
    }
  });
  it("waits through a pause to think", () => expect(ends([...run(5, 0.001), ...talk(9, 0.1, 0.001), ...run(15, 0.001), ...talk(9, 0.1, 0.001)])).toBeNull());
  it("a room where nobody talks ends as nothing, and so does one clatter", () => {
    expect(ends(run(200, 0.01))).toEqual([80, "nothing"]);
    expect(ends([...run(10, 0.001), 0.5, 0.4, ...run(200, 0.001)])).toEqual([80, "nothing"]);
  });
  it("never goes past 15 seconds, however loud it stays", () => expect(ends(talk(400, 0.2, 0.01))).toEqual([150, "done"]));
  it("the file holds 15 seconds at most, and fits what the Pi takes", () => {
    const wav = toWav(Array.from({ length: 20 }, () => new Float32Array(16_000).fill(2)));
    expect(wav.length).toBe(44 + 15 * 32_000);
    expect(wav.length).toBeLessThan(MAX_SPEAK_BYTES);
    expect(new DataView(wav.buffer).getInt16(44, true)).toBe(32767);
  });
});

describe("WorkerEventWriter.speak", () => {
  const reply = (body: unknown, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  const writer = (answer: () => Response, calls: { url: string; init: RequestInit }[] = []) =>
    new WorkerEventWriter({ baseUrl: BASE, clientId: "your_client_id.access", clientSecret: "your_client_secret", fetchFn: (async (url: string, init: RequestInit) => { calls.push({ url: String(url), init }); return answer(); }) as unknown as typeof fetch });

  it("sends the sound with the service token and gives back the form's fields", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const r = await writer(() => reply(OK), calls).speak(SOUND);
    expect(r).toEqual({ ok: true, said: OK.said, event: { title: "Dentist", date: "2027-03-02", startTime: "15:00", endTime: "16:00", allDay: false, location: "", people: ["Avery"], repeat: null } });
    expect(calls[0]!.url).toBe(`${BASE}/app/speak`);
    expect(calls[0]!.init.redirect).toBe("manual");
    expect(calls[0]!.init.headers).toMatchObject({ Origin: BASE, "Content-Type": "audio/wav", "CF-Access-Client-Secret": "your_client_secret" });
    expect(Buffer.from(calls[0]!.init.body as Uint8Array).equals(SOUND)).toBe(true);
  });

  it.each<[string, Response, unknown]>([
    ["the Worker's reason", reply({ status: "no_day", said: "Dentist" }), { ok: false, reason: "no_day", said: "Dentist" }],
    ["a limit", reply({ status: "over_limit" }, 429), { ok: false, reason: "over_limit" }],
    ["a redirect to sign in", new Response(null, { status: 302 }), { ok: false, reason: "not_allowed" }],
    ["not JSON", reply("<html>"), { ok: false, reason: "unavailable" }],
    ["null", reply("null"), { ok: false, reason: "unavailable" }],
    ["an unknown status", reply({ status: "odd" }), { ok: false, reason: "unavailable" }],
    ["a title on two lines", reply({ ...OK, event: { ...EVENT, title: "a\nb" } }), { ok: false, reason: "unavailable" }],
    ["an end before the start", reply({ ...OK, event: { ...EVENT, endTime: "14:00" } }), { ok: false, reason: "unavailable" }],
    ["a time that isn't one", reply({ ...OK, event: { ...EVENT, startTime: "25:00", endTime: "26:00" } }), { ok: false, reason: "unavailable" }],
    ["people that aren't text", reply({ ...OK, event: { ...EVENT, people: [{}] } }), { ok: false, reason: "unavailable" }],
    ["a repeat every 0 weeks", reply({ ...OK, event: { ...EVENT, repeats: true, interval: 0 } }), { ok: false, reason: "unavailable" }],
    ["a 500 that says ok", reply(OK, 500), { ok: false, reason: "unavailable" }],
  ])("%s: only a known answer comes through", async (_name, res, want) => {
    expect(await writer(() => res).speak(SOUND)).toEqual(want);
  });

  it("the offer comes with the calendars, and only when it is plainly yes", async () => {
    const cal = { status: "ok", choices: [], defaultKey: null, defaultState: "unset", sameLabels: false };
    expect(await writer(() => reply({ ...cal, speak: true })).calendars()).toMatchObject({ speak: true });
    expect(await writer(() => reply({ status: "no_picker", speak: true })).calendars()).toEqual({ ok: true, picker: false, speak: true });
    for (const speak of [false, "true", undefined]) expect(await writer(() => reply({ ...cal, speak })).calendars()).not.toHaveProperty("speak");
  });
});

describe("POST /api/speak", () => {
  let dir: string | undefined;
  let server: http.Server | undefined;
  afterEach(async () => {
    await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
    if (dir) await rm(dir, { recursive: true, force: true });
    server = dir = undefined;
  });
  async function serve(events?: Partial<EventWriter>): Promise<string> {
    dir = await mkdtemp(path.join(tmpdir(), "mantel-speak-"));
    const library = new MediaLibrary(dir);
    await library.refresh();
    server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir }), library, undefined, undefined, undefined, events as EventWriter | undefined);
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it("passes the bytes on unchanged, and refuses another site, another kind and too much", async () => {
    const heard: Buffer[] = [];
    const url = await serve({ speak: async (b) => { heard.push(b); return { ok: false, reason: "no_day" }; } });
    const post = (body: Uint8Array, headers: Record<string, string> = {}) => fetch(`${url}/api/speak`, { method: "POST", body, headers: { "Content-Type": "audio/wav", Origin: url, ...headers } });
    const r = await post(SOUND);
    expect([r.status, await r.json()]).toEqual([200, { ok: false, reason: "no_day" }]);
    expect(heard[0]!.equals(SOUND)).toBe(true);
    expect((await post(SOUND, { Origin: "https://evil.example.com" })).status).toBe(403);
    expect((await post(SOUND, { "Content-Type": "text/plain" })).status).toBe(403);
    expect((await post(new Uint8Array(MAX_SPEAK_BYTES + 1))).status).toBe(413);
    expect((await fetch(`${url}/api/speak`)).status).toBe(405);
    expect(heard).toHaveLength(1);
  });
  it("is off with no Worker", async () => {
    const url = await serve();
    expect(await (await fetch(`${url}/api/speak`, { method: "POST", body: SOUND, headers: { "Content-Type": "audio/wav", Origin: url } })).json()).toEqual({ ok: false, reason: "off" });
  });
});

describe("the form", () => {
  const blank = () => {
    const add = R.newAdd("2027-03-01", 600);
    return { ...add, canSpeak: true, values: { ...add.values, calendar: "a".repeat(24) } };
  };
  const event = { title: "Dentist", date: "2027-03-02", startTime: "15:00", endTime: "16:00", allDay: false, location: "", people: ["Avery"], repeat: null };

  it("offers Speak only on a new event, on a screen that can", () => {
    expect(R.renderAdd(blank(), "UTC")).toContain('data-add="speak"');
    expect(R.renderAdd({ ...blank(), canSpeak: false }, "UTC")).not.toContain('data-add="speak"');
    expect(R.renderAdd({ ...blank(), edit: { ref: { date: "2027-03-01" } } }, "UTC")).not.toContain('data-add="speak"');
  });
  it("holds what was said, keeps the calendar, and shows the words as text", () => {
    const add = R.fillSpoken(blank(), "Dentist <b>now</b>", event);
    expect(R.addRequest(add.values)).toEqual({ title: "Dentist", date: "2027-03-02", allDay: false, startTime: "15:00", endTime: "16:00", location: "", people: ["Avery"], calendarKey: "a".repeat(24) });
    const html = R.renderAdd(add, "UTC", ["Avery"]);
    expect(html).toContain("You said: “Dentist &lt;b&gt;now&lt;/b&gt;”. Check it, then tap Preview.");
    expect(html).not.toContain('class="keys"');
    expect(R.renderAdd({ ...add, noKeys: false }, "UTC")).toContain('class="keys"');
  });
  it("says so when no time was heard", () => {
    expect(R.renderAdd(R.fillSpoken(blank(), "Dentist Tuesday", { ...event, startTime: "", endTime: "" }), "UTC")).toContain("No time was heard, so set it.");
    expect(R.renderAdd(R.fillSpoken(blank(), "Trip Tuesday", { ...event, startTime: "", endTime: "", allDay: true }), "UTC")).not.toContain("No time was heard");
  });
  it("carries a repeat with its days, step and end", () => {
    const repeat = { every: "week", interval: 2, weekdays: ["TU", "TH"], until: "2027-06-01" };
    expect(R.addRequest(R.fillSpoken(blank(), "x", { ...event, repeat }).values).repeat).toEqual({ every: "week", interval: 2, weekdays: ["TU", "TH"], until: "2027-06-01" });
    expect(R.addRequest(R.fillSpoken(blank(), "x", { ...event, repeat: { every: "year", interval: 1, weekdays: [], until: "" } }).values).repeat).toEqual({ every: "year", interval: 1 });
  });
  it("fills in nothing for a day gone by", () => expect(R.fillSpoken(blank(), "x", { ...event, date: "2027-02-28" })).toBeNull());
  it("has plain words for every reason, and for one it does not know", () => {
    for (const r of ["off", "nothing_heard", "no_event", "no_day", "over_limit", "no_mic", "unavailable"]) expect(R.speakProblem(r)).toBe(`speak_${r}`);
    expect(R.speakProblem("constructor")).toBe("speak_unavailable");
  });
});
