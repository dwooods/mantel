/**
 * Photos added on a phone, from anywhere (worker/photos.ts, worker/photos-page.ts, src/phone-photos.ts). The real
 * Worker in workerd with Miniflare's local R2 bucket, and the wall's real collector writing to a real folder; a stand-in
 * for Cloudflare Access turns the wall's token into the signed assertion. The converter is a stand-in too: the picture
 * work in the phone's browser is checked in Chrome (scripts/phone-photos-chrome.mjs).
 */
import { webcrypto } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cloudBackupUploads } from "../src/photo-cloud-backup.js";
import { fingerprint, PhotoLedger } from "../src/photo-ledger.js";
import { MAX_TRIES, PhonePhotos } from "../src/phone-photos.js";
import { PhotoAdder } from "../src/upload.js";
import { cleanJpeg } from "../worker/jpeg";
import { newPhotoName } from "../worker/photo-name";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";

const AUD = "test-audience-tag";
const ORIGIN = "https://mantel.example.com";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const SECRET = "test-display-secret-leak-check";
const ACCESS = { baseUrl: ORIGIN, clientId: DISPLAY_ID, clientSecret: SECRET };
const PLACE = "GPS 0.0001 0.0002";

let built: Built;
let mf: Miniflare;
let keys: { privateKey: webcrypto.CryptoKey; jwk: Record<string, unknown> };
let dir: string;
let calls: string[];
const b64url = (data: Uint8Array | string): string => Buffer.from(data).toString("base64url");
const text = (s: string): number[] => [...Buffer.from(s)];
const segment = (marker: number, body: number[]): number[] => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];

/** A JPEG in outline: right in every segment, no real picture. */
function jpeg(o: { fill?: number; width?: number; height?: number; exif?: boolean } = {}): Uint8Array<ArrayBuffer> {
  const { fill = 7, width = 1920, height = 1440 } = o;
  return new Uint8Array([
    0xff, 0xd8,
    ...segment(0xe0, [...text("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...(o.exif ? [...segment(0xe1, text(`Exif\0\0${PLACE}`)), ...segment(0xfe, text(PLACE)), ...segment(0xed, text(PLACE))] : []),
    ...segment(0xe2, text("ICC_PROFILE\0colour")),
    ...segment(0xc0, [8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0]),
    ...segment(0xda, [1, 1, 0, 0, 63, 0]),
    fill, fill, fill, 0xff, 0xd9,
  ]);
}
const print = (n: number): string => n.toString(16).padStart(64, "0");

beforeAll(async () => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
  const pair = await webcrypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = (await webcrypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;
  keys = { privateKey: pair.privateKey, jwk: { ...jwk, kid: "test-key-1", alg: "RS256", use: "sig" } };
}, 120_000);
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "phone-photos-"));
  calls = [];
  boot();
});
afterEach(async () => {
  await mf.dispose();
  await rm(dir, { recursive: true, force: true });
});

function boot(withBucket = true, more: Record<string, string> = {}): void {
  const sky = new FakeSkylight();
  sky.accessKeys = { keys: [keys.jwk] };
  mf = start(built, {
    fake: sky,
    bindings: { ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: DISPLAY_ID, SKYLIGHT_TIMEZONE: "America/Chicago", ...more },
    sessionClass: "TestSession",
    ...(withBucket ? { r2Buckets: ["PHOTO_BACKUP"] } : {}),
  });
}

async function assertion(who: "person" | "display"): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...(who === "person" ? { sub: "person-1" } : { sub: "", common_name: DISPLAY_ID }) }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

async function call(method: string, where: string, o: { who?: "person" | "display"; body?: Uint8Array | string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": await assertion(o.who ?? "person"), ...o.headers };
  if (o.body !== undefined) headers["Content-Length"] = String(Buffer.byteLength(o.body));
  const res = await mf.dispatchFetch(`${ORIGIN}${where}`, { method, headers, body: o.body, redirect: "manual" });
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, bytes, text: Buffer.from(bytes).toString("latin1") };
}

