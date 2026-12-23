/**
 * Full-size photos from a phone to the NAS and out of the cloud again: the real Worker in workerd with Miniflare's R2,
 * the wall's real job code, and the real NAS script run with `sh` on temporary folders. What stands in: Cloudflare
 * Access, the hourly rsync (a copy of the folder), and the picture converter (a plain copy).
 */
import { execFileSync } from "node:child_process";
import { createHash, webcrypto } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { appendFile, copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MediaLibrary } from "../src/media.js";
import { PhonePhotos } from "../src/phone-photos.js";
import { carryOriginals, type OriginalsResult } from "../src/photo-originals.js";
import { originalsIn, syncPhotos, type Converter } from "../src/photo-sync.js";
import { createUploadServer, PhotoAdder } from "../src/upload.js";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";

const AUD = "test-audience-tag";
const ORIGIN = "https://mantel.example.com";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const SECRET = "test-display-secret-leak-check";
const ACCESS = { baseUrl: ORIGIN, clientId: DISPLAY_ID, clientSecret: SECRET };
const SCRIPT = path.resolve("deploy/nas/mantel-file-originals.sh");
const DELETE_SCRIPT = path.resolve("deploy/nas/mantel-delete-requests.sh");
const FOLDER = "Added on phones";

let built: Built;
let mf: Miniflare;
let keys: { privateKey: webcrypto.CryptoKey; jwk: Record<string, unknown> };
let base: string;
let cache: string;
let nas: string;
let mirror: string;
let share: string;
let logs: string[];
let refuse: (method: string, where: string) => boolean;

const b64url = (d: Uint8Array | string): string => Buffer.from(d).toString("base64url");
const segment = (m: number, body: number[]): number[] => [0xff, m, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
/** A small JPEG in outline, for the wall's copy. */
const small = (fill: number): Uint8Array<ArrayBuffer> =>
  new Uint8Array([0xff, 0xd8, ...segment(0xe0, [...Buffer.from("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]), ...segment(0xc0, [8, 1, 0, 1, 0, 1, 1, 0x11, 0]), ...segment(0xda, [1, 1, 0, 0, 63, 0]), fill, fill, 0xff, 0xd9]);
/** A phone's own file: past 128 KB, so its print leaves out the middle. */
function whole(fill: number, kind: "jpg" | "heic" = "jpg", size = 200_000): Buffer {
  const b = Buffer.alloc(size, fill);
  if (kind === "jpg") Buffer.from([0xff, 0xd8, 0xff, 0xe1]).copy(b);
  else Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic")]).copy(b);
  return b;
}
function printOf(b: Buffer): string {
  const h = createHash("sha256").update(`${b.length}:`).update(b.subarray(0, 65536));
  if (b.length > 65536) h.update(b.subarray(b.length - Math.min(65536, b.length - 65536)));
  return h.digest("hex");
}

beforeAll(async () => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
  const pair = await webcrypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  keys = { privateKey: pair.privateKey, jwk: { ...((await webcrypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>), kid: "k", alg: "RS256", use: "sig" } };
}, 120_000);

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "originals-"));
  [cache, nas, mirror, share] = ["cache", "nas", "mirror", "share"].map((n) => path.join(base, n)) as [string, string, string, string];
  for (const d of [cache, nas, mirror, share]) await mkdir(d);
  await writeFile(path.join(share, ".mantel-requests"), "");
  await writeFile(path.join(nas, "family.jpg"), whole(9));
  logs = [];
  refuse = () => false;
  const sky = new FakeSkylight();
  sky.accessKeys = { keys: [keys.jwk] };
  mf = start(built, { fake: sky, bindings: { ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: DISPLAY_ID, SKYLIGHT_TIMEZONE: "America/Chicago" }, sessionClass: "TestSession", r2Buckets: ["PHOTO_BACKUP"] });
});
afterEach(async () => {
  await mf.dispose();
  await rm(base, { recursive: true, force: true });
});

type Who = "person" | "display";
async function call(method: string, where: string, o: { who?: Who; body?: Uint8Array | string; headers?: Record<string, string> } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = o.who === "display" ? { sub: "", common_name: DISPLAY_ID } : { sub: "person-1" };
  const head = `${b64url(JSON.stringify({ alg: "RS256", kid: "k", typ: "JWT" }))}.${b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...claims }))}`;
  const sig = b64url(new Uint8Array(await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(head))));
  const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": `${head}.${sig}`, Origin: ORIGIN, ...o.headers };
  if (o.body !== undefined) headers["Content-Length"] = String(Buffer.byteLength(o.body));
  const res = await mf.dispatchFetch(`${ORIGIN}${where}`, { method, headers, body: o.body, redirect: "manual" });
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, bytes, text: bytes.toString("latin1") };
}
const viaAccess: typeof fetch = async (input, init) => {
  const where = new URL(String(input)).pathname;
  const method = init?.method ?? "GET";
  expect(init?.redirect).toBe("manual");
  expect(new Headers(init?.headers).get("CF-Access-Client-Secret")).toBe(SECRET);
  if (refuse(method, where)) throw new Error("network");
  const r = await call(method, where, { who: "display", body: init?.body as string | undefined });
  return new Response(new Uint8Array(r.bytes), { status: r.status });
};

