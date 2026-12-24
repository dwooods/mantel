/**
 * Add site on a meal (David, 2026-12-24): a link whose site isn't listed says so and can be added on the kitchen
 * screen. Only a site's name is kept, only this server's own page can add one, and the viewer opens it without a restart.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as R from "../public/panel-render.mjs";
import { AddedSites, addedSitesFileFor, MAX_ADDED_SITES } from "../src/added-sites.js";
import { loadConfig } from "../src/config.js";
import { matchLink, siteToAdd, type LinkSite } from "../src/link-sites.js";
import { MediaLibrary } from "../src/media.js";
import { createScreenServer, ScreenService } from "../src/screen.js";
import { fetchSites } from "../src/screen-cli.js";
import { createServer } from "../src/server.js";
import { Viewer } from "../src/viewer.js";

const LISTED: LinkSite[] = [{ host: "example.org", kind: "recipe" }];
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

async function folder(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "added-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function listen(s: http.Server): Promise<number> {
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  cleanups.push(() => { s.closeAllConnections(); return new Promise((r) => s.close(r)); });
  return (s.address() as AddressInfo).port;
}
async function pi(added: AddedSites | null): Promise<number> {
  const dir = await folder();
  const library = new MediaLibrary(dir);
  const links = { sites: () => added?.all() ?? LISTED, ...(added ? { add: (h: unknown) => added.add(h) } : {}) };
  const none = undefined;
  return listen(createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir, SCREENSAVER_PORT: "0" }), library, none, none, none, none, none, none, none, none, none, none, none, none, none, none, links));
}
const post = (port: number, body: string, headers: Record<string, string> = {}) =>
  fetch(`http://127.0.0.1:${port}/api/links/add`, { method: "POST", body, headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}`, ...headers } });

describe("the sites added on a meal", () => {
  it("are kept by host name across a restart, and join the Pi's list", async () => {
    const file = path.join(await folder(), "link-sites-added.json");
    const a = new AddedSites(file, LISTED);
    await a.load();
    expect(await a.add("www.Example.net")).toEqual({ ok: true, host: "example.net" });
    const b = new AddedSites(file, LISTED);
    await b.load();
    expect(b.all()).toEqual([...LISTED, { host: "example.net", kind: "recipe" }]);
    expect(matchLink("https://www.example.net/pie", b.all())).not.toBeNull();
  });
  it("two added at once are both kept, and one already open is not listed twice", async () => {
    const file = path.join(await folder(), "x.json");
    const a = new AddedSites(file, LISTED);
    await Promise.all([a.add("one.example.net"), a.add("two.example.net"), a.add("one.example.net"), a.add("www.example.org")]);
    expect(JSON.parse(await readFile(file, "utf8")).map((s: LinkSite) => s.host)).toEqual(["one.example.net", "two.example.net"]);
  });
  it("a save that fails adds nothing", async () => {
    const a = new AddedSites(path.join(await folder(), "gone", "x.json"), LISTED);
    expect(await a.add("example.net")).toEqual({ ok: false, reason: "not_saved" });
    expect(a.all()).toEqual(LISTED);
  });
  it("a broken file adds nothing, and the list has an end", async () => {
    const file = path.join(await folder(), "x.json");
    await writeFile(file, "{nope");
    const a = new AddedSites(file, LISTED);
    await a.load();
    expect(a.all()).toEqual(LISTED);
    await writeFile(file, JSON.stringify(Array.from({ length: MAX_ADDED_SITES }, (_, i) => ({ host: `s${i}.example.net`, kind: "recipe" }))));
    await a.load();
    expect(await a.add("example.com")).toEqual({ ok: false, reason: "full" });
  });
  it("live beside the settings, or nowhere", () => {
    expect(addedSitesFileFor("/var/lib/x/settings.json")).toBe("/var/lib/x/link-sites-added.json");
    expect(addedSitesFileFor(null)).toBeNull();
  });
});

describe("which links offer Add site", () => {
  const cases: [string, string | null][] = [
    ["https://www.example.net/pie", "example.net"],
    ["https://recipes.example.net/pie", "recipes.example.net"],
    ["https://m.youtube.com/watch?v=abcdefghijk", "m.youtube.com"],
    ["https://docs.google.com/document/d/abc", "docs.google.com"],
    ["http://example.net/pie", null],
    ["https://example.net:8443/pie", null],
    ["https://example.org@example.net/", null],
    ["https://192.168.1.50/", null],
    ["https://nas.local/", null],
    ["https://localhost/", null],
  ];
  it.each(cases)("%s: %s, on the page and on the Pi alike", (url, host) => {
    expect(R.addableHost(url)).toBe(host);
    if (host) expect(siteToAdd(host)?.host).toBe(host);
    else if (/^https:\/\/[^:@]+\/$/.test(url)) expect(siteToAdd(new URL(url).hostname)).toBeNull();
  });
  it("names the kind for the button's words", () => {
    expect([siteToAdd("youtu.be"), siteToAdd("docs.google.com"), siteToAdd("example.net")].map((s) => s?.kind)).toEqual(["video", "doc", "recipe"]);
  });
});

describe("the meal's words", () => {
  const text = "Try https://www.example.net/pie\nPlan: https://example.org/a <b>";
  it("say a site can't open yet, with Add site, and keep the listed link's number", () => {
    const html = R.linkedText(text, LISTED, "description", true);
    expect(html).toContain("Can't open example.net yet");
    expect(html).toContain('data-meal-act="site" data-meal-site="example.net">Add site</button>');
    expect(html).toContain('data-meal-link="0"');
    expect(html).not.toContain("/pie");
    expect(html).toContain("&lt;b&gt;");
    expect(R.nthLink(text, LISTED, 0)?.url).toBe("https://example.org/a");
  });
  it("stay plain where adding isn't set up", () => {
    expect(R.linkedText(text, LISTED, "description")).toContain("https://www.example.net/pie");
  });
});

describe("POST /api/links/add", () => {
  it("adds a site from this server's own page, and /api/links has it at once", async () => {
    const a = new AddedSites(path.join(await folder(), "x.json"), LISTED);
    const port = await pi(a);
    expect((await post(port, JSON.stringify({ host: "example.net" }))).status).toBe(200);
    const j = await (await fetch(`http://127.0.0.1:${port}/api/links`)).json();
    expect(j).toEqual({ sites: [...LISTED, { host: "example.net", kind: "recipe" }], canAdd: true });
  });
  it("refuses another page, another type, a bad host and a list that isn't set up", async () => {
    const a = new AddedSites(path.join(await folder(), "x.json"), LISTED);
    const port = await pi(a);
    const body = JSON.stringify({ host: "example.net" });
    expect((await post(port, body, { Origin: "https://example.com" })).status).toBe(403);
    expect((await post(port, body, { "Content-Type": "text/plain" })).status).toBe(403);
    expect((await post(port, JSON.stringify({ host: "192.168.1.50" }))).status).toBe(400);
    expect((await post(port, "null")).status).toBe(400);
    expect((await fetch(`http://127.0.0.1:${port}/api/links/add`)).status).toBe(405);
    expect(a.all()).toEqual(LISTED);
    expect((await post(await pi(null), body)).status).toBe(503);
  });
});

describe("the screen service", () => {
  it("opens a site added since it started, asking the Pi server only for a site it doesn't know", async () => {
    const added = new AddedSites(path.join(await folder(), "x.json"), LISTED);
    const port = await pi(added);
    let sites: readonly LinkSite[] = LISTED;
    const readSites = vi.fn(async () => { sites = (await fetchSites(`http://127.0.0.1:${port}/api/links`)) ?? sites; });
    const spawned: string[] = [];
    const viewer = new Viewer({ sites: () => sites, profileDir: "/tmp/none", idleMs: 60_000, spawn: (url) => { spawned.push(url); return { pid: 1, once: () => undefined }; }, kill: () => undefined });
    const service = new ScreenService({ screen: { read: async () => "on", set: async () => undefined }, failSafeMs: 60_000 });
    const origin = "http://127.0.0.1:8787";
    // The server checks its own port in Host, so find a free one first.
    const probe = http.createServer();
    const sp = await listen(probe);
    await new Promise((r) => probe.close(r));
    const screen = createScreenServer(service, { origin, port: sp, viewer, readSites });
    await new Promise<void>((r) => screen.listen(sp, "127.0.0.1", r));
    cleanups.push(() => { screen.closeAllConnections(); screen.close(); });
    const open = (url: string) => fetch(`http://127.0.0.1:${sp}/viewer/open`, { method: "POST", headers: { Origin: origin, "Content-Type": "text/plain" }, body: JSON.stringify({ url }) });
    expect((await open("https://example.org/a")).status).toBe(200);
    expect(readSites).not.toHaveBeenCalled();
    expect((await open("https://example.net/pie")).status).toBe(403);
    await added.add("example.net");
    expect((await open("https://example.net/pie")).status).toBe(200);
    expect(spawned).toEqual(["https://example.org/a", "https://example.net/pie"]);
  });
  it("keeps what it knows when the Pi server doesn't answer", async () => {
    expect(await fetchSites("http://127.0.0.1:9/api/links")).toBeNull();
  });
});
