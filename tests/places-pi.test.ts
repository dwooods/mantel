/**
 * Address search on the Pi's side (David, 2026-11-28): the request the wall's server sends the Worker, what it
 * keeps of the answer, and /api/places's guards. The Worker is faked here; its own rules are tested in
 * places-routes.test.ts (in workerd).
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { WorkerEventWriter, type PlacesResult } from "../src/events.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";

const ID = "your_client_id.access";
const SECRET = "your_client_secret";
const BASE = "https://mantel.example.com";
const reply = (body: unknown, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
type Call = { url: string; init: RequestInit };

function writer(answer: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const call = { url: String(url), init };
    calls.push(call);
    return answer(call);
  }) as unknown as typeof fetch;
  return { w: new WorkerEventWriter({ baseUrl: BASE, clientId: ID, clientSecret: SECRET, fetchFn }), calls };
}

describe("WorkerEventWriter.places", () => {
  it("POSTs the trimmed text to /app/places with the service token and Origin, and nothing in the URL (fails if the text went in a query string)", async () => {
    const { w, calls } = writer(() => reply({ status: "ok", suggestions: ["Main St, Peoria, IL, USA"] }));
    expect(await w.places("  main st ")).toEqual({ ok: true, suggestions: ["Main St, Peoria, IL, USA"] });
    expect(calls.length).toBe(1);
    expect(calls[0].url).toBe(`${BASE}/app/places`);
    const h = calls[0].init.headers as Record<string, string>;
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.redirect).toBe("manual");
    expect(h["CF-Access-Client-Id"]).toBe(ID);
    expect(h["CF-Access-Client-Secret"]).toBe(SECRET);
    expect(h.Origin).toBe(BASE);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ input: "main st" });
  });

  it.each([["ab"], ["x".repeat(101)], ["main\nst"], ["main st"]])("refuses %j before asking the Worker (fails if the Pi sent anything typed)", async (input) => {
    const { w, calls } = writer(() => reply({ status: "ok", suggestions: [] }));
    expect(await w.places(input)).toEqual({ ok: false, reason: "invalid_query" });
    expect(calls).toEqual([]);
  });

  it.each<[string, Response, PlacesResult]>([
    ["the Worker's own codes", reply({ status: "over_limit" }, 429), { ok: false, reason: "over_limit" }],
    ["not set up", reply({ status: "not_configured" }, 503), { ok: false, reason: "not_configured" }],
    ["a redirect to sign in", new Response(null, { status: 302, headers: { location: "https://example.com/login" } }), { ok: false, reason: "not_allowed" }],
    ["six suggestions", reply({ status: "ok", suggestions: ["a", "b", "c", "d", "e", "f"] }), { ok: false, reason: "unavailable" }],
    ["a suggestion with a new line", reply({ status: "ok", suggestions: ["A St", "B\nSt"] }), { ok: false, reason: "unavailable" }],
    ["a suggestion over 200", reply({ status: "ok", suggestions: ["x".repeat(201)] }), { ok: false, reason: "unavailable" }],
    ["a suggestion that is not text", reply({ status: "ok", suggestions: [{ text: "A St" }] }), { ok: false, reason: "unavailable" }],
    ["an unknown status", reply({ status: "weird", detail: SECRET }), { ok: false, reason: "unavailable" }],
    ["not JSON", reply("<html>"), { ok: false, reason: "unavailable" }],
    ["a 500 that says ok", reply({ status: "ok", suggestions: [] }, 500), { ok: false, reason: "unavailable" }],
  ])("%s: answers only a known reason, never a partial list (fails if the reply were trusted)", async (_name, res, want) => {
    const { w } = writer(() => res);
    expect(await w.places("main st")).toEqual(want);
  });

  it("a network failure is unavailable (fails if it threw)", async () => {
    const { w } = writer(() => {
      throw new Error(`connect failed ${SECRET}`);
    });
    expect(await w.places("main st")).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("POST /api/places", () => {
  let dir: string | undefined;
  let server: http.Server | undefined;
  let port = 0;
  let seen: string[];

  async function serve(places: ((input: string) => Promise<PlacesResult>) | null) {
    dir = await mkdtemp(path.join(tmpdir(), "mantel-pl-"));
    const library = new MediaLibrary(dir);
    await library.refresh();
    seen = [];
    const fake = {
      preview: async () => ({ ok: false as const, reason: "not_configured" as const }),
      commit: async () => ({ ok: false as const, reason: "not_configured" as const }),
      ...(places ? { places: async (input: string) => { seen.push(input); return places(input); } } : {}),
    };
    server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir }), library, undefined, undefined, undefined, fake as never);
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  }
  afterEach(async () => {
    server?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
    server = undefined;
    dir = undefined;
  });

  function call(method: string, body?: string, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/api/places", method, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      });
      req.on("error", reject);
      req.end(body);
    });
  }
  const good = () => ({ "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` });

  it("passes the text through and answers the suggestions (fails if the route dropped them)", async () => {
    await serve(async () => ({ ok: true, suggestions: ["Main St, Peoria, IL, USA"] }));
    const r = await call("POST", JSON.stringify({ input: "main st" }), good());
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: true, suggestions: ["Main St, Peoria, IL, USA"] });
    expect(seen).toEqual(["main st"]);
  });

  it("passes a reason through as a reason (fails if a failure looked like no matches)", async () => {
    await serve(async () => ({ ok: false, reason: "over_limit" }));
    const r = await call("POST", JSON.stringify({ input: "main st" }), good());
    expect(JSON.parse(r.body)).toEqual({ ok: false, reason: "over_limit" });
  });

  it("with no writer, or one without search, says not_configured (fails if it crashed or pretended)", async () => {
    await serve(null);
    const r = await call("POST", JSON.stringify({ input: "main st" }), good());
    expect(JSON.parse(r.body)).toEqual({ ok: false, reason: "not_configured" });
  });

  it("refuses another origin, no Origin, a form body, a GET and an oversized body, without searching (fails if a guard went)", async () => {
    await serve(async () => ({ ok: true, suggestions: [] }));
    expect((await call("POST", JSON.stringify({ input: "main st" }), { "Content-Type": "application/json", Origin: "https://evil.example.com" })).status).toBe(403);
    expect((await call("POST", JSON.stringify({ input: "main st" }), { "Content-Type": "application/json" })).status).toBe(403);
    expect((await call("POST", "input=main+st", { "Content-Type": "application/x-www-form-urlencoded", Origin: `http://127.0.0.1:${port}` })).status).toBe(403);
    expect((await call("GET")).status).toBe(405);
    expect((await call("POST", JSON.stringify({ input: "x".repeat(600) }), good())).status).toBe(413);
    expect((await call("POST", "null", good())).status).toBe(400);
    expect(seen).toEqual([]);
  });
});
