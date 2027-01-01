/**
 * SkylightSession, run in workerd against a fake Skylight that rotates tokens.
 * Each test states one property of the credential design.
 */
import type { Miniflare } from "miniflare";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { build, FakeSkylight, PINNED_HOST, start, type Built } from "./helpers/workerd";

const HOUR = 60 * 60 * 1000;
const BINDINGS = { SKYLIGHT_FRAME_ID: "1234567", SKYLIGHT_TIMEZONE: "America/Los_Angeles" };

let built: Built;
let mf: Miniflare | undefined;
let fake: FakeSkylight;
/** Everything the Worker handed back in a test, to scan for token material. */
let returned: string[];

beforeAll(() => {
  built = build("tests/fixtures/wrangler.harness.jsonc");
}, 120_000);

afterEach(async () => {
  await mf?.dispose();
  mf = undefined;
});

function boot(bindings: Record<string, string> = BINDINGS): void {
  fake = new FakeSkylight();
  returned = [];
  mf = start(built, { fake, bindings, sessionClass: "TestSession" });
}

async function call<T = unknown>(op: string, ...args: unknown[]): Promise<T> {
  const res = await mf!.dispatchFetch("http://mantel.test/__test", { method: "POST", body: JSON.stringify({ op, args }) });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  // raw() is the test's own window into storage, so it is the one result not scanned.
  if (op !== "raw") returned.push(text);
  return (JSON.parse(text) as { result: T }).result;
}

type Ok<T> = { ok: true; data: T };
type Failed = { ok: false; error: { name: string; code: string } };

describe("SkylightSession", () => {
  it("reads through the library and returns DTOs only", async () => {
    boot();
    await call("seed", fake.credential(HOUR));
    const profiles = await call<Ok<unknown[]>>("profiles");
    const events = await call<Ok<unknown[]>>("events", { from: "2026-11-09", to: "2026-11-10" });
    expect(profiles).toEqual({ ok: true, data: [{ id: "11", label: "Parent One", color: "#112233" }] });
    expect(events.data).toEqual([
      {
        id: "501-1794268800",
        title: "Practice",
        start: "2026-11-09T18:00:00-08:00",
        end: "2026-11-09T19:00:00-08:00",
        allDay: false,
        location: "Gym",
        profiles: ["Parent One"],
        labels: ["Sports"],
        profileIds: ["11"],
        labelIds: ["12"],
        recurring: true,
        seriesId: "501",
        editable: true,
        source: "skylight",
        // Added by skylight-mcp 1.24.0: `version` fingerprints the event's fields and `detached` marks
        // an occurrence edited on its own; update and delete need both.
        detached: false,
        version: expect.stringMatching(/^[0-9a-f]{16}$/),
        // Added by 1.32.0: the series' rule. The fake's rule has parts the library does not model, so "other".
        repeat: { every: "other" },
        // Added by 1.37.0: Skylight's own countdown. Mantel keeps its own and doesn't use it.
        countdown: false,
      },
    ]);
    expect(returned.join()).not.toMatch(/should-not-appear|example\.com/);
  });

  it("refreshes once when two reads find the sign-in expired, and both succeed", async () => {
    boot();
    await call("seed", fake.credential(-HOUR));
    const [profiles, events] = await call<[Ok<unknown[]>, Ok<unknown[]>]>("twoReads");
    expect(profiles.ok).toBe(true);
    expect(events.ok).toBe(true);
    expect(fake.tokenCalls).toBe(1);
  });

  it("stores the rotated sign-in, so a restart does not reuse a spent refresh token", async () => {
    boot();
    await call("seed", fake.credential(-HOUR));
    await call("profiles");
    const stored = await call<{ accessToken: string; refreshToken: string }>("raw");
    expect(stored.accessToken).toBe("test-access-1");
    expect(stored.refreshToken).toBe("test-refresh-1");
  });

  it("makes no request and reports an auth error when nothing is stored", async () => {
    boot();
    const result = await call<Failed>("profiles");
    expect(result).toEqual({ ok: false, error: { name: "AuthenticationError", code: "AUTH_FAILED" } });
    expect(fake.seen).toEqual([]);
  });

  it("stops using a sign-in after sign-out, and picks up a new one", async () => {
    boot();
    await call("seed", fake.credential(HOUR));
    expect((await call<Ok<unknown[]>>("profiles")).ok).toBe(true);

    expect(await call("signOut")).toBe(true);
    const before = fake.seen.length;
    expect((await call<Failed>("profiles")).error.name).toBe("AuthenticationError");
    expect(fake.seen.length).toBe(before);
    expect(await call("status")).toEqual({ signedIn: false, expired: false, expiresAt: null });

    // A different sign-in, as a later setup would store.
    fake.generation = 7;
    await call("seed", fake.credential(HOUR));
    expect((await call<Ok<unknown[]>>("events", { from: "2026-11-09", to: "2026-11-10" })).ok).toBe(true);
    expect(fake.apiCalls().at(-1)?.auth).toBe("Bearer test-access-7");
  });

  it("reports status without token material", async () => {
    boot();
    const credential = fake.credential(HOUR);
    await call("seed", credential);
    expect(await call("status")).toEqual({ signedIn: true, expired: false, expiresAt: credential.expiresAt });
  });

  it("hands a pending sign-in to exactly one of two takers", async () => {
    boot();
    await call("savePending", "pending-value-1");
    const results = await call<(string | null)[]>("takePendingTwice");
    expect(results.filter((r) => r !== null)).toEqual(["pending-value-1"]);
    expect(await call("takePendingTwice")).toEqual([null, null]);
  });

  it("is not reachable when the frame id is missing or not digits", async () => {
    for (const bindings of [{}, { SKYLIGHT_FRAME_ID: "your_frame_id", SKYLIGHT_TIMEZONE: "America/Los_Angeles" }]) {
      boot(bindings);
      const res = await mf!.dispatchFetch("http://mantel.test/__test", { method: "POST", body: JSON.stringify({ op: "profiles" }) });
      expect(await res.json()).toEqual({ configured: false });
      expect(fake.seen).toEqual([]);
      await mf!.dispose();
      mf = undefined;
    }
  });

  it("never returns a token and never calls another host", async () => {
    boot();
    await call("seed", fake.credential(-HOUR));
    await call("twoReads");
    await call("status");
    await call("profiles");
    await call("signOut");
    await call("profiles");
    expect(fake.seen.length).toBeGreaterThan(0);
    for (const s of fake.seen) expect(s.host).toBe(PINNED_HOST);
    // The seed call echoes nothing back; everything else is scanned.
    expect(returned.join()).not.toMatch(/test-access-|test-refresh-|test-fingerprint/);
  });
});