const bucket = () => mf.getR2Bucket("PHOTO_BACKUP");
const keysOf = async (prefix: string): Promise<string[]> => (await (await bucket()).list({ prefix })).objects.map((o) => o.key.slice(prefix.length));

/** The phone page's two steps. */
async function add(file: Buffer, fill = 1): Promise<{ outcome: string; original?: unknown }> {
  const form = new FormData();
  form.append("print", printOf(file));
  form.append("size", String(file.length));
  form.append("photo", new Blob([small(fill)]), "photo.jpg");
  form.append("thumb", new Blob([small(fill)]), "thumb.jpg");
  const packed = new Response(form);
  return JSON.parse((await call("POST", "/app/photos/add", { body: new Uint8Array(await packed.arrayBuffer()), headers: { "Content-Type": packed.headers.get("Content-Type")! } })).text) as { outcome: string };
}
async function sendWhole(file: Buffer, o: { print?: string; who?: Who; headers?: Record<string, string> } = {}): Promise<string> {
  const r = await call("POST", `/app/photos/original/${o.print ?? printOf(file)}`, { body: file, ...o });
  return `${r.status} ${(JSON.parse(r.text) as { outcome: string }).outcome}`;
}

const copyConvert: Converter = (from, to) => copyFile(from.replace(/^[a-z]+:/, ""), to);
/** The wall's hourly job, at :45. */
async function job(o: { access?: null; now?: () => number } = {}): Promise<OriginalsResult> {
  const carried = await carryOriginals({ cache, source: mirror, share, access: ACCESS, fetch: viaAccess, log: (m) => logs.push(m), mirror: originalsIn, ...o });
  await syncPhotos({ source: mirror, dest: cache, requestsDir: share, keepHidden: carried.keepHidden, convert: copyConvert, log: (m) => logs.push(m) });
  return carried;
}
const script = (file: string, env: Record<string, string> = {}): void => {
  execFileSync("sh", [file], { env: { PATH: process.env.PATH ?? "", PHOTOS: nas, REQUESTS: share, LOG: path.join(share, "log.txt"), SYNOACL: "/nonexistent", ...env } });
};
/** The NAS's hourly task, at :30: deletes, filing, then the copy the wall reads. */
async function nasTask(): Promise<void> {
  script(DELETE_SCRIPT);
  script(SCRIPT);
  await rm(mirror, { recursive: true, force: true });
  await cp(nas, mirror, { recursive: true, preserveTimestamps: true });
}
/** The wall's minute check, which brings the small copy. */
const minute = (): Promise<void> =>
  new PhonePhotos({ ...ACCESS, dir: cache, adder: new PhotoAdder({ dir: cache, freeBytes: async () => 1e12, convert: copyConvert }), fetchFn: viaAccess }).poll();
