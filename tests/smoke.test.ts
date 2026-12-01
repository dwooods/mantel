import { describe, expect, it } from "vitest";
import { READS, report, smoke } from "../src/smoke.js";

/**
 * The post-deploy check, against a fake of the Pi's own server. Nothing leaves this machine.
 * The properties that matter: it only reads; it asks for the calendar list (the one call that reaches
 * Skylight) at most once and never in Sleep hours; it says "not checked" rather than pass; it never
 * prints calendar names or keys.
 */
const KEY = "aaaaaaaaaaaaaaaaaaaaaaaa";
const AWAKE = new Date(2026, 10, 24, 9, 30); // 9:30 AM local
const ASLEEP = new Date(2026, 10, 24, 23, 0); // 11 PM local
const SLEEP = { enabled: true, from: 20 * 60, to: 7 * 60 };

type Routes = Partial<Record<string, () => { status: number; body: unknown } | "down">>;

function fake(routes: Routes) {
  const calls: { method: string; url: string }[] = [];
  const fetchFn = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ method: init?.method ?? "GET", url: url.href });
    const r = routes[url.pathname]?.();
    if (!r || r === "down") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetchFn, calls, count: (p: string) => calls.filter((c) => new URL(c.url).pathname === p).length };
}

const healthy = (now: Date): Routes => ({
  "/api/version": () => ({ status: 200, body: { build: "aaaabbbbcccc" } }),
  "/api/settings": () => ({ status: 200, body: { settings: { sleep: SLEEP }, persistent: true } }),
  "/api/week": () => ({ status: 200, body: { state: "ok", fetchedAt: new Date(now.getTime() - 60_000).toISOString(), data: { days: [] } } }),
  "/api/calendars": () => ({ status: 200, body: { ok: true, picker: true, choices: [{ key: KEY, label: "Secret Label", kind: "google" }, { key: "skylight", label: "No calendar", kind: "skylight" }], defaultKey: KEY, defaultState: "set", sameLabels: false } }),
});

const run = (routes: Routes, now: Date, extra: object = {}) => {
  const f = fake(routes);
  return { f, result: smoke({ base: "http://127.0.0.1:8787", fetchFn: f.fetchFn, now: () => now, sleep: async () => {}, ...extra }) };
};

describe("post-deploy smoke check", () => {
  it("passes a healthy wall, reads only, and asks for calendars once", async () => {
    const { f, result } = run(healthy(AWAKE), AWAKE);
    const checks = await result;
    expect(checks.map((c) => c.outcome)).toEqual(["ok", "ok", "ok"]);
    for (const c of f.calls) {
      expect(c.method).toBe("GET");
      expect(new URL(c.url).origin).toBe("http://127.0.0.1:8787");
      expect(READS).toContain(new URL(c.url).pathname);
    }
    expect(f.count("/api/calendars")).toBe(1);
    expect(report(checks).failed).toBe(false);
  });

  it("asks nothing that reaches Skylight in Sleep hours, and says not checked", async () => {
    const { f, result } = run(healthy(ASLEEP), ASLEEP);
    const checks = await result;
    expect(f.count("/api/calendars")).toBe(0);
    expect(f.count("/api/week")).toBe(0);
    expect(checks.find((c) => c.name === "calendars")?.outcome).toBe("not_checked");
    expect(checks.find((c) => c.name === "week")?.outcome).toBe("not_checked");
    const r = report(checks);
    expect(r.failed).toBe(false);
    expect(r.lines.join("\n")).toContain("not checked");
    expect(r.lines.join("\n")).not.toMatch(/week ok|calendars ok/);
  });

  it("waits for the first week after a restart by polling the Pi only, then checks calendars once", async () => {
    let n = 0;
    const routes = { ...healthy(AWAKE), "/api/week": () => (++n < 3 ? { status: 200, body: { state: "starting", fetchedAt: null, data: null } } : healthy(AWAKE)["/api/week"]!() as { status: number; body: unknown }) };
    const { f, result } = run(routes, AWAKE);
    expect((await result).map((c) => c.outcome)).toEqual(["ok", "ok", "ok"]);
    expect(f.count("/api/week")).toBe(3);
    expect(f.count("/api/calendars")).toBe(1);
  });

  it("fails when the week never arrives, and still asks calendars only once", async () => {
    let t = AWAKE.getTime();
    const routes = { ...healthy(AWAKE), "/api/week": () => ({ status: 200, body: { state: "starting", fetchedAt: null, data: null } }) };
    const f = fake(routes);
    const checks = await smoke({ base: "http://127.0.0.1:8787", fetchFn: f.fetchFn, now: () => new Date(t), sleep: async (ms) => { t += ms; }, weekWaitMs: 9_000, pollMs: 3_000 });
    expect(checks.find((c) => c.name === "week")?.outcome).toBe("fail");
    expect(f.count("/api/calendars")).toBe(1);
    expect(report(checks).failed).toBe(true);
  });

  it.each([
    ["a signed-out week", { "/api/week": () => ({ status: 200, body: { state: "signed_out", fetchedAt: null, data: null } }) }, "week"],
    ["a stale week", { "/api/week": () => ({ status: 200, body: { state: "ok", fetchedAt: new Date(AWAKE.getTime() - 11 * 60_000).toISOString(), data: {} } }) }, "week"],
    ["no default calendar", { "/api/calendars": () => ({ status: 200, body: { ok: true, picker: true, choices: [{ key: "skylight", label: "No calendar", kind: "skylight" }], defaultKey: null, defaultState: "missing", sameLabels: false } }) }, "calendars"],
    ["a default that is not offered", { "/api/calendars": () => ({ status: 200, body: { ok: true, picker: true, choices: [{ key: "skylight", label: "x", kind: "skylight" }], defaultKey: KEY, defaultState: "set" } }) }, "calendars"],
    ["calendars signed out", { "/api/calendars": () => ({ status: 503, body: { ok: false, reason: "signed_out" } }) }, "calendars"],
    ["an empty list", { "/api/calendars": () => ({ status: 200, body: { ok: true, picker: true, choices: [], defaultKey: null, defaultState: "unset" } }) }, "calendars"],
  ] as [string, Routes, string][])("fails on %s", async (_why, over, name) => {
    const { result } = run({ ...healthy(AWAKE), ...over }, AWAKE);
    const checks = await result;
    expect(checks.find((c) => c.name === name)?.outcome).toBe("fail");
    expect(report(checks).failed).toBe(true);
  });

  it("fails when the wall's server is down, without pretending the rest passed", async () => {
    const { f, result } = run({ "/api/version": () => "down" }, AWAKE);
    const checks = await result;
    expect(checks.map((c) => c.outcome)).toEqual(["fail", "not_checked", "not_checked"]);
    expect(f.count("/api/calendars")).toBe(0);
  });

  it("prints counts and states only: no calendar names or keys", async () => {
    const { result } = run(healthy(AWAKE), AWAKE);
    const text = report(await result).lines.join("\n");
    expect(text).toContain("2 offered");
    expect(text).not.toContain("Secret Label");
    expect(text).not.toContain(KEY);
  });

  it("treats a backend with no picker as not checked, not as a pass", async () => {
    const { result } = run({ ...healthy(AWAKE), "/api/calendars": () => ({ status: 200, body: { ok: true, picker: false } }) }, AWAKE);
    expect((await result).find((c) => c.name === "calendars")?.outcome).toBe("not_checked");
  });
});
