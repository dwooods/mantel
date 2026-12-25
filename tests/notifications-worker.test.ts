/**
 * Phone notifications (2026-12-22) through the real Worker code in workerd: PushBox, the /app/notifications routes, the
 * vote route and the email handler, with fake Access, a fake Skylight and a fake push service that opens each message with
 * the phone's own private key, as a phone would. Nothing here has reached a real phone or a real push service.
 *
 * What matters: an event reminds once, about 30 minutes ahead, and never twice even when two wakes overlap; a moved or
 * deleted event does not remind at its old time; whoever voted or texted is not told about it; a phone's push address
 * and Mantel's private key never leave the object; Mantel sends to push services only; a phone that is gone is forgotten.
 */
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify, webcrypto } from "node:crypto";
import { Response as MfResponse, type Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { NOTIFY_JS, PUSH_WORKER_JS } from "../worker/push-script";
import { eventWords, upcoming } from "../worker/push-words";
import { encrypt, fromB64url, knownEndpoint } from "../worker/web-push";
import { ENVELOPE_FROM, FORWARDER, MAILBOX, voiceEmail } from "./fixtures/voice-email";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";

const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const DISPLAY = "display";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const TZ = "America/Los_Angeles";
const MIN = 60_000;
const b64url = (data: Uint8Array | string): string => Buffer.from(data).toString("base64url");

/** One phone: its key pair and secret, and the address a push service would give it. */
class Phone {
  ecdh = createECDH("prime256v1");
  auth = randomBytes(16);
  pub: Buffer;
  constructor(readonly name: string, readonly host = "web.push.apple.com") {
    this.pub = this.ecdh.generateKeys();
  }
  get endpoint(): string {
    return `https://${this.host}/${this.name}-secret-address`;
  }
  get sub() {
    return { endpoint: this.endpoint, p256dh: b64url(this.pub), auth: b64url(this.auth) };
  }
  /** RFC 8291 from the phone's side, written apart from the Worker's code. */
  open(body: Buffer): any {
    const salt = body.subarray(0, 16);
    const from = body.subarray(21, 21 + body[20]!);
    const sealed = body.subarray(21 + body[20]!);
    const ikm = Buffer.from(hkdfSync("sha256", this.ecdh.computeSecret(from), this.auth, Buffer.concat([Buffer.from("WebPush: info\0"), this.pub, from]), 32));
    const key = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16));
    const iv = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12));
    const d = createDecipheriv("aes-128-gcm", key, iv);
    d.setAuthTag(sealed.subarray(-16));
    const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
    expect(plain.at(-1)).toBe(2);
    return JSON.parse(plain.subarray(0, -1).toString("utf8"));
  }
}

class FakePush {
  got: { url: string; headers: Record<string, string>; body: Buffer }[] = [];
  status = 201;
  handles = (host: string): boolean => /push\.apple\.com$|googleapis\.com$/.test(host);
  handle = async (request: Request): Promise<MfResponse> => {
    this.got.push({ url: request.url, headers: Object.fromEntries(request.headers as unknown as Iterable<[string, string]>), body: Buffer.from(await request.arrayBuffer()) });
    await new Promise((r) => setTimeout(r, 20));
    return new MfResponse("push-service-text", { status: this.status });
  };
  to(phone: Phone): any[] {
    return this.got.filter((g) => g.url === phone.endpoint).map((g) => phone.open(g.body).notification);
  }
}

let built: Built;
let mf: Miniflare | undefined;
let logs: string[];
let sky: FakeSkylight;
let push: FakePush;
let keys: { privateKey: webcrypto.CryptoKey; jwk: Record<string, unknown> };

beforeAll(async () => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
  const pair = await webcrypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  keys = { privateKey: pair.privateKey, jwk: { ...((await webcrypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>), kid: "test-key-1", alg: "RS256", use: "sig" } };
}, 120_000);
afterEach(async () => {
  await mf?.dispose();
  mf = undefined;
});

