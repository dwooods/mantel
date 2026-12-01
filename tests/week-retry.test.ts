/**
 * A read whose connection fails outright (Node's fetch throws "TypeError: fetch failed") is tried once more at once,
 * and the reason's code is logged (2026-12-01: the month's weeks failed with a bare "TypeError" for about 20 s, and
 * this week's read fails the same way every 15 to 60 minutes). Timeouts and HTTP errors are not retried.
 */
import { describe, expect, it } from "vitest";
import { WeekService } from "../src/week.js";

const BASE = "https://mantel.example.com";
const WEEK = (from: string, to: string) => ({
  generatedAt: "2026-11-18T18:00:00.000Z", timezone: "America/Los_Angeles", today: "2026-11-18",
  range: { from, to }, sources: { skylight: "ok", google: "ok" },
  profiles: { status: "ok", items: [] }, events: { status: "ok", items: [] }, meals: { status: "ok", items: [] },
});
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const NOW = new Date(2026, 10, 18, 12).getTime();
const fetchFailed = (code?: string) => Object.assign(new TypeError("fetch failed"), code ? { cause: Object.assign(new Error("other side closed (host.example.com)"), { code }) } : {});

function service(answers: Array<(u: URL) => Response | Promise<Response>>) {
  let n = 0;
  const logs: string[] = [];
  const fetchFn = (async (input: string) => {
    const u = new URL(String(input));
    const a = answers[Math.min(n++, answers.length - 1)]!;
    return a(u);
  }) as unknown as typeof fetch;
  const w = new WeekService({ baseUrl: BASE, clientId: "your_client_id.access", clientSecret: "your_client_secret", fetchFn, now: () => NOW, weekStart: () => "sunday", log: (l) => logs.push(l) });
  return { w, logs, calls: () => n };
}
const good = (u: URL) => reply(WEEK(u.searchParams.get("from")!, u.searchParams.get("to")!));

describe("a read whose connection failed", () => {
  it("is tried once more, and the week comes back (fails without the retry)", async () => {
    const { w, logs, calls } = service([() => { throw fetchFailed("ECONNRESET"); }, good]);
    const r = await w.weekAt(2);
    expect(r.state).toBe("ok");
    expect(calls()).toBe(2);
    expect(logs).toEqual(["week: a read could not connect (TypeError ECONNRESET); trying once more"]);
  });

  it("is tried only once more: two failures in a row are a failure, logged with the code", async () => {
    const { w, logs, calls } = service([() => { throw fetchFailed("ENOTFOUND"); }]);
    const r = await w.weekAt(2);
    expect(r.state).toBe("unavailable");
    expect(calls()).toBe(2);
    expect(logs.at(-1)).toBe("week: +2 read failed (unavailable, TypeError ENOTFOUND)");
  });

  it("logs only the code, never the cause's message (which can name the host)", async () => {
    const { w, logs } = service([() => { throw fetchFailed("UND_ERR_SOCKET"); }]);
    await w.weekAt(2);
    expect(logs.join("\n")).not.toContain("host.example.com");
    expect(logs.join("\n")).not.toContain("other side closed");
  });

  it("without a code says just TypeError", async () => {
    const { w, logs } = service([() => { throw fetchFailed(); }]);
    await w.weekAt(2);
    expect(logs.at(-1)).toBe("week: +2 read failed (unavailable, TypeError)");
  });

  it("this week's regular read gets the same one retry", async () => {
    const { w, calls } = service([() => { throw fetchFailed("ECONNRESET"); }, good]);
    await w.refresh();
    expect(w.current().state).toBe("ok");
    expect(calls()).toBe(2);
  });
});

describe("what is not retried", () => {
  it("a timeout (the first already waited its full time)", async () => {
    const timeout = Object.assign(new DOMException("timed out", "TimeoutError"));
    const { w, calls } = service([() => { throw timeout; }, good]);
    expect((await w.weekAt(2)).state).toBe("unavailable");
    expect(calls()).toBe(1);
  });

  it("an HTTP error (it is an answer)", async () => {
    const { w, calls } = service([() => reply({ error: "x" }, 502), good]);
    expect((await w.weekAt(2)).state).toBe("unavailable");
    expect(calls()).toBe(1);
  });
});
