/**
 * Thumbs up or down on a meal (David, 2026-12-24: "we need a way to rate (thumbs up or down) the meal"; cards "Each
 * person" and "Rate on phones, show on both"). Kept in the family room (family-room.ts, `meal-rating:<key>`), never in
 * Skylight, which has no place for them.
 *
 * - A meal is known by its name (meal-key.ts), never by its Skylight id, which changes when a meal is edited. So every
 *   "Tacos", past and planned, shares one rating, and a meal given a new name starts without one.
 * - One rating per person: the name picked on that phone (who.ts). A second one replaces the first; "none" takes it back.
 * - Ratings are a nicety beside the meals: when they can't be read the meals still show (null here, never a guess).
 */
import type { Env } from "./env";
import { roomFor } from "./family-room";
import { mealKey } from "./meal-key";
import { escape, icon } from "./page-shell";

export type Vote = "up" | "down" | "none";
export interface Rating {
  up: string[];
  down: string[];
}

export const isVote = (v: unknown): v is Vote => v === "up" || v === "down" || v === "none";

/** The ratings of these meals by key, only the rated ones. Null when they can't be read. */
export async function ratingsOf(env: Env, titles: readonly (string | null | undefined)[]): Promise<Record<string, Rating> | null> {
  const keys = [...new Set(titles.map(mealKey).filter((k): k is string => k !== null))];
  if (!keys.length) return {};
  try {
    return (await roomFor(env)?.mealRatings(keys)) ?? null;
  } catch {
    return null;
  }
}

export const ratingFor = (ratings: Record<string, Rating> | null, title: string | null | undefined): Rating | null => {
  const key = mealKey(title);
  return key !== null && ratings && Object.hasOwn(ratings, key) ? ratings[key]! : null;
};

export const RATING_STYLE =
  `.thumb{gap:.5rem}.thumb .ic{flex:none;width:1.5rem;height:1.5rem}.thumb[aria-pressed=true]{background:var(--fill);border-color:var(--fill);color:var(--on-fill)}` +
  `.rated{display:inline-flex;flex-wrap:wrap;gap:0 .75rem}.rated span{display:inline-flex;align-items:center;gap:.25rem}.rated .ic{width:1.1rem;height:1.1rem}`;

const count = (n: number): string => (n ? ` ${n}` : "");

/** The counts beside a meal in the list; nothing for a meal nobody has rated. */
export function ratingCounts(r: Rating | null): string {
  if (!r) return "";
  const one = (names: string[], pic: "thumbUp" | "thumbDown", words: string): string => (names.length ? `<span>${icon(pic)}${names.length}<span class="sr"> ${words}</span></span>` : "");
  return `<small class="rated">${one(r.up, "thumbUp", "liked it")}${one(r.down, "thumbDown", "didn't like it")}</small>`;
}

/** The two thumbs on an open meal. Each sends the rating it stands for, or "none" when it is already this person's. */
export function ratingCard(action: string, carry: string, r: Rating | null, me: string | null, readable: boolean): string {
  if (!readable) return `<div class="card"><p class="note">Ratings couldn't be read right now.</p></div>`;
  const mine = (names: string[]): boolean => me !== null && names.includes(me);
  const up = r?.up ?? [];
  const down = r?.down ?? [];
  const thumb = (vote: "up" | "down", names: string[]): string =>
    `<button type="submit" name="vote" value="${mine(names) ? "none" : vote}" class="btn thumb" aria-pressed="${mine(names)}">${icon(vote === "up" ? "thumbUp" : "thumbDown")}<span>${vote === "up" ? "Like" : "Dislike"}${count(names.length)}</span></button>`;
  const who = [up.length ? `Liked by ${up.join(", ")}.` : "", down.length ? `Not liked by ${down.join(", ")}.` : ""].filter(Boolean).join(" ");
  return `<form method="post" action="${action}" class="card">${carry}<div class="two">${thumb("up", up)}${thumb("down", down)}</div>${who ? `<p class="note">${escape(who)}</p>` : ""}</form>`;
}
