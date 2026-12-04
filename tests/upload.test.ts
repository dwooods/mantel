import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import jsQR from "jsqr";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { isForeign } from "../src/photo-sync.js";
import { sourceOf } from "../src/media.js";
import { qrMatrix } from "../src/qr.js";
import { createServer } from "../src/server.js";
import { createUploadServer, detectImage, lanAddresses, type UploadOptions } from "../src/upload.js";
import { fingerprint, LEDGER_NAME } from "../src/photo-ledger.js";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const ftyp = (brand: string) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftyp" + brand), Buffer.alloc(8)]);

let dir: string;
let page: string;
let calls: string[];
let added: number;
let servers: http.Server[];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "upload-"));
  page = path.join(dir, "..", `page-${path.basename(dir)}.html`);
  await writeFile(page, "<!doctype html><title>Add photos to the wall</title>");
  calls = [];
  added = 0;
  servers = [];
});
afterEach(async () => {
  for (const s of servers) await new Promise((r) => s.close(r));
  await rm(dir, { recursive: true, force: true });
  await rm(page, { force: true });
});

const fake: UploadOptions["convert"] = async (input, output) => {
  calls.push(input);
  await writeFile(output, `converted ${input}`);
};

async function start(extra: Partial<UploadOptions> = {}): Promise<number> {
  const s = createUploadServer({
    dir, pagePath: page, convert: fake, freeBytes: async () => 10 * 1024 ** 3, hosts: () => ["127.0.0.1"],
    onAdded: () => { added++; }, ...extra,
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  return (s.address() as AddressInfo).port;
}

function request(port: number, opts: { method?: string; path?: string; headers?: Record<string, string>; body?: Buffer; chunked?: boolean }) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    // A body sent in one piece declares its length; a chunked one does not (the "not declared" case).
    const headers = { ...(opts.headers ?? {}), ...(opts.body && !opts.chunked ? { "Content-Length": String(opts.body.length) } : {}) };
    const req = http.request({ host: "127.0.0.1", port, method: opts.method ?? "GET", path: opts.path ?? "/", headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    if (opts.body && opts.chunked) {
      for (let i = 0; i < opts.body.length; i += 512) req.write(opts.body.subarray(i, i + 512));
    } else if (opts.body) req.write(opts.body);
    req.end();
  });
}

const upload = (port: number, body: Buffer, headers: Record<string, string> = {}, chunked = false) =>
  request(port, { method: "POST", path: "/upload", body, chunked, headers: { "X-Mantel-Upload": "1", "Content-Type": "application/octet-stream", ...headers } });

async function files() {
  // The ledger of what came in (src/photo-ledger.ts) is checked on its own.
  const top = (await readdir(dir)).filter((n) => n !== ".thumbs" && n !== LEDGER_NAME).sort();
  const thumbs = await readdir(path.join(dir, ".thumbs")).catch(() => [] as string[]);
  return { top, thumbs: thumbs.sort() };
}

describe("what a photo's first bytes say it is", () => {
  it("knows JPEG, PNG and HEIC/HEIF by their bytes, and nothing else", () => {
    expect(detectImage(JPEG)).toBe("jpeg");
    expect(detectImage(PNG)).toBe("png");
    for (const b of ["heic", "heix", "mif1", "msf1"]) expect(detectImage(ftyp(b))).toBe("heic");
    expect(detectImage(ftyp("isom"))).toBeNull(); // an MP4 video
    expect(detectImage(ftyp("qt  "))).toBeNull(); // a Live Photo's .MOV
    expect(detectImage(Buffer.from("GIF89a......"))).toBeNull();
    expect(detectImage(Buffer.from("<svg xmlns="))).toBeNull();
    expect(detectImage(Buffer.from([0xff, 0xd8]))).toBeNull();
  });
});

describe("the upload listener serves its page and its route, nothing else", () => {
  it("serves the page with a strict policy", async () => {
    const port = await start();
    const r = await request(port, {});
    expect(r.status).toBe(200);
    expect(r.body).toContain("Add photos to the wall");
    expect(r.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(r.headers["content-security-policy"]).toContain("connect-src 'self'");
    expect(r.headers["cache-control"]).toBe("no-store");
  });

  it("serves the wall's font on two fixed paths, nothing else from the folder", async () => {
    const fonts = path.join(path.dirname(page), "fonts");
    await (await import("node:fs/promises")).mkdir(fonts, { recursive: true });
    await writeFile(path.join(fonts, "atkinson-hyperlegible-latin-400-normal.woff2"), "wOF2-regular");
    await writeFile(path.join(fonts, "atkinson-hyperlegible-latin-700-normal.woff2"), "wOF2-bold");
    await writeFile(path.join(fonts, "OFL.txt"), "licence");
    try {
      const port = await start();
      const r = await request(port, { path: "/font-400.woff2" });
      expect(r.status).toBe(200);
      expect(r.headers["content-type"]).toBe("font/woff2");
      expect(r.body).toBe("wOF2-regular");
      expect((await request(port, { path: "/font-700.woff2" })).body).toBe("wOF2-bold");
      for (const p of ["/fonts/OFL.txt", "/OFL.txt", "/font-400.woff", "/font-500.woff2", "/constructor", "/__proto__", "/toString"]) {
        expect((await request(port, { path: p })).status, p).toBe(404);
      }
      expect((await request(port, { path: "/font-400.woff2", method: "POST", body: Buffer.from("x") })).status).toBe(404);
      expect((await request(port, {})).headers["content-security-policy"]).toContain("font-src 'self'");
    } finally {
      await rm(fonts, { recursive: true, force: true });
    }
  });

  it("answers 404 to every wall route and file", async () => {
    const port = await start();
    for (const p of ["/api/settings", "/api/media", "/api/week", "/api/upload/info", "/media/0123456789abcdef", "/thumb/0123456789abcdef", "/index.html", "/panel.mjs", "/upload.html", "/../etc/passwd"]) {
      expect((await request(port, { path: p })).status, p).toBe(404);
    }
    expect((await request(port, { path: "/upload" })).status).toBe(404);
    expect((await request(port, { method: "PUT", path: "/api/settings", body: Buffer.from("{}") })).status).toBe(404);
  });

  it("refuses a Host that is not this Pi's (no DNS rebinding)", async () => {
    const port = await start();
    expect((await request(port, { headers: { Host: "evil.example" } })).status).toBe(403);
    const r = await upload(port, JPEG, { Host: "evil.example:8789" });
    expect(r.status).toBe(403);
    expect((await files()).top).toEqual([]);
  });

  it("refuses an upload without its header, or from another site's page", async () => {
    const port = await start();
    const bare = await request(port, { method: "POST", path: "/upload", body: JPEG, headers: { "Content-Type": "text/plain" } });
    expect(bare.status).toBe(403);
    expect((await upload(port, JPEG, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await files()).top).toEqual([]);
    expect((await upload(port, JPEG, { Origin: `http://127.0.0.1:${port}` })).status).toBe(200);
  });
});

describe("adding a photo", () => {
  it("converts a JPEG into an upload- photo with its thumbnail, leaving nothing half-written", async () => {
    const port = await start({ now: () => new Date(2026, 10, 29, 7, 50, 5) });
    const r = await upload(port, JPEG);
    expect(r.status).toBe(200);
    const { top, thumbs } = await files();
    expect(top).toHaveLength(1);
    expect(top[0]).toMatch(/^upload-20261129-075005-[0-9a-f]{6}\.jpg$/);
    expect(thumbs).toEqual(top);
    expect(isForeign(top[0]!)).toBe(true); // the hourly photo job will never delete it
    expect(sourceOf(top[0]!)).toBe("upload"); // and the wall lists it as added from a phone
    expect(calls[0]).toMatch(/^jpeg:.*\.tmp-up-/);
    expect(calls[1]).toMatch(/^jpeg:.*\.tmp-[0-9a-f]+\.jpg$/);
    expect(added).toBe(1);
  });

  it("names the decoder from the bytes, not from what the phone says", async () => {
    const port = await start();
    await upload(port, PNG, { "Content-Type": "image/jpeg" });
    await upload(port, ftyp("heic"), { "Content-Type": "image/png" });
    expect(calls.filter((c) => !c.includes(".tmp-") || c.includes(".tmp-up-")).map((c) => c.split(":")[0])).toEqual(["png", "heic"]);
  });

  it("refuses what is not a photo, and keeps nothing of it", async () => {
    const port = await start();
    for (const body of [Buffer.from("not a photo at all"), ftyp("isom"), Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")]) {
      const r = await upload(port, body, { "Content-Type": "image/jpeg" });
      expect(r.status).toBe(415);
      expect(JSON.parse(r.body)).toEqual({ error: "not_a_photo" });
    }
    expect(await files()).toEqual({ top: [], thumbs: [] });
    expect(calls).toEqual([]);
    expect(added).toBe(0);
  });

  it("refuses an empty body", async () => {
    const port = await start();
    expect((await upload(port, Buffer.alloc(0))).status).toBe(400);
    expect((await files()).top).toEqual([]);
  });

  it("refuses a photo over the size limit, declared or not, and keeps nothing", async () => {
    const port = await start({ maxBytes: 1000 });
    const big = Buffer.concat([JPEG, Buffer.alloc(3000)]);
    expect((await upload(port, big)).status).toBe(413);
    expect((await upload(port, big, {}, true)).status).toBe(413);
    expect(await files()).toEqual({ top: [], thumbs: [] });
    const ok = Buffer.concat([JPEG, Buffer.alloc(900)]);
    expect((await upload(port, ok, {}, true)).status).toBe(200);
  });

  it("refuses a photo declared too big before touching the disk", async () => {
    let looked = 0;
    const port = await start({ maxBytes: 1000, freeBytes: async () => { looked++; return 10 * 1024 ** 3; } });
    const r = await upload(port, Buffer.concat([JPEG, Buffer.alloc(3000)]));
    expect(r.status).toBe(413);
    expect(looked).toBe(0);
    expect(await files()).toEqual({ top: [], thumbs: [] });
  });

  it("stops before the disk fills", async () => {
    const port = await start({ freeBytes: async () => 1024 ** 3, minFreeBytes: 2 * 1024 ** 3 });
    const r = await upload(port, JPEG);
    expect(r.status).toBe(507);
    expect(JSON.parse(r.body)).toEqual({ error: "full" });
    expect(await files()).toEqual({ top: [], thumbs: [] });
  });

  it("treats free space it cannot read as no space", async () => {
    const port = await start({ freeBytes: async () => { throw new Error("statfs failed"); } });
    expect((await upload(port, JPEG)).status).toBe(507);
  });

  it("converts one photo at a time: a second phone is told the wall is busy", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: UploadOptions["convert"] = async (input, output) => {
      if (input.includes(".tmp-up-")) await gate;
      await writeFile(output, "x");
    };
    const port = await start({ convert: slow });
    const first = upload(port, JPEG);
    await new Promise((r) => setTimeout(r, 50));
    const second = await upload(port, JPEG);
    expect(second.status).toBe(503);
    expect(JSON.parse(second.body)).toEqual({ error: "busy" });
    release();
    expect((await first).status).toBe(200);
    expect((await upload(port, Buffer.concat([JPEG, Buffer.from("another photo")]))).status).toBe(200);
    expect((await files()).top).toHaveLength(2);
  });

  // Stop on the phone page (and a phone that drops off the Wi-Fi) cuts a photo off mid-send. The wall must let
  // go of it: keep nothing of the half photo and take the next one, never answer "busy" forever.
  it("lets go of a photo cut off mid-send: keeps nothing of it and takes the next", async () => {
    const port = await start();
    await new Promise<void>((resolve) => {
      const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/upload",
        headers: { "X-Mantel-Upload": "1", "Content-Type": "application/octet-stream", "Content-Length": "200000" } });
      req.on("error", () => resolve());
      req.on("close", () => resolve());
      req.write(Buffer.concat([JPEG, Buffer.alloc(4000)]));
      setTimeout(() => req.destroy(), 80);
    });
    await new Promise((r) => setTimeout(r, 100));
    const next = await upload(port, JPEG);
    expect(next.status).toBe(200);
    const left = await files();
    expect(left.top.filter((n) => n.startsWith(".tmp-"))).toEqual([]);
    expect(left.top).toHaveLength(1);
    expect(added).toBe(1);
  });

  // Stop pressed while the wall converts a photo it has fully received: the phone has gone, so the wall keeps
  // nothing (Stop means stop), and the next photo goes in.
  it.each([
    ["the photo", (input: string) => input.includes(".tmp-up-")],
    ["its small copy", (input: string) => input.startsWith("jpeg:") && !input.includes(".tmp-up-")],
  ])("keeps nothing of a photo whose phone pressed Stop while %s was converted", async (_what, gated) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let converting!: () => void;
    const started = new Promise<void>((r) => (converting = r));
    const slow: UploadOptions["convert"] = async (input, output) => {
      if (gated(input)) { converting(); await gate; }
      await writeFile(output, "x");
    };
    const port = await start({ convert: slow });
    const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/upload",
      headers: { "X-Mantel-Upload": "1", "Content-Type": "application/octet-stream", "Content-Length": String(JPEG.length) } });
    req.on("error", () => {});
    req.end(JPEG);
    await started;
    req.destroy();
    await new Promise((r) => setTimeout(r, 50));
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect(await files()).toEqual({ top: [], thumbs: [] });
    expect(added).toBe(0);
    const next = await upload(port, JPEG);
    expect(next.status).toBe(200);
    expect((await files()).top).toHaveLength(1);
  });

  // Phase C duplicate warning (David, 2026-12-01: same file only). The same bytes a second time are refused while
  // the first one's photo is on the wall, whichever way the first came in; a delete on the wall lets it back.
  it("refuses the same file a second time, and takes it again once its photo is deleted on the wall", async () => {
    const port = await start();
    const photo = Buffer.concat([JPEG, Buffer.from("a family photo")]);
    expect((await upload(port, photo)).status).toBe(200);
    const again = await upload(port, photo);
    expect(again.status).toBe(409);
    expect(JSON.parse(again.body)).toEqual({ error: "already" });
    const { top } = await files();
    expect(top).toHaveLength(1);
    expect(added).toBe(1);
    expect(calls.filter((c) => c.includes(".tmp-up-"))).toHaveLength(1); // the second was never converted
    // A different photo still goes in.
    expect((await upload(port, Buffer.concat([JPEG, Buffer.from("another")]))).status).toBe(200);
    // The ledger holds a fingerprint and the wall photo's name: nothing the phone sent.
    const ledger = await readFile(path.join(dir, LEDGER_NAME), "utf8");
    expect(ledger).not.toMatch(/family/);
    expect(Object.values(JSON.parse(ledger).items).map((e) => (e as { name: string }).name)).toContain(top[0]);
    // Deleted on the wall: the same file can come back.
    await rm(path.join(dir, top[0]!));
    expect((await upload(port, photo)).status).toBe(200);
  });

  it("refuses a file already brought in from a USB stick", async () => {
    const photo = Buffer.concat([JPEG, Buffer.from("from a stick")]);
    const stickFile = path.join(dir, "..", `stick-${path.basename(dir)}.jpg`);
    await writeFile(stickFile, photo);
    const fp = await fingerprint(stickFile, photo.length);
    await rm(stickFile);
    await writeFile(path.join(dir, "usb-20261201-151700-abc123.jpg"), "x");
    await writeFile(path.join(dir, LEDGER_NAME), JSON.stringify({ v: 1, items: { [fp]: { name: "usb-20261201-151700-abc123.jpg", size: photo.length } } }));
    const port = await start();
    expect((await upload(port, photo)).status).toBe(409);
    expect(added).toBe(0);
  });

  it("records nothing for a photo that did not go in, so it can be sent again", async () => {
    let fail = true;
    const port = await start({ convert: async (input, output) => {
      if (fail && input.includes(".tmp-up-")) throw new Error("bad file");
      await writeFile(output, "x");
    } });
    const photo = Buffer.concat([JPEG, Buffer.from("try twice")]);
    expect((await upload(port, photo)).status).toBe(422);
    fail = false;
    expect((await upload(port, photo)).status).toBe(200);
  });

  it("keeps nothing when the photo cannot be converted", async () => {
    const port = await start({ convert: async () => { throw new Error("bad file"); } });
    const r = await upload(port, JPEG);
    expect(r.status).toBe(422);
    expect(await files()).toEqual({ top: [], thumbs: [] });
    expect(added).toBe(0);
  });

  it("still adds the photo when only its thumbnail fails", async () => {
    const port = await start({
      convert: async (input, output) => {
        if (!input.includes(".tmp-up-")) throw new Error("thumb failed");
        await writeFile(output, "x");
      },
    });
    expect((await upload(port, JPEG)).status).toBe(200);
    const { top, thumbs } = await files();
    expect(top).toHaveLength(1);
    expect(thumbs).toEqual([]);
  });
});