async function token(who: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims = who === DISPLAY ? { sub: "", common_name: DISPLAY_ID } : { sub: who };
  const text = `${b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }))}.${b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...claims }))}`;
  return `${text}.${b64url(new Uint8Array(await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(text))))}`;
}
async function boot(): Promise<void> {
  sky = new FakeSkylight();
  sky.accessKeys = { keys: [keys.jwk] };
  sky.categories = { data: ["Mom", "Gran"].map((label, i) => ({ id: String(31 + i), type: "category", attributes: { label, color: "#1f4fd1", linked_to_profile: true } })) };
  sky.events = { data: [] };
  push = new FakePush();
  logs = [];
  mf = start(built, {
    fake: sky, push, sessionClass: "TestSession", logs,
    bindings: { SKYLIGHT_FRAME_ID: "1234567", SKYLIGHT_TIMEZONE: TZ, ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: DISPLAY_ID, TEXTS_MAILBOX: MAILBOX, TEXTS_FORWARDER: FORWARDER, TEXTS_SENDERS: "+15555550100=Gran" },
  });
  await op("seed", [sky.credential(60 * 60 * 1000)]);
}
async function op(name: string, args: unknown[] = []): Promise<any> {
  return ((await (await mf!.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: name, args }) })).json()) as any).result;
}
async function call(path: string, who: string, init: { method?: string; body?: string; type?: string; origin?: string } = {}) {
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: { "Cf-Access-Jwt-Assertion": await token(who), "User-Agent": "Mozilla/5.0 (iPhone; private-agent-text)", ...(init.body === undefined ? {} : { "Content-Type": init.type ?? "application/json", Origin: init.origin ?? ORIGIN }) },
    ...(init.body === undefined ? {} : { body: init.body }),
    redirect: "manual",
  });
  return { status: res.status, text: await res.text(), headers: res.headers };
}
const api = async (action: string, body: unknown, who = "sub-mom") => JSON.parse((await call(`/app/notifications/${action}`, who, { body: JSON.stringify(body) })).text);
const save = (phone: Phone, kinds: string[], who = "sub-mom") => api("save", { ...phone.sub, kinds }, who);
/** On, with the first notification it sends put aside: what a test counts is what comes after. */
async function turnOn(phone: Phone, kinds = ["event", "note", "vote"], who = "sub-mom") {
  const r = await save(phone, kinds, who);
  push.got = push.got.filter((g) => g.url !== phone.endpoint || phone.open(g.body).notification.title !== "Notifications are on");
  return r;
}
const hello = (phone: Phone) => op("push:hello", [phone.endpoint]);
const event = (title: string, startsIn: number, more: Record<string, unknown> = {}, id = "7001") => {
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  return { id, type: "calendar_event", attributes: { summary: title, starts_at: at(startsIn), ends_at: at(startsIn + 60 * MIN), all_day: false, location: null, recurring: false, ...more }, relationships: { categories: { data: [] } } };
};
const show = (...events: unknown[]) => void (sky.events = { data: events });
/** waitUntil work finishes after the answer. */
async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
}
const settle = () => new Promise((r) => setTimeout(r, 250));