const filed = (): Promise<string[]> => readdir(path.join(nas, FOLDER)).catch(() => []);
const shown = async (): Promise<string[]> => {
  const out: string[] = [];
  for (const e of await readdir(cache, { withFileTypes: true, recursive: true })) {
    const rel = path.relative(cache, path.join(e.parentPath, e.name));
    if (e.isFile() && !rel.split("/").some((p) => p.startsWith("."))) out.push(rel);
  }
  return out.sort();
};
async function ready(): Promise<void> {
  await nasTask();
  await job();
}
const media = async () => {
  const lib = new MediaLibrary(cache);
  await lib.refresh();
  return lib;
};
async function deleteOnWall(): Promise<void> {
  const lib = await media();
  expect(await lib.remove(lib.list().find((i) => i.source === "upload")!.id)).toBe("removed");
}

describe("a photo added in the phone app", () => {
  for (const kind of ["jpg", "heic"] as const) {
    it(`its ${kind} reaches the NAS whole, and only then leaves the cloud; the small copies stay`, async () => {
      await ready();
      const file = whole(3, kind);
      expect(await add(file)).toEqual({ outcome: "added", original: true });
      expect(await sendWhole(file)).toBe("201 kept");
      await minute();
      const [name] = await keysOf("photos/");
      const own = name!.replace(/jpg$/, kind);
      expect(await keysOf("originals/")).toEqual([own]);

      expect(await job()).toMatchObject({ state: "on", sent: 1, filed: 0, failed: 0 });
      expect(await keysOf("originals/")).toEqual([own]); // in the share, not yet on the NAS
      script(SCRIPT);
      expect(await job()).toMatchObject({ filed: 0 }); // filed, but not seen in the mirror
      expect(await keysOf("originals/")).toEqual([own]);

      await nasTask();
      expect(await job()).toMatchObject({ filed: 1, failed: 0 });
      expect((await readFile(path.join(nas, FOLDER, own))).equals(file)).toBe(true);
      expect(await keysOf("originals/")).toEqual([]);
      expect(await keysOf("photos/")).toEqual([name]);
      expect(await keysOf("thumbs/")).toEqual([name]);
      expect(await readdir(path.join(share, "originals"))).toEqual([]);
      // Once on the wall, though the mirror has it too.
      expect(await shown()).toEqual(["family.jpg.jpg", name]);
      expect(logs.join()).not.toMatch(/mantel\.example|leak-check/);
    });
  }

  it("damaged on the NAS: the cloud keeps it, and the job says so", async () => {
    await ready();
    const file = whole(3);
    await add(file);
    await sendWhole(file);
    await minute();
    await job();
    await nasTask();
    const [own] = await filed();
    const bad = Buffer.from(file);
    bad[100_000] = 99;
    await writeFile(path.join(mirror, FOLDER, own!), bad);
    expect(await job()).toMatchObject({ filed: 0, failed: 1 });
    expect(await keysOf("originals/")).toEqual([own]);
  });

  it("the NAS away: it waits in the cloud, and goes over when the NAS is back", async () => {
    await ready();
    const file = whole(3);
    await add(file);
    await sendWhole(file);
    await minute();
    await rm(path.join(share, ".mantel-requests"));
    await rm(mirror, { recursive: true });
    expect(await job()).toMatchObject({ state: "unknown", waiting: 1, sent: 0 });
    expect(await keysOf("originals/")).toHaveLength(1);
    expect((await add(whole(4), 4)).original).toBe(true); // still taken
    await writeFile(path.join(share, ".mantel-requests"), "");
    await nasTask();
    await job();
    await nasTask();
    expect(await job()).toMatchObject({ filed: 1 });
    expect(await keysOf("originals/")).toEqual([]);
  });

  it("isn't asked for until the NAS script runs, nor once it has stopped for days", async () => {
    await job();
    expect(await add(whole(3))).toEqual({ outcome: "added" });
    expect(await sendWhole(whole(3))).toBe("409 off");
    await ready();
    expect(await add(whole(3))).toEqual({ outcome: "already", original: true }); // added before: its full size may follow
    const old = new Date(Date.now() - 4 * 86_400_000);
    await utimes(path.join(share, "originals-ready"), old, old);
    expect(await job()).toMatchObject({ state: "off" });
    expect(await add(whole(4), 4)).toEqual({ outcome: "added" });
  });

  it("takes only the very file that was added, once, from a signed-in person on this site", async () => {
    await ready();
    const file = whole(3);
    expect(await sendWhole(file)).toBe("404 unknown_photo");
    await add(file);
    expect(await sendWhole(file, { who: "display" })).toBe("403 refused");
    expect(await sendWhole(file, { headers: { Origin: "https://evil.example.com" } })).toBe("403 refused");
    expect(await sendWhole(whole(4), { print: printOf(file) })).toBe("400 bad_request");
    const page = Buffer.from(`<html>${"x".repeat(100)}</html>`);
    await add(page, 5);
    expect(await sendWhole(page)).toBe("415 not_a_photo");
    expect(await keysOf("originals/")).toEqual([]);
    expect(await sendWhole(file)).toBe("201 kept");
    expect(await sendWhole(file)).toBe("200 already");
    expect(await add(file)).toEqual({ outcome: "already" });
  });

  it("the wall's side is for the wall only, and its delete reaches nothing but full-size photos", async () => {
    await ready();
    const file = whole(3);
    await add(file);
    await sendWhole(file);
    const [own] = await keysOf("originals/");
    for (const [m, w] of [["GET", ""], ["GET", `/${own}`], ["DELETE", `/${own}`], ["PUT", "/state"]] as const) expect((await call(m, `/app/photo-originals${w}`, m === "PUT" ? { body: "{}" } : {})).status).toBe(403);
    for (const w of [`/..%2Fphotos%2F${own}`, `/photos/${own}`, "/settings/backup.json", "/family.jpg"]) expect((await call("DELETE", `/app/photo-originals${w}`, { who: "display" })).status, w).toBe(404);
    expect((await call("DELETE", `/app/photo-originals/${own}`, { who: "display" })).status).toBe(200);
    expect(await keysOf("originals/")).toEqual([]);
    expect(await keysOf("photos/")).toHaveLength(1);
  });
});

