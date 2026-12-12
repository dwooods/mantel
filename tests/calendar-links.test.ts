/**
 * Calendars from a link (2026-12-04): the /app/calendar-links pages and the session's feed calls, run in workerd
 * against a fake Skylight and a fake Cloudflare Access, through skylight-mcp's feed calls (1.30.0). Nothing here
 * touches real Skylight; the first real add is David's, on a calendar he picks.
 *
 * The property that matters most: the link is a secret. It may reach Skylight only in the body of the add call,
 * and the person's own page only as the form's carried value; never a log line, an error, an address, or any
 * other text on a page.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";

const HOUR = 60 * 60 * 1000;
const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const USER = "0b6f4c1e-1111-4222-8333-944445555666";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const SKY = {
  SKYLIGHT_FRAME_ID: "1234567",
  SKYLIGHT_TIMEZONE: "America/Los_Angeles",
  ACCESS_TEAM_DOMAIN: ACCESS_HOST,
  ACCESS_AUD: AUD,
  SKYLIGHT_WRITE_CALENDAR: "21",
  DISPLAY_CLIENT_ID: DISPLAY_ID,
  WRITE_BACKEND: "skylight",
};
const SECRET = "SECRETTOKEN123";
const LINK = `https://feeds.example.com/published/2/${SECRET}/basic.ics`;
const SECRET_PARTS = [SECRET, "published/2", "basic.ics"];

let built: Built;
let mf: Miniflare | undefined;
let fake: FakeSkylight;
let logs: string[];
let keys: { privateKey: webcrypto.CryptoKey; jwk: Record<string, unknown> };
const b64url = (data: Uint8Array | string): string => Buffer.from(data).toString("base64url");

beforeAll(async () => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
  const pair = await webcrypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = (await webcrypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;
  keys = { privateKey: pair.privateKey, jwk: { ...jwk, kid: "test-key-1", alg: "RS256", use: "sig" } };
}, 120_000);

afterEach(async () => {
  await mf?.dispose();
  mf = undefined;
});

async function boot(bindings: Record<string, string> = SKY): Promise<void> {
  fake = new FakeSkylight();
  fake.accessKeys = { keys: [keys.jwk] };
  logs = [];
  mf = start(built, { fake, bindings, sessionClass: "TestSession", logs });
  const res = await mf.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: "seed", args: [fake.credential(HOUR)] }) });
  expect(res.status).toBe(200);
}

async function accessToken(display = false): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const who = display ? { sub: "", common_name: DISPLAY_ID } : { sub: USER, email: "person@example.com" };
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...who }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

async function get(path: string, display = false) {
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken(display) } });
  return { status: res.status, text: await res.text(), headers: res.headers };
}

async function post(path: string, fields: [string, string][], opts: { display?: boolean; origin?: string } = {}) {
  const res = await mf!.dispatchFetch(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "Cf-Access-Jwt-Assertion": await accessToken(opts.display), Origin: opts.origin ?? ORIGIN, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });
  return { status: res.status, text: await res.text(), headers: res.headers };
}

/** The one-use ticket a preview or remove page carries for its commit (2026-12-11). */
function ticketOf(html: string): string {
  const m = /<input type="hidden" name="once" value="([0-9a-f]{32})">/.exec(html);
  if (!m) throw new Error(`no ticket on the page: ${html.slice(0, 400)}`);
  return m[1]!;
}
/** A ticket from a preview of a link that is not there yet (tickets are not tied to one link). */
async function addTicket(fields: [string, string][] = [["link", "https://other.example.org/cal.ics"]]): Promise<string> {
  return ticketOf((await post("/app/calendar-links/add/preview", fields)).text);
}
/** Preview, then commit with the preview's ticket, as the page does. */
async function subscribe(fields: [string, string][]) {
  const once = await addTicket(fields);
  return post("/app/calendar-links/add/commit", [["once", once], ...fields]);
}
async function removeTicket(id: string): Promise<string> {
  return ticketOf((await get(`/app/calendar-links/remove?id=${id}`)).text);
}

/** The page's text with the form's carried link values taken out: what remains must not hold the link. */
function withoutCarriedLink(html: string): string {
  return html.replace(/<input type="(?:hidden|text" inputmode="url)" name="link" value="[^"]*"/g, "<carried>");
}
function noSecretIn(text: string, where: string): void {
  for (const part of SECRET_PARTS) expect(text, where).not.toContain(part);
}
/** The link reached Skylight only in the add call's body. */
function onlyInAddBody(): void {
  for (const s of fake.seen) noSecretIn(`${s.host}${s.path}${s.search}`, "a request address");
  for (const w of fake.feedWrites) if (w.path !== "webcal_accounts") noSecretIn(w.body, `body of ${w.method} ${w.path}`);
  noSecretIn(logs.join("\n"), "the Worker's logs");
}