describe("the encryption", () => {
  it("gives the RFC 8291 worked example, byte for byte", async () => {
    const pub = fromB64url("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8")!;
    const jwk = { kty: "EC", crv: "P-256", x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33)), d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw" };
    const P = { name: "ECDH", namedCurve: "P-256" };
    const pair = { publicKey: await webcrypto.subtle.importKey("raw", pub, P, true, []), privateKey: await webcrypto.subtle.importKey("jwk", jwk, P, false, ["deriveBits"]) };
    const out = await encrypt("When I grow up, I want to be a watermelon", "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", "BTBZMqHH6r4Tts7J_aSIgg", { salt: fromB64url("DGv6ra1nlYgDCS1FRnbzlw")!, pair: pair as never });
    expect(b64url(out)).toBe("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
  });

  it("knows a push service from any other address", () => {
    for (const ok of ["https://web.push.apple.com/abc", "https://fcm.googleapis.com/fcm/send/abc", "https://updates.push.services.mozilla.com/wpush/v2/abc"]) expect(knownEndpoint(ok), ok).toBe(true);
    for (const no of ["http://web.push.apple.com/abc", "https://push.apple.com.example.com/a", "https://example.com/?web.push.apple.com", "https://web.push.apple.com:8443/a", "https://u:p@web.push.apple.com/a", "https://192.168.1.50/", "", null]) expect(knownEndpoint(no), String(no)).toBe(false);
  });
});

describe("turning a phone on", () => {
  it("saves, reads back, sends a first notification and turns off, and signs each push with the key the page gave out", async () => {
    await boot();
    const phone = new Phone("mom");
    const page = await call("/app/notifications", "sub-mom");
    const key = /data-key="([^"]+)"/.exec(page.text)![1]!;
    expect(await api("state", { endpoint: phone.endpoint })).toEqual({ kinds: null });
    expect(await save(phone, ["note", "vote", "nonsense"])).toEqual({ status: "ok", first: true });
    expect(await api("state", { endpoint: phone.endpoint })).toEqual({ kinds: ["note", "vote"] });
    expect(push.to(phone)).toEqual([{ title: "Notifications are on", body: "You will see the ones you picked here.", navigate: `${ORIGIN}/app/notifications` }]);
    const sent = push.got[0]!;
    expect(phone.open(sent.body).web_push).toBe(8030);
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(sent.headers.authorization!)!;
    expect(k).toBe(key);
    const [h, p, sig] = jwt!.split(".") as [string, string, string];
    const raw = Buffer.from(key, "base64url");
    const pub = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: b64url(raw.subarray(1, 33)), y: b64url(raw.subarray(33)) } });
    expect(verify("sha256", Buffer.from(`${h}.${p}`), { key: pub, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"))).toBe(true);
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    expect(claims.aud).toBe("https://web.push.apple.com");
    expect(claims.exp - Date.now() / 1000).toBeLessThan(24 * 3600);
    expect(claims.sub).toMatch(/^https:/);
    expect(sent.headers["content-encoding"]).toBe("aes128gcm");
    expect(Number(sent.headers.ttl)).toBeGreaterThan(0);
    // The same token goes with the next push: Apple refuses a new one each time.
    await hello(phone);
    expect(push.got[1]!.headers.authorization).toBe(sent.headers.authorization);
    // Another switch is not another first one.
    expect(await save(phone, ["note"])).toEqual({ status: "ok", first: false });
    expect(push.got).toHaveLength(2);
    expect(await api("off", { endpoint: phone.endpoint })).toEqual({ status: "ok" });
    expect(await hello(phone)).toBe("off");
  });

  it("stays off when the first notification can't be sent, so a switch never says on for a device nothing reaches", async () => {
    await boot();
    const phone = new Phone("mom");
    for (const status of [500, 410]) {
      push.status = status;
      expect(await save(phone, ["note"])).toEqual({ status: "not_sent", first: true });
      expect(await op("push:phones")).toEqual([]);
    }
    push.status = 201;
    expect(await save(phone, ["note"])).toEqual({ status: "ok", first: true });
  });

  it("makes one key pair even when two phones ask first at the same moment", async () => {
    await boot();
    const [a, b] = await op("push:firstKeys");
    expect(a).toBe(b);
    expect((await call("/app/notifications", "sub-mom")).text).toContain(`data-key="${a}"`);
  });

  it("refuses the display, another site, an unknown push address and bad keys", async () => {
    await boot();
    const phone = new Phone("mom");
    const body = JSON.stringify({ ...phone.sub, kinds: ["note"] });
    expect((await call("/app/notifications/save", DISPLAY, { body })).status).toBe(403);
    expect((await call("/app/notifications", DISPLAY)).status).toBe(403);
    expect((await call("/app/notifications/save", "sub-mom", { body, origin: "https://evil.example.com" })).status).toBe(403);
    for (const bad of [{ endpoint: "https://192.168.1.50/x" }, { p256dh: "AAAA" }, { auth: "AAAA" }, { kinds: [] }]) expect(await turnOnRaw({ ...phone.sub, kinds: ["note"], ...bad })).toMatchObject({ status: "bad_input" });
    expect(await op("push:phones")).toEqual([]);
    async function turnOnRaw(b: unknown) {
      return api("save", b);
    }
  });

  it("never returns or logs a push address, a phone's keys or Mantel's private key", async () => {
    await boot();
    const phone = new Phone("mom");
    await turnOn(phone);
    push.status = 500;
    await hello(phone);
    const stored = await op("push:stored");
    const priv = /"d":"([^"]+)"/.exec(stored)![1]!;
    expect(stored).toContain(phone.endpoint);
    expect(stored).not.toContain("private-agent-text");
    const page = await call("/app/notifications", "sub-gran");
    expect(page.text).toContain("iPhone");
    const seen = page.text + JSON.stringify(await op("push:phones")) + logs.join("\n");
    for (const secret of [phone.endpoint, "secret-address", phone.sub.p256dh, phone.sub.auth, priv, "push-service-text"]) expect(seen).not.toContain(secret);
  });
});