describe("Cloudflare's free storage", () => {
  const used = async (bytes: number, at = Date.now()) => (await bucket()).put("settings/usage.json", JSON.stringify({ bytes, at }));

  it("full-size photos stop first, then everything, and nothing is deleted", async () => {
    await ready();
    const file = whole(3);
    await used(5.9999e9);
    expect(await add(file)).toEqual({ outcome: "added", original: "full" });
    expect(await sendWhole(file)).toBe("507 full");
    await used(8.4999999999e9);
    expect(await add(whole(4), 4)).toEqual({ outcome: "full" });
    const wallCopy = "/app/photo-backup/usb-20261220-101010-aaaaaa.jpg";
    expect((await call("PUT", wallCopy, { who: "display", body: small(1) })).status).toBe(507);
    expect(await keysOf("photos/")).toHaveLength(1);
    expect(await keysOf("seen/")).toHaveLength(1);
  });

  it("the sum follows what is stored and deleted, and is counted afresh when old", async () => {
    await ready();
    const file = whole(3);
    const sum = async () => (JSON.parse(await (await (await bucket()).get("settings/usage.json"))!.text()) as { bytes: number }).bytes;
    await add(file);
    const before = await sum();
    await sendWhole(file);
    expect((await sum()) - before).toBe(file.length);
    const [own] = await keysOf("originals/");
    await call("DELETE", `/app/photo-originals/${own}`, { who: "display" });
    expect(await sum()).toBe(before);
    await used(9e9, Date.now() - 2 * 3_600_000);
    expect(await add(whole(4), 4)).toEqual({ outcome: "added", original: true });
    expect(await sum()).toBeLessThan(10_000);
  });

  it("Manage says how much is used and what waits", async () => {
    await ready();
    await add(whole(3));
    await sendWhole(whole(3));
    await used(1.25e9);
    const page = (await call("GET", "/app/setup?tab=photos")).text;
    expect(page).toContain("1.3 GB. Mantel stops at 8.5 GB");
    expect(page).toContain("<dt>Full-size photos waiting for the NAS</dt><dd>1</dd>");
    await (await bucket()).put("settings/wall-check.json", JSON.stringify({ at: Date.now() }));
    await used(8.49e9);
    expect((await call("GET", "/app/setup?tab=photos")).text).toContain("Storage is full.");
  });
});

