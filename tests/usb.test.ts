import { chmod, mkdir, mkdtemp, readdir, rename, rm, stat, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";
import { createUploadServer, PhotoAdder, type UploadOptions } from "../src/upload.js";
import { findPhotos, fingerprint, LEDGER_NAME, sticksIn, USB_MAX_DEPTH, UsbImport } from "../src/usb.js";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(8)]);

let base: string; // holds the fake /media and the wall's folder
let media: string; // the fake /media
let stick: string; // /media/STICK
let wall: string; // the wall's photo folder
let thumbs: string;
let calls: string[];
let added: number;
let servers: http.Server[];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "usb-"));
  media = path.join(base, "media");
  stick = path.join(media, "STICK");
  wall = path.join(base, "wall");
  thumbs = path.join(base, "tmp", "mantel-usb-thumbs");
  await mkdir(stick, { recursive: true });
  await mkdir(wall);
  calls = [];
  added = 0;
  servers = [];
});
afterEach(async () => {
  for (const s of servers) await new Promise((r) => s.close(r));
  await chmod(stick, 0o755).catch(() => undefined);
  await rm(base, { recursive: true, force: true });
});

const fake: UploadOptions["convert"] = async (input, output) => {
  calls.push(input);
  await writeFile(output, `converted ${input}`);
};

/** A mount table naming `points` (and things that must be ignored). */
const table = (...points: string[]) => async () =>
  [
    "/dev/root / ext4 rw,relatime 0 0",
    "proc /proc proc rw 0 0",
    ...points.map((p) => `/dev/sda1 ${p.replace(/ /g, "\\040")} vfat ro,nosuid,nodev,noexec 0 0`),
  ].join("\n");

function make(extra: { mounts?: () => Promise<string>; adder?: PhotoAdder; convert?: UploadOptions["convert"] } = {}) {
  const adder = extra.adder ?? new PhotoAdder({ dir: wall, convert: extra.convert ?? fake, freeBytes: async () => 10 * 1024 ** 3, onAdded: () => { added++; } });
  return { adder, usb: new UsbImport({ root: media, dir: wall, thumbDir: thumbs, adder, convert: extra.convert ?? fake, mounts: extra.mounts ?? table(stick) }) };
}

/** Every file on the stick with its size and time: what "never writes the stick" is checked against. */
async function snapshot(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      const s = await stat(full);
      out.push(`${path.relative(dir, full)} ${s.size} ${s.mtimeMs}`);
      if (e.isDirectory()) await walk(full);
    }
  };
  await walk(dir);
  return out.sort();
}

describe("sticksIn", () => {
  it("lists only mounts one level under the root, unescaping spaces", () => {
    const text = [
      "/dev/root / ext4 rw 0 0",
      "/dev/sda1 /media/STICK vfat ro 0 0",
      "/dev/sdb1 /media/MY\\040PHOTOS exfat ro 0 0",
      "/dev/sdc1 /media/user/OTHER vfat rw 0 0",
      "tmpfs /media tmpfs rw 0 0",
      "/dev/sdd1 /mediax/NOPE vfat ro 0 0",
    ].join("\n");
    expect(sticksIn(text, "/media")).toEqual(["/media/MY PHOTOS", "/media/STICK"]);
  });
});

describe("findPhotos", () => {
  it("finds photos in folders, skipping hidden and system folders, links, other files and empty ones", async () => {
    await mkdir(path.join(stick, "DCIM", "100CANON"), { recursive: true });
    await writeFile(path.join(stick, "DCIM", "100CANON", "IMG_0001.JPG"), JPEG);
    await writeFile(path.join(stick, "photo.heic"), HEIC);
    await writeFile(path.join(stick, "notes.txt"), "hello");
    await writeFile(path.join(stick, "empty.jpg"), "");
    await writeFile(path.join(stick, "._photo.heic"), HEIC);
    await mkdir(path.join(stick, ".Trashes"));
    await writeFile(path.join(stick, ".Trashes", "old.jpg"), JPEG);
    await mkdir(path.join(stick, "$RECYCLE.BIN"));
    await writeFile(path.join(stick, "$RECYCLE.BIN", "gone.jpg"), JPEG);
    await mkdir(path.join(stick, "System Volume Information"));
    await writeFile(path.join(stick, "System Volume Information", "x.jpg"), JPEG);
    const outside = path.join(base, "outside.jpg");
    await writeFile(outside, JPEG);
    await symlink(outside, path.join(stick, "link.jpg"));
    await symlink(base, path.join(stick, "linkdir"));
    const found = (await findPhotos(stick)).map((f) => path.relative(stick, f.file)).sort();
    expect(found).toEqual(["DCIM/100CANON/IMG_0001.JPG", "photo.heic"]);
  });

  it("stops descending past the depth limit", async () => {
    let d = stick;
    for (let i = 0; i <= USB_MAX_DEPTH + 1; i++) {
      d = path.join(d, `d${i}`);
      await mkdir(d);
      await writeFile(path.join(d, "p.jpg"), JPEG);
    }
    expect((await findPhotos(stick)).length).toBe(USB_MAX_DEPTH);
  });
});