describe("the list page", () => {
  it("lists every calendar; only link calendars open a page to change or remove", async () => {
    await boot();
    // The list is Set up's Calendars tab now (David's card, 2026-12-05: "Tabs"); the old address opens it.
    const r = await get("/app/calendar-links");
    expect(r.status).toBe(200);
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    expect(r.text).toMatch(/id="tab-calendars" value="calendars" checked>/);
    expect(r.text).toContain('<h2>Subscribed calendars <span class="count">');
    // Subscribe wording throughout (David, 2026-12-05: "then use subscribe").
    expect(r.text).toContain("<h2>Subscribe to a calendar</h2>");
    expect(r.text).toContain("Team schedule");
    expect(r.text).toContain("example.com");
    // Every calendar is listed (David, 2026-12-04: "why are there missing calendars"), in two groups (2026-12-05):
    // the ones added by link, which open here, then Google's, which change in the Skylight app.
    expect(r.text).toContain("Mantel example calendar");
    expect(r.text).toContain("Shared with us");
    expect(r.text).toContain("Subscribed calendars <span class=\"count\">(1)</span>");
    expect(r.text).toContain("From Google <span class=\"count\">(2)</span>");
    // The tab opens with the new-events choices; the list starts at its own heading.
    const from = r.text.indexOf('<h2>Subscribed calendars <span class="count">');
    const tab = r.text.slice(from, r.text.indexOf("</section>", from));
    expect(tab.match(/<ul class="list">/g)).toHaveLength(2);
    expect(tab.indexOf("Team schedule")).toBeLessThan(tab.indexOf("From Google"));
    expect(tab.indexOf("From Google")).toBeLessThan(tab.indexOf("Mantel example calendar"));
    // The link calendar's row opens its page; the account calendars' rows are not links and say where to change them.
    expect(r.text).toContain('href="/app/calendar-links/people?id=22"');
    expect(r.text).not.toMatch(/(people|remove)\?id=2[13]/);
    expect(r.text.match(/Change these in the Skylight app/g)).toHaveLength(1);
    // Link calendars (the ones that open) come first, the Google ones after.
    expect(tab.indexOf("Team schedule")).toBeLessThan(tab.indexOf("Mantel example calendar"));
    // Fails if the stored feed address (scheme and path) is shown instead of the host.
    expect(r.text).not.toContain("webcal://example.com/feed");
    // Shown as typed (David's card, 2026-12-12), with autofill, autocorrect and password managers kept out.
    expect(r.text).toMatch(/<input type="text" inputmode="url" name="link" value="" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore data-bwignore required>/);
    expect(r.text).not.toContain('type="password" name="link"');
    expect(r.text).toContain('autocomplete="off"');
  });

  it("escapes a calendar name as family text", async () => {
    await boot();
    const sources = structuredClone(fake.sourceCalendars) as { data: any[] };
    sources.data[1].attributes.label = '<img src=x onerror=alert(1)>"';
    fake.sourceCalendars = sources;
    const r = await get("/app/calendar-links");
    expect(r.text).not.toContain("<img src=x");
    expect(r.text).toContain("&lt;img src=x onerror=alert(1)&gt;&quot;");
  });
});

