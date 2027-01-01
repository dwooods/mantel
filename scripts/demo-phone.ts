/**
 * Demo mode for the phone site (David, 2026-12-09): the real Worker (worker/index.ts, through the test harness's
 * build) running locally in workerd, with a made-up Skylight behind it (tests/helpers/workerd.ts FakeSkylight, filled
 * with the demo household from src/demo/fixtures.ts) and a stand-in for the family sign-in. For screen recordings of
 * the phone pages, adding an event with its preview included.
 *
 *   npm run demo:phone          then open http://127.0.0.1:8789/ (Chrome's device toolbar, a phone size)
 *
 * Never deployed and never reaches a real account: every request the Worker makes goes to the fake (any other host
 * is refused), the sign-in is a page of this script's own that signs a token with a key made at start, and the
 * Skylight sign-in it starts with is the fake's. Ask Mantel is on for everyone, answered by a stand-in that looks up the
 * next two weeks and reads back the first thing it finds: it shows the page, not how well Claude answers. An event added here also goes onto the demo wall (npm run
 * demo:wall) when that is running, so one recording can show the phone and then the wall.
 *
 *   DEMO_PHONE_PORT=8789   this site's port
 *   DEMO_WALL_PORT=8787    where the demo wall is, for events added here
 *
 * Run with Node's TypeScript support (Node 22.6 or later): node --experimental-strip-types scripts/demo-phone.ts
 */
import { webcrypto } from "node:crypto";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Miniflare } from "miniflare";
import { FakeClaude, look, lookup, say } from "../tests/helpers/claude.ts";
import { ACCESS_HOST, build, FakeGoogle, FakeSkylight, GOOGLE_CALENDAR, SERVICE_ACCOUNT_KEY, start } from "../tests/helpers/workerd.ts";
import { addDays, at, dinnerOn, eventsOn, PEOPLE, ymd, type DemoEvent } from "../src/demo/fixtures.ts";

const ORIGIN = "http://mantel.demo";
const AUD = "demo-audience";
const DISPLAY_ID = "de000000000000000000000000000000.access";
const HOUR = 3600_000;
const COOKIE = "mantel_demo_who";
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The made-up household as Skylight's JSON:API would list it, from four weeks back to eight ahead. */
export function demoSkylight(today: string): { categories: unknown; events: unknown; meals: unknown; calendars: unknown } {
  const ids = ["11", "12", "13", "14"];
  const categories = { data: PEOPLE.map((p, i) => ({ id: ids[i], type: "category", attributes: { label: p.label, color: p.color, linked_to_profile: true } })) };
  const days = Array.from({ length: 84 }, (_v, i) => addDays(today, i - 28));
  let n = 7000;
  const ev = (e: DemoEvent) => {
    const allDay = e.from === null;
    return {
      id: String(n++),
      type: "calendar_event",
      attributes: {
        summary: e.title,
        starts_at: allDay ? at(e.date, "00:00") : at(e.date, e.from!),
        ends_at: allDay ? at(addDays(e.date, 1), "00:00") : at(e.date, e.to ?? e.from!),
        all_day: allDay,
        location: e.location ?? "",
        recurring: e.recurring ?? false,
        editable: true,
        source: "skylight",
      },
      relationships: { categories: { data: e.who.map((p) => ({ id: ids[p] })) } },
    };
  };
  const all = days.flatMap((d) => eventsOn(d)).sort((a, b) => (a.date + (a.from ?? "")).localeCompare(b.date + (b.from ?? "")));
  const events = { data: all.map(ev) };
  let m = 800;
  const meals = {
    data: days.map((d) => {
      const dinner = dinnerOn(d);
      return { id: String(m++), type: "meal_sitting", attributes: { summary: dinner.title, instances: [d], recurring: false, ...(dinner.description ? { description: dinner.description } : {}) }, relationships: { meal_category: { data: { id: "31" } } } };
    }),
  };
  const calendars = {
    data: [
      { id: "21", type: "source_calendar", attributes: { kind: "gmail", editable: true, role: "owner", label: "Family", source_id: "family@calendar.example.com" }, relationships: { calendar_account: { data: { id: "31", type: "calendar_account" } } } },
      { id: "22", type: "source_calendar", attributes: { kind: "gmail", editable: true, role: "owner", label: "Kids' activities", source_id: "kids@calendar.example.com" }, relationships: { calendar_account: { data: { id: "31", type: "calendar_account" } } } },
    ],
  };
  return { categories, events, meals, calendars };
}

