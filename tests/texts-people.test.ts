/**
 * Who may text the wall (2026-12-04): the /app/texts/people pages and TextsBox's saved list, in workerd, with a fake
 * Cloudflare Access and emails handed in as Email Routing would. Nothing real is sent or read.
 *
 * Add and rename save in one tap (David, 2026-12-04: "remove" the preview); remove still asks first.
 *
 * What matters: a change made on the phone decides the very next text (no deploy); the display's token cannot change
 * the list; a commit made against a stale list saves nothing; numbers never reach a log line or an address.
 */
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ENVELOPE_FROM, FORWARDER, MAILBOX, SENDERS, voiceEmail } from "./fixtures/voice-email";
import { ACCESS_HOST, build, FakeSkylight, start, type Built } from "./helpers/workerd";

const AUD = "test-audience-tag";
const ORIGIN = "http://mantel.test";
const DISPLAY_ID = "0123456789abcdef0123456789abcdef.access";
const BASE = { SKYLIGHT_TIMEZONE: "America/Los_Angeles", ACCESS_TEAM_DOMAIN: ACCESS_HOST, ACCESS_AUD: AUD, DISPLAY_CLIENT_ID: DISPLAY_ID };
const TEXTS = { TEXTS_MAILBOX: MAILBOX, TEXTS_FORWARDER: FORWARDER, TEXTS_SENDERS: SENDERS };
const PAGE = "/app/texts/people";
const NEW = "15555550177"; // not on TEXTS_SENDERS

let built: Built;
let mf: Miniflare | undefined;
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

type Who = "person" | "display";
async function accessToken(who: Who): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test-key-1", typ: "JWT" }));
  const claims = who === "person" ? { sub: "person-1" } : { sub: "", common_name: DISPLAY_ID };
  const payload = b64url(JSON.stringify({ iss: `https://${ACCESS_HOST}`, aud: [AUD], exp: now + 300, iat: now, nbf: now - 5, ...claims }));
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

function boot(texts: Record<string, string> = TEXTS): void {
  const sky = new FakeSkylight();
  sky.accessKeys = { keys: [keys.jwk] };
  logs = [];
  mf = start(built, { fake: sky, bindings: { ...BASE, ...texts }, sessionClass: "TestSession", logs });
}

async function op(name: string, args: unknown[] = []): Promise<any> {
  const res = await mf!.dispatchFetch(`${ORIGIN}/__test`, { method: "POST", body: JSON.stringify({ op: name, args }) });
  return ((await res.json()) as any).result;
}
const email = (sender: string) => op("email", [{ from: ENVELOPE_FROM, to: MAILBOX, raw: voiceEmail({ sender }) }]);

async function get(who: Who = "person"): Promise<{ status: number; html: string }> {
  const res = await mf!.dispatchFetch(`${ORIGIN}${PAGE}`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken(who) } });
  return { status: res.status, html: await res.text() };
}
async function post(path: string, fields: Record<string, string>, who: Who = "person", origin = ORIGIN): Promise<{ status: number; html: string }> {
  const res = await mf!.dispatchFetch(`${ORIGIN}${PAGE}${path}`, {
    method: "POST",
    headers: { "Cf-Access-Jwt-Assertion": await accessToken(who), "Content-Type": "application/x-www-form-urlencoded", Origin: origin },
    body: new URLSearchParams(fields).toString(),
  });
  return { status: res.status, html: await res.text() };
}
/** The hidden fields of the form posting to `action` on a page. */
function formOf(html: string, action: string): Record<string, string> {
  const at = html.indexOf(`action="${PAGE}${action}"`);
  expect(at, action).toBeGreaterThan(-1);
  const end = html.indexOf("</form>", at);
  const out: Record<string, string> = {};
  for (const m of html.slice(at, end).matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) {
    out[m[1]!] = m[2]!.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  }
  return out;
}

describe("the list", () => {
  it("starts as TEXTS_SENDERS and says so", async () => {
    boot();
    const { status, html } = await get();
    expect(status).toBe(200);
    expect(html).toContain("Mom");
    expect(html).toContain("(555) 555-0100");
    expect(html).toContain("comes from the Worker's settings");
  });

  it("is for a signed-in person only: the display's token cannot read or change it", async () => {
    boot();
    expect((await get("display")).status).toBe(403);
    expect((await post("/add/commit", { number: NEW, name: "Gran" }, "display")).status).toBe(403);
  });

  it("refuses a POST from another origin", async () => {
    boot();
    expect((await post("/add/commit", { number: NEW, name: "Gran", ...formOf((await get()).html, "/add/commit") }, "person", "https://evil.example")).status).toBe(403);
  });
});

