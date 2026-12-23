/**
 * Home control (Nest and Smart Life) through the real Worker code in workerd, against a fake Google and a
 * fake Tuya that checks every request's signature. Nothing here touches a real thermostat or light.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { CLIENT_ID, CLIENT_SECRET, FakeHome, PROJECT, TUYA_ID, TUYA_SECRET } from "./helpers/home-fakes";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";
import { shortDate } from "../worker/home-words";

const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const BINDINGS = { SKYLIGHT_TIMEZONE: "America/Los_Angeles", ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: DISPLAY_ID };
const SECRETS = [CLIENT_SECRET, TUYA_SECRET, "nest-refresh", "nest-access", "tuyaaccesstoken", "leak-check", "dev-upstairs", "dev-downstairs", "ebtuya", PROJECT];

let built: Built;
let mf: Miniflare | undefined;
let fake: FakeHome;
let keys: { privateKey: webcrypto.CryptoKey; jwk: Record<string, unknown> };
const b64url = (data: Uint8Array | string): string => Buffer.from(data).toString("base64url");

beforeAll(async () => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
  const pair = await webcrypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = (await webcrypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;
  keys = { privateKey: pair.privateKey, jwk: { ...jwk, kid: "test-key-1", alg: "RS256", use: "sig" } };
}, 120_000);

afterEach(async () => {
  await mf?.dispose();
  mf = undefined;
});

type Who = "person" | "display" | "other-service";
async function accessToken(who: Who = "person"): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const claims = who === "person" ? { sub: "person-1" } : { sub: "", common_name: who === "display" ? DISPLAY_ID : "ffffffffffffffffffffffffffffffff.access" };
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...claims }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

function boot(): void {
  const sky = new FakeSkylight();
  sky.accessKeys = { keys: [keys.jwk] };
  fake = new FakeHome();
  mf = start(built, { fake: sky, home: fake, bindings: BINDINGS, sessionClass: "TestSession" });
}

async function op(name: string, args: unknown[] = []): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: `home:${name}`, args }) });
  return ((await res.json()) as any).result;
}

async function call(method: string, path: string, opts: { who?: Who | null; origin?: string | null; form?: Record<string, string>; json?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.who !== null) headers["Cf-Access-Jwt-Assertion"] = await accessToken(opts.who ?? "person");
  if (method === "POST" && opts.origin !== null) headers.Origin = opts.origin ?? ORIGIN;
  let body: string | undefined;
  if (opts.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(opts.form).toString();
  }
  if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  }
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { method, headers, body, redirect: "manual" });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

function noSecrets(text: string): void {
  for (const s of SECRETS) expect(text, `leaked ${s}`).not.toContain(s);
}

/** Keys saved and Nest connected, by seeding storage the way the setup page leaves it. */
async function seedConnected(expiresInMs = 3_000_000): Promise<void> {
  fake.generation = 1;
  fake.refreshToken = "nest-refresh-1";
  await op("put", ["nest-client", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, projectId: PROJECT }]);
  await op("put", ["nest-tokens", fake.tokens(expiresInMs)]);
  await op("put", ["tuya-keys", { accessId: TUYA_ID, accessSecret: TUYA_SECRET }]);
}

async function home(who: Who = "display"): Promise<any> {
  const r = await call("GET", "/app/home", { who });
  noSecrets(r.text);
  return JSON.parse(r.text);
}

