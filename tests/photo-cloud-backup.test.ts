/**
 * The Pi's side of the cloud backup (src/photo-cloud-backup.ts). The end-to-end tests run the real Pi code against
 * the real Worker in workerd with Miniflare's local R2 bucket; a small stand-in for Cloudflare Access turns the
 * service-token headers into the signed assertion the Worker checks, the way Access does at the edge. No real bucket,
 * Worker or token is involved.
 */
import { webcrypto } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { WorkerAccess } from "../src/config.js";
import { cloudBackupUploads, restoreFromCloud } from "../src/photo-cloud-backup.js";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";

const AUD = "test-audience-tag";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const SECRET = "test-display-secret-leak-check";
const ACCESS: WorkerAccess = { baseUrl: "https://mantel.example.com", clientId: DISPLAY_ID, clientSecret: SECRET };
const UP1 = "upload-20261129-135620-50f047.jpg";
const UP2 = "upload-20261130-080102-aaaaaa.jpg";
const USB = "usb-20261201-193000-bbbbbb.jpg";
const jpeg = (fill: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, fill, fill, fill, 0xff, 0xd9]);

let built: Built;
let mf: Miniflare | undefined;
let keys: { privateKey: webcrypto.CryptoKey; jwk: Record<string, unknown> };
let root: string;
let cache: string;
/** Every request the Pi made: method, URL, and whether the token went in the two headers. */
let seen: { method: string; url: string; headersOk: boolean; redirect: string | undefined }[];
const b64url = (data: Uint8Array | string): string => Buffer.from(data).toString("base64url");

beforeAll(async () => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
  const pair = await webcrypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = (await webcrypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;
  keys = { privateKey: pair.privateKey, jwk: { ...jwk, kid: "test-key-1", alg: "RS256", use: "sig" } };
}, 120_000);

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "cloud-"));
  cache = path.join(root, "cache");
  await mkdir(path.join(cache, ".thumbs"), { recursive: true });
  seen = [];
});
afterEach(async () => {
  await mf?.dispose();
  mf = undefined;
  await rm(root, { recursive: true, force: true });
});

async function displayAssertion(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, sub: "", common_name: DISPLAY_ID }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

function boot(withBucket = true): void {
  const sky = new FakeSkylight();
  sky.accessKeys = { keys: [keys.jwk] };
  mf = start(built, {
    fake: sky,
    bindings: { ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: DISPLAY_ID },
    sessionClass: "TestSession",
    ...(withBucket ? { r2Buckets: ["PHOTO_BACKUP"] } : {}),
  });
}

/** Cloudflare Access in front of the Worker: right token headers in, a signed assertion on; anything else refused. */
const viaAccess: typeof fetch = async (input, init) => {
  const h = new Headers(init?.headers);
  const headersOk = h.get("CF-Access-Client-Id") === DISPLAY_ID && h.get("CF-Access-Client-Secret") === SECRET;
  seen.push({ method: init?.method ?? "GET", url: String(input), headersOk, redirect: init?.redirect });
  if (!headersOk) return new Response(null, { status: 302, headers: { Location: `https://${ACCESS_HOST}/login` } });
  const out = new Headers({ "Cf-Access-Jwt-Assertion": await displayAssertion() });
  const type = h.get("Content-Type");
  if (type) out.set("Content-Type", type);
  const body = init?.body as Uint8Array | undefined;
  if (body) out.set("Content-Length", String(body.byteLength));
  const url = new URL(String(input));
  const res = await mf!.dispatchFetch(`http://mantel.test${url.pathname}`, { method: init?.method, headers: out, body, redirect: "manual" });
  return new Response(await res.arrayBuffer(), { status: res.status, headers: Object.fromEntries(res.headers) });
};

async function put(name: string, bytes: Uint8Array | string, when = 1_700_000_000) {
  const full = path.join(cache, name);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, bytes);
  await utimes(full, when, when);
}

async function inBucket(): Promise<Record<string, number[]>> {
  const bucket = await mf!.getR2Bucket("PHOTO_BACKUP");
  const out: Record<string, number[]> = {};
  for (const o of (await bucket.list()).objects) out[o.key] = [...new Uint8Array(await (await bucket.get(o.key))!.arrayBuffer())];
  return out;
}
const photosIn = async () => Object.fromEntries(Object.entries(await inBucket()).filter(([k]) => k.startsWith("photos/")));

