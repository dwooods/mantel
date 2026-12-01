/**
 * When the write trace is on (David, 2026-11-24: it switches itself off). The setting is an end time in UTC,
 * at most 24 hours ahead; the trace is on until then and off after, with no second deploy.
 */
import { describe, expect, it } from "vitest";
import { TRACE_MAX_AHEAD_MS, traceOn } from "../worker/trace-window";

const NOW = Date.parse("2026-11-24T20:00:00Z");

describe("the write trace's window", () => {
  it("is on until the end time, and off from it on", () => {
    expect(traceOn("2026-11-24T22:00:00Z", NOW)).toBe(true);
    expect(traceOn("2026-11-24T22:00:00Z", Date.parse("2026-11-24T21:59:59Z"))).toBe(true);
    expect(traceOn("2026-11-24T22:00:00Z", Date.parse("2026-11-24T22:00:00Z"))).toBe(false);
    expect(traceOn("2026-11-24T22:00:00Z", Date.parse("2026-11-25T01:00:00Z"))).toBe(false);
  });
  it("takes an end at most 24 hours ahead, not a second more", () => {
    expect(traceOn("2026-11-25T20:00:00Z", NOW)).toBe(true);
    expect(traceOn("2026-11-25T20:00:01Z", NOW)).toBe(false);
    expect(TRACE_MAX_AHEAD_MS).toBe(24 * 60 * 60 * 1000);
  });
  it("takes the runbook's form without dashes or colons, which survives `--var NAME:VALUE`", () => {
    expect(traceOn("20261124T2200Z", NOW)).toBe(true);
    expect(traceOn("20261124T1900Z", NOW)).toBe(false);
    expect(traceOn("20261125T2001Z", NOW)).toBe(false);
    expect(traceOn("20261124T2200", NOW)).toBe(false);
    expect(traceOn("20261124T22Z", NOW)).toBe(false);
    expect(traceOn("20261399T2200Z", NOW)).toBe(false);
  });
  it("takes minutes, seconds or milliseconds, always with the Z", () => {
    expect(traceOn("2026-11-24T22:00Z", NOW)).toBe(true);
    expect(traceOn("2026-11-24T22:00:00.123Z", NOW)).toBe(true);
    expect(traceOn("2026-11-24T22:00:00", NOW)).toBe(false);
    expect(traceOn("2026-11-24T22:00:00-08:00", NOW)).toBe(false);
  });
  it.each([undefined, null, "", "on", "ON", "off", "true", "1", 1, "tomorrow", "2026-11-24", "2026-13-40T99:99:00Z"])("is off for %j", (value) => {
    expect(traceOn(value, NOW)).toBe(false);
  });
});