describe("UsbImport", () => {
  it("names sticks by key and label, and lists photos newest first by key and date only", async () => {
    await writeFile(path.join(stick, "old.jpg"), JPEG);
    await writeFile(path.join(stick, "new.jpg"), JPEG);
    await utimes(path.join(stick, "old.jpg"), new Date("2020-01-01"), new Date("2020-01-01"));
    await utimes(path.join(stick, "new.jpg"), new Date("2024-06-01"), new Date("2024-06-01"));
    const { usb } = make();
    const sticks = await usb.sticks();
    expect(sticks).toEqual([{ key: expect.stringMatching(/^[0-9a-f]{16}$/), label: "STICK" }]);
    const photos = await usb.photos(sticks[0]!.key);
    expect(photos?.map((p) => p.at)).toEqual([Date.parse("2024-06-01"), Date.parse("2020-01-01")]);
    expect(JSON.stringify(photos)).not.toMatch(/old|new|jpg|STICK|\//);
    expect(await usb.photos("0000000000000000")).toBeNull();
  });

  it("copies a chosen photo in as usb-…jpg, converted like an upload, and never writes the stick", async () => {
    await mkdir(path.join(stick, "DCIM"));
    await writeFile(path.join(stick, "DCIM", "IMG_1.HEIC"), HEIC);
    await chmod(stick, 0o555);
    const before = await snapshot(stick);
    const { usb } = make();
    const key = (await usb.sticks())[0]!.key;
    const [photo] = (await usb.photos(key))!;
    expect(await usb.thumb(key, photo!.id)).toMatch(/\.jpg$/);
    expect(await usb.importOne(key, photo!.id)).toBe("added");
    const names = await readdir(wall);
    expect(names.filter((n) => /^usb-\d{8}-\d{6}-[0-9a-f]{6}\.jpg$/.test(n))).toHaveLength(1);
    expect(names.filter((n) => n.startsWith(".tmp"))).toEqual([]);
    expect(await readdir(path.join(wall, ".thumbs"))).toEqual(names.filter((n) => n.startsWith("usb-")));
    // The decoder is named from the bytes; the stick file is the input, read in place.
    expect(calls).toContain(`heic:${path.join(stick, "DCIM", "IMG_1.HEIC")}`);
    expect(added).toBe(1);
    expect(await snapshot(stick)).toEqual(before);
    // The library sees it as a USB import.
    const lib = new MediaLibrary(wall);
    await lib.refresh();
    expect(lib.list().map((i) => i.source)).toEqual(["usb"]);
  });

  it("marks a photo already on the wall and refuses it again, by its bytes, until the wall photo is deleted", async () => {
    await writeFile(path.join(stick, "a.jpg"), Buffer.concat([JPEG, Buffer.from("photo a")]));
    await writeFile(path.join(stick, "b.jpg"), Buffer.concat([JPEG, Buffer.from("photo b")]));
    await utimes(path.join(stick, "a.jpg"), new Date("2024-06-02"), new Date("2024-06-02"));
    await utimes(path.join(stick, "b.jpg"), new Date("2024-06-01"), new Date("2024-06-01"));
    const { usb } = make();
    const key = (await usb.sticks())[0]!.key;
    const [a, b] = (await usb.photos(key))!;
    expect([a!.added, b!.added]).toEqual([false, false]);
    expect(await usb.importOne(key, a!.id)).toBe("added");
    expect((await usb.photos(key))!.map((p) => p.added)).toEqual([true, false]);
    // Asked again (an old page, a second tap): refused, nothing new on the wall.
    const before = (await readdir(wall)).filter((n) => n.startsWith("usb-"));
    expect(await usb.importOne(key, a!.id)).toBe("already");
    expect((await readdir(wall)).filter((n) => n.startsWith("usb-"))).toEqual(before);
    // The mark follows the bytes: the same file moved to another folder on the stick is still on the wall.
    await mkdir(path.join(stick, "moved"));
    await rename(path.join(stick, "a.jpg"), path.join(stick, "moved", "renamed.jpg"));
    expect((await usb.photos(key))!.map((p) => p.added)).toEqual([true, false]);
    // The ledger names only the wall photo and a fingerprint; nothing from the stick.
    const ledger = await import("node:fs/promises").then((fs) => fs.readFile(path.join(wall, LEDGER_NAME), "utf8"));
    expect(ledger).not.toMatch(/\ba\.jpg|moved|renamed|STICK|media/);
    // Deleted on the wall: it can come back.
    await unlink(path.join(wall, before[0]!));
    const again = (await usb.photos(key))!;
    expect(again.map((p) => p.added)).toEqual([false, false]);
    expect(await usb.importOne(key, again[0]!.id)).toBe("added");
  });

  it("ignores a ledger entry that does not name a USB photo in the folder", async () => {
    await writeFile(path.join(stick, "a.jpg"), Buffer.concat([JPEG, Buffer.from("photo a")]));
    const fp = await fingerprint(path.join(stick, "a.jpg"), JPEG.length + 7);
    await writeFile(path.join(wall, "IMG_1.jpg"), "x");
    await writeFile(path.join(wall, LEDGER_NAME), JSON.stringify({ v: 1, items: { [fp]: { name: "IMG_1.jpg", size: JPEG.length + 7 } } }));
    const { usb } = make();
    const key = (await usb.sticks())[0]!.key;
    const [a] = (await usb.photos(key))!;
    expect(a!.added).toBe(false);
    expect(await usb.importOne(key, a!.id)).toBe("added");
  });

  it("marks and refuses a file already added from a phone (one ledger for both, 2026-12-02)", async () => {
    const bytes = Buffer.concat([JPEG, Buffer.from("sent from a phone")]);
    await writeFile(path.join(stick, "a.jpg"), bytes);
    const fp = await fingerprint(path.join(stick, "a.jpg"), bytes.length);
    await writeFile(path.join(wall, "upload-20261202-090000-abc123.jpg"), "x");
    await writeFile(path.join(wall, LEDGER_NAME), JSON.stringify({ v: 1, items: { [fp]: { name: "upload-20261202-090000-abc123.jpg", size: bytes.length } } }));
    const { usb } = make();
    const key = (await usb.sticks())[0]!.key;
    const [a] = (await usb.photos(key))!;
    expect(a!.added).toBe(true);
    expect(await usb.importOne(key, a!.id)).toBe("already");
  });

  it("fingerprints by size, head and tail", async () => {
    const big = Buffer.alloc(300 * 1024, 7);
    await writeFile(path.join(stick, "x"), big);
    const tailChanged = Buffer.from(big);
    tailChanged[tailChanged.length - 1] = 8;
    await writeFile(path.join(stick, "y"), tailChanged);
    await writeFile(path.join(stick, "z"), big);
    const f = (n: string) => fingerprint(path.join(stick, n), big.length);
    expect(await f("x")).toBe(await f("z"));
    expect(await f("x")).not.toBe(await f("y"));
    expect(await fingerprint(path.join(stick, "x"), big.length)).not.toBe(await fingerprint(path.join(stick, "x"), big.length - 1));
  });

  it("judges by bytes, not by name", async () => {
    await writeFile(path.join(stick, "fake.jpg"), "not a picture at all");
    const { usb } = make();
    const key = (await usb.sticks())[0]!.key;
    const [photo] = (await usb.photos(key))!;
    expect(await usb.importOne(key, photo!.id)).toBe("not_a_photo");
    expect(await usb.thumb(key, photo!.id)).toBeNull();
    expect(await readdir(wall)).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("refuses a photo swapped for a link out of the stick after the listing", async () => {
    await writeFile(path.join(stick, "a.jpg"), JPEG);
    const secret = path.join(base, "secret.jpg");
    await writeFile(secret, JPEG);
    const { usb } = make();
    const key = (await usb.sticks())[0]!.key;
    const [photo] = (await usb.photos(key))!;
    await unlink(path.join(stick, "a.jpg"));
    await symlink(secret, path.join(stick, "a.jpg"));
    expect(await usb.importOne(key, photo!.id)).toBe("gone");
    expect(await usb.thumb(key, photo!.id)).toBeNull();
    expect(calls).toEqual([]);
  });

  it("refuses once the stick is taken out, and an id it never listed", async () => {
    await writeFile(path.join(stick, "a.jpg"), JPEG);
    let mounted = true;
    const { usb } = make({ mounts: async () => (mounted ? table(stick)() : table()()) });
    const key = (await usb.sticks())[0]!.key;
    const [photo] = (await usb.photos(key))!;
    expect(await usb.importOne(key, "ffffffffffffffff")).toBe("gone");
    mounted = false;
    expect(await usb.importOne(key, photo!.id)).toBe("gone");
    expect(await usb.sticks()).toEqual([]);
  });

  it("stops before the disk fills", async () => {
    await writeFile(path.join(stick, "a.jpg"), JPEG);
    const adder = new PhotoAdder({ dir: wall, convert: fake, freeBytes: async () => 1024 });
    const { usb } = make({ adder });
    const key = (await usb.sticks())[0]!.key;
    const [photo] = (await usb.photos(key))!;
    expect(await usb.importOne(key, photo!.id)).toBe("full");
    expect(await readdir(wall)).toEqual([]);
  });

  it("makes the picker's small copies one at a time and keeps them", async () => {
    for (const n of ["a", "b", "c", "d"]) await writeFile(path.join(stick, `${n}.jpg`), JPEG);
    let running = 0;
    let most = 0;
    const slow: UploadOptions["convert"] = async (input, output) => {
      running++;
      most = Math.max(most, running);
      await sleep(15);
      calls.push(input);
      await writeFile(output, "small");
      running--;
    };
    const { usb } = make({ convert: slow });
    const key = (await usb.sticks())[0]!.key;
    const photos = (await usb.photos(key))!;
    const files = await Promise.all(photos.map((p) => usb.thumb(key, p.id)));
    expect(files.every((f) => typeof f === "string" && f.startsWith(thumbs))).toBe(true);
    expect(most).toBe(1);
    await usb.thumb(key, photos[0]!.id);
    expect(calls).toHaveLength(4);
  });

  it("shares one converter lock with phone uploads: a USB import waits its turn", async () => {
    await writeFile(path.join(stick, "a.jpg"), JPEG);
    const { usb, adder } = make();
    const key = (await usb.sticks())[0]!.key;
    const [photo] = (await usb.photos(key))!;
    expect(adder.claim()).toBe(true); // a phone upload is being converted
    expect(await usb.importOne(key, photo!.id)).toBe("busy");
    adder.release();
    expect(await usb.importOne(key, photo!.id)).toBe("added");
  });

  it("a phone upload is refused while a USB import holds the lock", async () => {
    const adder = new PhotoAdder({ dir: wall, convert: fake, freeBytes: async () => 10 * 1024 ** 3 });
    const page = path.join(base, "page.html");
    await writeFile(page, "<!doctype html>");
    const s = createUploadServer({ dir: wall, pagePath: page, adder, hosts: () => ["127.0.0.1"] });
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    const port = (s.address() as AddressInfo).port;
    adder.claim();
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/upload", headers: { "x-mantel-upload": "1", "Content-Length": String(JPEG.length) } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end(JPEG);
    });
    expect(status).toBe(503);
    adder.release();
  });
});

describe("the wall's USB routes", () => {
  async function serve(usb?: UsbImport) {
    const lib = new MediaLibrary(wall);
    await lib.refresh();
    const s = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: wall, SCREENSAVER_PORT: "0" }), lib, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, () => [], async () => null, usb);
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    return (s.address() as AddressInfo).port;
  }
  function call(port: number, p: string, opts: { method?: string; body?: string; headers?: Record<string, string> } = {}) {
    return new Promise<{ status: number; type: string; body: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: p, method: opts.method ?? "GET", headers: opts.headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"]), body: Buffer.concat(chunks).toString() }));
      });
      req.on("error", reject);
      req.end(opts.body);
    });
  }
  const json = (port: number) => ({ "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` });

  it("lists, shows and imports by key, never by name or path", async () => {
    await mkdir(path.join(stick, "Holiday 2024"));
    await writeFile(path.join(stick, "Holiday 2024", "beach.jpg"), JPEG);
    const { usb } = make();
    const port = await serve(usb);
    expect(JSON.parse((await call(port, "/api/upload/info")).body)).toMatchObject({ usb: true });
    const sticks = JSON.parse((await call(port, "/api/usb/sticks")).body).sticks;
    const list = await call(port, `/api/usb/photos?stick=${sticks[0].key}`);
    expect(list.status).toBe(200);
    expect(list.body).not.toMatch(/beach|Holiday|media/);
    const id = JSON.parse(list.body).photos[0].id;
    const thumb = await call(port, `/api/usb/thumb?stick=${sticks[0].key}&id=${id}`);
    expect(thumb.status).toBe(200);
    expect(thumb.type).toBe("image/jpeg");
    const r = await call(port, "/api/usb/import", { method: "POST", headers: json(port), body: JSON.stringify({ stick: sticks[0].key, id }) });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: true });
    expect((await readdir(wall)).some((n) => n.startsWith("usb-"))).toBe(true);
    const listed = JSON.parse((await call(port, `/api/usb/photos?stick=${sticks[0].key}`)).body).photos;
    expect(listed[0]).toEqual({ id, at: expect.any(Number), added: true });
    const twice = await call(port, "/api/usb/import", { method: "POST", headers: json(port), body: JSON.stringify({ stick: sticks[0].key, id }) });
    expect(twice.status).toBe(409);
  });

  it("imports only from the wall's own page, as JSON, with well-formed keys", async () => {
    await writeFile(path.join(stick, "a.jpg"), JPEG);
    const { usb } = make();
    const port = await serve(usb);
    const key = (await usb.sticks())[0]!.key;
    const id = (await usb.photos(key))![0]!.id;
    const body = JSON.stringify({ stick: key, id });
    expect((await call(port, "/api/usb/import", { method: "POST", headers: { "Content-Type": "application/json" }, body })).status).toBe(403);
    expect((await call(port, "/api/usb/import", { method: "POST", headers: { "Content-Type": "application/json", Origin: "http://evil.example.com" }, body })).status).toBe(403);
    expect((await call(port, "/api/usb/import", { method: "POST", headers: { ...json(port), "Content-Type": "text/plain" }, body })).status).toBe(403);
    expect((await call(port, "/api/usb/import", { method: "POST", headers: json(port), body: JSON.stringify({ stick: key, id: "../../etc/passwd" }) })).status).toBe(400);
    expect((await call(port, "/api/usb/import", { method: "POST", headers: json(port), body: JSON.stringify({ stick: key, id: ["a"] }) })).status).toBe(400);
    expect((await call(port, "/api/usb/import", { method: "GET" })).status).toBe(405);
    expect((await call(port, `/api/usb/photos?stick=..%2F`)).status).toBe(400);
    expect(await readdir(wall)).toEqual([]);
  });

  it("is off when no USB root is set: no step on the wall, every route 404", async () => {
    const port = await serve(undefined);
    expect(JSON.parse((await call(port, "/api/upload/info")).body)).toEqual({ on: false, usb: false });
    expect((await call(port, "/api/usb/sticks")).status).toBe(404);
    expect((await call(port, "/api/usb/photos?stick=0000000000000000")).status).toBe(404);
    expect((await call(port, "/api/usb/thumb?stick=0000000000000000&id=0000000000000000")).status).toBe(404);
    expect((await call(port, "/api/usb/import", { method: "POST", headers: json(port), body: "{}" })).status).toBe(404);
  });

  it("reads MANTEL_USB_ROOT as an absolute folder only", () => {
    const env = (v?: string) => ({ SCREENSAVER_MEDIA_DIR: wall, ...(v === undefined ? {} : { MANTEL_USB_ROOT: v }) });
    expect(loadConfig(env("/media")).usbRoot).toBe("/media");
    expect(loadConfig(env("/media/")).usbRoot).toBe("/media");
    expect(loadConfig(env()).usbRoot).toBeNull();
    expect(() => loadConfig(env("media"))).toThrow(/MANTEL_USB_ROOT/);
    expect(() => loadConfig(env("/"))).toThrow(/MANTEL_USB_ROOT/);
    expect(() => loadConfig(env("/media/../etc"))).toThrow(/MANTEL_USB_ROOT/);
  });
});
