/**
 * Apps > YouTube (David, 2026-12-02: "Channels and playlists you pick"): the picks file, the guard's player-page
 * rule for playlists, the viewer opening a pick by its place only, and the routes that carry it.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { appsFile, iconFor, isLanAddress, parseApps, parseWebApp, pickUrl, picksForPage, webForPage, type WebApp, type YouTubePick } from "../src/apps.js";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { createScreenServer, ScreenService, type Power, type ScreenSwitch, type Target } from "../src/screen.js";
import { createServer } from "../src/server.js";
import { guardRules } from "../src/viewer-guard.js";
import { Viewer } from "../src/viewer.js";

const CHANNEL = "UC" + "a".repeat(20) + "_-";
const UPLOADS = "UU" + "a".repeat(20) + "_-";
const LIST = "PLx1y2z3_-abcdefghij";
const VIDEO = "abcDEF12_-x";
const PLAYER = "http://127.0.0.1:8787/player.html";

describe("the apps file", () => {
  it("reads channels, playlists and videos in order; a channel plays its uploads", () => {
    const { youtube, problems } = parseApps(JSON.stringify({ youtube: [
      { title: "  Cooking   channel ", channel: CHANNEL },
      { title: "Workout", playlist: LIST },
      { title: "One video", video: VIDEO },
    ] }));
    expect(problems).toEqual([]);
    expect(youtube).toEqual([
      { title: "Cooking channel", kind: "channel", list: UPLOADS },
      { title: "Workout", kind: "playlist", list: LIST },
      { title: "One video", kind: "video", video: VIDEO },
    ]);
  });

  it("drops a bad entry, says why without echoing the id, and keeps the rest", () => {
    const { youtube, problems } = parseApps(JSON.stringify({ youtube: [
      { title: "", video: VIDEO },
      { title: "Two kinds", video: VIDEO, playlist: LIST },
      { title: "None" },
      { title: "Short video", video: "abc" },
      { title: "Not a channel", channel: "PL" + "a".repeat(22) },
      { title: "Odd list", playlist: "PL<script>aaaaaaa" },
      { title: "Search", playlist: "https://www.youtube.com/results?q=x" },
      "a string",
      { title: "Good", playlist: LIST },
    ] }));
    expect(youtube).toEqual([{ title: "Good", kind: "playlist", list: LIST }]);
    expect(problems).toHaveLength(8);
    expect(problems.join("\n")).not.toContain("script");
    expect(problems.join("\n")).not.toContain("results");
  });

  it("fails closed on a file that is not the right shape", () => {
    for (const text of ["", "not json", "[]", "null", '{"youtube": {}}', '{"other": []}']) {
      const r = parseApps(text);
      expect(r.youtube).toEqual([]);
      expect(r.problems).toHaveLength(1);
    }
  });

  it("keeps at most 60 picks and cuts titles to 40 characters, saying so", () => {
    const many = Array.from({ length: 70 }, (_, i) => ({ title: `Pick ${i} ` + "x".repeat(80), video: VIDEO }));
    const { youtube, problems } = parseApps(JSON.stringify({ youtube: many }));
    expect(youtube).toHaveLength(60);
    expect(youtube[0]!.title).toHaveLength(40);
    expect(problems).toHaveLength(71);
    expect(problems[0]).toBe("apps: YouTube pick 1's title is over 40 characters; cut to fit its tile");
    expect(problems.at(-1)).toBe("apps: 70 YouTube picks; only the first 60 are kept");
  });

  it("the path must be absolute and end in .json", () => {
    expect(appsFile(undefined)).toBeNull();
    expect(appsFile("/etc/mantel/apps.json")).toBe("/etc/mantel/apps.json");
    for (const bad of ["apps.json", "/etc/mantel/apps", "/etc/../tmp/apps.json"]) expect(() => appsFile(bad)).toThrow();
  });

  it("a pick opens the wall's player page; the page is told titles and kinds only", () => {
    const picks: YouTubePick[] = [{ title: "A", kind: "channel", list: UPLOADS }, { title: "B", kind: "video", video: VIDEO }];
    expect(pickUrl(picks[0]!, PLAYER)).toBe(`${PLAYER}?list=${UPLOADS}`);
    expect(pickUrl(picks[1]!, PLAYER)).toBe(`${PLAYER}?v=${VIDEO}`);
    expect(JSON.stringify(picksForPage(picks))).toBe('[{"title":"A","kind":"channel"},{"title":"B","kind":"video"}]');
  });
});

describe("the guard with YouTube picks", () => {
  const ruleFor = (rules: object[]) => (rules as Array<Record<string, any>>).find((r) => r.id === 3);
  it("allows the player page with one playlist when there are picks, even with YouTube off the link list", () => {
    expect(ruleFor(guardRules([{ host: "example.org", kind: "recipe" }]))).toBeUndefined();
    const rule = ruleFor(guardRules([{ host: "example.org", kind: "recipe" }], PLAYER, true));
    const re = new RegExp(rule.condition.regexFilter);
    expect(re.test(`${PLAYER}?list=${LIST}`)).toBe(true);
    expect(re.test(`${PLAYER}?list=${UPLOADS}`)).toBe(true);
    expect(re.test(`${PLAYER}?v=${VIDEO}`)).toBe(true);
    // No length bound in the rule: Chromium drops a DNR regex with {10,64} (too big once compiled; seen
    // 2026-12-02 in scripts/viewer-guard-chrome.mjs). public/player.html checks the length itself.
    for (const u of [`${PLAYER}?list=`, `${PLAYER}?list=${LIST}&next=https://example.net`, `${PLAYER}?list=${LIST}%2F`, `${PLAYER}?list=${LIST}/x`, `https://www.youtube.com/playlist?list=${LIST}`, `${PLAYER}?v=${VIDEO}&list=${LIST}`]) {
      expect(re.test(u)).toBe(false);
    }
  });
  it("no sites and no picks: everything stays blocked", () => {
    expect(guardRules([], PLAYER, false)).toHaveLength(1);
  });
});

describe("the viewer opens a pick by its place only", () => {
  const picks: YouTubePick[] = [{ title: "A", kind: "channel", list: UPLOADS }, { title: "B", kind: "video", video: VIDEO }];
  function make(list: YouTubePick[] = picks) {
    const spawned: string[] = [];
    const viewer = new Viewer({ sites: () => [], youtube: () => list, profileDir: "/p", idleMs: 1000, spawn: (u) => { spawned.push(u); return { pid: 7, once: () => undefined }; }, kill: () => undefined });
    return { viewer, spawned };
  }
  it("opens the listed playlist or video in the player, named YouTube on the Close bar", () => {
    const { viewer, spawned } = make();
    expect(viewer.openPick(0)).toEqual({ ok: true });
    expect(viewer.status()).toEqual({ open: true, host: "YouTube", hidden: false, app: null, music: false, held: false, sound: true });
    expect(viewer.openPick(1)).toEqual({ ok: true });
    expect(spawned).toEqual([`${PLAYER}?list=${UPLOADS}`, `${PLAYER}?v=${VIDEO}`]);
  });
  it("refuses anything that is not a place in the list", () => {
    const { viewer, spawned } = make();
    for (const n of [2, -1, 0.5, "0", null, undefined, { list: LIST }, NaN]) expect(viewer.openPick(n)).toEqual({ ok: false, reason: "not_allowed" });
    expect(make([]).viewer.openPick(0)).toEqual({ ok: false, reason: "not_allowed" });
    expect(spawned).toEqual([]);
  });
});

class StillScreen implements ScreenSwitch {
  actual: Target = "on";
  async read(): Promise<Power> { return this.actual; }
  async set(t: Target): Promise<void> { this.actual = t; }
}

function call(port: number, method: string, p: string, headers: Record<string, string>, body?: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: p, headers }, (res) => {
      let b = "";
      res.on("data", (c) => (b += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

describe("the routes", () => {
  const servers: http.Server[] = [];
  let dir: string;
  beforeAll(async () => { dir = await mkdtemp(path.join(tmpdir(), "mantel-apps-")); });
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });
  afterEach(() => servers.splice(0).forEach((s) => s.close()));

  it("the screen service opens {youtube: n} from the wall page only", async () => {
    const service = new ScreenService({ screen: new StillScreen(), failSafeMs: 120_000 });
    await service.start();
    const spawned: string[] = [];
    const viewer = new Viewer({ sites: () => [], youtube: () => [{ title: "A", kind: "playlist", list: LIST }], profileDir: "/p", idleMs: 1000, spawn: (u) => { spawned.push(u); return { pid: 9, once: () => undefined }; }, kill: () => undefined });
    const server = createScreenServer(service, { origin: "http://127.0.0.1:8787", port: 0, viewer });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    const wall = { host: "127.0.0.1:0", origin: "http://127.0.0.1:8787", "content-type": "text/plain" };
    expect((await call(port, "POST", "/viewer/open", { ...wall, origin: "https://evil.example" }, '{"youtube":0}')).status).toBe(403);
    expect((await call(port, "POST", "/viewer/open", wall, '{"youtube":1}')).status).toBe(403);
    expect((await call(port, "POST", "/viewer/open", wall, `{"youtube":"${LIST}"}`)).status).toBe(403);
    expect(spawned).toEqual([]);
    const r = await call(port, "POST", "/viewer/open", wall, '{"youtube":0}');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ open: true, host: "YouTube", hidden: false, app: null, music: false, held: false, sound: true });
    expect(spawned).toEqual([`${PLAYER}?list=${LIST}`]);
  });

  it("the Pi server lists titles and kinds, never an id; none set: an empty list", async () => {
    const config = loadConfig({ SCREENSAVER_MEDIA_DIR: dir, SCREENSAVER_PORT: "0" });
    const library = new MediaLibrary(dir);
    await library.refresh();
    const start = async (links?: Parameters<typeof createServer>[14]) => {
      const s = createServer(config, library, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, links);
      await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
      servers.push(s);
      return (s.address() as AddressInfo).port;
    };
    const on = await start({ sites: () => [], youtube: () => [{ title: "Cooking", kind: "channel", list: UPLOADS }] });
    const r = await call(on, "GET", "/api/apps", { host: "127.0.0.1" });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ youtube: [{ title: "Cooking", kind: "channel" }], web: [], youtubeAt: 0 });
    expect(r.body).not.toContain(UPLOADS);
    const off = await start();
    expect(JSON.parse((await call(off, "GET", "/api/apps", { host: "127.0.0.1" })).body)).toEqual({ youtube: [], web: [], youtubeAt: 0 });
  });
});

describe("the Apps screen's markup", async () => {
  const R = await import("../public/panel-render.mjs");
  const list = Array.from({ length: 10 }, (_v, i) => ({ title: i === 0 ? '<img src=x onerror=alert(1)> "q"' : `Pick ${i}`, kind: i % 2 ? "playlist" : "channel" }));
  it("escapes the household's titles and carries only each tile's place", () => {
    const html = R.renderApps(list, { page: 0, perPage: 4 }) as string;
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt; &quot;q&quot;");
    expect([...html.matchAll(/data-youtube="(\d+)"/g)].map((m) => m[1])).toEqual(["0", "1", "2", "3"]);
  });
  it("a later page carries the places of the whole list; a page past the end shows the last", () => {
    expect([...(R.renderApps(list, { page: 2, perPage: 4 }) as string).matchAll(/data-youtube="(\d+)"/g)].map((m) => m[1])).toEqual(["8", "9"]);
    expect([...(R.renderApps(list, { page: 9, perPage: 4 }) as string).matchAll(/data-youtube="(\d+)"/g)].map((m) => m[1])).toEqual(["8", "9"]);
    expect(R.appsPageCount(list, 4)).toBe(3);
  });
  it("says so while reading and when there are none; the bar shows only with two pages or more", () => {
    expect(R.renderApps(null)).toContain("Reading the list...");
    expect(R.renderApps([])).toContain("No YouTube channels on Mantel yet.");
    expect(R.appsBar(0, 1)).toBe("");
    expect(R.appsBar(0, 3)).toContain("Page 1 of 3");
    expect(R.appsBar(0, 3)).toMatch(/data-apps-page="-1"[^>]*disabled/);
  });
});

describe("web apps (Plex, David 2026-12-02)", () => {
  const PLEX: WebApp = { title: "Plex", url: "https://app.plex.tv/desktop/", hosts: ["plex.tv"] };
  it("reads a web app; hosts default to the address's own host", () => {
    const { web, problems } = parseApps(JSON.stringify({ web: [
      { title: "Plex", url: "https://app.plex.tv/desktop/", hosts: ["plex.tv"] },
      { title: "Other", url: "https://watch.example.org/home" },
    ] }));
    expect(problems).toEqual([]);
    expect(web).toEqual([PLEX, { title: "Other", url: "https://watch.example.org/home", hosts: ["watch.example.org"] }]);
  });
  it("drops an address that is not plain https or not on its own hosts, never echoing it", () => {
    const bad = [
      { title: "No url" },
      { title: "Http", url: "http://app.plex.tv/" },
      { title: "Port", url: "https://app.plex.tv:8443/" },
      { title: "User", url: "https://me:pw@app.plex.tv/" },
      { title: "Public ip", url: "http://8.8.8.8:32400/web" },
      { title: "Lan host typo", url: "http://192.168.1.50:32400/web", hosts: ["192.168.1.5"] },
      { title: "Lan ftp", url: "ftp://192.168.1.50/web" },
      { title: "Lan user", url: "http://me:pw@192.168.1.50:32400/web" },
      { title: "Off hosts", url: "https://app.plex.tv/", hosts: ["example.org"] },
      { title: "Bad host", url: "https://app.plex.tv/", hosts: ["plex.tv", "*.tv"] },
      { title: "No hosts", url: "https://app.plex.tv/", hosts: [] },
      { title: "", url: "https://app.plex.tv/" },
    ];
    const { web, problems } = parseApps(JSON.stringify({ web: bad }));
    expect(web).toEqual([]);
    expect(problems).toHaveLength(bad.length);
    expect(problems.join("\n")).not.toMatch(/plex|example|192\.168/);
  });
  it("Plex from the NAS (2026-12-13): a home-network address may use http and a port, and gets the Plex icon", () => {
    const r = parseWebApp({ title: "Plex", url: "http://192.168.1.50:32400/web", hosts: ["192.168.1.50", "plex.tv"] }, 1);
    expect(r.problems).toEqual([]);
    expect(r.app).toEqual({ title: "Plex", url: "http://192.168.1.50:32400/web", hosts: ["192.168.1.50", "plex.tv"] });
    expect(parseWebApp({ title: "Plex", url: "http://10.0.0.7:32400/web" }, 1).app?.hosts).toEqual(["10.0.0.7"]);
    expect(parseWebApp({ title: "Plex", url: "https://172.20.1.2:32400/web" }, 1).app).not.toBeNull();
    expect(iconFor("http://192.168.1.50:32400/web")).toBe("plex");
    expect(iconFor("http://192.168.1.50:8080/")).toBeNull();
    const rules = guardRules([], PLAYER, false, r.app!.hosts) as Array<Record<string, any>>;
    expect(rules.find((x) => x.id === 2)!.condition.requestDomains).toEqual(["192.168.1.50", "plex.tv"]);
  });
  it("only private IPv4 addresses count as the home network", () => {
    for (const ok of ["10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.0.1"]) expect(isLanAddress(ok)).toBe(true);
    for (const no of ["8.8.8.8", "172.15.0.1", "172.32.0.1", "192.169.0.1", "127.0.0.1", "192.168.1.256", "192.168.01.5", "192.168.1", "nas.local"]) expect(isLanAddress(no)).toBe(false);
  });
  it("a file with only web apps, or only picks, is fine; with neither it fails closed", () => {
    expect(parseApps(JSON.stringify({ web: [{ title: "Plex", url: "https://app.plex.tv/" }] })).problems).toEqual([]);
    expect(parseApps(JSON.stringify({ youtube: [] })).problems).toEqual([]);
    expect(parseApps("{}").problems).toHaveLength(1);
  });
  it("the guard allows exactly the app's hosts", () => {
    const rules = guardRules([], PLAYER, false, ["plex.tv", "tv.youtube.com"]) as Array<Record<string, any>>;
    expect(rules.find((r) => r.id === 2)!.condition.requestDomains).toEqual(["plex.tv", "tv.youtube.com"]);
    expect(rules.find((r) => r.id === 3)).toBeUndefined();
  });
  it("full YouTube (David, 2026-12-03): an Apps entry for youtube.com lets www.youtube.com load, while a link-list YouTube host still allows only the player page", () => {
    const yt = parseWebApp({ title: "YouTube", url: "https://www.youtube.com/", hosts: ["youtube.com", "accounts.google.com", "accounts.youtube.com"] }, 1);
    expect(yt.problems).toEqual([]);
    const withApp = guardRules([], PLAYER, false, yt.app!.hosts) as Array<Record<string, any>>;
    expect(withApp.find((r) => r.id === 2)!.condition.requestDomains).toContain("youtube.com");
    const linkOnly = guardRules([{ host: "youtube.com", kind: "video" }], PLAYER) as Array<Record<string, any>>;
    expect(linkOnly.find((r) => r.id === 2)?.condition.requestDomains ?? []).not.toContain("youtube.com");
  });
  it("the viewer opens a web app by its place only, named by its title; the page gets titles only", () => {
    const spawned: string[] = [];
    const v = new Viewer({ sites: () => [], web: () => [PLEX], profileDir: "/p", idleMs: 1000, spawn: (u) => { spawned.push(u); return { pid: 3, once: () => undefined }; }, kill: () => undefined });
    for (const n of [1, -1, "0", null, PLEX.url]) expect(v.openWeb(n)).toEqual({ ok: false, reason: "not_allowed" });
    expect(v.open(PLEX.url)).toEqual({ ok: false, reason: "not_allowed" });
    expect(v.openWeb(0)).toEqual({ ok: true });
    expect(v.status()).toEqual({ open: true, host: "Plex", hidden: false, app: 0, music: false, held: false, sound: true });
    expect(spawned).toEqual([PLEX.url]);
    expect(JSON.stringify(webForPage([PLEX]))).toBe('[{"title":"Plex","icon":"plex"}]');
  });
});

describe("music apps (David, 2026-12-07: Back to wall for Spotify, Pandora or any music app without video)", () => {
  it("Spotify and Pandora are music by default; video apps are not; the file can say either way; nothing else is read", () => {
    const r = parseApps(JSON.stringify({ web: [
      { title: "Spotify", url: "https://open.spotify.com/", hosts: ["spotify.com"] },
      { title: "Pandora", url: "https://www.pandora.com/", hosts: ["pandora.com"] },
      { title: "Plex", url: "https://app.plex.tv/desktop/" },
      { title: "Prime Video", url: "https://www.amazon.com/gp/video/storefront", hosts: ["amazon.com"], chromebook: true },
      { title: "YouTube", url: "https://www.youtube.com/" },
      { title: "YouTube TV", url: "https://tv.youtube.com/" },
      { title: "Radio", url: "https://radio.example.org/", music: true },
      { title: "Spotify video", url: "https://open.spotify.com/", music: false },
      { title: "Odd", url: "https://radio.example.org/", music: "yes" },
    ] }));
    expect(r.web.map((w) => [w.title, w.music === true])).toEqual([
      ["Spotify", true], ["Pandora", true], ["Plex", false], ["Prime Video", false], ["YouTube", false], ["YouTube TV", false], ["Radio", true], ["Spotify video", false],
    ]);
    expect(r.problems).toEqual(["apps: web app 9's music must be true or false; dropped"]);
  });

  it("the bar offers Back to Mantel only for an open music app", async () => {
    const R = await import("../public/panel-render.mjs");
    expect(R.renderViewerBar({ status: "open", host: "Spotify", music: true })).toContain('data-viewer="back"');
    for (const v of [{ status: "open", host: "Plex", music: false }, { status: "open", host: "example.org" }, { status: "opening", host: "Spotify", music: true }, { status: "failed", host: "Spotify", music: true }]) {
      expect(R.renderViewerBar(v)).not.toContain('data-viewer="back"');
      expect(R.renderViewerBar(v)).toContain('data-viewer="close"');
    }
  });
});

describe("Prime Video's Chromebook setting (David, 2026-12-02)", () => {
  it("is read only as true or false, and goes to the viewer's window only for that app", async () => {
    const { CHROMEBOOK_UA, viewerArgs } = await import("../src/viewer.js");
    const r = parseApps(JSON.stringify({ web: [
      { title: "Prime Video", url: "https://www.amazon.com/gp/video/storefront", hosts: ["amazon.com"], chromebook: true },
      { title: "Plex", url: "https://app.plex.tv/desktop/", chromebook: false },
      { title: "Odd", url: "https://app.plex.tv/", chromebook: "yes" },
    ] }));
    expect(r.web.map((w) => w.chromebook)).toEqual([true, undefined]);
    expect(r.problems).toEqual(["apps: web app 3's chromebook must be true or false; dropped"]);
    const seen: Array<string | undefined> = [];
    const v = new Viewer({ sites: () => [], web: () => r.web, profileDir: "/p", idleMs: 1000, spawn: (_u, _p, _e, ua) => { seen.push(ua); return { pid: 1, once: () => undefined }; }, kill: () => undefined });
    v.openWeb(0);
    v.openWeb(1);
    expect(seen).toEqual([CHROMEBOOK_UA, undefined]);
    expect(viewerArgs("https://x.example.org/", "/p", [], CHROMEBOOK_UA)).toContain(`--user-agent=${CHROMEBOOK_UA}`);
    expect(viewerArgs("https://x.example.org/", "/p").some((a) => a.startsWith("--user-agent"))).toBe(false);
  });
});

describe("the tiles' order (David, 2026-12-02: plex, prime, youtube, youtube tv)", async () => {
  const R = await import("../public/panel-render.mjs");
  const web = [
    { title: "Plex", url: "https://app.plex.tv/" }, { title: "Prime Video", url: "https://www.amazon.com/gp/video/storefront" },
    "youtube", { title: "YouTube TV", url: "https://tv.youtube.com/" },
  ];
  it("\"youtube\" in the web list places the YouTube tile; without it YouTube is first", () => {
    const r = parseApps(JSON.stringify({ web, youtube: [{ title: "A", video: VIDEO }] }));
    expect(r.problems).toEqual([]);
    expect(r.youtubeAt).toBe(2);
    const order = (apps: unknown) => [...(R.renderAppsHome(apps) as string).matchAll(/class="app-name">([^<]*)</g)].map((m) => m[1]);
    expect(order({ youtube: [{ title: "A", kind: "video" }], web: r.web.map((w) => ({ title: w.title })), youtubeAt: r.youtubeAt })).toEqual(["Plex", "Prime Video", "YouTube picks", "YouTube TV", "Daily word", "Trivia", "Lightkeeper", "Duck Dash", "Chess", "Timer"]);
    expect(parseApps(JSON.stringify({ web: web.filter((w) => w !== "youtube") })).youtubeAt).toBe(0);
    expect(order({ youtube: [{ title: "A", kind: "video" }], web: [{ title: "Plex" }] })).toEqual(["YouTube picks", "Plex", "Daily word", "Trivia", "Lightkeeper", "Duck Dash", "Chess", "Timer"]);
    expect(parseApps(JSON.stringify({ web: ["youtube", "youtube"] })).problems).toEqual(['apps: "youtube" is in the web list twice; the first place is kept']);
  });
});

describe("phone-style app tiles (David, 2026-12-03)", async () => {
  const R = await import("../public/panel-render.mjs");
  it("each service gets its own bundled icon from its address's host; anything else gets its first letter", () => {
    expect(iconFor("https://app.plex.tv/desktop/")).toBe("plex");
    expect(iconFor("https://www.amazon.com/gp/video/storefront")).toBe("primevideo");
    expect(iconFor("https://www.youtube.com/")).toBe("youtube");
    expect(iconFor("https://tv.youtube.com/")).toBe("youtubetv");
    expect(iconFor("https://open.spotify.com/")).toBe("spotify");
    expect(iconFor("https://www.pandora.com/")).toBe("pandora");
    expect(iconFor("https://notspotify.com/")).toBeNull();
    expect(iconFor("https://example.org/")).toBeNull();
    expect(iconFor("https://notplex.tv/")).toBeNull();
  });
  it("a tile is an icon with the name under it, and the page loads nothing from the services' sites", () => {
    const html = R.renderAppsHome({ youtube: [], web: [{ title: "Plex", icon: "plex" }, { title: "Prime Video", icon: "primevideo" }, { title: "YouTube", icon: "youtube" }, { title: "YouTube TV", icon: "youtubetv" }, { title: "Spotify", icon: "spotify" }, { title: "Pandora", icon: "pandora" }, { title: "<b>zoo</b>", icon: "nope" }] }) as string;
    for (const k of ["plex", "primevideo", "youtube", "youtubetv", "spotify", "pandora"]) expect(html).toContain(`app-icon-${k}"`);
    expect(html).toContain('app-icon-letter">&lt;</span>');
    expect(html).not.toContain("<b>zoo");
    expect(html).not.toMatch(/https?:|<img|url\(/);
    expect([...html.matchAll(/class="app-name">([^<]*)</g)].map((m) => m[1])).toEqual(["Plex", "Prime Video", "YouTube", "YouTube TV", "Spotify", "Pandora", "&lt;b&gt;zoo&lt;/b&gt;", "Daily word", "Trivia", "Lightkeeper", "Duck Dash", "Chess", "Timer"]);
  });
});