describe("deleting on the wall", () => {
  async function added(file: Buffer): Promise<void> {
    await add(file);
    await sendWhole(file);
    await minute();
  }

  it("before the NAS has it: it is never filed, and leaves the cloud", async () => {
    await ready();
    await added(whole(3));
    await job(); // in the share now
    await deleteOnWall();
    await job();
    await nasTask();
    await job();
    expect(await filed()).toEqual([]);
    expect(await keysOf("originals/")).toEqual([]);
    expect(await shown()).toEqual(["family.jpg.jpg"]);
  });

  it("while the NAS was filing it, or after: the NAS's copy goes too, and it never comes back", async () => {
    await ready();
    await added(whole(3));
    await job();
    await deleteOnWall();
    script(SCRIPT); // files it although it was just deleted; the wall can't see that yet
    await job();
    await nasTask();
    await job();
    await nasTask();
    await job();
    expect(await filed()).toEqual([]);
    expect(await shown()).toEqual(["family.jpg.jpg"]);

    await added(whole(4));
    await job();
    await nasTask();
    await job();
    expect(await filed()).toHaveLength(1);
    await deleteOnWall();
    await job();
    expect(await shown()).toEqual(["family.jpg.jpg"]);
    await nasTask();
    await job();
    expect(await filed()).toEqual([]);
    expect(await readdir(nas)).toContain("family.jpg");
    expect(JSON.parse(await readFile(path.join(cache, ".hidden-photos.json"), "utf8"))).toEqual([]);
  });

  it("with the cloud out of reach the name stays hidden until its full size is dealt with", async () => {
    await ready();
    await added(whole(3));
    await deleteOnWall();
    refuse = () => true;
    await job();
    await job();
    refuse = () => false;
    await job();
    await nasTask();
    await job();
    expect(await filed()).toEqual([]);
    expect(await keysOf("originals/")).toEqual([]);
  });
});

describe("a photo added on the home Wi-Fi", () => {
  async function upload(file: Buffer, free = 1e12): Promise<number> {
    const server = createUploadServer({ dir: cache, pagePath: "/dev/null", hosts: () => ["127.0.0.1"], freeBytes: async () => free, convert: copyConvert, log: (m) => logs.push(m) });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as { port: number };
    const status = await new Promise<number>((ok, no) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/upload", method: "POST", headers: { "X-Mantel-Upload": "1", "Content-Length": file.length } }, (res) => { res.resume(); ok(res.statusCode ?? 0); });
      req.on("error", no);
      req.end(file);
    });
    await new Promise((r) => server.close(r));
    return status;
  }
  const waiting = () => readdir(path.join(cache, ".originals")).catch(() => [] as string[]);

  it("goes to the NAS without touching the cloud, and the wall's own copy of it goes once it is there", async () => {
    await ready();
    const file = whole(6, "heic");
    expect(await upload(file)).toBe(200);
    expect(await waiting()).toHaveLength(1);
    expect(await job()).toMatchObject({ sent: 1 });
    expect(await waiting()).toHaveLength(1);
    await nasTask();
    expect(await job()).toMatchObject({ filed: 1 });
    expect(await waiting()).toEqual([]);
    expect((await readFile(path.join(nas, FOLDER, (await filed())[0]!))).equals(file)).toBe(true);
    expect(await keysOf("originals/")).toEqual([]);
    expect(await shown()).toHaveLength(2);
  });

  it("isn't kept without a NAS, as a PNG, or when room is short; the photo is added all the same", async () => {
    expect(await upload(whole(6))).toBe(200);
    expect(await waiting()).toEqual([]);
    await ready();
    const png = whole(7);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
    expect(await upload(png)).toBe(200);
    expect(await upload(whole(8), 3 * 1024 ** 3)).toBe(200);
    expect(await waiting()).toEqual([]);
    expect((await shown()).filter((n) => n.startsWith("upload-"))).toHaveLength(3);
  });

  it("a rebuilt wall shows the NAS's copy, and gives way to its own when that is restored", async () => {
    await ready();
    await upload(whole(6));
    await job();
    await nasTask();
    await job();
    const own = (await shown()).find((n) => n.startsWith("upload-"))!;
    await copyFile(path.join(cache, own), path.join(base, "kept.jpg"));
    await rm(cache, { recursive: true });
    await mkdir(cache);
    await job();
    expect(await shown()).toEqual([`${FOLDER}/${own}.jpg`, "family.jpg.jpg"].sort());
    await copyFile(path.join(base, "kept.jpg"), path.join(cache, own));
    await job();
    expect(await shown()).toEqual(["family.jpg.jpg", own].sort());
  });

  it("a slow run stops at its time and goes on in the next", async () => {
    await ready();
    await upload(whole(6));
    await upload(whole(7));
    // The clock jumps ten minutes once the first one is in the share.
    const now = () => Date.now() + (existsSync(path.join(share, "originals")) && readdirSync(path.join(share, "originals")).length > 0 ? 11 * 60_000 : 0);
    expect(await job({ now })).toMatchObject({ sent: 1, waiting: 1 });
    expect(await job()).toMatchObject({ sent: 1, waiting: 1 });
  });
});

