/**
 * The wall page reads every reply to its end (2026-12-21). An unread reply keeps a shared-memory handle open in Chromium;
 * one a minute (the volume ask) killed the page after about 16 hours. The handles themselves show only in a real
 * Chromium on Linux; here: the body is read, and nothing on the page goes round the helper.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error the page's own module has no types
import * as R from "../public/panel-render.mjs";

afterEach(() => vi.unstubAllGlobals());

function answer(body: string | null, status = 200): Response {
  const r = new Response(body, { status });
  vi.stubGlobal("fetch", async () => r);
  return r;
}

describe("fetchWhole", () => {
  it.each([200, 404, 409, 500])("reads the reply to its end when the caller only looks at the status (%i)", async (status) => {
    const raw = answer('{"want":60}', status);
    const r = await R.fetchWhole("/volume");
    expect(raw.bodyUsed).toBe(true);
    expect([r.ok, r.status]).toEqual([status < 400, status]);
  });
  it("still gives the JSON, on an error status too", async () => {
    answer('{"ok":false,"reason":"unavailable"}', 409);
    expect(await (await R.fetchWhole("/x")).json()).toEqual({ ok: false, reason: "unavailable" });
  });
  it("an empty or broken reply has a status, and only json() rejects", async () => {
    answer(null, 404);
    const r = await R.fetchWhole("/x");
    expect(r.status).toBe(404);
    await expect(r.json()).rejects.toThrow();
  });
  it("rejects when the server cannot be reached, and passes the request on as given", async () => {
    vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
    await expect(R.fetchWhole("/x")).rejects.toThrow("Failed to fetch");
    const spy = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", spy);
    await R.fetchWhole("/x", { method: "POST" });
    expect(spy).toHaveBeenCalledWith("/x", { method: "POST" });
  });
});

it("every request in the wall page goes through fetchWhole", () => {
  const page = readFileSync("public/panel.mjs", "utf8");
  expect(page.match(/R\.fetchWhole\(/g)?.length ?? 0).toBeGreaterThan(20);
  expect(page.match(/(?<![\w.])fetch\(/g)).toBeNull();
});
