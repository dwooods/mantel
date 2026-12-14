import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig, parseClock } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { createServer, hostnameOf, parseRange } from "../src/server.js";

let dir: string;
let server: http.Server;
let port: number;
let mediaId: string;

function get(
  p: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString(), headers: res.headers }),
      );
    });
    req.on("error", reject);
    req.end();
  });
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "fd-srv-"));
  await writeFile(path.join(dir, "a.jpg"), "0123456789");
  const config = loadConfig({ SCREENSAVER_MEDIA_DIR: dir, SCREENSAVER_PORT: "0" });
  const library = new MediaLibrary(dir);
  await library.refresh();
  mediaId = library.list()[0]?.id as string;
  server = createServer(config, library);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

describe("config", () => {
  it("binds to loopback by default", () => {
    expect(loadConfig({ SCREENSAVER_MEDIA_DIR: "/x" }).host).toBe("127.0.0.1");
  });
  it("requires a media folder", () => {
    expect(() => loadConfig({})).toThrow(/SCREENSAVER_MEDIA_DIR/);
  });
  it("keeps on-screen settings in memory unless a file is named, and wants an absolute .json path", () => {
    expect(loadConfig({ SCREENSAVER_MEDIA_DIR: "/x" }).settingsFile).toBeNull();
    expect(loadConfig({ SCREENSAVER_MEDIA_DIR: "/x", MANTEL_SETTINGS_FILE: "/var/lib/m/settings.json" }).settingsFile).toBe("/var/lib/m/settings.json");
    for (const bad of ["settings.json", "/var/lib/m/settings", "../x.json"]) {
      expect(() => loadConfig({ SCREENSAVER_MEDIA_DIR: "/x", MANTEL_SETTINGS_FILE: bad })).toThrow(/MANTEL_SETTINGS_FILE/);
    }
  });
  it("rejects half-set quiet hours and bad numbers", () => {
    expect(() => loadConfig({ SCREENSAVER_MEDIA_DIR: "/x", SCREENSAVER_QUIET_FROM: "22:00" })).toThrow();
    expect(() => loadConfig({ SCREENSAVER_MEDIA_DIR: "/x", SCREENSAVER_PHOTO_SECONDS: "0" })).toThrow();
    expect(() => parseClock("25:00", "x")).toThrow();
  });
});

describe("host check (DNS rebinding)", () => {
  it("serves requests with a loopback Host", async () => {
    expect((await get("/api/media")).status).toBe(200);
  });
  it("rejects a foreign Host header on every route", async () => {
    for (const p of ["/", "/api/media", `/media/${mediaId}`]) {
      expect((await get(p, { Host: "evil.example.com" })).status).toBe(403);
    }
  });
  it("only accepts extra hosts that were configured", async () => {
    const config = loadConfig({
      SCREENSAVER_MEDIA_DIR: dir,
      SCREENSAVER_ALLOWED_HOSTS: "pi.local",
    });
    const library = new MediaLibrary(dir);
    await library.refresh();
    const s = createServer(config, library);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const p = (s.address() as AddressInfo).port;
    const status = (host: string) =>
      new Promise<number>((resolve) => {
        http.get({ host: "127.0.0.1", port: p, path: "/api/media", headers: { Host: host } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
      });
    expect(await status("pi.local:8787")).toBe(200);
    expect(await status("other.local")).toBe(403);
    s.close();
  });
  it("parses hostnames", () => {
    expect(hostnameOf("Localhost:8787")).toBe("localhost");
    expect(hostnameOf("[::1]:8787")).toBe("[::1]");
    expect(hostnameOf(undefined)).toBe("");
  });
});

describe("page files", () => {
  it("serves the page, its styles and its scripts with the right types, and nothing else from the folder", async () => {
    for (const [p, type] of [["/", "text/html"], ["/app.js", "text/javascript"], ["/style.css", "text/css"], ["/panel.css", "text/css"], ["/panel.mjs", "text/javascript"], ["/panel-render.mjs", "text/javascript"]] as const) {
      const r = await get(p);
      expect(r.status, p).toBe(200);
      expect(r.headers["content-type"], p).toContain(type);
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
    }
    for (const p of ["/index.html", "/panel.mjs.map", "/../package.json", "/public/app.js"]) {
      expect((await get(p)).status, p).toBe(404);
    }
  });
});

describe("the bundled font", () => {
  it("serves both weights byte for byte as font/woff2, and the licence as text (fails if served as utf8 text)", async () => {
    const { readFileSync } = await import("node:fs");
    for (const w of ["400", "700"]) {
      const p = `/fonts/atkinson-hyperlegible-latin-${w}-normal.woff2`;
      const bytes = await new Promise<{ status: number; type: string | undefined; body: Buffer }>((resolve, reject) => {
        http.get({ host: "127.0.0.1", port, path: p }, (res) => {
          const c: Buffer[] = [];
          res.on("data", (x) => c.push(x));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, type: res.headers["content-type"], body: Buffer.concat(c) }));
        }).on("error", reject);
      });
      expect(bytes.status, p).toBe(200);
      expect(bytes.type).toBe("font/woff2");
      expect(bytes.body.equals(readFileSync(`public${p}`))).toBe(true);
    }
    expect((await get("/fonts/OFL.txt")).status).toBe(200);
    expect((await get("/fonts/other.woff2")).status).toBe(404);
  });
});