describe("adding a calendar", () => {
  it("shows where to find the link, always open, never folded (David, 2026-12-07)", async () => {
    await boot();
    const r = await get("/app/setup?tab=calendars");
    expect(r.text).toContain("<div class=\"help\"><h3>Where's the link?</h3><dl>");
    expect(r.text).not.toContain("<summary>Where's the link?</summary>");
  });

  it("previews without sending the link anywhere, then adds once, links the person, and keeps the link out of every log and request address", async () => {
    await boot();
    const preview = await post("/app/calendar-links/add/preview", [["link", LINK], ["people", "Parent One"]]);
    expect(preview.status, preview.text).toBe(200);
    expect(preview.text).toContain("Subscribe to this calendar?");
    expect(preview.text).toContain("feeds.example.com");
    expect(preview.text).toContain("Parent One");
    // Fails if the preview calls Skylight's add.
    expect(fake.feedWrites).toEqual([]);
    noSecretIn(withoutCarriedLink(preview.text), "the preview page outside the carried field");

    const done = await post("/app/calendar-links/add/commit", [["once", ticketOf(preview.text)], ["link", LINK], ["people", "Parent One"]]);
    expect(done.status, done.text).toBe(200);
    expect(done.text).toContain("Subscribed to Spring league.");
    expect(done.text).toContain("Parent One");
    noSecretIn(done.text, "the done page");
    const adds = fake.feedWrites.filter((w) => w.path === "webcal_accounts");
    expect(adds).toHaveLength(1);
    expect(JSON.parse(adds[0]!.body)).toEqual({ sync_url: LINK });
    // The person's link was sent with the calendar's own label kept.
    const link = fake.feedWrites.find((w) => w.method === "PUT")!;
    expect(JSON.parse(link.body).categorizations.map((c: { category_id: string }) => String(c.category_id)).sort()).toEqual(["11", "61"]);
    onlyInAddBody();
    // One audit line, with no link in it.
    expect(logs.filter((l) => l.includes("calendar-link-write"))).toHaveLength(1);
  });

  it("treats the webcal form of a calendar already there as the same one: says so and adds nothing", async () => {
    await boot();
    await subscribe([["link", LINK]]);
    fake.feedWrites = [];
    const webcal = LINK.replace("https://", "webcal://");
    const preview = await post("/app/calendar-links/add/preview", [["link", webcal]]);
    expect(preview.text).toContain("You are already subscribed to that calendar.");
    // Names the calendar already there and offers Change who for it (1.31.0 existing).
    expect(preview.text).toContain("Spring league");
    expect(preview.text).toMatch(/href="\/app\/calendar-links\/people\?id=60"/);
    noSecretIn(withoutCarriedLink(preview.text), "the already-there preview outside the carried field");
    // Fails if the already-there preview still offers Add it.
    expect(preview.text).not.toContain("Add it");
    const commit = await post("/app/calendar-links/add/commit", [["once", await addTicket()], ["link", webcal]]);
    expect(commit.text).toContain("was already subscribed");
    expect(fake.feedWrites.filter((w) => w.path === "webcal_accounts")).toEqual([]);
    // Back returns to the list with the form as it was (David, 2026-12-04: Back showed the form alone).
    const back = await post("/app/calendar-links/add/edit", [["link", webcal]]);
    expect(back.text).toContain('<ul class="list">');
    expect(back.text).toContain("Spring league");
    expect(back.text).toContain(`value="${webcal}"`);
    noSecretIn(withoutCarriedLink(back.text), "the list after Back, outside the carried field");
    onlyInAddBody();
  });

  it("refuses a link Skylight cannot read, says so plainly, and never repeats the link outside the field", async () => {
    await boot();
    fake.feedReject = true;
    const r = await subscribe([["link", LINK]]);
    expect(r.status).toBe(422);
    expect(r.text).toContain("Skylight could not read that link as a calendar.");
    // A dead host and a page that is not a calendar get the same answer from Skylight, so one message covers both.
    expect(r.text).toContain("and that the link still works.");
    // Skylight's own error text echoes the link; fails if any of it reaches the page.
    expect(r.text).not.toContain("not a Calendar URL");
    noSecretIn(withoutCarriedLink(r.text), "the error page outside the carried field");
    onlyInAddBody();
  });

  it("on a refused preview, gives the form back without repeating the link anywhere but the field", async () => {
    await boot();
    const r = await post("/app/calendar-links/add/preview", [["link", LINK], ["people", "Nobody Here"]]);
    expect(r.status).toBe(400);
    expect(r.text).toContain("Skylight has no one by that name.");
    noSecretIn(withoutCarriedLink(r.text), "the refused preview outside the carried field");
    expect(fake.feedWrites).toEqual([]);
  });

  it("refuses something that is not a link before anything is sent", async () => {
    await boot();
    const r = await post("/app/calendar-links/add/preview", [["link", "file:///etc/passwd"]]);
    expect(r.status).toBe(400);
    expect(r.text).toContain("A calendar link starts with https:// or webcal://.");
    expect(fake.feedWrites).toEqual([]);
  });

  // skylight-mcp 1.33.0 names why a link is refused (addressReason) before anything is sent; each reason gets its
  // own plain words, and the page never repeats the link outside the field.
  const REFUSED: [string, string, string][] = [
    ["spaces", "https://feeds.example.com/published/2/SECRETTOKEN123/basic .ics", "That link has spaces in it."],
    ["pasted twice", `${LINK}${LINK}`, "That looks like the link pasted twice."],
    ["user name and password", "https://someone:SECRETTOKEN123@feeds.example.com/published/2/basic.ics", "That link has a user name or password in it"],
    ["private address", "https://192.168.1.50/published/2/SECRETTOKEN123/basic.ics", "only works on a home or office network"],
    ["home network name", "webcal://nas.local/published/2/SECRETTOKEN123/basic.ics", "only works on a home or office network"],
    ["one-word host", "https://intranet/published/2/SECRETTOKEN123/basic.ics", "only works on a home or office network"],
  ];
  for (const [what, link, words] of REFUSED) {
    it(`says why a link is refused (${what}), sending nothing to Skylight`, async () => {
      await boot();
      for (const path of ["/app/calendar-links/add/preview", "/app/calendar-links/add/commit"]) {
        const fields: [string, string][] = path.endsWith("commit") ? [["once", await addTicket()], ["link", link]] : [["link", link]];
        const r = await post(path, fields);
        expect(r.status, `${path} ${r.text.slice(0, 300)}`).toBe(400);
        expect(r.text).toContain(words);
        expect(r.text).not.toContain("does not look like a calendar link");
        noSecretIn(withoutCarriedLink(r.text), `the refused ${what} page outside the carried field`);
      }
      expect(fake.feedWrites).toEqual([]);
      expect(fake.seen.filter((s) => s.path.includes("webcal"))).toEqual([]);
      noSecretIn(logs.join("\n"), "the Worker's logs");
    });
  }

  it("when the calendar lands but the people do not, offers Pick who it is for, not a second add", async () => {
    await boot();
    fake.feedLinksIgnored = true;
    const r = await subscribe([["link", LINK], ["people", "Parent One"]]);
    expect(r.text, r.text).toContain("Subscribed, but who it is for did not save.");
    expect(r.text).toMatch(/href="\/app\/calendar-links\/people\?id=\d+"/);
    expect(r.text).not.toContain("/add/commit");
    expect(fake.feedWrites.filter((w) => w.path === "webcal_accounts")).toHaveLength(1);
    onlyInAddBody();
  });
});