describe("30 minutes before an event", () => {
  it("reminds once, and two wakes at the same moment still send one", async () => {
    await boot();
    const phone = new Phone("mom");
    show(event("Soccer <b>practice</b>", 29 * MIN, { location: "North field" }));
    await turnOn(phone, ["event"]);
    await op("push:wakeTwice");
    await op("push:wake");
    await settle();
    const got = push.to(phone);
    expect(got).toHaveLength(1);
    expect(got[0].title).toBe("Soccer <b>practice</b>");
    expect(got[0].body).toMatch(/^In (28|29) minutes, at \d{1,2}(:\d\d)? [AP]M\. North field$/);
    expect(got[0].navigate).toBe(`${ORIGIN}/app/calendar`);
  });

  it("wakes by itself after a phone turns on, with no one calling it", async () => {
    await boot();
    const phone = new Phone("mom");
    show(event("Dentist", 20 * MIN));
    await turnOn(phone, ["event"]);
    await until(() => push.got.length > 0);
    await new Promise((r) => setTimeout(r, 1500));
    expect(push.to(phone).map((n) => n.title)).toEqual(["Dentist"]);
  });

  it("leaves out all-day, started and later events, and wakes when the next one is 30 minutes away", async () => {
    await boot();
    const phone = new Phone("mom");
    const day = new Date().toISOString().slice(0, 10);
    show(event("No school", 10 * MIN, { all_day: true, starts_at: `${day}T00:00:00-08:00` }), event("Started", -5 * MIN, {}, "7002"), event("Later", 34 * MIN, {}, "7003"));
    await turnOn(phone, ["event"]);
    const next = await op("push:wake");
    expect(push.got).toHaveLength(0);
    expect(Math.abs(next - (Date.now() + 4 * MIN))).toBeLessThan(5000);
    show(event("Far off", 300 * MIN));
    expect(Math.abs((await op("push:wake")) - (Date.now() + 10 * MIN))).toBeLessThan(5000);
  });

  it("does not remind for an event deleted or moved since the last read, and reminds again at the new time", async () => {
    await boot();
    const phone = new Phone("mom");
    show(event("Practice", 31 * MIN));
    await turnOn(phone, ["event"]);
    await op("push:wake");
    show();
    await op("push:wake");
    expect(push.got).toHaveLength(0);
    show(event("Practice", 25 * MIN));
    await op("push:wake");
    show(event("Practice", 28 * MIN, {}, "9999"));
    await op("push:wake");
    expect(push.to(phone)).toHaveLength(2);
  });

  it("an id that changes, as Skylight's do, is still the same event", async () => {
    await boot();
    const phone = new Phone("mom");
    const e = event("Practice", 20 * MIN);
    show(e);
    await turnOn(phone, ["event"]);
    await op("push:wake");
    show({ ...e, id: "8123" });
    await op("push:wake");
    expect(push.to(phone)).toHaveLength(1);
  });

  it("uses the last good read when Skylight can't be read, and tries again sooner", async () => {
    await boot();
    const phone = new Phone("mom");
    show(event("Practice", 30 * MIN + 1500));
    await turnOn(phone, ["event"]);
    await op("push:wake");
    expect(push.got).toHaveLength(0);
    sky.failing.add("/calendar_events");
    await new Promise((r) => setTimeout(r, 1700));
    const next = await op("push:wake");
    expect(push.to(phone)).toHaveLength(1);
    expect(next - Date.now()).toBeLessThan(3 * MIN + 1000);
  });

  it("stops reading the calendar when no phone wants reminders", async () => {
    await boot();
    const phone = new Phone("mom");
    await turnOn(phone, ["note"]);
    expect(await op("push:alarmAt")).toBeNull();
    await turnOn(phone, ["event"]);
    await op("push:wake");
    await api("off", { endpoint: phone.endpoint });
    const reads = sky.apiCalls().length;
    await op("push:wake");
    expect(sky.apiCalls().length).toBe(reads);
  });

  it("never takes an all-day event for a timed one, whose date would read as the afternoon before", () => {
    const now = Date.parse("2026-12-23T15:40:00-08:00");
    const at = "2026-12-23T16:00:00-08:00";
    expect(upcoming([{ title: "No school", start: "2026-12-24", allDay: true }, { title: "Practice", start: at, allDay: false }, { title: "?", start: null, allDay: false }], now)).toEqual([{ title: "Practice", start: Date.parse(at), location: null }]);
  });

  it("says the real minutes when it is late", () => {
    const start = Date.parse("2026-12-23T01:30:00Z");
    expect(eventWords({ title: "Practice", start, location: null }, start - 12 * MIN, TZ).body).toBe("In 12 minutes, at 5:30 PM.");
    expect(eventWords({ title: " ", start, location: " " }, start - 20_000, TZ)).toMatchObject({ title: "Event", body: "In 1 minute, at 5:30 PM." });
  });
});