describe("cloud backup, Pi to Worker to R2", () => {
  it("sends phone uploads and USB imports once, and nothing else", async () => {
    boot();
    await put(UP1, jpeg(1));
    await put(UP2, jpeg(2));
    await put(USB, jpeg(3));
    await put("IMG_0001.HEIC.jpg", jpeg(4)); // a NAS photo: its home is the NAS
    await put(`trip/${UP1}`, jpeg(5)); // a NAS folder, not an upload
    await put(`.thumbs/${UP1}`, jpeg(6));
    await put(".tmp-abcdef.jpg", jpeg(7));
    await put("upload-photo.jpg", jpeg(8)); // not a name the Pi makes
    const first = await cloudBackupUploads({ access: ACCESS, cache, fetch: viaAccess });
    expect(first).toMatchObject({ outcome: "done", sent: 3, skipped: 0, failed: 0, deferred: 0 });
    expect(await photosIn()).toEqual({ [`photos/${UP1}`]: [...jpeg(1)], [`photos/${UP2}`]: [...jpeg(2)], [`photos/${USB}`]: [...jpeg(3)] });

    seen = [];
    const second = await cloudBackupUploads({ access: ACCESS, cache, fetch: viaAccess });
    expect(second).toMatchObject({ sent: 0, skipped: 3, failed: 0 });
    // One list, no uploads: a photo already in the cloud is never sent again.
    expect(seen.map((s) => s.method)).toEqual(["GET"]);
  });

  it("keeps the cloud copy of a photo deleted on the wall, even when the Pi's photo comes back different", async () => {
    boot();
    await put(UP1, jpeg(1));
    await cloudBackupUploads({ access: ACCESS, cache, fetch: viaAccess });
    await unlink(path.join(cache, UP1));
    expect(await cloudBackupUploads({ access: ACCESS, cache, fetch: viaAccess })).toMatchObject({ sent: 0, failed: 0 });
    await put(UP1, jpeg(9));
    await cloudBackupUploads({ access: ACCESS, cache, fetch: viaAccess });
    expect(await photosIn()).toEqual({ [`photos/${UP1}`]: [...jpeg(1)] });
  });

  it("sends the token only in the two Access headers, to the one host, never following a redirect", async () => {
    boot();
    await put(UP1, jpeg(1));
    const logs: string[] = [];
    await cloudBackupUploads({ access: ACCESS, cache, fetch: viaAccess, log: (m) => logs.push(m) });
    expect(seen.length).toBe(2);
    for (const s of seen) {
      expect(s.headersOk).toBe(true);
      expect(new URL(s.url).host).toBe("mantel.example.com");
      expect(s.url).not.toContain(SECRET);
      expect(s.redirect).toBe("manual");
    }
    expect(logs.join("\n")).not.toMatch(new RegExp(`${SECRET}|mantel\\.example\\.com|${DISPLAY_ID}`));
  });

  it("with a refused token, stops at the list and sends nothing", async () => {
    boot();
    await put(UP1, jpeg(1));
    const logs: string[] = [];
    const r = await cloudBackupUploads({ access: { ...ACCESS, clientSecret: "test-wrong-secret" }, cache, fetch: viaAccess, log: (m) => logs.push(m) });
    expect(r.outcome).toBe("access-denied");
    expect(seen.map((s) => s.method)).toEqual(["GET"]);
    expect(await photosIn()).toEqual({});
    expect(logs).toEqual(["cloud backup not written: the Worker refused the wall's token"]);
  });

  it("with no bucket on the Worker, says so and sends nothing", async () => {
    boot(false);
    await put(UP1, jpeg(1));
    const logs: string[] = [];
    const r = await cloudBackupUploads({ access: ACCESS, cache, fetch: viaAccess, log: (m) => logs.push(m) });
    expect(r.outcome).toBe("not-set-up");
    expect(seen.map((s) => s.method)).toEqual(["GET"]);
    expect(logs).toEqual(["cloud backup not written: the Worker has no backup bucket"]);
  });

  it("with the Worker out of reach, changes nothing and does not throw", async () => {
    await put(UP1, jpeg(1));
    const down: typeof fetch = async () => {
      throw new TypeError("fetch failed");
    };
    const r = await cloudBackupUploads({ access: ACCESS, cache, fetch: down });
    expect(r).toMatchObject({ outcome: "unavailable", sent: 0, failed: 0 });
  });

  it("checks in every run, even with nothing to send, and sends nothing", async () => {
    boot();
    await put("IMG_0001.HEIC.jpg", jpeg(4));
    const r = await cloudBackupUploads({ access: ACCESS, cache, fetch: viaAccess });
    expect(r).toMatchObject({ outcome: "done", sent: 0 });
    expect(seen.map((s) => s.method)).toEqual(["GET"]);
    expect(await inBucket()).toHaveProperty(["settings/wall-check.json"]);
  });

  it("turned off on Set up: sends nothing, keeps what is stored, and a restore still works", async () => {
    boot();
    await put(UP1, jpeg(1));
    await cloudBackupUploads({ access: ACCESS, cache, fetch: viaAccess });
    await (await mf!.getR2Bucket("PHOTO_BACKUP")).put("settings/backup.json", JSON.stringify({ on: false }));
    await put(UP2, jpeg(2));
    const logs: string[] = [];
    const r = await cloudBackupUploads({ access: ACCESS, cache, fetch: viaAccess, log: (m) => logs.push(m) });
    expect(r).toMatchObject({ outcome: "turned-off", sent: 0, failed: 0 });
    expect(logs).toEqual(["cloud backup not written: it is turned off in Set up"]);
    // Stopped at the list: not one photo was offered.
    expect(seen.filter((x) => x.method === "PUT").length).toBe(1); // the first run's only
    expect(Object.keys(await inBucket()).filter((k) => k.startsWith("photos/"))).toEqual([`photos/${UP1}`]);
    await rm(path.join(cache, UP1));
    expect(await restoreFromCloud({ access: ACCESS, cache, fetch: viaAccess, copy: true })).toMatchObject({ restored: [UP1], failed: 0 });
  });

  it("stops when the backup is turned off between the list and a photo", async () => {
    boot();
    await put(UP1, jpeg(1));
    await put(UP2, jpeg(2));
    const switching: typeof fetch = async (input, init) => {
      if (init?.method === "PUT") await (await mf!.getR2Bucket("PHOTO_BACKUP")).put("settings/backup.json", JSON.stringify({ on: false }));
      return viaAccess(input, init);
    };
    const r = await cloudBackupUploads({ access: ACCESS, cache, fetch: switching });
    expect(r).toMatchObject({ outcome: "turned-off", sent: 0 });
    expect(seen.filter((s) => s.method === "PUT").length).toBe(1);
  });

  it("sends at most the run's limit and leaves the rest for the next run", async () => {
    boot();
    await put(UP1, jpeg(1));
    await put(UP2, jpeg(2));
    await put(USB, jpeg(3));
    expect(await cloudBackupUploads({ access: ACCESS, cache, fetch: viaAccess, maxPerRun: 2 })).toMatchObject({ sent: 2, deferred: 1 });
    expect(await cloudBackupUploads({ access: ACCESS, cache, fetch: viaAccess, maxPerRun: 2 })).toMatchObject({ sent: 1, skipped: 2, deferred: 0 });
    expect(Object.keys(await photosIn()).length).toBe(3);
  });

  it("counts one failed photo and carries on with the others", async () => {
    boot();
    await put(UP1, jpeg(1));
    await put(UP2, jpeg(2));
    const flaky: typeof fetch = async (input, init) => {
      if (init?.method === "PUT" && String(input).endsWith(UP1)) throw new TypeError("connection reset");
      return viaAccess(input, init);
    };
    expect(await cloudBackupUploads({ access: ACCESS, cache, fetch: flaky })).toMatchObject({ sent: 1, failed: 1 });
    expect(Object.keys(await photosIn())).toEqual([`photos/${UP2}`]);
  });
});