describe("the NAS script", () => {
  const NAME = "upload-20261223-101010-aaaaaa.jpg";
  const put = async (name: string, b: Buffer) => {
    await mkdir(path.join(share, "originals"), { recursive: true });
    await writeFile(path.join(share, "originals", name), b);
  };
  it("refuses odd names, links, other files and big ones, and leaves no half files", async () => {
    await put(NAME, Buffer.from("#!/bin/sh\necho not a photo\n"));
    await put("upload-20261223-101010-bbbbbb.jpg", whole(1, "jpg", 300_000));
    await put("evil.jpg", whole(1));
    await put("upload-20261223-101010-cccccc.jpg.sh", whole(1));
    await writeFile(path.join(base, "secret.jpg"), whole(2));
    await symlink(path.join(base, "secret.jpg"), path.join(share, "originals", "upload-20261223-101010-dddddd.jpg"));
    script(SCRIPT, { MAX_BYTES: "250000" });
    expect(await filed()).toEqual([]);
    // A link is turned away before anything is copied.
    expect(await readFile(path.join(share, "log.txt"), "utf8")).toContain("refused upload-20261223-101010-dddddd.jpg: not a regular file");
  });
  it("never overwrites: a different photo of that name stays, the same one is just cleared from the share", async () => {
    await put(NAME, whole(1));
    script(SCRIPT);
    await put(NAME, whole(2));
    script(SCRIPT);
    expect((await readFile(path.join(nas, FOLDER, NAME))).equals(whole(1))).toBe(true);
    expect(await readdir(path.join(share, "originals"))).toEqual([NAME]);
    await put(NAME, whole(1));
    script(SCRIPT);
    expect(await readdir(path.join(share, "originals"))).toEqual([]);
    expect(await filed()).toEqual([NAME]);
  });
  it("a dry run files nothing and doesn't turn it on; no marker, nothing at all", async () => {
    await put(NAME, whole(1));
    script(SCRIPT, { DRY_RUN: "1" });
    expect(await filed()).toEqual([]);
    expect(await readFile(path.join(share, "log.txt"), "utf8")).toContain(`would file ${NAME}`);
    await unlink(path.join(share, ".mantel-requests"));
    script(SCRIPT);
    expect(await stat(path.join(share, "originals-ready")).catch(() => null)).toBeNull();
    expect(await filed()).toEqual([]);
    await appendFile(path.join(share, ".mantel-requests"), "");
    script(SCRIPT);
    expect(await filed()).toEqual([NAME]);
  });
});
