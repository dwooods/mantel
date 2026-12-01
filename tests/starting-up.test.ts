import { afterEach, describe, expect, it, vi } from "vitest";
import { WeekService } from "../src/week.js";
import { DEFAULTS } from "../src/settings.js";
// @ts-expect-error plain JS module without types
import * as R from "../public/panel-render.mjs";

const ID = "your_client_id.access";
const SECRET = "your_client_secret";
const BASE = "https://mantel.example.com";

const GOOD = {
  generatedAt: "2026-11-15T18:00:00.000Z",
  timezone: "America/Los_Angeles",
  today: "2026-11-15",
  range: { from: "2026-11-09", to: "2026-11-22" },
  sources: { skylight: "ok", google: "ok" },
  profiles: { status: "ok", items: [] },
  events: { status: "ok", items: [] },
  meals: { status: "ok", items: [] },
};

const ok = (): Response => new Response(JSON.stringify(GOOD), { status: 200 });
const status = (n: number, body: unknown = { error: "x" }): Response => new Response(JSON.stringify(body), { status: n });

function service(fetchFn: typeof fetch, log: (line: string) => void = () => {}): WeekService {
  return new WeekService({ baseUrl: BASE, clientId: ID, clientSecret: SECRET, fetchFn, log });
}

describe("week before the first read", () => {
  it("says starting until a read has finished, then says what happened", async () => {
    const w = service(async () => status(500));
    expect(w.current().state).toBe("starting");
    await w.refresh();
    expect(w.current().state).toBe("unavailable");
  });
});

describe("week read logging", () => {
  it("logs a failed read once with its reason and status, and never the token, secret or host", async () => {
    const lines: string[] = [];
    const w = service(async () => status(502), (l) => lines.push(l));
    await w.refresh();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/failed/);
    expect(lines[0]).toMatch(/unavailable/);
    expect(lines[0]).toMatch(/502/);
    for (const l of lines) {
      expect(l).not.toContain(ID);
      expect(l).not.toContain(SECRET);
      expect(l).not.toContain("example.com");
    }
  });

  it("logs a thrown fetch by its error name only, not its message", async () => {
    const lines: string[] = [];
    const w = service(async () => {
      const e = new Error("connect ECONNREFUSED mantel.example.com your_client_secret");
      e.name = "TypeError";
      throw e;
    }, (l) => lines.push(l));
    await w.refresh();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("TypeError");
    expect(lines[0]).not.toContain("ECONNREFUSED");
    expect(lines[0]).not.toContain("example.com");
    expect(lines[0]).not.toContain(SECRET);
  });

  it("logs the same failure once, a new kind of failure again, and the recovery once with the count", async () => {
    const lines: string[] = [];
    const replies = [502, 502, 502, 401, 200, 200];
    const w = service(async () => {
      const n = replies.shift() as number;
      return n === 200 ? ok() : status(n);
    }, (l) => lines.push(l));
    for (let i = 0; i < 6; i++) await w.refresh();
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/502/);
    expect(lines[1]).toMatch(/access_denied/);
    expect(lines[2]).toMatch(/ok again after 4 failed/);
  });

  it("logs nothing while reads succeed", async () => {
    const lines: string[] = [];
    const w = service(async () => ok(), (l) => lines.push(l));
    await w.refresh();
    await w.refresh();
    expect(lines).toEqual([]);
  });

  it("logs a failed on-demand week with its offset", async () => {
    const lines: string[] = [];
    const w = service(async () => status(503, { error: "signed_out" }), (l) => lines.push(l));
    await w.weekAt(2);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/\+2/);
    expect(lines[0]).toMatch(/signed_out/);
  });
});

describe("week retry while there is no week", () => {
  afterEach(() => vi.useRealTimers());

  it("tries again after 10 s, then 20 s, then 40 s, never longer than the cap", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const w = service(async () => {
      calls++;
      return status(502);
    });
    w.start(5 * 60_000, 60_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(calls).toBe(3);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(calls).toBe(4);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(5);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(6);
  });
});

// Seen 2026-11-22: two overnight read failures each took the full five minutes to clear, because once a
// week had been read the next try waited for the regular read. A failure now retries on the same short
// steps as at startup, while the last good week stays shown.
describe("week retry after a week has been read", () => {
  afterEach(() => vi.useRealTimers());

  it("after a failure tries again in 10 s, 20 s, 40 s, then every 60 s, keeping the last week (fails if it waits the full 5 minutes)", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const answers = [ok(), status(502), status(502), status(502), status(502)];
    const w = service(async () => {
      calls++;
      return answers.shift() ?? ok();
    });
    w.start(5 * 60_000, 60_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(calls).toBe(2); // the regular read, which fails
    expect(w.current().data).not.toBeNull(); // the last good week is kept
    await vi.advanceTimersByTimeAsync(9_999);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(3);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(calls).toBe(4);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(calls).toBe(5);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(6); // this one succeeds
    expect(w.current().state).toBe("ok");
  });

  it("once a read succeeds again, goes back to the regular five minutes (fails if it keeps retrying fast)", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const answers = [ok(), status(502)];
    const w = service(async () => {
      calls++;
      return answers.shift() ?? ok();
    });
    w.start(5 * 60_000, 60_000);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 10_000);
    expect(calls).toBe(3); // first read, the failure, the retry that worked
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
    expect(calls).toBe(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(4);
  });
});

describe("the wall while the calendar is starting", () => {
  const data = GOOD;

  it("shows no alarm for starting, with or without a week", () => {
    expect(R.banner({ state: "starting", fetchedAt: null, data: null })).toBe("");
    expect(R.banner({ state: "starting", fetchedAt: "2026-11-15T18:00:00.000Z", data })).toBe("");
  });

  it("says Starting up in the calendar's place while starting, and not otherwise", () => {
    expect(R.emptyCalendar("starting")).toContain("Starting up");
    expect(R.emptyCalendar("unavailable")).not.toContain("Starting up");
    expect(R.emptyCalendar("unavailable")).not.toContain("yet");
  });

  it("treats a can't-reach as starting for the first minute of failing, then shows it", () => {
    const r = { state: "unavailable", fetchedAt: null, data: null };
    expect(R.settled(r, 1_000, 1_000 + 59_999).state).toBe("starting");
    expect(R.settled(r, 1_000, 1_000 + 60_000).state).toBe("unavailable");
    expect(R.settled(r, null, 5_000).state).toBe("unavailable");
  });

  it("shows signed out and refused at once, with no grace", () => {
    for (const s of ["signed_out", "access_denied"]) {
      expect(R.settled({ state: s, fetchedAt: null, data: null }, 1_000, 1_001).state).toBe(s);
    }
  });

  it("keeps the failing start through repeated failures and clears it on a good read", () => {
    expect(R.nextFailingSince(null, "unavailable", 100)).toBe(100);
    expect(R.nextFailingSince(100, "unavailable", 900)).toBe(100);
    expect(R.nextFailingSince(100, "ok", 900)).toBeNull();
    expect(R.nextFailingSince(null, "ok", 900)).toBeNull();
  });

  it("names the starting state on the settings page", () => {
    const html = R.renderSettings(DEFAULTS, { week: { state: "starting", fetchedAt: null, data: null }, photos: 0, persistent: true }, "display");
    expect(html).toContain("Starting up");
  });
});
