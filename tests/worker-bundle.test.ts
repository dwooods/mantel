/**
 * Mantel's real wrangler build (wrangler.jsonc, worker/index.ts) with the pinned
 * skylight-mcp library bundles and starts in workerd. What the library does once it
 * is running is covered by tests/session.test.ts.
 */
import { readFileSync } from "node:fs";
import type { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build, FakeSkylight, start, type Built } from "./helpers/workerd";

let built: Built;
let mf: Miniflare;
const fake = new FakeSkylight();

beforeAll(() => {
  built = build("wrangler.jsonc");
  mf = start(built, { fake, sessionClass: "SkylightSession", googleClass: "GoogleSession" });
}, 120_000);

afterAll(async () => {
  await mf?.dispose();
});

describe("the real Worker build", () => {
  it("pins the library to an exact version", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { dependencies: Record<string, string> };
    expect(pkg.dependencies["@davidwoods/skylight-mcp"]).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("needs nodejs_compat, and says so in the config a deploy uses", () => {
    expect(built.compatibilityFlags).toContain("nodejs_compat");
  });

  it("starts in workerd and, with nothing configured, serves no data and calls nothing", async () => {
    for (const path of ["/__bundle-check", "/__test", "/setup"]) {
      expect((await mf.dispatchFetch(`http://mantel.test${path}`)).status, path).toBe(404);
    }
    // The config in the repo has no Access settings, so the data route refuses, and so does the bare host
    // (it redirects to Calendar only after the Access check, David 2026-12-17).
    for (const path of ["/app/week", "/"]) {
      const res = await mf.dispatchFetch(`http://mantel.test${path}`, { redirect: "manual" });
      expect(res.status, path).toBe(503);
      expect(await res.json(), path).toEqual({ error: "access_not_configured" });
    }
    expect(fake.seen).toEqual([]);
  });
});
