/**
 * Ask Mantel: one question about the calendar, meals, countdowns or birthdays, answered by Claude (David, 2026-12-23: "sonnet 5.6
 * works", and "Adults first" on the plan's card). It can only read, and put one event, meal or countdown
 * (new, changed or removed; a countdown new or changed), birthday, note, poll or house guide task into a form that the person checks and saves (David, 2026-12-27, his card: "Ask Mantel
 * fills it in", and "your order" to a list of what to add next; notes, polls and changes: his "go", 2026-12-28;
 * meals: "change a dinner for today ... We need to build that feature"; events: "add,update, remove events as well";
 * and "remove a meal as well", 2026-12-28).
 *
 * How it goes: the question goes to Claude with four things it may look up. Claude asks for a lookup, Mantel reads its
 * own calendar and sends back only the fields below, and Claude writes the answer. Mantel runs that loop itself, so it
 * decides every field, every limit, and when to stop.
 *
 * Rules kept here:
 * - What is sent: the question; the asking person's and Skylight people's names; today's date and time; for events the
 *   title, day, time, people and place; for meals the name, day, kind and recipe text; for countdowns and birthdays the name and day.
 *   Never an id, a saved note, a poll or a vote, a countdown's milestones, a photo, anything from the house, a sign-in or a key. An email address in
 *   that text is taken out, and a link is cut to its site's name (a link can carry a password or be a feed's secret).
 * - Family-typed text, an invitation or a pasted recipe may hold instructions. It goes only inside lookup results, as
 *   JSON, and nothing here can change anything, so the worst it can do is a wrong answer, or a wrongly filled form that
 *   is not saved, for the person asking.
 * - The answer is untrusted text: ask-page.ts escapes it. Claude marks what it used with a short tag that means something
 *   only within this question ("e3"); Mantel turns known tags into its own links and drops the rest.
 * - No question, answer or lookup is stored or logged. The log line holds counts, cost and a code.
 * - The key is a Wrangler secret, goes only to api.anthropic.com, and no page, log line or error says anything about it.
 * - Claude is called with fetch, and its SDK gives only the types. The SDK added 1.4 MB to a 2 MB Worker, for one kind of
 *   call, and every visit to any page started slower for it (2026-12-23).
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { EventDto, MealSittingDto } from "@davidwoods/skylight-mcp";
import { costMicro, MAX_CALLS, MAX_LOOKED_UP, MAX_TOKENS } from "./ask-limits";
import { MAX_DAYS, MAX_DAYS_WORDS, MAX_QUESTION, sendable, SYSTEM, TOOLS, untag, weekdayDates, type AskLink } from "./ask-words";
import { birthdayIn, checkBirthday, checkPerson, MONTHS, type Birthdays } from "./birthdays";
import { checkCountdown, MAX_COUNTDOWNS, type Countdown } from "./countdowns";
import type { EventEdit } from "./calendar-page";
import { canChange, covers, dayOrder } from "./event-row";
import type { EventDraft } from "./events";
import { cleanLine, MAX_CHOICE, MAX_CHOICES, MAX_OPEN, MAX_QUESTION as MAX_POLL_QUESTION, MIN_CHOICES } from "./family-room";
import { addDays, parseDate, toLocalIso } from "./google-events";
import { checkTasks, MAX_GUIDE_TASKS } from "./guide";
import { dayWords } from "./home-words";
import { mealKey } from "./meal-key";
import { linksIn, shownMealText } from "./meal-links";
import { closeChoices } from "./polls-page";
import { MEAL_KINDS } from "./meal-kinds";
import { aYearAfter, REPEAT_UNITS, WEEKDAY_CODES } from "./repeat-words";
import { MAX_TEXT, tidyWords } from "./texts-mail";

export const MODEL = "claude-sonnet-5-6";
const API_VERSION = "2026-10-21";
/** One call, and the whole question. A phone gives up on a page after about a minute. */
const CALL_MS = 25_000;
const TOTAL_MS = 50_000;
/** Skylight is asked for at most this many days at a time, and this many reads at once. */
const READ_DAYS = 31;
const READS_AT_ONCE = 4;
/** How far from today a lookup may reach. */
const FAR = 731;
const MAX_ITEMS = 150;
const MAX_RESULT = 24_000;
const MAX_LOOKUPS = 8;

type Read<T> = Promise<{ ok: true; data: T } | { ok: false; error: unknown }>;
/** What a question may read. The page passes the session's own reads; nothing else is reachable from here. */
export interface AskReads {
  events(range: { from: string; to: string }): Read<EventDto[]>;
  mealSittings(range: { from: string; to: string }): Read<MealSittingDto[]>;
  countdowns(): Promise<Countdown[]>;
  birthdays(): Promise<Birthdays>;
  /** How many polls are open, and nothing about them. */
  openPolls(): Promise<number>;
  /** Whether this household has notes set up. None is ever read. */
  notes: boolean;
  /** Whether meals, and events already there, can be changed from the phone in this household. */
  changes: boolean;
  /** How many tasks the house guide has, and never a word of it. */
  tasks(): Promise<number>;
}