const b64url = (data: Uint8Array | string): string => Buffer.from(data).toString("base64url");

export interface DemoPhone {
  server: http.Server;
  mf: Miniflare;
  fake: FakeSkylight;
  close(): Promise<void>;
}

export async function startDemoPhone(opts: { port: number; wallPort?: number | null; log?: (line: string) => void; claude?: { key: string } & Pick<FakeClaude, "handles" | "handle">; google?: boolean }): Promise<DemoPhone> {
  const log = opts.log ?? (() => undefined);
  const pair = await webcrypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = (await webcrypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;
  const token = async (who: Record<string, string>): Promise<string> => {
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: "RS256", kid: "demo-key", typ: "JWT" }));
    const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...who }));
    const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${header}.${payload}`));
    return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
  };
  const person = (name: string) => ({ sub: `0b6f4c1e-0000-4000-8000-00000000000${PEOPLE.findIndex((p) => p.label === name) + 1}`, email: `${name.toLowerCase()}@example.com` });

  log("demo: building the Worker (about half a minute)");
  const built = build(path.join(repo, "tests/fixtures/wrangler.harness.jsonc"));
  const fake = new FakeSkylight();
  fake.tokenDelayMs = 0;
  fake.accessKeys = { keys: [{ ...jwk, kid: "demo-key", alg: "RS256", use: "sig" }] };
  const sky = demoSkylight(ymd(new Date()));
  fake.categories = sky.categories;
  fake.events = sky.events;
  fake.mealSittings = sky.meals;
  fake.sourceCalendars = sky.calendars;
  const claude = new FakeClaude();
  claude.fallback = (body) => {
    const q = String(body.messages[0].content);
    const today = /\((\d{4}-\d{2}-\d{2})\)/.exec(q)?.[1] ?? ymd(new Date());
    const meals = /buy|dinner|meal|eat/i.test(q.slice(q.indexOf("Question:")));
    const got = body.messages.at(-1).content;
    if (/house guide/i.test(q)) return typeof got === "string" ? look(lookup("fill_task", { title: "Take out the trash", weekdays: ["TH"], date: "", time: "19:00" })) : say("The task is filled in below, every Thursday at 7:00 PM. It is not on the list until you tap Add.");
    if (/^Question: (add|put) /im.test(q)) {
      // Not 4:30: the made-up household has Soccer practice on Tuesdays then, so on a Tuesday this was a duplicate.
      if (typeof got === "string") return look(lookup("fill_event", { title: "Soccer practice", date: addDays(today, 7), all_day: false, start: "16:45", end: "", people: ["Casey"], place: "Community field", repeat: "week", interval: 1, weekdays: [], until: "" }));
      return say("Soccer practice for Casey is filled in below, one hour long. It is not on the calendar until you tap Preview and then Add. Check the last day of the repeat.");
    }
    if (/^Question: change .*dinner/im.test(q)) {
      if (typeof got === "string") return look(lookup("find_meals", { from: today, to: today, words: [], recipes: false }));
      const m = body.messages.length > 3 ? undefined : (JSON.parse(got[0].content) as { items: { ref: string; kind?: string }[] }).items.find((i) => i.kind === "Dinner");
      return m ? look(lookup("fill_meal_change", { ref: m.ref, name: "Tacos with black beans", same_dish: false, date: "", kind: "keep" })) : say("Tacos with black beans is filled in below for tonight. Dinner is not changed until you tap Preview and then Save.");
    }
    // Removed, or an event moved: the first one it finds that has a time and one day.
    // Not one already at 4:00 PM: some Fridays start with the Science fair then, and moving it to 4 changes nothing.
    const drop = /^Question: remove .*dinner/im.test(q) ? "find_meals" : /^Question: cancel /im.test(q) ? "find_events" : null;
    if (drop || /^Question: reschedule /im.test(q)) {
      if (typeof got === "string") return look(lookup(drop ?? "find_events", { from: today, to: addDays(today, drop === "find_meals" ? 0 : 7), words: [], ...(drop === "find_meals" ? { recipes: false } : {}) }));
      if (body.messages.length > 3) return say(drop ? "It is shown below. It is not removed until you tap Delete." : "It is filled in below for 4:00 PM. The event is not changed until you tap Preview and then Save.");
      const one = (JSON.parse(got[0].content) as { items: { ref: string; kind?: string; time?: string; last_day?: string }[] }).items.find((i) => (drop === "find_meals" ? i.kind === "Dinner" : i.time !== "all day" && !i.last_day && (drop || !i.time?.startsWith("16:00"))))!;
      return look(drop ? lookup("fill_remove", { ref: one.ref }) : lookup("fill_event_change", { ref: one.ref, change: ["time"], title: "", date: "", start: "16:00", end: "", people: [], place: "" }));
    }
    if (/^Question: plan /im.test(q)) return typeof got === "string" ? look(lookup("fill_meal", { name: "Pancakes", date: addDays(today, 3), kind: "Breakfast" })) : say("Pancakes are filled in below for breakfast. They are not planned until you tap Preview and then Add.");
    if (/leave a note/i.test(q)) return typeof got === "string" ? look(lookup("fill_note", { text: "Dinner is at 6" })) : say("Your note is filled in below. It is not sent until you tap Send.");
    if (/ask everyone/i.test(q)) return typeof got === "string" ? look(lookup("fill_poll", { question: "Pizza or tacos?", choices: ["Pizza", "Tacos", "Leftovers"], closes: "tomorrow" })) : say("The poll is filled in below and closes tomorrow at 9 PM. Nobody sees it until you tap Add Poll.");
    if (/^Question: move /im.test(q)) {
      if (typeof got === "string") return look(lookup("list_countdowns", {}));
      const c = body.messages.length > 3 ? undefined : (JSON.parse(got[0].content) as { items: { ref?: string }[] }).items.find((i) => i.ref);
      return c ? look(lookup("fill_countdown_change", { ref: c.ref!, name: "", date: addDays(today, 60), look: "keep", unit: "keep" })) : say("The new day is filled in below. The countdown is not changed until you tap Save.");
    }
    if (/count down to/i.test(q)) return typeof got === "string" ? look(lookup("fill_countdown", { name: "Beach trip", date: addDays(today, 40), look: "vacation", unit: "sleeps" })) : say("A countdown to the beach trip is filled in below. It is not saved until you tap Add.");
    if (/birthday/i.test(q)) return typeof got === "string" ? look(lookup("fill_birthday", { name: "Grandma", month: 6, day: 9 })) : say("Grandma's birthday, June 9, is filled in below. It is not saved until you tap Save.");
    if (typeof got === "string") return look(lookup(meals ? "find_meals" : "find_events", { from: today, to: addDays(today, 13), words: [], ...(meals ? { recipes: true } : {}) }));
    const items = (JSON.parse(got[0].content) as { items: { ref: string; title?: string; name?: string; day: string; time?: string }[] }).items.slice(0, 3);
    if (!items.length) return say("Nothing is on the calendar for the next two weeks.");
    return { ...say(`${meals ? "These are planned:" : "These come next:"}\n${items.map((i) => `- ${i.title ?? i.name}, ${i.day}${i.time ? `, ${i.time}` : ""} [${i.ref}]`).join("\n")}`), delayMs: 600 };
  };
  const mf = start(built, {
    fake,
    claude: opts.claude ?? claude,
    ...(opts.google ? { google: new FakeGoogle() } : {}),
    sessionClass: "TestSession",
    r2Buckets: ["PHOTO_BACKUP"],
    bindings: {
      SKYLIGHT_FRAME_ID: "1234567",
      SKYLIGHT_TIMEZONE: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ACCESS_TEAM_DOMAIN: ACCESS_HOST,
      ACCESS_AUD: AUD,
      DISPLAY_CLIENT_ID: DISPLAY_ID,
      WRITE_BACKEND: "skylight",
      // Notes: set up, with addresses nothing is sent to or from.
      TEXTS_MAILBOX: "wall@example.com",
      TEXTS_FORWARDER: "family@example.com",
      TEXTS_SENDERS: "",
      ANTHROPIC_API_KEY: opts.claude?.key ?? "your_api_key",
      // Speak's switch shows on Ask Mantel's settings; nothing is ever heard here.
      FAKE_AI: "1",
      // A stand-in Google, for the house guide's Doc.
      ...(opts.google ? { GOOGLE_CALENDAR_ID: GOOGLE_CALENDAR, GOOGLE_SERVICE_ACCOUNT_KEY: SERVICE_ACCOUNT_KEY } : {}),
    },
  });
  // Signed in to the fake Skylight, and new events go to "Family" unless the form picks another.
  await mf.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: "seed", args: [fake.credential(24 * HOUR)] }) });
  const first = { "Cf-Access-Jwt-Assertion": await token(person("Avery")) };
  const listed = (await (await mf.dispatchFetch(`${ORIGIN}/app/calendars`, { headers: first })).json()) as { choices?: { key: string; label: string }[] };
  const family = listed.choices?.find((c) => c.label === "Family")?.key;
  if (family) {
    await mf.dispatchFetch(`${ORIGIN}/app/setup/new-events`, { method: "POST", headers: { ...first, Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" }, body: `calendar=${family}` });
  }

  // Everyone has picked their name, and Ask Mantel is on for all four (DEMO_ASK=off leaves it out, as the recorder does).
  const post = async (who: string, where: string, body: string) =>
    mf.dispatchFetch(`${ORIGIN}${where}`, { method: "POST", redirect: "manual", headers: { "Cf-Access-Jwt-Assertion": await token(person(who)), Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" }, body }).then((r) => r.arrayBuffer());
  for (const p of PEOPLE) await post(p.label, "/app/more/name", `name=${p.label}`);
  // The house guide (2026-12-26). The network is made up.
  await post("Avery", "/app/guide/edit", new URLSearchParams({
    contacts: "Avery: (217) 555-0123\nBlake: (217) 555-0124\n**Vet**, open until 6: (217) 555-0150\nwww.example.com/book-a-visit",
    notes: "# Dog\nOne scoop of dry food each time. **No table scraps.** The bag is in the pantry.\n\n# Trash\nThe blue bin goes out every other week. Wheels to the curb.",
  }).toString());
  for (const t of ["time=07:30&title=Feed+the+dog", "day=4&time=19:00&title=Trash+out", "time=20:30&title=Bedtime"]) await post("Avery", "/app/guide/add", t);
  await post("Avery", "/app/guide/wifi/save", "ssid=Example+Guest&key=not-a-real-one");
  const asking = await (await mf.dispatchFetch(`${ORIGIN}/app/ask/people`, { headers: first })).text();
  const keys = [...asking.matchAll(/name="seen" value="([0-9a-f]+)"/g)].map((m) => m[1]!);
  if (process.env.DEMO_ASK !== "off") await post("Avery", "/app/ask/people", keys.map((k) => `seen=${k}&on-${k}=on`).join("&"));

  // The wall checks in as it would from the Pi (a read and its health report, every minute), so Manage shows it well.
  // /demo/wall?state=warn or bad makes the reports say what a struggling wall would say (for the Wall tile's colours);
  // ok goes back. Only what the report says is made up: the Worker judges it as it judges the Pi's.
  let wallState: "ok" | "warn" | "bad" = "ok";
  const READS = {
    ok: { calls: 60, failed: 0, slowestMs: 420, okAgoMs: 15_000, failAgoMs: null, lastFail: null },
    warn: { calls: 60, failed: 2, slowestMs: 10_000, okAgoMs: 15_000, failAgoMs: 120_000, lastFail: "timeout" },
    bad: { calls: 60, failed: 41, slowestMs: 10_000, okAgoMs: 240_000, failAgoMs: 20_000, lastFail: "connect" },
  } as const;
  const heartbeat = async () => {
    const display = { "Cf-Access-Jwt-Assertion": await token({ sub: "", common_name: DISPLAY_ID }) };
    const today = ymd(new Date());
    await mf.dispatchFetch(`${ORIGIN}/app/week?from=${today}&to=${addDays(today, 13)}`, { headers: display }).then((r) => r.arrayBuffer());
    const report = { v: 1, reads: READS[wallState], photos: null };
    await mf.dispatchFetch(`${ORIGIN}/app/wall-health`, { method: "POST", headers: { ...display, "Content-Type": "application/json" }, body: JSON.stringify(report) }).then((r) => r.arrayBuffer());
    // And the hourly look at the photo backup, so its row says it is on.
    await mf.dispatchFetch(`${ORIGIN}/app/photo-backup`, { headers: display }).then((r) => r.arrayBuffer());
  };
  await heartbeat();
  const beat = setInterval(() => void heartbeat().catch(() => undefined), 60_000);
  // The wall asks for notes as the Pi does, so a note sent here is picked up. With /demo/wall?state=bad it doesn't.
  const wallPhotos = new Set<string>();
  const askNotes = async () => {
    if (wallState === "bad") return;
    const display = { "Cf-Access-Jwt-Assertion": await token({ sub: "", common_name: DISPLAY_ID }) };
    await mf.dispatchFetch(`${ORIGIN}/app/texts`, { headers: display }).then((r) => r.arrayBuffer());
    // And for photos added here, which it then says it has.
    const send = async (method: string, where: string, body?: unknown) => (await mf.dispatchFetch(`${ORIGIN}${where}`, { method, headers: { ...display, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) })).json();
    const { waiting } = (await send("GET", "/app/photo-inbox")) as { waiting: { name: string }[] };
    if (!waiting.length) return;
    for (const w of waiting) wallPhotos.add(w.name);
    await send("PUT", "/app/photo-inbox/wall", { names: [...wallPhotos] });
    for (const w of waiting) await send("POST", "/app/photo-inbox/taken", { name: w.name });
  };
  const notes = setInterval(() => void askNotes().catch(() => undefined), 10_000);

  const own = `http://127.0.0.1:${opts.port}`;
  const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{font:18px/1.4 system-ui,sans-serif;margin:0;padding:2rem 1.25rem;background:#f4f1ec;color:#1d2433}h1{font-size:1.5rem;margin:0 0 .25rem}p{color:#4a5468}
a.who{display:flex;align-items:center;gap:.75rem;margin:.6rem 0;padding:1rem;border-radius:14px;background:#fff;text-decoration:none;color:inherit;font-weight:600;box-shadow:0 1px 3px #0002}
b{display:inline-grid;place-items:center;width:2rem;height:2rem;border-radius:50%;color:#fff}</style></head><body>${body}</body></html>`;
  const signIn = page("Mantel demo", `<h1>Mantel</h1><p>Demo: everything here is made up. On the real site the family signs in with an emailed code; here, pick who you are.</p>
${PEOPLE.map((p) => `<a class="who" href="/demo/signin?as=${p.label}"><b style="background:${p.color}">${p.label[0]}</b>${p.label}</a>`).join("")}`);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", own);
      const who = /(?:^|;\s*)mantel_demo_who=([A-Za-z]+)/.exec(req.headers.cookie ?? "")?.[1];
      const signedIn = who && PEOPLE.some((p) => p.label === who) ? who : null;
      if (url.pathname === "/demo/signin") {
        const as = url.searchParams.get("as") ?? "";
        if (!PEOPLE.some((p) => p.label === as)) { res.writeHead(302, { Location: "/" }); return res.end(); }
        res.writeHead(302, { Location: "/app/", "Set-Cookie": `${COOKIE}=${as}; Path=/; HttpOnly; SameSite=Lax` });
        return res.end();
      }
      if (url.pathname === "/demo/wall") {
        const st = url.searchParams.get("state");
        if (st === "ok" || st === "warn" || st === "bad") { wallState = st; await heartbeat(); }
        res.writeHead(302, { Location: signedIn ? "/app/setup" : "/" });
        return res.end();
      }
      if (url.pathname === "/demo/signout") {
        res.writeHead(302, { Location: "/", "Set-Cookie": `${COOKIE}=; Path=/; Max-Age=0` });
        return res.end();
      }
      if (!signedIn || url.pathname === "/") {
        if (signedIn) { res.writeHead(302, { Location: "/app/" }); return res.end(); }
        if (url.pathname !== "/") { res.writeHead(302, { Location: "/" }); return res.end(); }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        return res.end(signIn);
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": await token(person(signedIn)) };
      for (const h of ["content-type", "accept"]) if (typeof req.headers[h] === "string") headers[h] = req.headers[h] as string;
      // The Worker accepts a write only from its own origin: this site stands in for it.
      if (req.headers.origin === own) headers.Origin = ORIGIN;
      else if (req.headers.origin) headers.Origin = req.headers.origin;
      // Cloudflare passes a body's length on; the photo routes ask for it.
      if (chunks.length) headers["Content-Length"] = String(Buffer.concat(chunks).byteLength);
      const before = fake.written.length;
      const r = await mf.dispatchFetch(`${ORIGIN}${url.pathname}${url.search}`, { method: req.method, headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}), redirect: "manual" });
      const out: Record<string, string> = {};
      r.headers.forEach((v, k) => {
        if (k === "content-length" || k === "content-encoding" || k === "transfer-encoding") return;
        out[k] = k === "location" ? v.replace(ORIGIN, own) : v;
      });
      const body = Buffer.from(await r.arrayBuffer());
      res.writeHead(r.status, out);
      res.end(body);
      if (fake.written.length > before && opts.wallPort !== null) void toWall(fake.written[fake.written.length - 1]!, opts.wallPort ?? 8787, log);
    } catch (e) {
      log(`demo: ${e instanceof Error ? e.message : String(e)}`);
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("demo error\n");
    }
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(opts.port, "127.0.0.1", () => resolve()); });
  return {
    server, mf, fake,
    close: async () => {
      clearInterval(beat);
      clearInterval(notes);
      await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
      await mf.dispose();
    },
  };
}