describe("/api/media", () => {
  it("lists items by id and url without leaking file paths", async () => {
    const { body } = await get("/api/media");
    const data = JSON.parse(body);
    expect(data.items).toHaveLength(1);
    // `source` says where it came from (the NAS here; phone uploads and USB imports by their name prefix).
    // `at` is the file's date in ms (the photo job copies the NAS date onto the cache), which the Photos screen groups by day.
    expect(data.items[0]).toEqual({ id: mediaId, type: "image", url: `/media/${mediaId}`, thumb: `/thumb/${mediaId}`, source: "nas", at: expect.any(Number) });
    expect(Number.isInteger(data.items[0].at) && data.items[0].at > 0).toBe(true);
    expect(body).not.toContain(dir);
    expect(body).not.toContain("a.jpg");
  });
});

describe("/media/:id", () => {
  it("serves the file with range support", async () => {
    const full = await get(`/media/${mediaId}`);
    expect(full.status).toBe(200);
    expect(full.body).toBe("0123456789");
    const part = await get(`/media/${mediaId}`, { Range: "bytes=2-4" });
    expect(part.status).toBe(206);
    expect(part.body).toBe("234");
    expect(part.headers["content-range"]).toBe("bytes 2-4/10");
  });
  it("returns 416 for an unsatisfiable range", async () => {
    expect((await get(`/media/${mediaId}`, { Range: "bytes=50-60" })).status).toBe(416);
  });
  it("404s unknown ids and never maps path-like input to files", async () => {
    expect((await get("/media/0000000000000000")).status).toBe(404);
    expect((await get("/media/..%2f..%2fetc%2fpasswd")).status).toBe(404);
    expect((await get("/media/a.jpg")).status).toBe(404);
  });
});

