/**
 * A deploy shows on the wall by itself (rubric criterion 9), and the header never wraps
 * (criterion 4). Each test names the change that would make it fail.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { cp, mkdtemp, writeFile, readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { buildId, createServer } from "../src/server.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

async function copyPublic(): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), "mantel-pub-"));
  await cp("public", d, { recursive: true });
  return d;
}

describe("build id", () => {
  it("is the same for the same page files and changes when one changes (fails if it ignored file contents)", async () => {
    const d = await copyPublic();
    const a = await buildId(d);
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(await buildId(d)).toBe(a);
    const css = path.join(d, "panel.css");
    await writeFile(css, (await readFile(css, "utf8")) + "\n/* changed */\n");
    expect(await buildId(d)).not.toBe(a);
  });

  it("changes when the page script changes too, not only the styles", async () => {
    const d = await copyPublic();
    const a = await buildId(d);
    const js = path.join(d, "panel.mjs");
    await writeFile(js, (await readFile(js, "utf8")) + "\n// changed\n");
    expect(await buildId(d)).not.toBe(a);
  });

  it("is served at /api/version, not cached, and says nothing else", async () => {
    const d = await mkdtemp(path.join(tmpdir(), "mantel-media-"));
    const library = new MediaLibrary(d);
    await library.refresh();
    const s = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: d, SCREENSAVER_PORT: "0" }), library);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    const port = (s.address() as AddressInfo).port;
    const res = await new Promise<{ status: number; body: string; cache: string | undefined }>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path: "/api/version" }, (r) => {
        let b = "";
        r.on("data", (c) => (b += c));
        r.on("end", () => resolve({ status: r.statusCode ?? 0, body: b, cache: r.headers["cache-control"] as string | undefined }));
      }).on("error", reject);
    });
    s.close();
    expect(res.status).toBe(200);
    expect(res.cache).toBe("no-store");
    const body = JSON.parse(res.body);
    expect(Object.keys(body)).toEqual(["build"]);
    expect(body.build).toBe(await buildId());
  });
});

describe("when the wall reloads itself", () => {
  it("reloads when the build changed and no sheet is open", () => {
    expect(R.shouldReload("aaaaaaaaaaaa", "bbbbbbbbbbbb", false)).toBe(true);
  });
  it("waits while a sheet is open, so nothing half-typed is lost", () => {
    expect(R.shouldReload("aaaaaaaaaaaa", "bbbbbbbbbbbb", true)).toBe(false);
  });
  it("does not reload for the same build, or when either build is unknown", () => {
    expect(R.shouldReload("aaaaaaaaaaaa", "aaaaaaaaaaaa", false)).toBe(false);
    expect(R.shouldReload(null, "bbbbbbbbbbbb", false)).toBe(false);
    expect(R.shouldReload("aaaaaaaaaaaa", null, false)).toBe(false);
    expect(R.shouldReload("aaaaaaaaaaaa", "<script>", false)).toBe(false);
  });
  it("the page checks /api/version and reloads through shouldReload", () => {
    const panel = readFileSync("public/panel.mjs", "utf8");
    expect(panel).toContain('"/api/version"');
    expect(panel).toMatch(/R\.shouldReload\(/);
    expect(panel).toMatch(/location\.reload\(\)/);
  });
});

describe("criterion 4: the header never wraps", () => {
  const CSS = readFileSync("public/panel.css", "utf8");
  const rule = (sel: string) => {
    const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return [...CSS.matchAll(new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`, "g"))].map((m) => m[1]).join(";");
  };
  it("date, time and weather keep to one line", () => {
    for (const sel of ["#pdate", "#ptime", "#pweather"]) expect(rule(sel), sel).toMatch(/white-space:\s*nowrap/);
  });
  it("the week range is what gives way, shortened with an ellipsis rather than pushing the clock", () => {
    const r = rule(".week-range");
    expect(r).toMatch(/min-width:\s*0/);
    expect(r).toMatch(/text-overflow:\s*ellipsis/);
    expect(r).toMatch(/white-space:\s*nowrap/);
    // At Small and Medium the bar keeps one width (rubric tracker row 3, measured in scripts/header-wiring.mjs);
    // at Large, where room runs out, it is the bar that gives way.
    expect(rule('#panel[data-text="large"] #pweek')).toMatch(/min-width:\s*0/);
  });
});