describe("a change on the phone decides the next text", () => {
  it("adding someone lets their next text through, with no deploy", async () => {
    boot();
    expect(await email(NEW)).toBe("not_listed");
    // One tap: the list page's form saves (David, 2026-12-04: no preview), and the done page shows the number written out.
    const done = await post("/add/commit", { ...formOf((await get()).html, "/add/commit"), number: "(555) 555-0177", name: " Gran " });
    expect(done.status).toBe(200);
    expect(done.html).toContain("Added Gran, (555) 555-0177.");
    expect(done.html).toContain("Who can text the wall"); // back on the list, not a page of its own
    expect(await email(NEW)).toBe("kept");
    const notes = (await op("texts:list", [Date.now()])) as any[];
    expect(notes[0].from).toBe("Gran");
    // Saved: TEXTS_SENDERS is no longer the list.
    expect((await get()).html).not.toContain("comes from the Worker's settings");
  });

  it("removing someone stops their texts", async () => {
    boot();
    expect(await email("15555550101")).toBe("kept");
    const ask = await post("/remove", { number: "+15555550101" });
    expect(ask.html).toContain("Remove Alex?");
    const gone = await post("/remove/commit", formOf(ask.html, "/remove/commit"));
    expect(gone.html).toContain("Removed Alex.");
    expect(gone.html).not.toContain('value="Alex"');
    expect(await email("15555550101")).toBe("not_listed");
    expect(await email("15555550100")).toBe("kept");
  });

  it("renaming someone changes the name on their next note", async () => {
    boot();
    // One page (David, 2026-12-04): the name is edited in the list, and the list comes back saying so.
    const after = await post("/rename/commit", { ...formOf((await get()).html, "/rename/commit"), name: "Grandma" });
    expect(after.html).toContain("Saved Grandma.");
    expect(after.html).toContain('value="Grandma"');
    expect(after.html).toContain("Who can text the wall");
    expect(await email("15555550100")).toBe("kept");
    expect(((await op("texts:list", [Date.now()])) as any[])[0].from).toBe("Grandma");
  });
});

describe("what is refused", () => {
  it("a bad number, a bad name or a number already listed", async () => {
    boot();
    const was = formOf((await get()).html, "/add/commit");
    expect((await post("/add/commit", { ...was, number: "12345", name: "Gran" })).html).toContain("does not look like a phone number");
    expect((await post("/add/commit", { ...was, number: NEW, name: "<b>Gran</b>" })).html).toContain("Type a first name");
    expect((await post("/add/commit", { ...was, number: "555 555 0100", name: "Gran" })).html).toContain("already on the list");
    expect(await email(NEW)).toBe("not_listed");
  });

  it("a commit against a list that changed meanwhile saves nothing", async () => {
    boot();
    const a = await get(); // a phone opens the list
    const b = await post("/remove", { number: "+15555550101" });
    expect((await post("/remove/commit", formOf(b.html, "/remove/commit"))).status).toBe(200);
    const late = await post("/add/commit", { ...formOf(a.html, "/add/commit"), number: NEW, name: "Gran" });
    expect(late.status).toBe(409);
    expect(late.html).toContain("Someone else changed the list");
    expect(await email(NEW)).toBe("not_listed");
  });

  it("the box itself refuses a malformed list", async () => {
    boot();
    const was = (await op("texts:senders", [SENDERS])).senders;
    expect(await op("texts:saveSenders", [[{ number: "5555550177", name: "Gran" }], was, SENDERS])).toBe("bad_input");
    expect(await op("texts:saveSenders", [[{ number: "+15555550177", name: "Gr<an" }], was, SENDERS])).toBe("bad_input");
    expect(await op("texts:saveSenders", [[{ number: "+15555550177", name: "A" }, { number: "+15555550177", name: "B" }], was, SENDERS])).toBe("bad_input");
    expect(await op("texts:saveSenders", [[{ number: "+15555550177", name: "Gran" }], was, SENDERS])).toBe("saved");
  });
});

describe("privacy", () => {
  it("no number or name in a log line or a link address", async () => {
    boot();
    await post("/add/commit", { ...formOf((await get()).html, "/add/commit"), number: NEW, name: "Gran" });
    const all = logs.join("\n");
    expect(all).toContain('"texts-people-write"');
    for (const s of ["5555550177", "555-0177", "Gran", "5555550100", "Mom"]) expect(all, s).not.toContain(s);
    expect((await get()).html).not.toMatch(/href="[^"]*\d{7}/);
  });

  it("one page: nothing pinned to the bottom, each name edited where it stands with Save beside it", async () => {
    boot();
    const list = (await get()).html;
    const ask = (await post("/remove", { number: "+15555550100" })).html;
    for (const html of [list, ask]) expect(html).not.toContain('class="bar"');
    expect(list).not.toContain(`${PAGE}/person`);
    expect(list.match(/>Save<\/button>/g)).toHaveLength(2);
    const save = list.indexOf(">Save</button>"), remove = list.indexOf(">Remove</button>");
    expect(list.indexOf('value="Mom"')).toBeLessThan(save);
    expect(save).toBeLessThan(remove);
    // A delete still asks, and keeping them is last.
    expect(ask.indexOf(">Remove</button>")).toBeLessThan(ask.indexOf(">Keep Mom</a>"));
  });

  it("names are escaped as family text", async () => {
    boot({ ...TEXTS, TEXTS_SENDERS: "+15555550100=O'Brien" });
    expect((await get()).html).toContain("O&#39;Brien");
  });
});