describe("/thumb/:id", () => {
  it("serves the small copy when the photo job made one, and the photo itself when it did not", async () => {
    expect((await get(`/thumb/${mediaId}`)).body).toBe("0123456789");
    await mkdir(path.join(dir, ".thumbs"), { recursive: true });
    await writeFile(path.join(dir, ".thumbs", "a.jpg"), "small");
    const r = await get(`/thumb/${mediaId}`);
    expect(r.status).toBe(200);
    expect(r.body).toBe("small");
    expect(r.headers["content-type"]).toBe("image/jpeg");
    await rm(path.join(dir, ".thumbs"), { recursive: true, force: true });
  });
  it("never follows a thumbnail that points outside the photo folder", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "fd-out-"));
    await writeFile(path.join(outside, "secret.jpg"), "secret");
    await mkdir(path.join(dir, ".thumbs"), { recursive: true });
    await symlink(path.join(outside, "secret.jpg"), path.join(dir, ".thumbs", "a.jpg"));
    const r = await get(`/thumb/${mediaId}`);
    expect(r.body).toBe("0123456789");
    await rm(path.join(dir, ".thumbs"), { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });
  it("404s an unknown id and does not list thumbnails as photos", async () => {
    expect((await get("/thumb/0000000000000000")).status).toBe(404);
    await mkdir(path.join(dir, ".thumbs"), { recursive: true });
    await writeFile(path.join(dir, ".thumbs", "a.jpg"), "small");
    const library = new MediaLibrary(dir);
    expect(await library.refresh()).toBe(1);
    await rm(path.join(dir, ".thumbs"), { recursive: true, force: true });
  });
});

describe("/api/media order", () => {
  it("lists oldest first", async () => {
    const d = await mkdtemp(path.join(tmpdir(), "fd-ord-"));
    for (const [name, t] of [["z-old.jpg", 1000], ["a-new.jpg", 3000], ["m-mid.jpg", 2000]] as const) {
      await writeFile(path.join(d, name), name);
      await utimes(path.join(d, name), t, t);
    }
    const library = new MediaLibrary(d);
    await library.refresh();
    const s = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: d }), library);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const p = (s.address() as AddressInfo).port;
    const body = await new Promise<string>((resolve) => {
      http.get({ host: "127.0.0.1", port: p, path: "/api/media" }, (res) => {
        const c: Buffer[] = [];
        res.on("data", (x) => c.push(x));
        res.on("end", () => resolve(Buffer.concat(c).toString()));
      });
    });
    const urls = JSON.parse(body).items.map((i: { url: string }) => i.url);
    const bodies = await Promise.all(urls.map((u: string) => new Promise<string>((resolve) => {
      http.get({ host: "127.0.0.1", port: p, path: u }, (res) => {
        const c: Buffer[] = [];
        res.on("data", (x) => c.push(x));
        res.on("end", () => resolve(Buffer.concat(c).toString()));
      });
    })));
    expect(bodies).toEqual(["z-old.jpg", "m-mid.jpg", "a-new.jpg"]);
    s.close();
    await rm(d, { recursive: true, force: true });
  });
});

describe("parseRange", () => {
  it("handles open, suffix and clamped ranges", () => {
    expect(parseRange("bytes=0-", 10)).toEqual({ start: 0, end: 9 });
    expect(parseRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
    expect(parseRange("bytes=5-99", 10)).toEqual({ start: 5, end: 9 });
    expect(parseRange("bytes=10-", 10)).toBeNull();
    expect(parseRange("bytes=0-1,3-4", 10)).toBeNull();
    expect(parseRange("garbage", 10)).toBeNull();
  });
});

describe("methods", () => {
  it("rejects writes", async () => {
    const status = await new Promise<number>((resolve) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/api/media", method: "POST" }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.end();
    });
    expect(status).toBe(405);
  });
});

