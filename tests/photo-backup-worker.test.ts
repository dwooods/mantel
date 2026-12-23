/**
 * The Worker's off-site photo backup (worker/photo-backup.ts). Runs in workerd with a local R2 bucket (Miniflare's)
 * and a fake Cloudflare Access; nothing here touches a real bucket.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";

const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const BINDINGS = { ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: DISPLAY_ID };
const NAME = "upload-20261129-135620-50f047.jpg";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

let built: Built;
let mf: Miniflare | undefined;
let keys: { privateKey: webcrypto.CryptoKey; jwk: Record<string, unknown> };
const b64url = (data: Uint8Array | string): string => Buffer.from(data).toString("base64url");

beforeAll(async () => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
  const pair = await webcrypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = (await webcrypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;
  keys = { privateKey: pair.privateKey, jwk: { ...jwk, kid: "test-key-1", alg: "RS256", use: "sig" } };
}, 120_000);

afterEach(async () => {
  await mf?.dispose();
  mf = undefined;
});

type Who = "person" | "display" | "other-service";
async function accessToken(who: Who): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const claims = who === "person" ? { sub: "person-1" } : { sub: "", common_name: who === "display" ? DISPLAY_ID : "ffffffffffffffffffffffffffffffff.access" };
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...claims }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

function boot(withBucket = true): void {
  const sky = new FakeSkylight();
  sky.accessKeys = { keys: [keys.jwk] };
  mf = start(built, { fake: sky, bindings: BINDINGS, sessionClass: "TestSession", ...(withBucket ? { r2Buckets: ["PHOTO_BACKUP"] } : {}) });
}

async function call(method: string, path: string, opts: { who?: Who; body?: Uint8Array } = {}) {
  const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": await accessToken(opts.who ?? "display") };
  if (opts.body) headers["Content-Length"] = String(opts.body.byteLength);
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { method, headers, body: opts.body, redirect: "manual" });
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, bytes, text: new TextDecoder().decode(bytes) };
}

async function stored(): Promise<Record<string, number[]>> {
  const bucket = await mf!.getR2Bucket("PHOTO_BACKUP");
  const out: Record<string, number[]> = {};
  // Without the kept sum of what is stored (worker/photo-storage.ts).
  for (const o of (await bucket.list()).objects) if (o.key !== "settings/usage.json") out[o.key] = [...new Uint8Array(await (await bucket.get(o.key))!.arrayBuffer())];
  return out;
}

describe("/app/photo-backup", () => {
  it("stores a photo from the wall, lists it and gives it back", async () => {
    boot();
    const put = await call("PUT", `/app/photo-backup/${NAME}`, { body: JPEG });
    expect(put.status, put.text).toBe(201);
    expect(await stored()).toEqual({ [`photos/${NAME}`]: [...JPEG] });
    const list = await call("GET", "/app/photo-backup");
    expect(JSON.parse(list.text)).toEqual({ names: [NAME], thumbs: [], on: true });
    const got = await call("GET", `/app/photo-backup/${NAME}`);
    expect(got.status).toBe(200);
    expect([...got.bytes]).toEqual([...JPEG]);
  });

  it("never replaces a stored photo: a second PUT with other bytes changes nothing", async () => {
    boot();
    expect((await call("PUT", `/app/photo-backup/${NAME}`, { body: JPEG })).status).toBe(201);
    const other = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 9, 9]);
    const again = await call("PUT", `/app/photo-backup/${NAME}`, { body: other });
    expect(again.status).toBe(200);
    expect(JSON.parse(again.text)).toEqual({ stored: false });
    expect(await stored()).toEqual({ [`photos/${NAME}`]: [...JPEG] });
  });

  it("has no way to delete", async () => {
    boot();
    await call("PUT", `/app/photo-backup/${NAME}`, { body: JPEG });
    expect((await call("DELETE", `/app/photo-backup/${NAME}`)).status).toBe(405);
    expect((await call("DELETE", "/app/photo-backup")).status).toBe(405);
    expect(Object.keys(await stored())).toEqual([`photos/${NAME}`]);
  });

  it("answers only the wall's service token", async () => {
    boot();
    for (const who of ["person", "other-service"] as const) {
      expect((await call("PUT", `/app/photo-backup/${NAME}`, { who, body: JPEG })).status).toBe(403);
      expect((await call("GET", "/app/photo-backup", { who })).status).toBe(403);
      expect((await call("GET", `/app/photo-backup/${NAME}`, { who })).status).toBe(403);
    }
    expect(await stored()).toEqual({});
    const none = await mf!.dispatchFetch(`${ORIGIN}/app/photo-backup`, { redirect: "manual" });
    expect(none.status).not.toBe(200);
  });

  it("takes only names the Pi makes and only JPEG bytes", async () => {
    boot();
    for (const bad of ["IMG_0001.jpg", "upload-20261129-135620-50f047.png", "upload-20261129-135620-50F047.jpg", "x/upload-20261129-135620-50f047.jpg", "..%2Fupload-20261129-135620-50f047.jpg", "usb-2026112-135620-50f047.jpg"]) {
      expect((await call("PUT", `/app/photo-backup/${bad}`, { body: JPEG })).status, bad).toBe(404);
    }
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]);
    expect((await call("PUT", `/app/photo-backup/${NAME}`, { body: png })).status).toBe(415);
    expect(await stored()).toEqual({});
    expect((await call("PUT", `/app/photo-backup/usb-20261201-080000-abcdef.jpg`, { body: JPEG })).status).toBe(201);
  });

  it("refuses a photo over the size limit before storing anything", async () => {
    boot();
    const big = new Uint8Array(15 * 1024 * 1024 + 1);
    big.set([0xff, 0xd8, 0xff]);
    expect((await call("PUT", `/app/photo-backup/${NAME}`, { body: big })).status).toBe(413);
    expect(await stored()).toEqual({});
  });

  it("without a bucket bound, says it is not set up and stores nothing anywhere", async () => {
    boot(false);
    const r = await call("PUT", `/app/photo-backup/${NAME}`, { body: JPEG });
    expect(r.status).toBe(503);
    expect(JSON.parse(r.text)).toEqual({ error: "not_set_up" });
    expect((await call("GET", "/app/photo-backup")).status).toBe(503);
  });
});

describe("Set up's Photos tab", () => {
  const PERSON_ORIGIN = ORIGIN;
  async function person(method: string, path: string, form?: Record<string, string> | [string, string][], origin: string | null = PERSON_ORIGIN, who: Who = "person") {
    const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": await accessToken(who) };
    let body: string | undefined;
    if (form) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(form).toString();
    }
    if (origin) headers.Origin = origin;
    const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { method, headers, body, redirect: "manual" });
    return { status: res.status, location: res.headers.get("Location"), text: await res.text() };
  }
  const panel = (html: string) => html.slice(html.indexOf('aria-label="Photos"'));
  const switchSaved = async () => {
    const o = await (await mf!.getR2Bucket("PHOTO_BACKUP")).get("settings/backup.json");
    return o ? JSON.parse(await o.text()) : null;
  };

  it("shows how many photos are stored, the newest day and when the wall last checked in", async () => {
    boot();
    await call("PUT", `/app/photo-backup/${NAME}`, { body: JPEG });
    await call("PUT", `/app/photo-backup/usb-20261201-080000-abcdef.jpg`, { body: JPEG });
    let page = panel((await person("GET", "/app/setup?tab=photos")).text);
    expect(page).toContain("<dd>2</dd>");
    expect(page).toContain("Dec 1, 2026");
    expect(page).toContain("<dt>Wall last checked in</dt><dd>Not yet</dd>");
    expect(page).toMatch(/Needs attention\.<\/span> On, but the wall hasn&#39;t checked in yet|Needs attention\.<\/span> On, but the wall hasn't checked in yet/);
    await call("GET", "/app/photo-backup");
    page = panel((await person("GET", "/app/setup?tab=photos")).text);
    expect(page).toContain("<dt>Wall last checked in</dt><dd>just now</dd>");
    expect(page).toContain("Working.</span> On. 2 photos stored.");
  });

  it("says the wall needs looking at once it has missed a few hourly check-ins", async () => {
    boot();
    await (await mf!.getR2Bucket("PHOTO_BACKUP")).put("settings/wall-check.json", JSON.stringify({ at: Date.now() - 4 * 3_600_000 }));
    const page = panel((await person("GET", "/app/setup?tab=photos")).text);
    expect(page).toContain("Needs attention.</span> The wall last checked in 4 h ago. Check that it is on and online.");
    await (await mf!.getR2Bucket("PHOTO_BACKUP")).put("settings/wall-check.json", JSON.stringify({ at: Date.now() - 2 * 3_600_000 }));
    expect(panel((await person("GET", "/app/setup?tab=photos")).text)).toContain("Working.</span> On. 0 photos stored.");
  });

  it("turns new copies off and on again with one Save, and off refuses new photos but keeps the stored ones", async () => {
    boot();
    await call("PUT", `/app/photo-backup/${NAME}`, { body: JPEG });
    const off = await person("POST", "/app/setup/photo-backup", { on: "off" });
    expect(off.status).toBe(303);
    expect(off.location).toBe("/app/setup?tab=photos&m=photo_saved");
    expect(await switchSaved()).toEqual({ on: false });
    const shown = panel((await person("GET", off.location!)).text);
    expect(shown).toContain("Saved.");
    expect(shown).toMatch(/<input type="hidden" name="on" value="off"><div class="card"><label class="switch-row"><span>[^<]+<\/span><input type="checkbox" role="switch" class="tog" name="on" value="on"><\/label>/);

    const refused = await call("PUT", `/app/photo-backup/usb-20261201-080000-abcdef.jpg`, { body: JPEG });
    expect(refused.status).toBe(409);
    expect(JSON.parse((await call("GET", "/app/photo-backup")).text)).toEqual({ names: [NAME], thumbs: [], on: false });
    expect((await call("GET", `/app/photo-backup/${NAME}`)).status).toBe(200);

    // The form as a browser sends it with the switch on: the hidden Off, then On. The last one counts.
    expect((await person("POST", "/app/setup/photo-backup", [["on", "off"], ["on", "on"]])).status).toBe(303);
    expect(await switchSaved()).toEqual({ on: true });
    expect((await call("PUT", `/app/photo-backup/usb-20261201-080000-abcdef.jpg`, { body: JPEG })).status).toBe(201);
  });

  it("only a signed-in person, from Mantel's own page, with Off or On, can change it", async () => {
    boot();
    expect((await person("POST", "/app/setup/photo-backup", { on: "off" }, ORIGIN, "display")).status).toBe(403);
    expect((await person("POST", "/app/setup/photo-backup", { on: "off" }, "https://evil.example.com")).status).toBe(403);
    expect((await person("POST", "/app/setup/photo-backup", { on: "off" }, null)).status).toBe(403);
    expect((await person("POST", "/app/setup/photo-backup", { on: "maybe" })).status).toBe(400);
    expect(await switchSaved()).toBeNull();
    // A GET of the old-style address opens the tab.
    expect((await person("GET", "/app/setup/photo-backup")).location).toBe("/app/setup?tab=photos");
  });

  it("with no bucket, says so on the tab and as a not-set-up tile, and saving changes nothing", async () => {
    boot(false);
    const html = (await person("GET", "/app/setup?tab=photos")).text;
    expect(panel(html)).toContain("No backup storage is connected yet. Connecting it is a one-time step");
    expect(html).toMatch(/Photo backup: Not set up\. No backup storage is connected yet\./);
    // Family-facing words never name the Worker (design review fix 6).
    expect(panel(html)).not.toContain("Worker");
    expect((await person("POST", "/app/setup/photo-backup", { on: "off" })).status).toBe(503);
  });
});