describe("a note and a vote", () => {
  async function two(): Promise<[Phone, Phone]> {
    await boot();
    const mom = new Phone("mom");
    const gran = new Phone("gran", "fcm.googleapis.com");
    await op("room:setName", ["sub-mom", "Mom"]);
    await op("room:setName", ["sub-gran", "Gran"]);
    await turnOn(mom, ["note", "vote"], "sub-mom");
    await turnOn(gran, ["note", "vote"], "sub-gran");
    return [mom, gran];
  }
  const vote = (id: string, choice: number, name: string) => call("/app/room/vote", DISPLAY, { body: JSON.stringify({ id, choice, name }) });

  it("a kept note tells everyone but its sender; a dropped email tells no one", async () => {
    const [mom, gran] = await two();
    expect(await op("email", [{ from: ENVELOPE_FROM, to: MAILBOX, raw: voiceEmail({ sender: "15555550100", words: "Running late" }) }])).toBe("kept");
    expect(push.to(mom)).toEqual([{ title: "Note from Gran", body: "Running late", navigate: `${ORIGIN}/app/notes` }]);
    expect(push.to(gran)).toEqual([]);
    expect(await op("email", [{ from: ENVELOPE_FROM, to: MAILBOX, raw: voiceEmail({ sender: "15555550177" }) }])).toBe("not_listed");
    await settle();
    expect(push.got).toHaveLength(1);
    // Written on a phone: the same, and a second tap of Send tells no one again.
    for (const _ of [1, 2]) await call("/app/notes/send", "sub-mom", { body: "text=Save+me+some", type: "application/x-www-form-urlencoded" });
    await settle();
    expect(push.to(gran)).toEqual([{ title: "Note from Mom", body: "Save me some", navigate: `${ORIGIN}/app/notes` }]);
    expect(push.to(mom)).toHaveLength(1);
  });

  it("a vote tells everyone but the voter, the same choice again is silent, and the last vote names the winner", async () => {
    const [mom, gran] = await two();
    const { id } = await op("room:addPoll", ["sub-mom", { question: "Dinner Friday?", choices: ["Tacos", "Pizza"], closesAt: Date.now() + 60 * MIN, of: ["Mom", "Gran"] }]);
    await vote(id, 0, "Gran");
    await until(() => push.got.length === 1);
    expect(push.to(mom)).toEqual([{ title: "Dinner Friday?", body: "Gran voted for Tacos. 1 of 2 votes.", navigate: `${ORIGIN}/app/polls` }]);
    await vote(id, 0, "Gran");
    await settle();
    expect(push.got).toHaveLength(1);
    await vote(id, 1, "Gran");
    await until(() => push.got.length === 2);
    expect(push.to(mom)[1].body).toBe("Gran changed to Pizza. 1 of 2 votes.");
    // Mom's comes from a phone: the same news.
    await call("/app/polls/vote", "sub-mom", { body: `id=${id}&choice=1`, type: "application/x-www-form-urlencoded" });
    await until(() => push.got.length === 3);
    expect(push.to(gran)).toEqual([expect.objectContaining({ body: "Mom voted for Pizza. Everyone has voted. Winner: Pizza" })]);
  });

  it("a push service that is down changes nothing for the note, and a phone that is gone is forgotten", async () => {
    const [mom] = await two();
    push.status = 503;
    const send = () => op("email", [{ from: ENVELOPE_FROM, to: MAILBOX, raw: voiceEmail({ sender: "15555550100", words: "hello" }) }]);
    expect(await send()).toBe("kept");
    expect(await op("push:phones")).toHaveLength(2);
    push.status = 410;
    expect(await send()).toBe("kept");
    expect((await op("push:phones")).map((p: any) => p.name)).toEqual(["Gran"]);
    expect(await hello(mom)).toBe("off");
  });
});

