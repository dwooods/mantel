/**
 * The Pi's link routes (David, 2026-12-02): /api/links lists the allowlist (none set: an empty list),
 * and the Pi server itself never fetches a linked page.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";

let dir: string;
const servers: http.Server[] = [];

async function start(links?: Parameters<typeof createServer>[14]): Promise<number> {
  const config = loadConfig({ SCREENSAVER_MEDIA_DIR: dir, SCREENSAVER_PORT: "0" });
  const library = new MediaLibrary(dir);
  await library.refresh();
  const s = createServer(config, library, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, links);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  servers.push(s);
  return (s.address() as AddressInfo).port;
}

function call(port: number, p: string, method = "GET", body?: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

let on: number;
let off: number;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "links-srv-"));
  on = await start({
    sites: () => [{ host: "example.org", kind: "recipe" }],
  });
  off = await start();
});
afterAll(async () => {
  for (const s of servers) s.close();
  await rm(dir, { recursive: true, force: true });
});

describe("/api/links", () => {
  it("lists the allowed sites, or none when no allowlist is set", async () => {
    expect(JSON.parse((await call(on, "/api/links")).body)).toEqual({ sites: [{ host: "example.org", kind: "recipe" }], canAdd: false });
    expect(JSON.parse((await call(off, "/api/links")).body)).toEqual({ sites: [], canAdd: false });
  });
});

describe("the old recipe route", () => {
  it("is gone: the Pi server fetches nothing for a link (the viewer window opens it instead)", async () => {
    const r = await call(on, "/api/link/recipe", "POST", JSON.stringify({ url: "https://example.org/r" }), { "Content-Type": "application/json", Origin: `http://127.0.0.1:${on}` });
    expect(r.status).not.toBe(200);
  });
});

describe("the wall's video page", () => {
  it("is served as HTML from the Pi server, for the viewer's YouTube links", async () => {
    const r = await call(off, "/player.html");
    expect(r.status).toBe(200);
    expect(r.body).toContain("https://www.youtube.com/embed/");
    expect(r.body).not.toMatch(/allowfullscreen/i);
  });
});
