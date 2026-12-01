import { afterEach, describe, expect, it, vi } from "vitest";
import { WeekService } from "../src/week.js";

const GOOD = {
  generatedAt: "2026-11-15T18:00:00.000Z",
  timezone: "America/Los_Angeles",
  today: "2026-11-15",
  range: { from: "2026-11-09", to: "2026-11-22" },
  sources: { skylight: "ok", google: "ok" },
  profiles: { status: "ok", items: [] },
  events: { status: "ok", items: [] },
  meals: { status: "ok", items: [] },
  chores: { status: "ok", items: [] },
};

const MIN = 60_000;

function setup(opts: { fail?: boolean } = {}) {
  let calls = 0;
  const flag = { paused: false, fail: Boolean(opts.fail) };
  const w = new WeekService({
    baseUrl: "https://mantel.example.com",
    clientId: "your_client_id.access",
    clientSecret: "your_client_secret",
    paused: () => flag.paused,
    log: () => undefined,
    fetchFn: async () => {
      calls++;
      if (flag.fail) throw new Error("offline");
      return new Response(JSON.stringify(GOOD), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  return { w, flag, calls: () => calls };
}

describe("week reads pause while the wall is dark", () => {
  afterEach(() => vi.useRealTimers());

  it("makes no read at all while paused, hour after hour", async () => {
    vi.useFakeTimers();
    const s = setup();
    s.flag.paused = true;
    s.w.start(5 * MIN, 30_000);
    await vi.advanceTimersByTimeAsync(11 * 60 * MIN);
    expect(s.calls()).toBe(0);
  });

  it("stops reading when it becomes paused, and reads again within a minute of being unpaused", async () => {
    vi.useFakeTimers();
    const s = setup();
    s.w.start(5 * MIN, 30_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.calls()).toBe(1);
    s.flag.paused = true;
    await vi.advanceTimersByTimeAsync(3 * 60 * MIN);
    expect(s.calls()).toBe(1);
    s.flag.paused = false;
    await vi.advanceTimersByTimeAsync(MIN);
    expect(s.calls()).toBe(2);
    // Back to the normal five minutes, not a burst.
    await vi.advanceTimersByTimeAsync(4 * MIN);
    expect(s.calls()).toBe(2);
    await vi.advanceTimersByTimeAsync(MIN);
    expect(s.calls()).toBe(3);
  });

  it("does not run the failure retries while paused", async () => {
    vi.useFakeTimers();
    const s = setup({ fail: true });
    s.w.start(5 * MIN, 30_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.calls()).toBe(1);
    s.flag.paused = true;
    await vi.advanceTimersByTimeAsync(2 * 60 * MIN);
    expect(s.calls()).toBe(1);
  });
});

describe("a touch that wakes the wall during sleep hours", () => {
  afterEach(() => vi.useRealTimers());

  it("reads once when the last read is old, and keeps the last week if that read fails", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.w.refresh();
    expect(s.calls()).toBe(1);
    await vi.advanceTimersByTimeAsync(2 * 60 * MIN);
    await s.w.wake();
    expect(s.calls()).toBe(2);
    await vi.advanceTimersByTimeAsync(2 * 60 * MIN);
    s.flag.fail = true;
    await s.w.wake();
    expect(s.calls()).toBe(3);
    // The last good week stays on screen, marked as not current.
    expect(s.w.current().data).not.toBeNull();
    expect(s.w.current().state).toBe("unavailable");
  });

  it("cannot be used to hammer Skylight: another wake within three minutes reads nothing", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.w.wake();
    await s.w.wake();
    await vi.advanceTimersByTimeAsync(2 * MIN);
    await s.w.wake();
    expect(s.calls()).toBe(1);
    await vi.advanceTimersByTimeAsync(61_000);
    await s.w.wake();
    expect(s.calls()).toBe(2);
  });

  it("a read that failed also counts, so a failing Worker is not asked again at once", async () => {
    vi.useFakeTimers();
    const s = setup({ fail: true });
    await s.w.wake();
    await s.w.wake();
    expect(s.calls()).toBe(1);
  });
});