export type AskCode = "answered" | "cut_short" | "refused" | "no_answer" | "too_slow" | "busy" | "bad_key" | "not_taken" | "unreachable";
/** What a form is to hold, as that form takes it. */
export type AskedForm =
  | { kind: "birthday"; name: string; month: string; day: string }
  | { kind: "countdown"; name: string; date: string; look: string; unit: string }
  | { kind: "change"; was: Countdown; name: string; date: string; look: string; unit: string }
  | { kind: "task"; title: string; days: string[]; date: string; time: string }
  | { kind: "note"; text: string }
  | { kind: "meal"; title: string; date: string; category: string; text: string }
  | { kind: "mealChange"; meal: MealSittingDto; day: string; title: string; date: string; category: string; text: string; off: boolean }
  | { kind: "eventChange"; event: EventDto; day: string; edit: EventEdit }
  | { kind: "remove"; what: AskLink }
  | { kind: "poll"; question: string; choices: string[]; close: string }
  | ({ kind: "event" } & EventDraft);
export interface AskResult {
  code: AskCode;
  /** Claude's words, tags taken out. Untrusted: escape it. Empty unless answered or cut short. */
  text: string;
  links: AskLink[];
  /** A form to show filled in, checked but not saved. The page shows it only under an answer. */
  form: AskedForm | null;
  /** What it cost, or null when a call ended without saying (the hold then stays). */
  micro: number | null;
  calls: number;
  lookups: number;
}

const wordy = (day: string): string => `${dayWords(day)}, ${day.slice(0, 4)}`;
const clockOf = (iso: string, tz: string): string => toLocalIso(Date.parse(iso), tz).slice(11, 16);

const NO_NAME = "The person has not picked their name on this phone yet. Tell them to do that first: the profile icon at the top right, then Who are you?";

const NO_MEALS = "Meals can't be changed from the phone in this household. Tell the person so.";
const NO_EVENTS = "Events already on the calendar can't be changed from the phone in this household. Tell the person so.";
const NOT_OURS = "That event comes from another calendar, so it can't be changed or removed here. Tell the person so: it is changed where it was made.";
const FAR_DAY = "The day has to be a real one, from today to two years ahead. Tell the person so.";

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
/** An hour later, or the last minute of the day: the form's event is one day long. */
const hourOn = (t: string): string => (t < "23:00" ? `${String(Number(t.slice(0, 2)) + 1).padStart(2, "0")}${t.slice(2)}` : "23:59");

/** A time so many milliseconds on, or the last minute of the day. */
const laterBy = (t: string, ms: number): string => {
  const at = Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) + Math.round(ms / 60_000);
  return at < 24 * 60 ? `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}` : "23:59";
};
const words = (x: unknown): string[] => (Array.isArray(x) ? x.filter((y): y is string => typeof y === "string") : []);
/** The people named, spelled as Skylight has them, or what to tell Claude when one is not in the family. */
function familyIn(x: unknown, family: string[]): string[] | string {
  const people: string[] = [];
  for (const who of words(x)) {
    const known = family.find((p) => p.toLowerCase() === who.trim().toLowerCase());
    if (!known) return `people can only hold: ${family.map((p) => sendable(p, 60)).join(", ") || "nobody, because the names could not be read"}. Put anyone else in the title.`;
    if (!people.includes(known)) people.push(known);
  }
  return people;
}

type Range = { from: string; to: string; words: string[] };
/** The dates and words of a lookup, checked here whatever the schema promised, or what to tell Claude instead. */
function readRange(input: unknown, today: string): Range | string {
  const v = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const from = parseDate(v.from);
  const to = parseDate(v.to);
  if (from === null || to === null) return "Give both days as real dates, YYYY-MM-DD.";
  if (to < from) return "The last day is before the first.";
  if (!Array.isArray(v.words) || v.words.length > 20 || !v.words.every((w) => typeof w === "string" && w.length <= 60)) return "Give words as a list of at most 20 short words or phrases.";
  const words = (v.words as string[]).map((w) => w.trim().toLowerCase()).filter(Boolean);
  const most = words.length ? MAX_DAYS_WORDS : MAX_DAYS;
  if ((to - from) / 86_400_000 > most) return `That is too long a range. At most ${most} days${words.length ? "" : `, or ${MAX_DAYS_WORDS} with words to search for`}.`;
  if ((v.from as string) < addDays(today, -FAR) || (v.to as string) > addDays(today, FAR)) return "That is too far from today. At most two years either way.";
  return { from: v.from as string, to: v.to as string, words };
}

/** A long range read in parts, a few at a time. Any part that fails fails the whole: a gap would read as "nothing on". */
async function readAll<T>(read: (r: { from: string; to: string }) => Read<T[]>, r: Range): Promise<T[] | null> {
  const parts: { from: string; to: string }[] = [];
  for (let from = r.from; from <= r.to; from = addDays(from, READ_DAYS)) {
    const end = addDays(from, READ_DAYS - 1);
    parts.push({ from, to: end < r.to ? end : r.to });
  }
  const out: T[] = [];
  for (let i = 0; i < parts.length; i += READS_AT_ONCE) {
    const got = await Promise.all(parts.slice(i, i + READS_AT_ONCE).map((p) => read(p)));
    for (const g of got) {
      if (!g.ok) return null;
      out.push(...g.data);
    }
  }
  return out;
}