describe("a double tap (2026-12-11)", () => {
  // The pages run no script, so nothing stops a second tap; on 2026-12-04 the live add said "already on the wall"
  // after a double tap that had in fact added the calendar. Skylight reads the feed during an add, so it is slow.
  it("sends one add when Subscribe is tapped twice while the first is still running, and both pages say Subscribed", async () => {
    await boot();
    fake.feedDelayMs = 300;
    const once = await addTicket([["link", LINK]]);
    const fields: [string, string][] = [["once", once], ["link", LINK]];
    const [a, b] = await Promise.all([post("/app/calendar-links/add/commit", fields), post("/app/calendar-links/add/commit", fields)]);
    expect(fake.feedWrites.filter((w) => w.path === "webcal_accounts")).toHaveLength(1);
    for (const r of [a, b]) {
      expect(r.status, r.text).toBe(200);
      expect(r.text).toContain("Subscribed to Spring league.");
      expect(r.text).not.toContain("already subscribed");
    }
    const lines = logs.filter((l) => l.includes("calendar-link-write"));
    expect(lines).toHaveLength(2);
    expect(lines.filter((l) => l.includes('"repeat":true'))).toHaveLength(1);
    onlyInAddBody();
  });

  it("answers a later resend of the same page with the first answer, writing nothing", async () => {
    await boot();
    const once = await addTicket([["link", LINK]]);
    await post("/app/calendar-links/add/commit", [["once", once], ["link", LINK]]);
    fake.feedWrites = [];
    const again = await post("/app/calendar-links/add/commit", [["once", once], ["link", LINK]]);
    expect(again.text).toContain("Subscribed to Spring league.");
    expect(fake.feedWrites).toEqual([]);
  });

  it("refuses a commit with no ticket, a made-up one, or one for another kind of page, sending nothing", async () => {
    await boot();
    for (const once of [null, "0".repeat(32), "not-a-ticket", await removeTicket("22")]) {
      const r = await post("/app/calendar-links/add/commit", [...(once ? ([["once", once]] as [string, string][]) : []), ["link", LINK]]);
      expect(r.status, String(once)).toBe(409);
      expect(r.text).toContain("This page is out of date, so nothing was sent.");
      noSecretIn(r.text, "the out-of-date page");
    }
    expect(fake.feedWrites).toEqual([]);
  });

  it("sends one remove when Unsubscribe is tapped twice, and both pages say Unsubscribed", async () => {
    await boot();
    fake.feedDelayMs = 300;
    const fields: [string, string][] = [["once", await removeTicket("22")], ["id", "22"]];
    const [a, b] = await Promise.all([post("/app/calendar-links/remove/commit", fields), post("/app/calendar-links/remove/commit", fields)]);
    expect(fake.feedWrites).toEqual([{ method: "DELETE", path: "source_calendars/22", body: "" }]);
    for (const r of [a, b]) expect(r.text, r.text).toContain("<h1>Unsubscribed</h1>");
  });
});

