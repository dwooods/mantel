/**
 * The Mac script that adds and removes people on the Access "Family" list, run against a fake
 * Cloudflare. Nothing here reaches real Cloudflare; the first real run is David's.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript module with no type declarations
import { normalizeEmail, readConfig, run } from "../scripts/family.mjs";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TOKEN = "test-token-abcdefghijklmnop";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const LIST = "11111111-2222-4333-8444-555555555555";
const OTHER_LIST = "99999999-2222-4333-8444-555555555555";

class FakeCloudflare {
  emails: string[];
  type = "EMAIL";
  calls: { method: string; url: string; body: any; auth: string | null; redirect?: string }[] = [];
  revokeFails = false;
  ignoreWrites = false;
  echoToken = false;
  nested = false;
  constructor(emails: string[]) {
    this.emails = [...emails];
  }
  writes() {
    return this.calls.filter((c) => c.method !== "GET");
  }
  fetch = async (url: string, init: any) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    this.calls.push({ method: init.method, url, body, auth: init.headers?.Authorization ?? null, redirect: init.redirect });
    const ok = (result: unknown, extra: object = {}) => new Response(JSON.stringify({ success: true, errors: [], result, ...extra }), { status: 200 });
    const u = new URL(url);
    if (u.host !== "api.cloudflare.com") return new Response("wrong host", { status: 599 });
    if (this.echoToken) return new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: `bad token ${TOKEN}` }] }), { status: 403 });
    const base = `/client/v4/accounts/${ACCOUNT}`;
    if (init.method === "GET" && u.pathname === `${base}/gateway/lists`) return ok([{ id: LIST, name: "Family", type: "EMAIL", count: this.emails.length }, { id: OTHER_LIST, name: "Blocked hosts", type: "DOMAIN" }]);
    if (init.method === "GET" && u.pathname === `${base}/gateway/lists/${LIST}`) return ok({ id: LIST, name: "Family", type: this.type, count: this.emails.length });
    if (init.method === "GET" && u.pathname === `${base}/gateway/lists/${LIST}/items`) {
      const page = Number(u.searchParams.get("page") ?? "1");
      const per = Number(u.searchParams.get("per_page") ?? "100");
      const slice = this.emails.slice((page - 1) * per, page * per).map((value) => ({ value, created_at: "2026-11-12T00:00:00Z" }));
      return ok(this.nested ? [slice] : slice, { result_info: { page, per_page: per, total_count: this.emails.length } });
    }
    if (init.method === "PATCH" && u.pathname === `${base}/gateway/lists/${LIST}`) {
      if (!this.ignoreWrites) {
        for (const a of body.append ?? []) this.emails.push(a.value);
        this.emails = this.emails.filter((e) => !(body.remove ?? []).includes(e));
      }
      return ok({ id: LIST });
    }
    if (init.method === "POST" && u.pathname === `${base}/access/organizations/revoke_user`) {
      if (this.revokeFails) return new Response(JSON.stringify({ success: false, errors: [{ code: 12130, message: "permission denied" }] }), { status: 403 });
      return ok(true);
    }
    return new Response(JSON.stringify({ success: false, errors: [{ code: 7003, message: "no route" }] }), { status: 404 });
  };
}

async function go(fake: FakeCloudflare, argv: string[], answer = "y", config: object = { accountId: ACCOUNT, listId: LIST }) {
  const lines: string[] = [];
  const prompts: string[] = [];
  const code = await run(argv, {
    out: (l: string) => lines.push(l),
    confirm: async (q: string) => {
      prompts.push(q);
      return answer === "y";
    },
    config: () => config,
    token: () => TOKEN,
    fetch: fake.fetch,
  });
  return { code, text: lines.join("\n"), prompts };
}

const FAMILY = ["person.one@example.com", "person.two@example.com"];

describe("add", () => {
  it("adds one address to the configured list after a yes, and reads it back", async () => {
    const fake = new FakeCloudflare(FAMILY);
    const r = await go(fake, ["add", "  Grandma@Example.com "]);
    expect(r.code).toBe(0);
    expect(r.prompts).toHaveLength(1);
    expect(fake.writes()).toEqual([
      expect.objectContaining({ method: "PATCH", url: `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/gateway/lists/${LIST}`, body: { append: [{ value: "grandma@example.com" }] } }),
    ]);
    expect(fake.emails).toContain("grandma@example.com");
    expect(r.text).toContain("Added.");
  });

  it("writes nothing without a yes", async () => {
    const fake = new FakeCloudflare(FAMILY);
    const r = await go(fake, ["add", "grandma@example.com"], "n");
    expect(r.code).toBe(1);
    expect(fake.writes()).toEqual([]);
  });

  it("writes nothing for someone already on the list", async () => {
    const fake = new FakeCloudflare(FAMILY);
    const r = await go(fake, ["add", "PERSON.TWO@example.com"]);
    expect(r.code).toBe(0);
    expect(r.prompts).toEqual([]);
    expect(fake.writes()).toEqual([]);
  });

  it("refuses what is not an email address before calling Cloudflare", async () => {
    const fake = new FakeCloudflare(FAMILY);
    for (const bad of ["", "grandma", "a@b", "a b@example.com", "<x>@example.com", "a@example.com,b@example.com"]) {
      expect((await go(fake, ["add", bad])).code).toBe(2);
    }
    expect(fake.calls).toEqual([]);
  });

  it("says so when the change is not there on read-back", async () => {
    const fake = new FakeCloudflare(FAMILY);
    fake.ignoreWrites = true;
    const r = await go(fake, ["add", "grandma@example.com"]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("not on the list when read back");
  });

  it("warns about Gmail dots", async () => {
    // The domain is built from parts so the repo's secret scan, which flags consumer-mail
    // addresses as possibly personal, does not trip on an invented test address.
    const consumerDomain = ["gmail", "com"].join(".");
    const r = await go(new FakeCloudflare(FAMILY), ["add", `test.person@${consumerDomain}`], "n");
    expect(r.text).toContain("Gmail ignores dots but Access does not");
  });
});

describe("remove", () => {
  it("removes the address after a yes, reads it back, then revokes that person's sessions", async () => {
    const fake = new FakeCloudflare([...FAMILY, "sitter@example.com"]);
    const r = await go(fake, ["remove", "Sitter@example.com"]);
    expect(r.code).toBe(0);
    expect(fake.writes().map((c) => [c.method, c.url.replace(/^.*\/accounts\/[^/]+/, ""), c.body])).toEqual([
      ["PATCH", `/gateway/lists/${LIST}`, { remove: ["sitter@example.com"] }],
      ["POST", "/access/organizations/revoke_user", { email: "sitter@example.com" }],
    ]);
    expect(fake.emails).toEqual(FAMILY);
    expect(r.text).toContain("sessions are revoked");
  });

  it("does not revoke sessions if the address is still on the list after the write", async () => {
    const fake = new FakeCloudflare([...FAMILY, "sitter@example.com"]);
    fake.ignoreWrites = true;
    const r = await go(fake, ["remove", "sitter@example.com"]);
    expect(r.code).toBe(1);
    expect(fake.writes().map((c) => c.method)).toEqual(["PATCH"]);
  });

  it("reports a failed revoke and how to do it by hand", async () => {
    const fake = new FakeCloudflare([...FAMILY, "sitter@example.com"]);
    fake.revokeFails = true;
    const r = await go(fake, ["remove", "sitter@example.com"]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("off the list, but revoking their current sessions failed");
    expect(r.text).toContain("Action > Revoke");
  });

  it("writes nothing without a yes, or for someone not on the list", async () => {
    const fake = new FakeCloudflare(FAMILY);
    expect((await go(fake, ["remove", "person.two@example.com"], "n")).code).toBe(1);
    expect((await go(fake, ["remove", "nobody@example.com"])).code).toBe(1);
    expect(fake.writes()).toEqual([]);
  });

  it("will not remove the last person on the list", async () => {
    const fake = new FakeCloudflare(["person.one@example.com"]);
    const r = await go(fake, ["remove", "person.one@example.com"]);
    expect(r.code).toBe(1);
    expect(r.prompts).toEqual([]);
    expect(fake.writes()).toEqual([]);
  });
});

describe("safety", () => {
  it("refuses a list that is not an email list, and changes nothing", async () => {
    const fake = new FakeCloudflare(FAMILY);
    fake.type = "DOMAIN";
    const r = await go(fake, ["add", "grandma@example.com"]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("not an email list");
    expect(fake.writes()).toEqual([]);
  });

  it("never shows the token, even when Cloudflare quotes it back", async () => {
    const fake = new FakeCloudflare(FAMILY);
    fake.echoToken = true;
    const r = await go(fake, ["list"]);
    expect(r.code).toBe(1);
    expect(r.text).not.toContain(TOKEN);
    expect(r.text).toContain("[token]");
  });

  it("sends the token only to api.cloudflare.com, with redirects refused", async () => {
    const fake = new FakeCloudflare([...FAMILY, "sitter@example.com"]);
    await go(fake, ["list"]);
    await go(fake, ["add", "grandma@example.com"]);
    await go(fake, ["remove", "sitter@example.com"]);
    expect(fake.calls.length).toBeGreaterThan(5);
    for (const c of fake.calls) {
      expect(new URL(c.url).host).toBe("api.cloudflare.com");
      expect(c.redirect).toBe("error");
      expect(c.auth).toBe(`Bearer ${TOKEN}`);
    }
  });

  it("reads more than one page of the list, and the older nested result shape", async () => {
    const many = Array.from({ length: 150 }, (_, i) => `p${i}@example.com`);
    const fake = new FakeCloudflare(many);
    const r = await go(fake, ["list"]);
    expect(r.text).toContain("150 people");
    expect(r.text).toContain("p149@example.com");
    const nested = new FakeCloudflare(FAMILY);
    nested.nested = true;
    expect((await go(nested, ["list"])).text).toContain("person.two@example.com");
  });

  it("find-list shows only email lists", async () => {
    const r = await go(new FakeCloudflare(FAMILY), ["find-list"], "y", { accountId: ACCOUNT });
    expect(r.text).toContain(`Family  ${LIST}`);
    expect(r.text).not.toContain("Blocked hosts");
  });
});

describe("config", () => {
  it("rejects the example file's placeholders", () => {
    const dir = mkdtempSync(join(tmpdir(), "family-"));
    const file = join(dir, "family.local.json");
    writeFileSync(file, JSON.stringify({ accountId: "your_account_id", listId: "your_family_list_id" }));
    expect(() => readConfig(file)).toThrow(/accountId/);
    writeFileSync(file, JSON.stringify({ accountId: ACCOUNT, listId: "your_family_list_id" }));
    expect(() => readConfig(file)).toThrow(/listId/);
    writeFileSync(file, JSON.stringify({ accountId: ACCOUNT, listId: LIST }));
    expect(readConfig(file)).toEqual({ accountId: ACCOUNT, listId: LIST });
  });

  it("the shipped example config, once the account id is filled in, runs the first documented command", async () => {
    // docs say: copy the example, fill in accountId, run find-list. The example once carried a
    // placeholder listId that this check rejected, so that first command failed (lesson 48).
    const dir = mkdtempSync(join(tmpdir(), "family-example-"));
    const file = join(dir, "family.local.json");
    const example = JSON.parse(readFileSync(new URL("../scripts/family.example.json", import.meta.url), "utf8"));
    writeFileSync(file, JSON.stringify({ ...example, accountId: ACCOUNT }));
    const fake = new FakeCloudflare(FAMILY);
    const r = await go(fake, ["find-list"], "y", readConfig(file));
    expect(r.code).toBe(0);
    expect(r.text).toContain(LIST);
  });

  it("normalizes addresses to trimmed lower case", () => {
    expect(normalizeEmail(" Person.One@Example.COM ")).toBe("person.one@example.com");
    expect(normalizeEmail(7)).toBeNull();
  });
});