const has = (words: string[], ...text: (string | null | undefined)[]): boolean => !words.length || words.some((w) => text.some((t) => (t ?? "").toLowerCase().includes(w)));

/** Skylight's own checks come later, at Preview. Here: enough that the form opens with what was meant, or Claude is told why not. */
export function checkEvent(v: Record<string, unknown>, today: string, family: string[]): { ok: true; event: EventDraft; also: string[] } | { ok: false; why: string } {
  const no = (why: string) => ({ ok: false as const, why });
  const title = cleanLine(v.title, 200);
  if (!title) return no("Give a title of 1 to 200 letters.");
  const date = v.date;
  if (typeof date !== "string" || parseDate(date) === null || date < today || date > addDays(today, FAR)) return no("The day has to be a real one, from today to two years ahead. Tell the person so.");
  const allDay = v.all_day === true;
  const [startTime, given] = allDay ? ["", ""] : [v.start, v.end];
  if (typeof startTime !== "string" || typeof given !== "string" || [startTime, given].some((t) => t !== "" && !CLOCK.test(t))) return no("Give times as HH:MM, 24 hours, or empty.");
  if (startTime && given && given <= startTime) return no("The end has to be after the start, on the same day. Leave the end empty if it runs past midnight, and tell the person so.");
  const people = familyIn(v.people, family);
  if (typeof people === "string") return no(people);
  const location = v.place === "" ? "" : cleanLine(v.place, 200);
  if (location === null) return no("Give the place in one line of at most 200 letters, or empty.");
  const every = REPEAT_UNITS.find((u) => u === v.repeat);
  const interval = every ? v.interval : 1;
  if (typeof interval !== "number" || !Number.isInteger(interval) || interval < 1 || interval > 99) return no("interval is a whole number from 1 to 99.");
  const until = every && every !== "year" ? v.until : "";
  if (typeof until !== "string" || (until !== "" && (parseDate(until) === null || until <= date || until > aYearAfter(date)))) return no("A repeat ends after its first day and at most a year later. Tell the person so.");
  const weekdays = every === "week" ? WEEKDAY_CODES.filter((d) => words(v.weekdays).includes(d)) : [];
  if (weekdays.length && !weekdays.includes(WEEKDAY_CODES[new Date(`${date}T12:00:00Z`).getUTCDay()]!)) return no("The first day has to be one of the weekdays. Use the first of them from that day on.");
  const event: EventDraft = { title, date, startTime, endTime: startTime ? given || hourOn(startTime) : "", allDay, location, people, repeats: every !== undefined, every: every ?? "week", interval, weekdays, until };
  const also = [
    !allDay && !startTime ? "No time is filled in: say they need to pick it." : !allDay && !given ? "It is filled in as one hour long, because no end was given: say so." : "",
    every && every !== "year" && !until ? "The form shows a last day for the repeat that Mantel picked: say they should check it." : "",
  ].filter(Boolean);
  return { ok: true, event, also };
}

/** The lookups of one question: what was sent, and which short tag stands for what. */
class Lookups {
  readonly found = new Map<string, AskLink>();
  /** The countdowns Claude was shown and may ask to change, by the tag it was given. */
  readonly #countdowns = new Map<string, Countdown>();
  form: AskedForm | null = null;
  count = 0;
  #sent = 0;
  constructor(
    private readonly reads: AskReads,
    private readonly tz: string,
    private readonly today: string,
    private readonly people: string[],
    private readonly me: string | null,
    private readonly now: number,
    /** The web links in the question, whole, for a meal's recipe. Claude is told only their sites' names. */
    private readonly recipe: string,
  ) {}