describe("two weeks before the Smart Life plan ends", () => {
  const DAY = 24 * 60 * MIN;
  const date = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
  const local = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, dateStyle: "short", timeStyle: "short", hourCycle: "h23" }).format(new Date(ms));

  it("sets its own wake for 9 AM at home, 14 days ahead, and moves it when a new date is saved", async () => {
    await boot();
    for (const days of [60, 200]) {
      await op("home:setTuyaRenewBy", [date(days)]);
      expect(local(await op("home:alarmAt"))).toBe(`${date(days - 14)}, 09:00`);
    }
  });

  it("tells only the phones that asked, once per end date, even when two wakes overlap", async () => {
    await boot();
    const mom = new Phone("mom");
    const gran = new Phone("gran", "fcm.googleapis.com");
    await turnOn(mom, ["plan"]);
    await turnOn(gran, ["event", "note", "vote"], "sub-gran");
    // Saved before this feature existed: a read of the lights sets the wake.
    await op("home:put", ["tuya-renew-by", date(13)]);
    expect(await op("home:alarmAt")).toBeNull();
    await op("home:home");
    const wake = await op("home:alarmAt");
    expect(wake).not.toBeNull();
    expect(wake - Date.now()).toBeLessThan(5000);
    await op("home:wakeTwice");
    await op("home:wakeTwice");
    const [, m, d] = date(13).split("-").map(Number);
    const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m! - 1];
    expect(push.to(mom)).toEqual([{ title: "Renew the Smart Life plan", body: `The lights stop working on ${month} ${d}. Ask Tuya for more time, then save the new date.`, navigate: `${ORIGIN}/app/setup?tab=home` }]);
    expect(push.to(gran)).toEqual([]);
    await op("home:home");
    expect(await op("home:alarmAt")).toBeNull();
    // Renewed: the next end date gets its own.
    await op("home:setTuyaRenewBy", [date(190)]);
    expect(await op("home:alarmAt")).not.toBeNull();
  });

  it("says nothing when it wakes for a date that has since moved or passed", async () => {
    await boot();
    await turnOn(new Phone("mom"), ["plan"]);
    for (const days of [100, -1]) {
      await op("home:put", ["tuya-renew-by", date(days)]);
      await op("home:wakeTwice");
    }
    expect(push.got).toHaveLength(0);
  });

  it("every kind is a switch of its own, off until picked, and there is no Save, test or off button", async () => {
    await boot();
    const page = (await call("/app/notifications", "sub-mom")).text;
    const kinds = [...page.matchAll(/<label class="switch-row"><span>([^<]+)<\/span><input type="checkbox" role="switch" class="tog" name="(\w+)" value="on">/g)].map((m) => [m[2], m[1]]);
    expect(kinds).toEqual([["event", "Event in 30 minutes"], ["note", "New note"], ["vote", "Poll vote"], ["plan", "Smart Life plan ending"]]);
    expect(page).not.toMatch(/<main[\s\S]*(?:Save|Send Test|Turn On|Turn Off)[\s\S]*<\/main>/);
    expect((await call("/app/notifications/test", "sub-mom", { body: "{}" })).status).toBe(404);
  });
});