describe("GET /api/weather", () => {
  async function withWeather(source: { current(): unknown } | undefined, env: Record<string, string> = {}) {
    const config = loadConfig({ SCREENSAVER_MEDIA_DIR: dir, SCREENSAVER_PORT: "0", ...env });
    const library = new MediaLibrary(dir);
    await library.refresh();
    const s = createServer(config, library, source as never);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const p = (s.address() as AddressInfo).port;
    const res = await new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: p, path: "/api/weather" }, (r) => {
        const chunks: Buffer[] = [];
        r.on("data", (c) => chunks.push(c));
        r.on("end", () => resolve({ status: r.statusCode ?? 0, body: Buffer.concat(chunks).toString(), headers: r.headers }));
      }).on("error", reject);
    });
    s.close();
    return res;
  }

  it("answers null when weather is not set up", async () => {
    const r = await withWeather(undefined);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ weather: null, placed: false });
    expect(r.headers["cache-control"]).toBe("no-store");
  });

  it("answers null when there is no current reading", async () => {
    const r = await withWeather({ current: () => null });
    expect(JSON.parse(r.body)).toEqual({ weather: null, placed: false });
  });

  it("answers the reading, and only the closed fields", async () => {
    const reading = {
      tempF: 65, highF: 66, lowF: 49, kind: "cloudy", feelsF: 63, humidity: 70, windMph: 8, windDeg: 250, aqi: 31,
      days: [{ date: "2026-11-27", kind: "rain", highF: 60, lowF: 45, rainPct: 80, sunrise: "06:58", sunset: "16:51", uvMax: 2.5, windMaxMph: 14, feelsHighF: 58, feelsLowF: 41 }],
      hours: [{ time: "2026-11-27T14:00", kind: "rain", tempF: 59, rainPct: 75, humidity: 88 }],
      tz: "America/Los_Angeles",
      alerts: [{ event: "Wind Advisory", severity: "Moderate", until: "2026-11-27T22:00:00-08:00" }],
    };
    const r = await withWeather({
      current: () => ({ ...reading, secret: "no", days: [{ ...reading.days[0], secret: "no" }], hours: [{ ...reading.hours[0], secret: "no" }], alerts: [{ ...reading.alerts[0], headline: "no", description: "no" }] }),
    });
    expect(JSON.parse(r.body)).toEqual({ weather: reading, placed: false });
  });

  it("says the wall has a town (only yes or no, never where) once a weather point is set", async () => {
    const r = await withWeather({ current: () => null }, { WEATHER_LAT: "39.78", WEATHER_LON: "-89.65" });
    expect(JSON.parse(r.body)).toEqual({ weather: null, placed: true });
    expect(r.body).not.toContain("39.78");
  });
});

describe("GET /api/week", () => {
  async function withWeek(source: { current(): unknown } | undefined) {
    const config = loadConfig({
      SCREENSAVER_MEDIA_DIR: dir,
      SCREENSAVER_PORT: "0",
      MANTEL_WORKER_URL: "https://mantel.example.com",
      MANTEL_ACCESS_CLIENT_ID: "your_client_id.access",
      MANTEL_ACCESS_CLIENT_SECRET: "your_client_secret",
    });
    const library = new MediaLibrary(dir);
    await library.refresh();
    const s = createServer(config, library, undefined, source as never);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const p = (s.address() as AddressInfo).port;
    const res = await new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: p, path: "/api/week" }, (r) => {
        const chunks: Buffer[] = [];
        r.on("data", (c) => chunks.push(c));
        r.on("end", () => resolve({ status: r.statusCode ?? 0, body: Buffer.concat(chunks).toString(), headers: r.headers }));
      }).on("error", reject);
    });
    s.close();
    return res;
  }

  it("says not configured when the week is not set up", async () => {
    const r = await withWeek(undefined);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ state: "not_configured", fetchedAt: null, data: null });
    expect(r.headers["cache-control"]).toBe("no-store");
  });

  it("answers the reading with only the closed fields, and never the token or Worker address", async () => {
    const reading = { state: "ok", fetchedAt: "2026-11-15T18:00:00.000Z", data: { today: "2026-11-15" } };
    const r = await withWeek({ current: () => ({ ...reading, clientSecret: "your_client_secret" }) });
    expect(JSON.parse(r.body)).toEqual(reading);
    expect(r.body).not.toContain("your_client_secret");
    expect(r.body).not.toContain("your_client_id");
    expect(r.body).not.toContain("mantel.example.com");
  });
});