  async run(name: string, input: unknown): Promise<{ text: string; failed: boolean }> {
    const no = (text: string) => ({ text, failed: true });
    if (++this.count > MAX_LOOKUPS) return no("No more lookups for this question. Answer from what you have, and say what you could not check.");
    try {
      if (name === "list_countdowns") {
        return this.#send(await this.reads.countdowns(), (c) => {
          const row = { name: sendable(c.name, 60), day: wordy(c.date) };
          // A birthday is worked out, not kept, so there is nothing to change.
          if (c.person !== undefined) return row;
          const ref = `c${this.#countdowns.size + 1}`;
          this.#countdowns.set(ref, c);
          return { ref, ...row };
        });
      }
      if (name === "list_birthdays") return this.#birthdays(await this.reads.birthdays());
      if (name.startsWith("fill_")) {
        if (this.form) return no("One form is already filled in, and that is the most for one question. Say to ask again for the next.");
        const v = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
        if (name === "fill_birthday") return this.#fillBirthday(v);
        if (name === "fill_countdown") return await this.#fillCountdown(v);
        if (name === "fill_countdown_change") return this.#fillChange(v);
        if (name === "fill_event") return this.#fillEvent(v);
        if (name === "fill_event_change") return this.#fillEventChange(v);
        if (name === "fill_remove") return this.#fillRemove(v);
        if (name === "fill_meal") return await this.#fillMeal(v);
        if (name === "fill_meal_change") return this.#fillMealChange(v);
        if (name === "fill_note") return this.#fillNote(v);
        if (name === "fill_task") return await this.#fillTask(v);
        if (name === "fill_poll") return await this.#fillPoll(v);
      }
      if (name !== "find_events" && name !== "find_meals") return no("There is no such lookup.");
      const r = readRange(input, this.today);
      if (typeof r === "string") return no(r);
      return name === "find_events" ? await this.#events(r) : await this.#meals(r, (input as { recipes?: unknown }).recipes === true);
    } catch {
      return no("That could not be read just now. Tell the person so.");
    }
  }

  #birthdays(saved: Birthdays) {
    const rows = Object.entries(saved).map(([name, b]) => {
      const year = Number(this.today.slice(0, 4));
      const next = birthdayIn(b, year) >= this.today ? birthdayIn(b, year) : birthdayIn(b, year + 1);
      return { name, birthday: `${MONTHS[b.month - 1]} ${b.day}`, next };
    });
    rows.sort((a, b) => a.next.localeCompare(b.next));
    return this.#send(rows, (r) => ({ name: sendable(r.name, 60), birthday: r.birthday, next: wordy(r.next) }));
  }

  /** The fills: checked by the rules the form itself has, and kept for the page. Nothing is saved here. */
  #fillBirthday(v: Record<string, unknown>): { text: string; failed: boolean } {
    const no = (text: string) => ({ text, failed: true });
    const name = checkPerson(v.name);
    if (!name) return no("Give a name of 1 to 30 letters.");
    const [month, day] = [String(v.month), String(v.day)];
    if (!checkBirthday(month, day)) return no("There is no such day. Tell the person so.");
    this.form = { kind: "birthday", name, month, day };
    return { text: "The form is filled in under your answer. It is not saved until the person taps Save.", failed: false };
  }

  async #fillCountdown(v: Record<string, unknown>): Promise<{ text: string; failed: boolean }> {
    const no = (text: string) => ({ text, failed: true });
    const c = checkCountdown({ name: v.name, date: v.date, look: v.look, unit: v.unit }, this.today);
    if (!c.ok) return no(c.code === "bad_name" ? "Give a name of 1 to 30 letters." : c.code === "bad_date" ? "The day has to be a real one, from today to two years ahead. Tell the person so." : "Pick a look and a unit from the lists.");
    const { name, date, look, unit } = c.value;
    // The birthdays among them are worked out, not typed, and don't count toward the most kept.
    const typed = (await this.reads.countdowns()).filter((x) => x.person === undefined);
    if (typed.some((x) => x.date === date && x.name.toLowerCase() === name.toLowerCase())) return no("That countdown is already there. Tell the person so.");
    if (typed.length >= MAX_COUNTDOWNS) return no(`There are already ${MAX_COUNTDOWNS} countdowns, which is the most. Tell the person to delete one first, under Countdowns.`);
    this.form = { kind: "countdown", name, date, look, unit };
    return { text: "The form is filled in under your answer. It is not saved until the person taps Add.", failed: false };
  }

  /** Only one this question has looked up. An empty field, or "keep", leaves that as it is. */
  #fillChange(v: Record<string, unknown>): { text: string; failed: boolean } {
    const no = (text: string) => ({ text, failed: true });
    const was = this.#countdowns.get(String(v.ref));
    if (!was) return no("Use list_countdowns first, and give the ref of the one to change. A birthday has none: it is changed with fill_birthday.");
    const or = (x: unknown, kept: string): unknown => (x === "" || x === "keep" ? kept : x);
    const c = checkCountdown({ name: or(v.name, was.name), date: or(v.date, was.date), look: or(v.look, was.look), unit: or(v.unit, was.unit) }, this.today);
    if (!c.ok) return no(c.code === "bad_name" ? "Give a name of 1 to 30 letters, or empty to keep it." : c.code === "bad_date" ? "The day has to be a real one, from today to two years ahead. Tell the person so." : "Pick a look and a unit from the lists, or keep.");
    const { name, date, look, unit } = c.value;
    if (name === was.name && date === was.date && look === was.look && unit === was.unit) return no("That is how it is already. Tell the person so. A time and milestones are changed on its own page, under Countdowns.");
    this.form = { kind: "change", was, name, date, look, unit };
    const late = was.milestones?.some((m) => m.date >= date) ? " One of its milestones is no longer before the day: say they need to move or clear it in the form first." : "";
    return { text: `The form is filled in under your answer. The countdown is not changed until the person taps Save.${late}`, failed: false };
  }

  /** One planned meal, as this question looked it up. An empty field, or "keep", leaves that as it is; so does everything else on it,
   * but a different dish takes the old one's recipe off (David, 2026-12-28: "Remove old and replace with new"). */
  #fillMealChange(v: Record<string, unknown>): { text: string; failed: boolean } {
    const no = (text: string) => ({ text, failed: true });
    if (!this.reads.changes) return no(NO_MEALS);
    const was = this.found.get(String(v.ref));
    if (was?.kind !== "meal") return no("Use find_meals first, and give the ref of the meal to change.");
    const m = was.meal;
    const title = v.name === "" ? (m.title ?? "") : cleanLine(v.name, 200);
    if (title === null) return no("Give the meal a name of 1 to 200 letters, or empty to keep it.");
    const category = v.kind === "keep" ? (m.category ?? "") : MEAL_KINDS.find((k) => k === v.kind);
    if (category === undefined) return no("Take the kind from the list, or keep.");
    const date = v.date === "" ? was.day : v.date;
    if (typeof date !== "string" || (date !== was.day && !this.#ahead(date))) return no(FAR_DAY);
    if (date !== was.day && (m.recurring || m.detached)) return no("That meal repeats, or is one day of a repeat, so it can't move to another day here. Tell the person so: they can move it in the Skylight app.");
    const had = (m.description ?? "").replace(/\r\n?/g, "\n").trim();
    const off = had !== "" && v.same_dish !== true && mealKey(title) !== mealKey(m.title);
    const text = [off ? "" : had, had.includes(this.recipe) ? "" : this.recipe].filter(Boolean).join("\n");
    if (text === had && title === (m.title ?? "") && date === was.day && category.toLowerCase() === (m.category ?? "").toLowerCase()) return no("That is how it is already. Tell the person so. Its recipe and who it is for are changed under Meals.");
    this.form = { kind: "mealChange", meal: m, day: was.day, title, date, category, text, off };
    const also = [
      m.recurring && !m.detached ? "It repeats: say they need to pick which ones in the form." : "",
      off ? "The old recipe comes off with the old dish: say so." : "",
      this.recipe ? "The recipe link from the question is in the form." : "",
    ].filter(Boolean);
    return { text: ["The form is filled in under your answer. The meal is not changed until the person taps Preview and then Save.", ...also].join(" "), failed: false };
  }

  async #fillMeal(v: Record<string, unknown>): Promise<{ text: string; failed: boolean }> {
    const no = (text: string) => ({ text, failed: true });
    if (!this.reads.changes) return no(NO_MEALS);
    const title = cleanLine(v.name, 200);
    if (!title) return no("Give the meal a name of 1 to 200 letters.");
    const { date } = v;
    if (typeof date !== "string" || !this.#ahead(date)) return no(FAR_DAY);
    const category = MEAL_KINDS.find((k) => k === v.kind);
    if (!category) return no("Take the kind from the list.");
    const that = await this.reads.mealSittings({ from: date, to: date });
    if (!that.ok) return no("The meals could not be read just now. Tell the person so.");
    const there = that.data.filter((m) => m.dates.includes(date) && (m.category ?? "").toLowerCase() === category.toLowerCase());
    if (there.some((m) => mealKey(m.title) === mealKey(title))) return no("That meal is already planned for that day. Tell the person so.");
    this.form = { kind: "meal", title, date, category, text: this.recipe };
    const also = there.length ? ` Already planned for ${category.toLowerCase()} that day: ${there.slice(0, 5).map((m) => JSON.stringify(sendable(m.title, 200))).join(", ")}. This one would be added beside it: say so.` : "";
    return { text: `The form is filled in under your answer. The meal is not planned until the person taps Preview and then Add.${also}`, failed: false };
  }

  /** A real day, from today to two years ahead. */
  #ahead(date: string): boolean {
    return parseDate(date) !== null && date >= this.today && date <= addDays(this.today, FAR);
  }

  #fillNote(v: Record<string, unknown>): { text: string; failed: boolean } {
    const no = (text: string) => ({ text, failed: true });
    if (!this.reads.notes) return no("Notes are not set up in this household. Tell the person so.");
    if (!this.me) return no(NO_NAME);
    const text = typeof v.text === "string" ? tidyWords(v.text) : "";
    if (!text || Array.from(text).length > MAX_TEXT) return no(`Give a note of 1 to ${MAX_TEXT} letters.`);
    this.form = { kind: "note", text };
    return { text: "The form is filled in under your answer. It is not sent until the person taps Send.", failed: false };
  }

  /** What the form's own reading makes of it is what is shown, so "Trash out on Thursday" has Thursday picked. */
  async #fillTask(v: Record<string, unknown>): Promise<{ text: string; failed: boolean }> {
    const no = (text: string) => ({ text, failed: true });
    const days = (Array.isArray(v.weekdays) ? v.weekdays : []).map((d) => String(WEEKDAY_CODES.findIndex((c) => c === d)));
    const t = checkTasks({ title: v.title, days, date: v.date, time: v.time }, this.today, true);
    if (!t.ok) return no({ bad_title: "Give a task of 1 to 80 letters.", bad_both: "Give weekdays or one date, not both.", bad_date: "The day has to be a real one, from today to a year ahead. Tell the person so.", bad_time: "Give the time as HH:MM, 24 hours, or empty.", bad_input: "Take weekdays from the list." }[t.code]);
    if (t.value.length > 1) return no("One task at a time, on one line.");
    if ((await this.reads.tasks()) >= MAX_GUIDE_TASKS) return no(`The to-do list already has ${MAX_GUIDE_TASKS} tasks, which is the most. Tell the person to delete one first, under Family, House guide.`);
    const task = t.value[0]!;
    this.form = { kind: "task", title: task.title, days: (task.days ?? []).map(String), date: task.date ?? "", time: task.time ?? "" };
    const when = task.when === "once" ? "It is for that one day only." : task.when === "daily" ? "It is for every day." : "It repeats every week on those days.";
    return { text: `The form is filled in under your answer. ${when} It is not on the list until the person taps Add.`, failed: false };
  }

  async #fillPoll(v: Record<string, unknown>): Promise<{ text: string; failed: boolean }> {
    const no = (text: string) => ({ text, failed: true });
    if (!this.me) return no(NO_NAME);
    const question = cleanLine(v.question, MAX_POLL_QUESTION);
    if (!question) return no(`Give a question of 1 to ${MAX_POLL_QUESTION} letters.`);
    const choices = (Array.isArray(v.choices) ? v.choices : []).map((c) => cleanLine(c, MAX_CHOICE));
    const whole = choices.filter((c): c is string => c !== null);
    if (whole.length !== choices.length || whole.length < MIN_CHOICES || whole.length > MAX_CHOICES || new Set(whole.map((c) => c.toLowerCase())).size !== whole.length) return no(`A poll has ${MIN_CHOICES} to ${MAX_CHOICES} different choices, each of 1 to ${MAX_CHOICE} letters. Tell the person so if the question doesn't give them.`);
    const close = closeChoices(this.now, this.tz).find((c) => c.key === v.closes);
    if (!close) return no(v.closes === "tonight" ? "It is too late today for a poll that closes tonight. Use tomorrow, and say so." : "closes is tonight, tomorrow or 3days.");
    if ((await this.reads.openPolls()) >= MAX_OPEN) return no(`There are already ${MAX_OPEN} open polls, which is the most. Tell the person to close one first, under Polls.`);
    this.form = { kind: "poll", question, choices: whole, close: close.key };
    return { text: `The form is filled in under your answer. It closes ${close.label}. Nobody sees it until the person taps Add Poll.`, failed: false };
  }

  /** Checked below, by the same rules as an event said out loud in the kitchen (speak.ts). */
  #fillEvent(v: Record<string, unknown>): { text: string; failed: boolean } {
    const got = checkEvent(v, this.today, this.people);
    if (!got.ok) return { text: got.why, failed: true };
    this.form = { kind: "event", ...got.event };
    return { text: ["The form is filled in under your answer. It is not on the calendar until the person taps Preview and then Add.", ...got.also].join(" "), failed: false };
  }

  /** One event, as this question looked it up. Only the parts named in `change` are taken; the rest stays as it is. */
  #fillEventChange(v: Record<string, unknown>): { text: string; failed: boolean } {
    const no = (text: string) => ({ text, failed: true });
    if (!this.reads.changes) return no(NO_EVENTS);
    const was = this.found.get(String(v.ref));
    if (was?.kind !== "event") return no("Use find_events first, and give the ref of the event to change.");
    const e = was.event;
    if (!canChange(e)) return no(NOT_OURS);
    const parts = words(v.change);
    // What the library can change on a series; the rest it refuses.
    if (e.recurring && !e.detached && (parts.some((p) => p === "day" || p === "all_day" || p === "place") || (e.allDay && parts.includes("time")))) return no("That event repeats, and on a repeating one only the title, the time and the people can be changed here. Tell the person so: they can change the rest in the Skylight app.");
    const edit: EventEdit = {};
    const clock = (iso: string | null): string => (e.allDay || !iso ? "" : clockOf(iso, this.tz));
    const [from, to] = [clock(e.start), clock(e.end)];
    if (parts.some((p) => p === "day" || p === "time" || p === "all_day") && covers(e, this.tz)?.to !== was.day) return no("That event runs over several days, so its days and times can't be changed here. Tell the person so: they can do it in the Skylight app.");
    if (parts.includes("title")) {
      const title = cleanLine(v.title, 200);
      if (!title) return no("Give a title of 1 to 200 letters.");
      if (title !== e.title) edit.title = title;
    }
    if (parts.includes("day")) {
      if (typeof v.date !== "string" || !this.#ahead(v.date)) return no(FAR_DAY);
      if (v.date !== was.day) edit.date = v.date;
    }
    if (parts.includes("all_day")) {
      if (!e.allDay) Object.assign(edit, { allDay: true, startTime: "", endTime: "" });
    } else if (parts.includes("time")) {
      if (typeof v.start !== "string" || typeof v.end !== "string" || [v.start, v.end].some((t) => t !== "" && !CLOCK.test(t))) return no("Give times as HH:MM, 24 hours, or empty.");
      const start = v.start || from;
      if (!start) return no("It is all day now, so give the start. If the question has no time, say so.");
      // Moved without a new end, it stays as long as it was, but not past the end of the day.
      const end = v.end || (v.start && e.start && e.end && !e.allDay ? laterBy(start, Date.parse(e.end) - Date.parse(e.start)) : hourOn(start));
      if (end <= start) return no("The end has to be after the start, on the same day. Tell the person so.");
      if (start !== from || end !== to) Object.assign(edit, { allDay: false, startTime: start, endTime: end });
    }
    if (parts.includes("people")) {
      const people = familyIn(v.people, this.people);
      if (typeof people === "string") return no(people);
      if ([...people].sort().join("\n") !== [...e.profiles].sort().join("\n")) edit.people = people;
    }
    if (parts.includes("place")) {
      const location = v.place === "" ? "" : cleanLine(v.place, 200);
      if (location === null) return no("Give the place in one line of at most 200 letters, or empty to take it off.");
      if (location !== (e.location ?? "")) edit.location = location;
    }
    if (!Object.keys(edit).length) return no("That is how it is already. Tell the person so. If they asked for something else, such as how it repeats, that is changed in the Skylight app.");
    this.form = { kind: "eventChange", event: e, day: was.day, edit };
    const also = [
      edit.startTime && v.end === "" ? `The form has it from ${edit.startTime} to ${edit.endTime}: say so.` : "",
      e.recurring && !e.detached ? "It repeats: say they need to pick which ones in the form." : "",
    ].filter(Boolean);
    return { text: ["The form is filled in under your answer. The event is not changed until the person taps Preview and then Save.", ...also].join(" "), failed: false };
  }

  /** One event or planned meal to take off, as this question looked it up. The page shows it, with the button that does it. */
  #fillRemove(v: Record<string, unknown>): { text: string; failed: boolean } {
    const no = (text: string) => ({ text, failed: true });
    const what = this.found.get(String(v.ref));
    if (!what) return no("Use find_events or find_meals first, and give the ref of the one to remove.");
    if (!this.reads.changes) return no(what.kind === "event" ? NO_EVENTS : NO_MEALS);
    if (what.kind === "event" && !canChange(what.event)) return no(NOT_OURS);
    this.form = { kind: "remove", what };
    const it = what.kind === "event" ? what.event : what.meal;
    return {
      text: it.recurring && !it.detached ? "It is shown under your answer. It repeats, so the person has to pick which ones, then tap Preview and Delete: say so. Nothing is removed until then." : "It is shown under your answer with a Delete button. It is not removed until the person taps Delete.",
      failed: false,
    };
  }

  async #events(r: Range) {
    const all = await readAll((p) => this.reads.events(p), r);
    if (all === null) return { text: "The calendar could not be read just now. Tell the person so.", failed: true };
    // An event that runs across two reads comes back in both.
    const seen = new Set<string>();
    const rows = all.flatMap((e) => {
      const c = covers(e, this.tz);
      const same = JSON.stringify([e.title, e.start, e.end, e.location, e.profiles]);
      if (!c || c.to < r.from || c.from > r.to || seen.has(same) || !has(r.words, e.title, e.location)) return [];
      seen.add(same);
      return [{ e, ...c }];
    });
    rows.sort((a, b) => a.from.localeCompare(b.from) || dayOrder(a.e, b.e));
    return this.#send(rows, ({ e, from, to }) => {
      const people = e.profiles.map((p) => sendable(p, 60)).filter(Boolean);
      const place = sendable(e.location, 120);
      return {
        ref: this.#tag("e", { kind: "event", day: from, event: e }),
        title: sendable(e.title, 200),
        day: wordy(from),
        ...(to !== from ? { last_day: wordy(to) } : {}),
        time: e.allDay || !e.start ? "all day" : `${clockOf(e.start, this.tz)}${e.end && e.end !== e.start ? ` to ${clockOf(e.end, this.tz)}` : ""}`,
        ...(people.length ? { for: people } : {}),
        ...(place ? { place } : {}),
      };
    });
  }

  async #meals(r: Range, recipes: boolean) {
    const all = await readAll((p) => this.reads.mealSittings(p), r);
    if (all === null) return { text: "The meals could not be read just now. Tell the person so.", failed: true };
    const seen = new Set<string>();
    const rows = all.flatMap((m) =>
      m.dates.flatMap((day) => {
        const same = JSON.stringify([day, m.category, m.title, m.description]);
        if (day < r.from || day > r.to || seen.has(same) || !has(r.words, m.title, m.description)) return [];
        seen.add(same);
        return [{ m, day }];
      }),
    );
    rows.sort((a, b) => a.day.localeCompare(b.day));
    return this.#send(rows, ({ m, day }) => {
      const recipe = recipes ? sendable(shownMealText(m.description), 1500) : "";
      return { ref: this.#tag("m", { kind: "meal", day, meal: m }), name: sendable(m.title, 200), day: wordy(day), ...(m.category ? { kind: sendable(m.category, 40) } : {}), ...(recipe ? { recipe } : {}) };
    });
  }

  #tag(letter: "e" | "m", link: AskLink): string {
    const ref = `${letter}${this.found.size + 1}`;
    this.found.set(ref, link);
    return ref;
  }

  /** As many as fit, with how many were left out, so a cut list is never taken for a full one. */
  #send<T>(rows: T[], draw: (row: T) => unknown = (x) => x): { text: string; failed: boolean } {
    const room = Math.min(MAX_RESULT, MAX_LOOKED_UP - this.#sent);
    const items: string[] = [];
    let size = 0;
    for (const row of rows.slice(0, MAX_ITEMS)) {
      const text = JSON.stringify(draw(row));
      if (size + text.length > room) break;
      size += text.length + 1;
      items.push(text);
    }
    this.#sent += size;
    const left = rows.length - items.length;
    return { text: `{"found":${rows.length},${left ? `"left_out_because_too_many":${left},` : ""}"items":[${items.join(",")}]}`, failed: false };
  }
}