describe("the page and its scripts", () => {
  it("lists devices by person and removes one after asking", async () => {
    await boot();
    const phone = new Phone("mom");
    await op("room:setName", ["sub-mom", "Mom <i>"]);
    await turnOn(phone);
    const page = await call("/app/notifications", "sub-gran");
    expect(page.text).toContain("Mom &lt;i&gt;, iPhone");
    // Only a phone with no name yet is asked for one.
    expect(page.text).toContain(`<a href="/app/more/name">pick your name</a>`);
    const named = (await call("/app/notifications", "sub-mom")).text;
    expect(named).toContain("Your own notes and votes are left out.");
    expect(named).not.toContain("pick your name");
    expect(page.text).toContain(`<script src="/app/notifications.js" defer></script>`);
    expect(page.headers.get("Content-Security-Policy")).toContain("script-src 'self'; connect-src 'self'");
    const id = /name="id" value="([^"]+)"/.exec(page.text)![1]!;
    const form = { type: "application/x-www-form-urlencoded", body: `id=${id}` };
    const ask = await call("/app/notifications/remove", "sub-gran", form);
    expect(ask.text).toContain("Remove this device?");
    expect(await op("push:phones")).toHaveLength(1);
    expect((await call("/app/notifications/remove/commit", DISPLAY, form)).status).toBe(403);
    expect((await call("/app/notifications/remove/commit", "sub-gran", form)).headers.get("Location")).toBe("/app/notifications?m=removed");
    expect(await op("push:phones")).toHaveLength(0);
  });

  it("serves both scripts to a signed-in phone, and the service worker keeps no pages", async () => {
    await boot();
    for (const [path, js] of [["/app/notifications.js", NOTIFY_JS], ["/app/push-worker.js", PUSH_WORKER_JS]] as const) {
      const r = await call(path, "sub-mom");
      expect([r.status, r.text, r.headers.get("Content-Type")]).toEqual([200, js, "text/javascript; charset=utf-8"]);
      expect(() => new Function(js)).not.toThrow();
      expect(js).not.toMatch(/innerHTML|insertAdjacentHTML/);
    }
    expect(PUSH_WORKER_JS).not.toMatch(/caches|indexedDB/);
  });
});