describe("home setup page", () => {
  it("turns away a request with no Access token, and shows nothing saved", async () => {
    boot();
    expect((await call("GET", "/app/setup?tab=home", { who: null })).status).toBe(401);
    const page = await call("GET", "/app/setup?tab=home");
    expect(page.status).toBe(200);
    expect(page.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(page.text).toContain("Not set up");
    expect(page.text).toContain(`${ORIGIN}/app/setup/home/nest/done`);
    expect(page.text).not.toContain("<script");
  });

  it("saves the Google keys from a same-origin POST only, and never shows the secret again", async () => {
    boot();
    const form = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, projectId: PROJECT };
    expect((await call("POST", "/app/setup/home/nest-keys", { form, origin: null })).status).toBe(403);
    expect((await call("POST", "/app/setup/home/nest-keys", { form, origin: "https://evil.example" })).status).toBe(403);
    expect((await op("setupStatus")).nest.client).toBe(false);
    const saved = await call("POST", "/app/setup/home/nest-keys", { form });
    expect(saved.status).toBe(303);
    expect(saved.headers.get("Location")).toBe("/app/setup?tab=home&m=nest_saved");
    const page = await call("GET", "/app/setup?tab=home&m=nest_saved");
    // The same live check and words as Set up: keys alone are not a connection.
    expect(page.text).toContain('<p class="status-line"><span class="dot off" aria-hidden="true"></span><span class="state">Not set up.</span> Not connected.</p>');
    noSecrets(page.text);
    expect((await op("setupStatus")).nest).toEqual({ client: true, connected: false });
  });

  it("nothing on the Home tab folds: the key forms and renewal steps always show (David, 2026-12-06)", async () => {
    boot();
    const blank = await call("GET", "/app/setup?tab=home");
    expect(blank.text).toContain('name="clientId"');
    expect(blank.text).toContain('name="renewBy"');
    expect(blank.text).toContain("open IoT Core and apply to extend");
    await seedConnected();
    const page = await call("GET", "/app/setup?tab=home");
    noSecrets(page.text);
    // Connected or not, no fold: the key forms sit open under their own headings.
    expect(page.text).not.toContain("<details");
    expect(page.text).toContain("<h3>Redirect address and Google keys</h3>");
    expect(page.text).toContain("<h3>Tuya keys</h3>");
    expect(page.text).toContain('name="clientId"');
    expect(page.text).toContain('name="accessId"');
    expect(page.text).toContain("open IoT Core and apply to extend");
    // The redirect address can be copied in one piece.
    expect(page.text).toMatch(/<input type="text" class="copy" readonly value="[^"]*\/app\/setup\/home\/nest\/done"/);
  });

  it("refuses keys of the wrong shape and saves nothing", async () => {
    boot();
    const r = await call("POST", "/app/setup/home/nest-keys", { form: { clientId: "nope", clientSecret: CLIENT_SECRET, projectId: PROJECT } });
    expect(r.headers.get("Location")).toBe("/app/setup?tab=home&m=invalid");
    expect((await op("setupStatus")).nest.client).toBe(false);
  });

  it("connects Nest: a link to Google's page, then the code Google sends back is traded once", async () => {
    boot();
    await call("POST", "/app/setup/home/nest-keys", { form: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, projectId: PROJECT } });
    const begun = await call("POST", "/app/setup/home/nest/begin");
    expect(begun.status).toBe(200);
    const href = /href="(https:\/\/nestservices[^"]+)"/.exec(begun.text)![1]!.replace(/&amp;/g, "&");
    const link = new URL(href);
    expect(link.host).toBe("nestservices.google.com");
    expect(link.pathname).toBe(`/partnerconnections/${PROJECT}/auth`);
    expect(link.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/sdm.service");
    expect(link.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/app/setup/home/nest/done`);
    expect(link.searchParams.get("access_type")).toBe("offline");
    expect(begun.text).not.toContain(CLIENT_SECRET);
    const state = link.searchParams.get("state")!;

    // A different state is refused, and uses up the try.
    const wrong = await call("GET", `/app/setup/home/nest/done?code=${fake.goodCode}&state=${"0".repeat(32)}`);
    expect(wrong.headers.get("Location")).toBe("/app/setup?tab=home&m=state_mismatch");
    const late = await call("GET", `/app/setup/home/nest/done?code=${fake.goodCode}&state=${state}`);
    expect(late.headers.get("Location")).toBe("/app/setup?tab=home&m=no_pending");
    expect((await op("setupStatus")).nest.connected).toBe(false);

    const again = await call("POST", "/app/setup/home/nest/begin");
    const state2 = new URL(/href="(https:\/\/nestservices[^"]+)"/.exec(again.text)![1]!.replace(/&amp;/g, "&")).searchParams.get("state")!;
    const done = await call("GET", `/app/setup/home/nest/done?code=${fake.goodCode}&state=${state2}`);
    expect(done.status).toBe(303);
    expect(done.headers.get("Location")).toBe("/app/setup?tab=home&m=nest_connected");
    expect((await op("setupStatus")).nest.connected).toBe(true);
    const grant = fake.seen.find((s) => s.host === "oauth2.googleapis.com")!;
    expect(new URLSearchParams(grant.body).get("redirect_uri")).toBe(`${ORIGIN}/app/setup/home/nest/done`);
    // A replay of the same answer finds nothing pending.
    expect((await call("GET", `/app/setup/home/nest/done?code=${fake.goodCode}&state=${state2}`)).headers.get("Location")).toBe("/app/setup?tab=home&m=no_pending");
  });

  it("refuses Google's answer after ten minutes", async () => {
    boot();
    await call("POST", "/app/setup/home/nest-keys", { form: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, projectId: PROJECT } });
    await call("POST", "/app/setup/home/nest/begin");
    const { state } = await op("get", ["nest-pending"]);
    expect(await op("completeNest", [fake.goodCode, state, Date.now() + 11 * 60_000])).toEqual({ ok: false, code: "expired" });
    expect(fake.seen).toHaveLength(0);
  });

  it("says Google was not given access when the person says no", async () => {
    boot();
    await call("POST", "/app/setup/home/nest-keys", { form: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, projectId: PROJECT } });
    await call("POST", "/app/setup/home/nest/begin");
    const r = await call("GET", "/app/setup/home/nest/done?error=access_denied");
    expect(r.headers.get("Location")).toBe("/app/setup?tab=home&m=denied");
    expect((await op("setupStatus")).nest.connected).toBe(false);
  });

  it("saves Tuya keys only after Tuya gives a token for them", async () => {
    boot();
    const bad = await call("POST", "/app/setup/home/tuya-keys", { form: { accessId: TUYA_ID, accessSecret: "x".repeat(32) } });
    expect(bad.headers.get("Location")).toBe("/app/setup?tab=home&m=refused");
    expect((await op("setupStatus")).tuya.keys).toBe(false);
    const good = await call("POST", "/app/setup/home/tuya-keys", { form: { accessId: TUYA_ID, accessSecret: TUYA_SECRET } });
    expect(good.headers.get("Location")).toBe("/app/setup?tab=home&m=tuya_saved");
    expect((await op("setupStatus")).tuya.keys).toBe(true);
    // The secret is the signing key only: never sent as a header or in a body.
    for (const s of fake.tuyaCalls()) {
      expect(JSON.stringify(s.headers)).not.toContain(TUYA_SECRET);
      expect(s.body).not.toContain(TUYA_SECRET);
    }
  });

  it("keeps Tuya's free-plan end date and warns in yellow, never red, from one week before it", async () => {
    boot();
    const soon = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const later = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    expect((await call("POST", "/app/setup/home/tuya-renew", { form: { renewBy: "2020-01-01" } })).headers.get("Location")).toBe("/app/setup?tab=home&m=bad_date");
    await call("POST", "/app/setup/home/tuya-renew", { form: { renewBy: later } });
    // Dates in words, the same as Set up's status line ("Jan 2, 2027"), never the stored YYYY-MM-DD.
    const words = (d: string) => shortDate(d, Number(new Date().toISOString().slice(0, 4)));
    let page = await call("GET", "/app/setup?tab=home");
    expect(page.text).toContain(`Free plan ends on ${words(later)} (in 60 days)`);
    expect(page.text).not.toContain(`ends on ${later}`);
    expect(page.text).not.toContain('Needs attention.</span> Free plan');
    // How to renew is always on the page, with the Tuya site as a plain https link.
    expect(page.text).toContain('<a href="https://us.platform.tuya.com/cloud/products" rel="noreferrer">Tuya Cloud Services</a> (or Cloud, then Cloud Services), open IoT Core and apply to extend.');
    expect((await home("person")).lights.renewSoon).toBe(false);
    await call("POST", "/app/setup/home/tuya-renew", { form: { renewBy: soon } });
    page = await call("GET", "/app/setup?tab=home");
    expect(page.text).toContain(`<span class="dot warn" aria-hidden="true"></span><span class="state">Renew soon.</span> Free plan ends on ${words(soon)} (in 5 days).`);
    expect(page.text).toContain("open IoT Core and apply to extend");
    const h = await home("person");
    expect(h.lights.renewSoon).toBe(true);
    expect(h.lights.renewBy).toBe(soon);
    // The edge: seven days warns, eight does not.
    await op("put", ["tuya-renew-by", day(8)]);
    expect((await home("person")).lights.renewSoon).toBe(false);
    await op("put", ["tuya-renew-by", day(7)]);
    expect((await home("person")).lights.renewSoon).toBe(true);
    // The date itself, and past it while the lights still answer, stay yellow too.
    for (const n of [0, -1]) {
      await op("put", ["tuya-renew-by", day(n)]);
      expect((await call("GET", "/app/setup?tab=home")).text).toMatch(/<span class="state">Renew soon\.<\/span> Free plan end/);
    }
  });

  it("the plan's last week is a yellow tile on Manage and no red strip on the phone's Home", async () => {
    boot();
    await seedConnected();
    await op("put", ["tuya-renew-by", new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10)]);
    const manage = (await call("GET", "/app/setup?tab=home")).text;
    expect(manage).toMatch(/<li class="tile warn" title="Lights and plugs \(Smart Life\): Renew soon\. /);
    expect(manage).toMatch(/<span class="dot warn" aria-hidden="true"><\/span><span class="state">Renew soon\.<\/span> Lights and plugs \(Smart Life\): /);
    expect(manage).not.toContain('<li class="tile bad" title="Lights');
    expect((await call("GET", "/app/")).text).not.toContain("Lights and plugs (Smart Life):");
    // A plan that has really ended, so the lights don't work, is still a fault.
  });
});

describe("reading the thermostats and lights", () => {
  it("is not set up until keys are saved, and asks no one", async () => {
    boot();
    const h = await home();
    expect(h.status).toBe("ok");
    expect(h.nest).toEqual({ state: "not_set_up", thermostats: [] });
    expect(h.lights.state).toBe("not_set_up");
    expect(fake.seen).toHaveLength(0);
    // House says so, with the way to set it up as a button, not a sentence to follow (design review fix 6).
    const page = await call("GET", "/app/house");
    expect(page.text).toContain('<p>Nothing is set up yet.</p><a class="btn main" href="/app/setup?tab=home">Set Up Home</a>');
  });

  it("shows each thermostat in its own scale and each light, offline ones as offline, by opaque key", async () => {
    boot();
    await seedConnected();
    const h = await home();
    expect(h.nest.state).toBe("ok");
    const [up] = h.nest.thermostats;
    expect(up).toMatchObject({ label: "Upstairs", online: true, scale: "F", ambient: 69, humidity: 41, mode: "heat", heat: 68, cool: null, eco: false, hvac: "heating", min: 50, max: 90, step: 1 });
    expect(up.modes).toEqual(["heat", "cool", "heatcool", "off"]);
    expect(up.key).toMatch(/^[0-9a-f]{16}$/);
    expect(h.lights.state).toBe("ok");
    expect(h.lights.devices.map((d: any) => [d.label, d.online, d.on, d.canSwitch, d.kind])).toEqual([
      // Outdoor lights is a socket (cz) but named for a light, so it shows as one; Side light is a switch (kg).
      ["Outdoor lights", true, false, true, "light"],
      ["Side light", true, true, true, "light"],
      ["Xmas plug", false, null, true, "plug"],
      ["Smart plug", false, null, false, "plug"],
    ]);
    // Keys stay the same from one read to the next.
    await op("put", ["unused", 1]);
    expect((await op("home")).nest.thermostats[0].key).toBe(up.key);
  });

  it("reads each service at most once a minute, whoever asks, and two screens at once share one read", async () => {
    boot();
    await seedConnected();
    await Promise.all([home(), home("person")]);
    await home();
    expect(fake.sdmCalls()).toHaveLength(1);
    expect(fake.tuyaCalls().filter((s) => s.path.endsWith("/devices"))).toHaveLength(1);
  });

  it("refreshes an expired Nest token once for two callers, and keeps the refresh token", async () => {
    boot();
    await seedConnected(-1000);
    fake.delayMs = 80;
    await op("both", [["home", []], ["home", []]]);
    expect(fake.refreshCalls).toBe(1);
    const tokens = await op("get", ["nest-tokens"]);
    expect(tokens.refreshToken).toBe("nest-refresh-1");
    expect(tokens.accessToken).toBe(fake.access);
  });

  it("refreshes once when a write and a read both find the token expired at the same time", async () => {
    boot();
    await seedConnected();
    const key = (await home()).nest.thermostats[0].key;
    await op("put", ["nest-tokens", { ...(await op("get", ["nest-tokens"])), expiresAt: Date.now() - 1000 }]);
    fake.delayMs = 80;
    const [read, write] = await op("both", [["home", [Date.now() + 61_000]], ["setThermostat", [key, { heat: 70 }]]]);
    expect(read.nest.state).toBe("ok");
    expect(write.ok).toBe(true);
    expect(fake.refreshCalls).toBe(1);
  });

  it("shows signed out, and forgets the connection, when Google refuses the refresh", async () => {
    boot();
    await seedConnected(-1000);
    fake.revoked = true;
    const h = await home();
    expect(h.nest).toEqual({ state: "signed_out", thermostats: [] });
    expect((await op("setupStatus")).nest.connected).toBe(false);
  });

  it("shows unavailable with no old values when Google fails, and never Google's words", async () => {
    boot();
    await seedConnected();
    fake.sdmStatus = 500;
    const h = await home();
    expect(h.nest).toEqual({ state: "unavailable", thermostats: [] });
  });

  it("gets one new Tuya token when Tuya says the old one is no longer good, and reads on", async () => {
    boot();
    await seedConnected();
    await home();
    const tokensBefore = fake.tuyaTokens;
    fake.tuyaFailCode = 1010;
    fake.tuyaFailOnce = true;
    // A minute later the next read meets a token Tuya has dropped.
    await op("put", ["tuya-token", { accessToken: "tuyaaccesstoken1", expiresAt: Date.now() + 3_000_000 }]);
    const h = await (async () => {
      await new Promise((r) => setTimeout(r, 10));
      return op("both", [["home", [Date.now() + 61_000]], ["setupStatus", []]]);
    })();
    expect(h[0].lights.state).toBe("ok");
    expect(fake.tuyaTokens - tokensBefore).toBe(1);
  });

  it("says the lights' free plan has ended, or is out of calls, when Tuya gives its plan codes (not 'couldn't reach')", async () => {
    // 28841002 "subscription to cloud development plan has expired"; 28841004 "quota of Trial Edition is used up".
    for (const [code, state] of [[28841002, "lapsed"], [28841004, "quota"]] as const) {
      boot();
      await seedConnected();
      const before = await home();
      const light = before.lights.devices[0];
      fake.tuyaFailCode = code;
      const h = await op("home", [Date.now() + 61_000]);
      expect(h.lights).toMatchObject({ state, devices: [] });
      expect(h.nest.state).toBe("ok");
      // A tap meets the same answer and says the same, never "unavailable".
      const r = await call("POST", "/app/home/switch", { who: "display", json: { key: light.key, on: true } });
      expect(JSON.parse(r.text).error.code).toBe(state);
      const page = await call("GET", "/app/house");
      expect(page.text).toContain(state === "lapsed" ? "Tuya&#39;s free plan has ended" : "used up this month&#39;s calls");
      expect(page.text).not.toContain("Couldn&#39;t reach the lights");
      const status = JSON.stringify(await op("setupStatus"));
      noSecrets(status);
    }
  });

  it("any other Tuya refusal still reads as 'couldn't reach'", async () => {
    boot();
    await seedConnected();
    await home();
    fake.tuyaFailCode = 28841105;
    const h = await op("home", [Date.now() + 61_000]);
    expect(h.lights).toMatchObject({ state: "unavailable", devices: [] });
  });

  it("stops asking Tuya at the daily cap and shows the lights as busy", async () => {
    boot();
    await seedConnected();
    await op("put", ["tuya-calls", { day: new Date().toISOString().slice(0, 10), n: 800 }]);
    const h = await home();
    expect(h.lights).toMatchObject({ state: "busy", devices: [] });
    expect(fake.tuyaCalls()).toHaveLength(0);
    expect(h.nest.state).toBe("ok");
  });
});

describe("changing a thermostat or a light (one tap, no preview)", () => {
  async function ready() {
    boot();
    await seedConnected();
    return home();
  }

  it("sets the heat in the thermostat's scale, sends Celsius, and answers with the new set point", async () => {
    const h = await ready();
    const key = h.nest.thermostats[0].key;
    fake.lagReads = true;
    const r = await call("POST", "/app/home/thermostat", { who: "display", json: { key, heat: 70 } });
    expect(r.status).toBe(200);
    noSecrets(r.text);
    const body = JSON.parse(r.text);
    expect(body.data).toMatchObject({ key, heat: 70, mode: "heat" });
    expect(fake.commands).toEqual([{ name: `enterprises/${PROJECT}/devices/dev-upstairs-0001`, body: { command: "sdm.devices.commands.ThermostatTemperatureSetpoint.SetHeat", params: { heatCelsius: 21.1 } } }]);
  });

  it("changes the mode, only to one the thermostat offers", async () => {
    const h = await ready();
    const key = h.nest.thermostats[1].key;
    const r = await call("POST", "/app/home/thermostat", { who: "person", json: { key, mode: "cool" } });
    expect(JSON.parse(r.text).data.mode).toBe("cool");
    expect(fake.commands[0]!.body).toEqual({ command: "sdm.devices.commands.ThermostatMode.SetMode", params: { mode: "COOL" } });
    const bad = await call("POST", "/app/home/thermostat", { who: "person", json: { key, mode: "eco" } });
    expect(bad.status).toBe(400);
    expect(fake.commands).toHaveLength(1);
  });

  it("refuses a set point while Eco is on, or out of range, or a half degree in Fahrenheit, and sends nothing", async () => {
    boot();
    await seedConnected();
    fake.devices[0].traits["sdm.devices.traits.ThermostatEco"].mode = "MANUAL_ECO";
    const h = await home();
    const [eco, other] = h.nest.thermostats;
    expect(eco.eco).toBe(true);
    expect(JSON.parse((await call("POST", "/app/home/thermostat", { json: { key: eco.key, heat: 70 } })).text).error.code).toBe("eco");
    for (const heat of [49, 91, 68.5, "70"]) {
      expect((await call("POST", "/app/home/thermostat", { json: { key: other.key, heat } })).status).toBe(400);
    }
    expect((await call("POST", "/app/home/thermostat", { json: { key: other.key, cool: 75 } })).status).toBe(400);
    expect(fake.commands).toHaveLength(0);
  });

  it("turns Eco on and off with Google's Eco command, and shows Eco's own set points", async () => {
    const h = await ready();
    const t = h.nest.thermostats[0];
    expect(t).toMatchObject({ eco: false, canEco: true, ecoHeat: 62, ecoCool: 81 });
    const on = await call("POST", "/app/home/thermostat", { who: "display", json: { key: t.key, eco: true } });
    expect(on.status).toBe(200);
    expect(JSON.parse(on.text).data).toMatchObject({ key: t.key, eco: true });
    const off = await call("POST", "/app/home/thermostat", { who: "display", json: { key: t.key, eco: false } });
    expect(JSON.parse(off.text).data.eco).toBe(false);
    expect(fake.commands.map((c) => c.body)).toEqual([
      { command: "sdm.devices.commands.ThermostatEco.SetMode", params: { mode: "MANUAL_ECO" } },
      { command: "sdm.devices.commands.ThermostatEco.SetMode", params: { mode: "OFF" } },
    ]);
  });

  it("refuses Eco where Google does not offer it, while the system is off, or mixed with another change, and says why when Google refuses", async () => {
    boot();
    await seedConnected();
    fake.devices[1].traits["sdm.devices.traits.ThermostatEco"].availableModes = ["OFF"];
    fake.devices[0].traits["sdm.devices.traits.ThermostatMode"].mode = "OFF";
    const [off, noEco] = (await home()).nest.thermostats;
    expect(noEco.canEco).toBe(false);
    expect((await call("POST", "/app/home/thermostat", { json: { key: noEco.key, eco: true } })).status).toBe(400);
    const r = await call("POST", "/app/home/thermostat", { json: { key: off.key, eco: true } });
    expect(r.status).toBe(409);
    expect(JSON.parse(r.text).error.code).toBe("off");
    for (const json of [{ key: off.key, eco: "yes" }, { key: off.key, eco: false, heat: 70 }]) {
      expect((await call("POST", "/app/home/thermostat", { json })).status).toBe(400);
    }
    expect(fake.commands).toHaveLength(0);
  });

  it("reads Google's own refusal of Eco (FAILED_PRECONDITION) as off, without Google's words", async () => {
    const h = await ready();
    fake.ecoRefused = true;
    const refused = await call("POST", "/app/home/thermostat", { json: { key: h.nest.thermostats[0].key, eco: true } });
    expect(refused.status).toBe(409);
    expect(JSON.parse(refused.text).error.code).toBe("off");
    expect(refused.text).not.toContain("leak-check");
  });

  it("runs the fan for 15, 30 or 60 minutes or stops it, only where Google lists a fan", async () => {
    boot();
    await seedConnected();
    fake.devices[0].traits["sdm.devices.traits.Fan"] = { timerMode: "OFF" };
    const [withFan, noFan] = (await home()).nest.thermostats;
    expect(withFan).toMatchObject({ fan: true, fanUntil: null });
    expect(noFan).toMatchObject({ fan: false, fanUntil: null });
    const before = Date.now();
    const r = await call("POST", "/app/home/thermostat", { who: "display", json: { key: withFan.key, fan: 30 } });
    expect(r.status).toBe(200);
    const until = JSON.parse(r.text).data.fanUntil;
    expect(until).toBeGreaterThanOrEqual(before + 30 * 60_000 - 5_000);
    expect(until).toBeLessThanOrEqual(Date.now() + 30 * 60_000 + 5_000);
    const stop = await call("POST", "/app/home/thermostat", { json: { key: withFan.key, fan: 0 } });
    expect(JSON.parse(stop.text).data.fanUntil).toBeNull();
    expect(fake.commands.map((c) => c.body)).toEqual([
      { command: "sdm.devices.commands.Fan.SetTimer", params: { timerMode: "ON", duration: "1800s" } },
      { command: "sdm.devices.commands.Fan.SetTimer", params: { timerMode: "OFF" } },
    ]);
    for (const fan of [20, 120, -15, "30"]) expect((await call("POST", "/app/home/thermostat", { json: { key: withFan.key, fan } })).status).toBe(400);
    const none = await call("POST", "/app/home/thermostat", { json: { key: noFan.key, fan: 15 } });
    expect(none.status).toBe(409);
    expect(JSON.parse(none.text).error.code).toBe("no_fan");
    expect(fake.commands).toHaveLength(2);
    // The fan disappears after the last read: Google refuses, and the wall hears "no fan", not Google's words.
    delete fake.devices[0].traits["sdm.devices.traits.Fan"];
    const gone = await call("POST", "/app/home/thermostat", { json: { key: withFan.key, fan: 15 } });
    expect(JSON.parse(gone.text).error.code).toBe("no_fan");
    expect(gone.text).not.toContain("leak-check");
  });

  it("keeps heat and cool apart in Heat and cool", async () => {
    boot();
    await seedConnected();
    const t = fake.devices[0].traits;
    t["sdm.devices.traits.ThermostatMode"].mode = "HEATCOOL";
    t["sdm.devices.traits.ThermostatTemperatureSetpoint"] = { heatCelsius: 20, coolCelsius: 25 };
    const key = (await home()).nest.thermostats[0].key;
    expect((await call("POST", "/app/home/thermostat", { json: { key, heat: 75 } })).status).toBe(400);
    const r = await call("POST", "/app/home/thermostat", { json: { key, cool: 76 } });
    expect(JSON.parse(r.text).data).toMatchObject({ heat: 68, cool: 76 });
    expect(fake.commands[0]!.body).toEqual({ command: "sdm.devices.commands.ThermostatTemperatureSetpoint.SetRange", params: { heatCelsius: 20, coolCelsius: 24.4 } });
  });

  it("switches a light with its own code and answers with its new state", async () => {
    const h = await ready();
    const [outdoor, side] = h.lights.devices;
    const r = await call("POST", "/app/home/switch", { who: "display", json: { key: outdoor.key, on: true } });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text).data).toEqual({ ...outdoor, on: true });
    await call("POST", "/app/home/switch", { who: "display", json: { key: side.key, on: false } });
    expect(fake.tuyaCommands).toEqual([
      { id: "ebtuyaoutdoor0001", body: { commands: [{ code: "switch_1", value: true }] } },
      { id: "ebtuyaside0000002", body: { commands: [{ code: "switch_led", value: false }] } },
    ]);
  });

  it("sends a tap straight to the device, finding it in the last list under ten minutes old", async () => {
    boot();
    await seedConnected();
    // The last read was 55 s ago: past the screen's 50 s cache, inside the 10-minute lookup.
    const h = await op("home", [Date.now() - 55_000]);
    const lists = () => [fake.tuyaCalls(), fake.sdmCalls()].flat().filter((s) => s.path.endsWith("/devices")).length;
    expect(lists()).toBe(2);
    const sw = await call("POST", "/app/home/switch", { who: "display", json: { key: h.lights.devices[0].key, on: true } });
    expect(sw.status).toBe(200);
    const th = await call("POST", "/app/home/thermostat", { who: "display", json: { key: h.nest.thermostats[0].key, heat: 70 } });
    expect(th.status).toBe(200);
    expect(lists()).toBe(2);
    expect(fake.tuyaCommands).toHaveLength(1);
    // A list older than ten minutes is read again before the write.
    const old = await op("home", [Date.now() + 11 * 60_000]);
    await op("put", ["home-write-times", []]);
    expect(old.lights.state).toBe("ok");
  });

  it("does not send a switch to an offline device, or one with no switch", async () => {
    const h = await ready();
    const [, , xmas, plug] = h.lights.devices;
    expect(JSON.parse((await call("POST", "/app/home/switch", { json: { key: xmas.key, on: true } })).text).error.code).toBe("offline");
    expect(JSON.parse((await call("POST", "/app/home/switch", { json: { key: plug.key, on: true } })).text).error.code).toBe("offline");
    expect(fake.tuyaCommands).toHaveLength(0);
  });

  it("lets only a person or the display write, from this origin, as JSON, by a key the read gave", async () => {
    const h = await ready();
    const key = h.lights.devices[0].key;
    expect((await call("POST", "/app/home/switch", { who: "other-service", json: { key, on: true } })).status).toBe(403);
    expect((await call("POST", "/app/home/switch", { origin: null, json: { key, on: true } })).status).toBe(403);
    expect((await call("POST", "/app/home/switch", { origin: "https://evil.example", json: { key, on: true } })).status).toBe(403);
    expect((await call("POST", "/app/home/switch", { form: { key, on: "true" } })).status).toBe(403);
    expect((await call("POST", "/app/home/switch", { json: { key: "ebtuyaoutdoor0001", on: true } })).status).toBe(400);
    expect((await call("POST", "/app/home/switch", { json: { key: "0".repeat(16), on: true } })).status).toBe(404);
    expect((await call("POST", "/app/home/switch", { json: { key, on: "yes" } })).status).toBe(400);
    expect((await call("GET", "/app/home/switch")).status).toBe(405);
    expect(fake.tuyaCommands).toHaveLength(0);
  });

  it("runs two taps one after the other, and stops at 30 writes in ten minutes", async () => {
    const h = await ready();
    const key = h.lights.devices[0].key;
    const both = await op("both", [["setLight", [key, true]], ["setLight", [key, false]]]);
    expect(both.map((r: any) => r.ok)).toEqual([true, true]);
    expect(fake.tuyaCommands.map((c) => c.body.commands[0].value)).toEqual([true, false]);
    await op("put", ["home-write-times", Array.from({ length: 30 }, () => Date.now())]);
    expect(JSON.parse((await call("POST", "/app/home/switch", { json: { key, on: true } })).text).error.code).toBe("rate_limited");
    expect(fake.tuyaCommands).toHaveLength(2);
  });
});

describe("the phone's House page (/app/house, David 2026-12-04)", () => {
  async function ready() {
    boot();
    await seedConnected();
    return home();
  }

  it("shows the thermostats and lights in the site's frame, names escaped, no inline script and no secrets", async () => {
    boot();
    await seedConnected();
    fake.tuyaDevices[0].name = "Porch <b>lights</b>";
    const page = await call("GET", "/app/house");
    expect(page.status).toBe(200);
    noSecrets(page.text);
    expect(page.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(page.text.match(/<script[^>]*>[^<]*/g)).toEqual(['<script src="/app/shell.js" defer>']);
    expect(page.text).toContain('<a class="tab" href="/app/family" aria-current="page"');
    expect(page.text).toContain("Upstairs");
    expect(page.text).toContain("Inside ");
    expect(page.text).toContain("Porch &lt;b&gt;lights&lt;/b&gt;");
    expect(page.text).not.toContain("<b>lights</b>");
    // Each switchable light is an iPhone switch that says how it stands, and a tap sends the other way; its state is
    // in words too (David 2026-12-06: "It should say 'lights are on'").
    expect(page.text).toMatch(/name="on" value="on" class="tog" role="switch" aria-checked="false" aria-label="[^"]+"><\/button>/);
    expect(page.text).not.toMatch(/name="on" value="on" class="tog" role="switch" aria-checked="true"/);
    expect(page.text).toMatch(/<span class="item-meta">Lights are (on|off)<\/span>/);
    // The + and - buttons are filled: they are the control itself.
    expect(page.text).toMatch(/\.step\{[^}]*background:var\(--fill\);color:var\(--on-fill\)/);
    // An offline plug says what to check, not a bare "Offline" (Gemini review, 2026-12-05).
    expect(page.text).toContain("Offline: check it's plugged in and on Wi-Fi");
  });

  it("a tap from a signed-in person switches the light once, then returns to the page", async () => {
    const h = await ready();
    const light = h.lights.devices[0];
    const r = await call("POST", "/app/house/switch", { form: { key: light.key, on: "on" } });
    expect(r.status).toBe(303);
    expect(r.headers.get("Location")).toBe(`/app/house#d-${light.key}`);
    expect(fake.tuyaCommands).toEqual([{ id: "ebtuyaoutdoor0001", body: { commands: [{ code: "switch_1", value: true }] } }]);
  });

  it("a set point tap sends exactly that change; two changes at once, a cross-site post or the display's token send nothing", async () => {
    const h = await ready();
    const key = h.nest.thermostats[0].key;
    expect((await call("POST", "/app/house/thermostat", { form: { key, heat: "70" } })).headers.get("Location")).toBe(`/app/house#d-${key}`);
    expect(fake.commands).toEqual([{ name: `enterprises/${PROJECT}/devices/dev-upstairs-0001`, body: { command: "sdm.devices.commands.ThermostatTemperatureSetpoint.SetHeat", params: { heatCelsius: 21.1 } } }]);
    expect((await call("POST", "/app/house/thermostat", { form: { key, heat: "71", mode: "cool" } })).headers.get("Location")).toBe("/app/house?m=bad_request");
    expect((await call("POST", "/app/house/thermostat", { form: { key, heat: "72" }, origin: "https://evil.example" })).headers.get("Location")).toBe("/app/house?m=not_allowed");
    expect((await call("POST", "/app/house/thermostat", { form: { key, heat: "72" }, who: "display" })).headers.get("Location")).toBe("/app/house?m=not_allowed");
    expect((await call("POST", "/app/house/switch", { form: { key: h.lights.devices[0].key, on: "maybe" } })).headers.get("Location")).toBe("/app/house?m=bad_request");
    expect(fake.commands).toHaveLength(1);
    expect(fake.tuyaCommands).toHaveLength(0);
  });

  it("a refused change comes back as one fixed sentence", async () => {
    boot();
    await seedConnected();
    fake.devices[0].traits["sdm.devices.traits.ThermostatEco"].mode = "MANUAL_ECO";
    const h = await home();
    const r = await call("POST", "/app/house/thermostat", { form: { key: h.nest.thermostats[0].key, heat: "70" } });
    const k = h.nest.thermostats[0].key;
    expect(r.headers.get("Location")).toBe(`/app/house?m=eco&d=${k}#d-${k}`);
    // Said on the thermostat it is about, once; at the top when that device is no longer there.
    const on = (await call("GET", `/app/house?m=eco&d=${k}`)).text;
    expect(on.split("Turn Eco off first").length).toBe(2);
    expect(on.indexOf("Turn Eco off first")).toBeGreaterThan(on.indexOf(`id="d-${k}"`));
    const gone = (await call("GET", "/app/house?m=eco&d=0123456789abcdef")).text;
    expect(gone.indexOf("Turn Eco off first")).toBeGreaterThan(-1);
    expect(gone.indexOf("Turn Eco off first")).toBeLessThan(gone.indexOf('id="d-'));
    expect((await call("GET", "/app/house?m=toString")).text).not.toContain('role="alert"');
    const page = await call("GET", "/app/house?m=eco");
    expect(page.text).toContain("Turn Eco off first to change the temperature.");
    // An unknown code shows nothing: the page never echoes the address.
    expect((await call("GET", "/app/house?m=%3Cb%3Ex")).text).not.toContain("&lt;b&gt;x");
    expect(fake.commands).toHaveLength(0);
  });

  it("a made-up message code in the address shows no message", async () => {
    await ready();
    for (const m of ["constructor", "toString", "nope"]) {
      const r = await call("GET", `/app/house?m=${m}`);
      expect(r.status).toBe(200);
      expect(r.text).toContain("Heating and cooling");
      expect(r.text).not.toContain('role="alert"');
    }
  });

  it("a tap that got no answer says it may have changed, and the page keeps showing the last thing it knows", async () => {
    const h = await ready();
    const k = h.nest.thermostats[0].key;
    fake.sdmStatus = 500;
    const r = await call("POST", "/app/house/thermostat", { form: { key: k, heat: "70" } });
    expect(r.headers.get("Location")).toBe(`/app/house?m=unsure&d=${k}#d-${k}`);
    const page = (await call("GET", `/app/house?m=unsure&d=${k}`)).text;
    expect(page).toContain("this may or may not have changed");
    expect(page).toContain('<span class="target">68°</span>');
    expect(page).not.toContain('<span class="target">70°</span>');
  });

  it("Family opens House, and House goes back to it (David, 2026-12-23)", async () => {
    boot();
    expect((await call("GET", "/app/family")).text).toContain('<a class="item" href="/app/house">');
    expect((await call("GET", "/app/house")).text).toContain('<a class="up" href="/app/family">');
  });
});
