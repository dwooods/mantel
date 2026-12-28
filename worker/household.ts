import type { ProfileDto } from "@davidwoods/skylight-mcp";
import type { Env } from "./env";

/**
 * A household with no Skylight (David, 2026-12-28: "if they do not have skylight ... asks for google calendar setup
 * path"). SKYLIGHT_FRAME_ID says it in words, "none", so a forgotten or mistyped id is never taken for a choice:
 * events are Google's, meals are Mantel's own and the people are the ones named in HOUSEHOLD_PEOPLE. It runs on the
 * same parts as "Run without Skylight" (session.ts), but as a setting, so no screen offers a sign-in or a switch.
 */
export const NO_SKYLIGHT = "none";

export function noSkylight(env: Pick<Env, "SKYLIGHT_FRAME_ID">): boolean {
  return env.SKYLIGHT_FRAME_ID === NO_SKYLIGHT;
}

/** Shown in Manage while the settings still hold the template's placeholder. */
export const NOT_CHOSEN = "Skylight or Google Calendar hasn't been chosen yet. Run npm run setup on your computer, then deploy again.";

const MAX_PEOPLE = 10;
const MAX_NAME = 40;
const CONTROL = /[\u0000-\u001f\u007f]/;
const COLOURS = ["#3b82f6", "#ef4444", "#10b981", "#f59e0b", "#8b5cf6", "#ec4899", "#14b8a6", "#f97316", "#6366f1", "#84cc16"];

/** Digits made from the name (FNV-1a, 64 bits), so changing the order of the list never moves an event to someone else. */
function idOf(name: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(name.toLowerCase())) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString();
}

/** The people in HOUSEHOLD_PEOPLE, "Name;Name". A blank, over-long or repeated name is left out. */
export function householdPeople(raw: string | undefined): ProfileDto[] {
  const people = new Map<string, ProfileDto>();
  for (const part of (raw ?? "").split(";")) {
    const label = part.trim();
    if (label === "" || label.length > MAX_NAME || CONTROL.test(label) || people.size === MAX_PEOPLE) continue;
    const id = idOf(label);
    if (!people.has(id)) people.set(id, { id, label, color: COLOURS[people.size]! });
  }
  return [...people.values()];
}