async function add(n: number, o: { photo?: Uint8Array<ArrayBuffer>; thumb?: Uint8Array<ArrayBuffer>; print?: string; origin?: string; who?: "person" | "display" } = {}) {
  const form = new FormData();
  form.append("print", o.print ?? print(n));
  form.append("size", "1234");
  form.append("photo", new Blob([o.photo ?? jpeg({ fill: n })]), "photo.jpg");
  form.append("thumb", new Blob([o.thumb ?? jpeg({ fill: n, width: 400, height: 300 })]), "thumb.jpg");
  const packed = new Response(form);
  const body = new Uint8Array(await packed.arrayBuffer());
  const r = await call("POST", "/app/photos/add", { who: o.who, body, headers: { Origin: o.origin ?? ORIGIN, "Content-Type": packed.headers.get("Content-Type")! } });
  return `${r.status} ${(JSON.parse(r.text) as { outcome: string }).outcome}`;
}

const keysOf = async (prefix = ""): Promise<string[]> => (await (await mf.getR2Bucket("PHOTO_BACKUP")).list({ prefix })).objects.map((o) => o.key);
const names = async (): Promise<string[]> => (await keysOf("photos/")).map((k) => k.slice(7));
const onDisk = async (): Promise<string[]> => (await readdir(dir)).filter((n) => !n.startsWith("."));
const gridNames = async (): Promise<string[]> => [...(await call("GET", "/app/photos")).text.matchAll(/\/app\/photos\/view\/([^"]+)"/g)].map((m) => m[1]!);

/** Cloudflare Access in front of the Worker. `refuse` answers some calls itself. */
let refuse: (method: string, url: string) => boolean = () => false;
const viaAccess: typeof fetch = async (input, init) => {
  const h = new Headers(init?.headers);
  const url = String(input);
  calls.push(`${init?.method} ${new URL(url).pathname}`);
  expect(init?.redirect).toBe("manual");
  if (h.get("CF-Access-Client-Id") !== DISPLAY_ID || h.get("CF-Access-Client-Secret") !== SECRET) return new Response(null, { status: 302 });
  if (refuse(init?.method ?? "GET", url)) throw new Error("network");
  const body = init?.body as Uint8Array | string | undefined;
  const r = await call(init?.method ?? "GET", new URL(url).pathname, { who: "display", body, headers: h.get("Content-Type") ? { "Content-Type": h.get("Content-Type")! } : {} });
  return new Response(r.bytes, { status: r.status });
};
function wall(o: { free?: number; adder?: PhotoAdder; log?: string[] } = {}): PhonePhotos {
  refuse = () => false;
  const adder = o.adder ?? new PhotoAdder({ dir, freeBytes: async () => o.free ?? 1e12, convert: async (from, to) => writeFile(to, await readFile(from.replace(/^jpeg:/, ""))) });
  return new PhonePhotos({ ...ACCESS, dir, adder, fetchFn: viaAccess, log: (m) => o.log?.push(m) });
}

describe("a photo's file", () => {
  it("keeps the picture and its colour, and drops the place, comments and everything else", () => {
    const out = cleanJpeg(jpeg({ exif: true }))!;
    expect(out).toMatchObject({ width: 1920, height: 1440 });
    expect([...out.bytes]).toEqual([...jpeg()]);
    expect(Buffer.from(out.bytes).toString("latin1")).not.toContain(PLACE);
  });
  it("is refused when it isn't one whole JPEG", () => {
    const good = jpeg();
    for (const bad of [new Uint8Array(0), good.slice(0, -2), good.slice(2), new Uint8Array(Buffer.from("<svg onload=alert(1)></svg>      ")), new Uint8Array([0xff, 0xd8, ...segment(0xe0, text("JFIF\0aaaaaaaaaaaaaa")), 0xff, 0xd9]), new Uint8Array([...good.slice(0, 22), 0xff, 0xdb, 0xff, 0xff, 1, 2, 0xff, 0xd9])]) expect(cleanJpeg(bad)).toBeNull();
  });
  it("is named in the household's own time", () => {
    expect(newPhotoName(new Date("2026-12-24T05:07:09Z"), "America/Chicago")).toMatch(/^upload-20261223-230709-[0-9a-f]{6}\.jpg$/);
    expect(newPhotoName(new Date("2026-12-24T06:07:09Z"), "America/Chicago")).toMatch(/^upload-20261224-000709-/);
  });
});

describe("adding from a phone", () => {
  it("stores it without its place, shows it as on its way, then on the wall once the wall has it", async () => {
    expect(await add(1, { photo: jpeg({ exif: true }) })).toBe("201 added");
    const [name] = await names();
    const page = await call("GET", "/app/photos");
    expect(page.text).toContain(">On its way<");
    expect(page.text).toContain(">Today<");
    expect(page.headers.get("Content-Security-Policy")).toContain("img-src 'self' blob: data:");
    const full = await call("GET", `/app/photos/full/${name}`);
    expect([...full.bytes]).toEqual([...jpeg()]);
    expect(full.headers.get("Cache-Control")).toBe("private, max-age=604800");
    expect([...(await call("GET", `/app/photos/small/${name}`)).bytes]).toEqual([...jpeg({ fill: 1, width: 400, height: 300 })]);

    await wall().poll();
    expect(await onDisk()).toEqual([name]);
    expect([...(await readFile(path.join(dir, name!)))]).toEqual([...jpeg()]);
    expect(await readdir(path.join(dir, ".thumbs"))).toEqual([name]);
    expect(await keysOf("inbox/")).toEqual([]);
    const after = await call("GET", "/app/photos");
    expect(after.text).toContain(name);
    expect(after.text).not.toContain("On its way");
  });

  it("the same file twice is one photo, also when both are sent at once", async () => {
    expect((await Promise.all([add(1), add(1)])).sort()).toEqual(expect.arrayContaining(["201 added"]));
    expect(await names()).toHaveLength(1);
    expect(await add(1)).toBe("200 already");
    expect(await add(2)).toBe("201 added");
    expect(await names()).toHaveLength(2);
  });

  it("a send that broke off can be sent again, but not while it may still be going", async () => {
    const bucket = await mf.getR2Bucket("PHOTO_BACKUP");
    const claim = (at: number) => bucket.put(`seen/${print(1)}`, JSON.stringify({ name: "upload-20261220-101010-aaaaaa.jpg", at }));
    await claim(Date.now());
    expect(await add(1)).toBe("409 in_progress");
    expect(await names()).toEqual([]);
    await claim(Date.now() - 3 * 60_000);
    expect(await add(1)).toBe("201 added");
  });

  it("refuses the wall's token, another site, a file that isn't a photo, one too big, and anything while it's turned off", async () => {
    expect(await add(1, { who: "display" })).toBe("403 refused");
    expect(await add(1, { origin: "https://evil.example.com" })).toBe("403 refused");
    expect(await add(1, { photo: new Uint8Array(Buffer.from("<svg onload=alert(1)></svg>   ")) })).toBe("415 not_a_photo");
    expect(await add(1, { thumb: new Uint8Array([1, 2, 3]) })).toBe("415 not_a_photo");
    expect(await add(1, { photo: jpeg({ width: 9000 }) })).toBe("413 too_large");
    expect(await add(1, { print: "../photos/x" })).toBe("400 bad_request");
    await (await mf.getR2Bucket("PHOTO_BACKUP")).put("settings/backup.json", `{"on":false}`);
    expect(await add(1)).toBe("409 off");
    expect(await names()).toEqual([]);
    expect(await keysOf("seen/")).toEqual([]);
  });

  it("pictures are for a signed-in person, by a photo's name only", async () => {
    await add(1);
    const [name] = await names();
    for (const where of ["/app/photos", `/app/photos/view/${name}`, `/app/photos/full/${name}`, `/app/photos/small/${name}`]) expect((await call("GET", where, { who: "display" })).status, where).toBe(403);
    for (const where of ["/app/photos/full/settings%2Fbackup.json", `/app/photos/full/..%2Finbox%2F${name}`, "/app/photos/full/upload-20200101-000000-000000.jpg"]) expect((await call("GET", where)).status, where).toBe(404);
    expect((await call("GET", "/app/photo-inbox")).status).toBe(403);
  });

  it("says so when there is no storage", async () => {
    await mf.dispose();
    boot(false);
    expect((await call("GET", "/app/photos")).text).toContain("Photos aren't set up yet");
    expect(await add(1)).toBe("503 not_set_up");
  });

  it("with no storage but a wall that takes uploads, Photos opens the home Wi-Fi page", async () => {
    await mf.dispose();
    boot(false, { PHOTOS_UPLOAD_URL: "http://192.168.1.50:8789/" });
    expect((await call("GET", "/app/photos")).text).toContain('<a class="btn main" href="http://192.168.1.50:8789/">Add Photos to the Wall</a>');
    expect(await add(1)).toBe("503 not_set_up");
  });

  it("pages through older photos, under a heading for when each was added", async () => {
    const bucket = await mf.getR2Bucket("PHOTO_BACKUP");
    const all = Array.from({ length: 61 }, (_, i) => `usb-202603${String(1 + (i % 28)).padStart(2, "0")}-1200${String(i).padStart(2, "0").slice(-2)}-${String(i).padStart(6, "0")}.jpg`.replace(/-1200(6\d)-/, "-120100-"));
    await Promise.all(all.map((n) => bucket.put(`photos/${n}`, jpeg())));
    const first = await call("GET", "/app/photos");
    expect(first.text).toContain("<h2>March 2026</h2>");
    const older = /\?before=([^"]+)"/.exec(first.text)![1]!;
    const second = await call("GET", `/app/photos?before=${older}`);
    const seen = (t: string) => [...t.matchAll(/\/view\/([^"]+)"/g)].map((m) => m[1]!);
    expect(seen(first.text)).toHaveLength(60);
    expect(new Set([...seen(first.text), ...seen(second.text)])).toEqual(new Set(all));
    // Photos is a tab, so its first page has no way back; the older ones and a photo go back to it.
    const up = (t: string) => [...t.matchAll(/<a class="up" href="([^"]+)"/g)].map((m) => m[1]);
    const one = await call("GET", `/app/photos/view/${seen(first.text)[0]}`);
    expect([up(first.text), up(second.text), up(one.text)]).toEqual([[], ["/app/photos"], ["/app/photos"]]);
  });
});

describe("the wall picking photos up", () => {
  it("a photo deleted on the wall leaves the phones, never comes back, and may be added again", async () => {
    await add(1);
    const pi = wall();
    await pi.poll();
    const [name] = await names();
    await unlink(path.join(dir, name!));
    await pi.poll();
    await wall().poll(); // a restart
    expect(await onDisk()).toEqual([]);
    expect(await gridNames()).toEqual([]);
    expect(await names()).toEqual([name]); // the stored copy stays
    expect(await add(1)).toBe("201 added");
    await pi.poll();
    expect(await onDisk()).toHaveLength(1);
  });

  it("a lost answer to 'I have it' doesn't bring a deleted photo back", async () => {
    await add(1);
    const pi = wall();
    refuse = (_m, url) => url.endsWith("/taken");
    await pi.poll();
    expect(await onDisk()).toHaveLength(1);
    expect(await keysOf("inbox/")).toHaveLength(1);
    await unlink(path.join(dir, (await onDisk())[0]!));
    await wall().poll();
    expect(await onDisk()).toEqual([]);
    expect(await keysOf("inbox/")).toEqual([]);
    expect(await gridNames()).toEqual([]);
  });

  it("tells the phones it has a photo before clearing its mark, and says nothing when nothing changed", async () => {
    await add(1);
    const pi = wall();
    await pi.poll();
    const [name] = await names();
    expect(calls).toEqual(["GET /app/photo-inbox", `GET /app/photo-backup/${name}`, "PUT /app/photo-inbox/wall", "POST /app/photo-inbox/taken"]);
    calls = [];
    await pi.poll();
    expect(calls).toEqual(["GET /app/photo-inbox"]);
  });

  it("a file already added at home isn't shown twice", async () => {
    const home = "upload-20261220-101010-aaaaaa.jpg";
    await writeFile(path.join(dir, home), jpeg({ fill: 9 }));
    const raw = path.join(dir, ".tmp-raw");
    await writeFile(raw, "the phone's own file");
    const fp = await fingerprint(raw, 20);
    await new PhotoLedger({ dir }).record(fp, { name: home, size: 20 }, "upload");
    expect(await add(1, { print: fp })).toBe("201 added");
    await wall().poll();
    expect(await onDisk()).toEqual([home]);
    expect(await keysOf("inbox/")).toEqual([]);
  });

  it("waits for the lock and for room, and a cut-off download lands nothing", async () => {
    await add(1);
    const adder = new PhotoAdder({ dir, freeBytes: async () => 1e12, convert: async () => { throw new Error("no"); } });
    expect(adder.claim()).toBe(true);
    await wall({ adder }).poll();
    await wall({ free: 0 }).poll();
    expect(await onDisk()).toEqual([]);
    adder.release();

    const bucket = await mf.getR2Bucket("PHOTO_BACKUP");
    const [name] = await names();
    await bucket.put(`photos/${name}`, jpeg().slice(0, -1));
    const log: string[] = [];
    const pi = wall({ adder, log });
    for (let i = 0; i < MAX_TRIES + 2; i++) await pi.poll();
    expect(calls.filter((c) => c.endsWith(name!))).toHaveLength(MAX_TRIES);
    expect((await readdir(dir)).filter((n) => n.includes("tmp") || n === name)).toEqual([]);
    expect(adder.busy).toBe(false);
    expect(log.join()).not.toMatch(/mantel\.example|leak-check/);

    await bucket.put(`photos/${name}`, jpeg());
    await wall({ adder }).poll(); // no small copy could be made: the photo still goes in
    expect(await onDisk()).toEqual([name]);
  });

  it("the hourly backup leaves a phone's photo as it is, and sends small copies for the ones added at home", async () => {
    await add(1);
    await wall().poll();
    const [name] = await names();
    const home = "usb-20261220-101010-aaaaaa.jpg";
    await writeFile(path.join(dir, home), jpeg({ fill: 9 }));
    await writeFile(path.join(dir, ".thumbs", home), jpeg({ fill: 9, width: 400 }));
    calls = [];
    expect(await cloudBackupUploads({ access: ACCESS, cache: dir, fetch: viaAccess })).toMatchObject({ outcome: "done", sent: 1, skipped: 1, failed: 0 });
    expect(calls).toEqual(["GET /app/photo-backup", `PUT /app/photo-backup/${home}`, `PUT /app/photo-backup/thumbs/${home}`]);
    expect((await keysOf("thumbs/")).sort()).toEqual([`thumbs/${name}`, `thumbs/${home}`].sort());
  });

  it("an older Worker, or one that can't be reached, changes nothing", async () => {
    const pi = new PhonePhotos({ ...ACCESS, dir, adder: new PhotoAdder({ dir }), fetchFn: async () => new Response("Not found", { status: 404 }) });
    await pi.poll();
    const down = new PhonePhotos({ ...ACCESS, dir, adder: new PhotoAdder({ dir }), fetchFn: async () => { throw new Error("offline"); } });
    await down.poll();
    expect(await readdir(dir)).toEqual([]);
  });
});