describe("the wall's view of uploads (loopback only)", () => {
  async function wall(env: Record<string, string>, addresses: string[], wifi: string | null = "Home Net") {
    const library = new MediaLibrary(dir);
    await library.refresh();
    const s = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir, ...env }), library, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, () => addresses, async () => wifi);
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    return (s.address() as AddressInfo).port;
  }

  it("says uploads are off when no port is set", async () => {
    const port = await wall({}, ["192.168.1.50"]);
    expect(JSON.parse((await request(port, { path: "/api/upload/info" })).body)).toEqual({ on: false, usb: false });
  });

  it("says no USB import yet (the wall shows From a USB stick only when this is true)", async () => {
    const port = await wall({ MANTEL_UPLOAD_PORT: "8789" }, ["192.168.1.50"]);
    expect(JSON.parse((await request(port, { path: "/api/upload/info" })).body).usb).toBe(false);
  });

  it("gives the address and a QR code that reads back as it", async () => {
    const port = await wall({ MANTEL_UPLOAD_PORT: "8789" }, ["192.168.1.50", "10.0.0.9"]);
    const info = JSON.parse((await request(port, { path: "/api/upload/info" })).body);
    expect(info.on).toBe(true);
    expect(info.url).toBe("http://192.168.1.50:8789");
    expect(info.name).toMatch(/\.local:8789$/);
    expect(info.wifi).toBe("Home Net");
    expect(info.qr).toMatch(/^<svg /);
    // The SVG is drawn from the same matrix; decode that matrix independently.
    const m = qrMatrix(info.url);
    const n = (m.length + 8) * 4;
    const px = new Uint8ClampedArray(n * n * 4).fill(255);
    m.forEach((row, y) => row.forEach((on, x) => {
      if (on) for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) {
        const i = (((y + 4) * 4 + dy) * n + (x + 4) * 4 + dx) * 4;
        px[i] = px[i + 1] = px[i + 2] = 0;
      }
    }));
    expect(jsQR(px, n, n)?.data).toBe("http://192.168.1.50:8789");
  });

  it("has no address to give when the Pi is not on a network", async () => {
    const port = await wall({ MANTEL_UPLOAD_PORT: "8789" }, []);
    const info = JSON.parse((await request(port, { path: "/api/upload/info" })).body);
    expect(info).toMatchObject({ on: true, url: null, qr: null, wifi: null });
  });

  it("gives no Wi-Fi name when it cannot be read", async () => {
    const port = await wall({ MANTEL_UPLOAD_PORT: "8789" }, ["192.168.1.50"], null);
    expect(JSON.parse((await request(port, { path: "/api/upload/info" })).body).wifi).toBeNull();
  });

  it("lists each photo's source, and never a file name or path", async () => {
    await (await import("node:fs/promises")).mkdir(path.join(dir, "upload-trip"), { recursive: true });
    for (const n of ["upload-20261129-1.jpg", "usb-20261129-1.jpg", "nas.jpg.jpg", "upload-trip/a.jpg.jpg"]) await writeFile(path.join(dir, n), "jpeg bytes");
    const port = await wall({}, []);
    const r = await request(port, { path: "/api/media" });
    const items = JSON.parse(r.body).items as Array<{ source: string }>;
    expect(items.map((i) => i.source).sort()).toEqual(["nas", "nas", "upload", "usb"]);
    // A NAS folder named upload-… is still the NAS's (only the top level counts).
    expect(r.body).not.toMatch(/upload-|usb-|nas\.jpg|trip/);
  });

  it("lists only real network addresses", () => {
    expect(lanAddresses({
      lo: [{ address: "127.0.0.1", family: "IPv4", internal: true, netmask: "", mac: "", cidr: null }],
      wlan0: [
        { address: "192.168.1.50", family: "IPv4", internal: false, netmask: "", mac: "", cidr: null },
        { address: "fe80::1", family: "IPv6", internal: false, netmask: "", mac: "", cidr: null, scopeid: 0 },
      ],
      eth0: [{ address: "169.254.3.4", family: "IPv4", internal: false, netmask: "", mac: "", cidr: null }],
    })).toEqual(["192.168.1.50"]);
  });
});