describe("restore from the cloud copy", () => {
  async function seedBucket(): Promise<void> {
    await put(UP1, jpeg(1));
    await put(USB, jpeg(3));
    await cloudBackupUploads({ access: ACCESS, cache, fetch: viaAccess });
    await rm(cache, { recursive: true, force: true });
    await mkdir(cache, { recursive: true });
  }

  it("lists first, then copies back with each photo dated from its name", async () => {
    boot();
    await seedBucket();
    const dry = await restoreFromCloud({ access: ACCESS, cache, fetch: viaAccess, copy: false });
    expect(dry).toMatchObject({ outcome: "done", restored: [UP1, USB], present: 0, failed: 0 });
    expect(await readdir(cache)).toEqual([]);

    const done = await restoreFromCloud({ access: ACCESS, cache, fetch: viaAccess, copy: true });
    expect(done).toMatchObject({ restored: [UP1, USB], failed: 0 });
    expect((await readdir(cache)).sort()).toEqual([UP1, USB]);
    expect([...(await readFile(path.join(cache, UP1)))]).toEqual([...jpeg(1)]);
    // upload-20261129-135620-… is Nov 29 2026, 1:56:20 PM in the Pi's own time.
    expect((await stat(path.join(cache, UP1))).mtime.getTime()).toBe(new Date(2026, 10, 29, 13, 56, 20).getTime());
  });

  it("never overwrites a photo the Pi already has", async () => {
    boot();
    await seedBucket();
    await put(UP1, jpeg(7));
    const r = await restoreFromCloud({ access: ACCESS, cache, fetch: viaAccess, copy: true });
    expect(r).toMatchObject({ restored: [USB], present: 1 });
    expect([...(await readFile(path.join(cache, UP1)))]).toEqual([...jpeg(7)]);
  });

  it("drops a cut-off download and leaves no file, not even a temporary one", async () => {
    boot();
    await seedBucket();
    const cut: typeof fetch = async (input, init) => {
      const res = await viaAccess(input, init);
      if (init?.method !== "GET" || !String(input).endsWith(UP1)) return res;
      const bytes = new Uint8Array(await res.arrayBuffer());
      return new Response(bytes.slice(0, bytes.length - 2), { status: 200 });
    };
    const r = await restoreFromCloud({ access: ACCESS, cache, fetch: cut, copy: true });
    expect(r).toMatchObject({ restored: [USB], failed: 1 });
    expect(await readdir(cache)).toEqual([USB]);
  });
});