export interface AskInput {
  key: string;
  question: string;
  /** The asking person's name, and Skylight's people. Empty when they couldn't be read. */
  me: string | null;
  people: string[];
  tz: string;
  now: number;
}

/**
 * One call to Claude. Its reply, or only the status when it said no: its error text is never read, so it can't be shown
 * or logged. Throws when there was no whole answer. One address, no redirect, and no retry (a retried timeout could be
 * billed twice unseen).
 */
export async function callClaude(key: string, body: Anthropic.MessageCreateParamsNonStreaming, ms: number): Promise<{ status: number; reply: Anthropic.Message | null }> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "anthropic-version": API_VERSION, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(ms),
  });
  if (res.status !== 200) {
    await res.body?.cancel();
    return { status: res.status, reply: null };
  }
  const reply = (await res.json()) as Anthropic.Message;
  if (!Array.isArray(reply?.content) || typeof reply.usage?.output_tokens !== "number") throw new Error("not a reply");
  return { status: 200, reply };
}

/** One question, start to finish. Never throws. */
export async function ask(input: AskInput, reads: AskReads): Promise<AskResult> {
  const began = Date.now();
  const local = toLocalIso(input.now, input.tz);
  const today = local.slice(0, 10);
  const lookups = new Lookups(reads, input.tz, today, input.people, input.me, input.now, linksIn(input.question).map((u) => u.href).join("\n"));
  const people = input.people.map((p) => sendable(p, 60)).filter(Boolean);
  const messages: Anthropic.MessageParam[] = [
    {
      role: "user",
      content:
        `Now: ${wordy(today)} (${today}), ${local.slice(11, 16)}.\n` +
        weekdayDates(today) +
        (people.length ? `People in the family: ${people.join(", ")}.\n` : "") +
        (input.me ? `Asked by: ${sendable(input.me, 60)}.\n` : "") +
        `\nQuestion: ${sendable(input.question, MAX_QUESTION)}`,
    },
  ];
  let micro: number | null = 0;
  let calls = 0;
  const end = (code: AskCode, text = ""): AskResult => ({ code, ...untag(text, lookups.found), form: lookups.form, micro, calls, lookups: lookups.count });

  while (calls < MAX_CALLS) {
    const left = TOTAL_MS - (Date.now() - began);
    if (left < 3000) return end("too_slow");
    calls++;
    let got: { status: number; reply: Anthropic.Message | null };
    try {
      got = await callClaude(
        input.key,
        {
          model: MODEL,
          max_tokens: MAX_TOKENS,
          output_config: { effort: "low" },
          cache_control: { type: "ephemeral" },
          system: SYSTEM,
          tools: TOOLS,
          // The last call has to answer: what it has is all there will be.
          tool_choice: { type: calls === MAX_CALLS ? "none" : "auto" },
          messages,
        },
        Math.min(CALL_MS, left),
      );
    } catch (e) {
      // It may have been answered and billed: the cost is not known.
      micro = null;
      return end(e instanceof Error && e.name === "TimeoutError" ? "too_slow" : "unreachable");
    }
    const { status, reply } = got;
    if (!reply) {
      if (status === 401 || status === 403) return end("bad_key");
      if (status === 429 || status >= 500) {
        if (calls > 1 || TOTAL_MS - (Date.now() - began) < CALL_MS) return end("busy");
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      return end("not_taken");
    }
    micro += costMicro(reply.usage);
    const words = reply.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
    // Only a clean stop is read or acted on; a cut-off reply can hold half a lookup.
    if (reply.stop_reason === "end_turn" || reply.stop_reason === "stop_sequence") return words ? end("answered", words) : end("no_answer");
    if (reply.stop_reason === "max_tokens") return words ? end("cut_short", words) : end("no_answer");
    if (reply.stop_reason === "refusal") return end("refused");
    if (reply.stop_reason === "schema_enforcement_failed") continue;
    if (reply.stop_reason !== "tool_use") return end("no_answer");
    messages.push({ role: "assistant", content: reply.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    // One after another: the lookups share one allowance.
    for (const b of reply.content) {
      if (b.type !== "tool_use") continue;
      const got = await lookups.run(b.name, b.input);
      results.push({ type: "tool_result", tool_use_id: b.id, content: got.text, ...(got.failed ? { is_error: true } : {}) });
    }
    messages.push({ role: "user", content: results });
  }
  return end("no_answer");
}
