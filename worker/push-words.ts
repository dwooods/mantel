/**
 * What a phone notification says (David, 2026-12-22: "30 minutes before an event is happening", "get a note", "poll
 * vote is made"). Family-typed words go in as plain text: a notification draws no markup. Pure functions; push-box.ts
 * sends them.
 */
import type { WallPoll } from "./family-room";

/** The things a phone can be told about, each its own switch. */
export const KINDS = ["event", "note", "vote", "plan"] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_WORDS: Record<Kind, string> = { event: "Event in 30 minutes", note: "New note", vote: "Poll vote", plan: "Smart Life plan ending" };
/** Not ticked until someone picks it: upkeep, for whoever looks after Mantel (David, 2026-12-23). */
export const OFF_AT_FIRST: readonly Kind[] = ["plan"];

export interface PushWords {
  title: string;
  body: string;
  /** The page a tap opens, a path on this site. */
  path: string;
}

/** An event a phone could still be reminded of. */
export interface Upcoming {
  title: string;
  start: number;
  location: string | null;
}

/**
 * The events still to start. An all-day event is left out: it has no moment to be 30 minutes ahead of, and its date read
 * as a time would be midnight UTC, the afternoon before.
 */
export function upcoming(events: { title: string; start: string | null; allDay: boolean; location?: unknown }[], now: number): Upcoming[] {
  return events.flatMap((e) => {
    const start = e.allDay || e.start === null ? Number.NaN : Date.parse(e.start);
    return start > now ? [{ title: e.title, start, location: typeof e.location === "string" ? e.location : null }] : [];
  });
}

const cut = (text: string, max: number): string => {
  const all = Array.from(text);
  return all.length <= max ? text : `${all.slice(0, max - 1).join("")}…`;
};

const clock = (ms: number, tz: string): string => new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(ms)).replace(":00", "");

/** "Soccer practice" / "In 30 minutes, at 5:30 PM. North field". The minutes are the real ones: a late reminder says so. */
export function eventWords(e: Upcoming, now: number, tz: string): PushWords {
  const minutes = Math.max(1, Math.round((e.start - now) / 60_000));
  const where = e.location?.trim() ? ` ${cut(e.location.trim(), 120)}` : "";
  return { title: cut(e.title.trim() || "Event", 120), body: `In ${minutes} ${minutes === 1 ? "minute" : "minutes"}, at ${clock(e.start, tz)}.${where}`, path: "/app/calendar" };
}

export function noteWords(note: { from: string; text: string }): PushWords {
  return { title: `Note from ${cut(note.from, 60)}`, body: cut(note.text, 300), path: "/app/notes" };
}

/** Two weeks before Tuya's free plan ends (home.ts). `on` is the day, as "Jul 2". */
export function planWords(on: string): PushWords {
  return { title: "Renew the Smart Life plan", body: `The lights stop working on ${on}. Ask Tuya for more time, then save the new date in Mantel.`, path: "/app/setup?tab=home" };
}

/** A vote just cast by `name`. `changed`: they had voted for something else. The last vote also says how it ended. */
export function voteWords(poll: WallPoll, name: string, choice: number, changed: boolean): PushWords {
  let end = `${poll.voted} of ${poll.max} votes.`;
  if (!poll.open) {
    const won = poll.winners.map((i) => poll.choices[i]!.text);
    end = won.length === 1 ? `Everyone has voted. Winner: ${won[0]}` : `Everyone has voted. Tie: ${won.slice(0, -1).join(", ")} and ${won[won.length - 1]}`;
  }
  return { title: poll.question, body: `${name} ${changed ? "changed to" : "voted for"} ${poll.choices[choice]?.text ?? "a choice"}. ${end}`, path: "/app/polls" };
}
