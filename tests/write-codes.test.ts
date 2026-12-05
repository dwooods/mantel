/**
 * Since a commit that fails with a code missing from STATUS is reported as outcome_unknown ("check before
 * trying again"), every code that means "refused, nothing written" must be in STATUS, or a plain refusal
 * reads as an uncertain write. worker/events.ts imports the Durable Object runtime, so this reads the source.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const events = readFileSync(new URL("../worker/events.ts", import.meta.url), "utf8");
const session = readFileSync(new URL("../worker/session.ts", import.meta.url), "utf8");
const block = /export const STATUS: Record<string, number> = \{([\s\S]*?)\n\};/.exec(events)?.[1] ?? "";
const known = new Set([...block.matchAll(/^\s+"?([A-Za-z_]+)"?: \d{3},/gm)].map((m) => m[1]));

/** The write codes skylight-mcp 1.27.1 documents for SkylightWriteError (read_failed is new in 1.27.1). */
const LIBRARY = [
  "bad_input", "invalid_title", "unknown_profile", "not_found", "stale", "scope_required", "scope_not_allowed",
  "unsupported", "skylight_refused", "outcome_unknown", "not_confirmed", "unknown_meal_category", "read_failed",
  // The calendar refusals: a commit refused for them must not read as outcome_unknown (2026-11-22).
  "unknown_calendar", "calendar_not_writable",
  // Calendars from a link (1.30.0).
  "invalid_feed_address", "feed_rejected", "not_a_feed",
];

describe("every write code has a status", () => {
  it("reads STATUS from the source (fails if the pattern stopped matching)", () => {
    expect(known.size).toBeGreaterThan(10);
  });

  it("every code the session refuses with", () => {
    const thrown = [...new Set([...session.matchAll(/refused\("([a-z_]+)"\)/g)].map((m) => m[1]!))];
    expect(thrown.length).toBeGreaterThan(5);
    expect(thrown.filter((c) => !known.has(c))).toEqual([]);
  });

  it("every code the library documents", () => {
    expect(LIBRARY.filter((c) => !known.has(c))).toEqual([]);
  });
});