describe("changing whose a calendar is", () => {
  it("previews, then saves, and a no-change preview offers nothing to save", async () => {
    await boot();
    await subscribe([["link", LINK]]);
    fake.feedWrites = [];
    const same = await post("/app/calendar-links/people/preview", [["id", "60"]]);
    expect(same.status).toBe(400);
    expect(same.text).toContain("Pick at least one person.");
    const preview = await post("/app/calendar-links/people/preview", [["id", "60"], ["people", "Parent One"]]);
    expect(preview.text).toContain("Change who it is for?");
    expect(fake.feedWrites).toEqual([]);
    const saved = await post("/app/calendar-links/people/commit", [["id", "60"], ["people", "Parent One"]]);
    expect(saved.text).toContain("<h1>Saved</h1>");
    expect(fake.feedWrites.filter((w) => w.method === "PUT")).toHaveLength(1);
    fake.feedWrites = [];
    const again = await post("/app/calendar-links/people/preview", [["id", "60"], ["people", "Parent One"]]);
    expect(again.text).toContain("Nothing to change.");
    expect(again.text).not.toContain("people/commit");
  });
});

describe("removing a calendar", () => {
  it("asks first, writes nothing until Remove, then removes it", async () => {
    await boot();
    const ask = await get("/app/calendar-links/remove?id=22");
    expect(ask.text).toContain("Unsubscribe from this calendar?");
    expect(ask.text).toContain('class="btn main danger">Unsubscribe</button>');
    // The main action comes right after what it acts on, before Back (David, 2026-12-04).
    expect(ask.text.indexOf(">Unsubscribe</button>")).toBeLessThan(ask.text.lastIndexOf(">Back</a>"));
    expect(ask.text).toContain("Team schedule");
    expect(fake.feedWrites).toEqual([]);
    const done = await post("/app/calendar-links/remove/commit", [["once", ticketOf(ask.text)], ["id", "22"]]);
    expect(done.text).toContain("<h1>Unsubscribed</h1>");
    // Said once, in the heading (David, 2026-12-04: "Removed" then "Removed.").
    expect(done.text).not.toContain("Unsubscribed.");
    expect(fake.feedWrites).toEqual([{ method: "DELETE", path: "source_calendars/22", body: "" }]);
    expect((await get("/app/calendar-links")).text).not.toContain("Team schedule");
  });

  it("refuses an account calendar and writes nothing", async () => {
    await boot();
    // A ticket from another calendar's page: the session still refuses the account calendar itself.
    const r = await post("/app/calendar-links/remove/commit", [["once", await removeTicket("22")], ["id", "21"]]);
    expect(r.status).toBe(409);
    expect(r.text).toContain("can only be changed in the Skylight app");
    expect(fake.feedWrites).toEqual([]);
  });
});

describe("who may use it", () => {
  it("refuses the display's service token, another origin and a backend that is not Skylight, sending nothing", async () => {
    await boot();
    expect((await post("/app/calendar-links/add/commit", [["link", LINK]], { display: true })).status).toBe(403);
    expect((await get("/app/calendar-links", true)).status).toBe(403);
    expect((await post("/app/calendar-links/remove/commit", [["id", "22"]], { origin: "https://evil.example.net" })).status).toBe(403);
    expect(fake.feedWrites).toEqual([]);
    await mf!.dispose();
    await boot({ ...SKY, WRITE_BACKEND: "google" });
    const r = await post("/app/calendar-links/add/commit", [["link", LINK]]);
    expect(r.status).toBe(503);
    expect(fake.feedWrites).toEqual([]);
  });

  it("answers GET only where a page is, and 404 for anything else under the path", async () => {
    await boot();
    expect((await post("/app/calendar-links", [])).status).toBe(405);
    expect((await get("/app/calendar-links/add/commit")).status).toBe(405);
    expect((await get("/app/calendar-links/nope")).status).toBe(404);
  });
});