/** An event added on the phone, onto the demo wall's week (when the wall demo is running; otherwise nothing). */
async function toWall(written: Record<string, any>, port: number, log: (line: string) => void): Promise<void> {
  const a = written.attributes ?? {};
  const local = (iso: unknown) => (typeof iso === "string" ? new Date(iso) : null);
  const s = local(a.starts_at);
  const e = local(a.ends_at);
  if (!s || Number.isNaN(s.getTime())) return;
  const hm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const ids = ["11", "12", "13", "14"];
  const rel = written.relationships?.categories?.data;
  const cats: unknown[] = Array.isArray(written.category_ids) ? written.category_ids : Array.isArray(rel) ? rel.map((c: { id: string }) => c.id) : [];
  const who = cats.map((c) => ids.indexOf(String(c))).filter((i) => i >= 0);
  const event = { title: String(a.summary ?? ""), date: a.all_day ? String(a.starts_at).slice(0, 10) : ymd(s), from: a.all_day ? null : hm(s), to: a.all_day || !e ? null : hm(e), who };
  try {
    await fetch(`http://127.0.0.1:${port}/demo/event`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(event) });
    log(`demo: "${event.title}" sent to the Mantel demo`);
  } catch {
    /* the wall demo is not running: nothing to do */
  }
}

async function main(): Promise<void> {
  const port = Number(process.env.DEMO_PHONE_PORT || 8789);
  const wallPort = Number(process.env.DEMO_WALL_PORT || 8787);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("DEMO_PHONE_PORT must be a port from 1024 to 65535");
  const demo = await startDemoPhone({ port, wallPort, log: (l) => console.log(l) });
  console.log(`\nMantel demo phone site: http://127.0.0.1:${port}/   (Chrome's device toolbar, a phone size)`);
  console.log("  Everything shown is made up; nothing reaches a real account. Ctrl-C stops it.\n");
  const stop = () => void demo.close().finally(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