describe("POST /api/photos/delete", () => {
  let ddir: string;
  let dserver: http.Server;
  let dport: number;
  let lib: MediaLibrary;
  const idOfName = (n: string): string => lib.list().find((i) => path.basename(i.file) === n)?.id as string;

  beforeAll(async () => {
    ddir = await mkdtemp(path.join(tmpdir(), "fd-del-"));
    await writeFile(path.join(ddir, "nas.jpg"), "0123456789");
    await writeFile(path.join(ddir, "upload-20261130-101010-abc123.jpg"), "0123456789");
    await writeFile(path.join(ddir, "usb-20261130-101010-def456.jpg"), "0123456789");
    await writeFile(path.join(ddir, "upload-20261130-101010-aaa111.jpg"), "0123456789");
    lib = new MediaLibrary(ddir);
    await lib.refresh();
    dserver = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: ddir, SCREENSAVER_PORT: "0" }), lib);
    await new Promise<void>((r) => dserver.listen(0, "127.0.0.1", r));
    dport = (dserver.address() as AddressInfo).port;
  });
  afterAll(async () => {
    dserver.close();
    await rm(ddir, { recursive: true, force: true });
  });

  function post(body: string, headers: Record<string, string> = {}, method = "POST"): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port: dport, path: "/api/photos/delete", method, headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${dport}`, ...headers } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  }
  const has = (n: string): boolean => lib.list().some((i) => path.basename(i.file) === n);

  it("deletes a photo added from a phone, by id, and says nothing but ok", async () => {
    const r = await post(JSON.stringify({ id: idOfName("upload-20261130-101010-abc123.jpg") }));
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: true });
    expect(has("upload-20261130-101010-abc123.jpg")).toBe(false);
    expect((await get("/api/media")).body).not.toContain("abc123");
  });

  it("hides a NAS photo: gone from the wall and from the list, on the hidden list for the photo job", async () => {
    const id = idOfName("nas.jpg");
    const r = await post(JSON.stringify({ id }));
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: true });
    expect(has("nas.jpg")).toBe(false);
    expect(JSON.parse(await readFile(path.join(ddir, ".hidden-photos.json"), "utf8"))).toEqual(["nas.jpg"]);
    expect((await get("/api/media")).body).not.toContain(id);
  });

  it("answers 404 for an id it does not have, and 400 for anything that is not a 16-character id", async () => {
    expect((await post(JSON.stringify({ id: "0123456789abcdef" }))).status).toBe(404);
    for (const bad of [{}, { id: 5 }, { id: "../../etc/passwd" }, { id: "ABCDEF0123456789" }, { id: "0123456789abcde" }, []]) {
      expect((await post(JSON.stringify(bad))).status).toBe(400);
    }
    expect((await post("not json")).status).toBe(400);
    expect(has("usb-20261130-101010-def456.jpg")).toBe(true);
  });

  it("needs this server's own Origin and a JSON body (a page on another site cannot send it)", async () => {
    const id = idOfName("usb-20261130-101010-def456.jpg");
    expect((await post(JSON.stringify({ id }), { Origin: "http://evil.example" })).status).toBe(403);
    expect((await post(JSON.stringify({ id }), { Origin: "" })).status).toBe(403);
    expect((await post(JSON.stringify({ id }), { "Content-Type": "text/plain" })).status).toBe(403);
    expect(has("usb-20261130-101010-def456.jpg")).toBe(true);
  });

  it("refuses other methods and a wrong Host, and a big body", async () => {
    expect((await post("", {}, "GET")).status).toBe(405);
    expect((await post(JSON.stringify({ id: idOfName("upload-20261130-101010-aaa111.jpg") }), { Host: "evil.example" })).status).toBe(403);
    expect((await post(JSON.stringify({ id: "0123456789abcdef", pad: "x".repeat(5000) }))).status).toBe(413);
    expect(has("upload-20261130-101010-aaa111.jpg")).toBe(true);
  });
});
