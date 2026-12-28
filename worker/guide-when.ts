/**
 * The house guide's to-do list as a family types it, on the phone or in the Google Doc: a running list of a week's things
 * (David, 2026-12-27: "this is a running list that we provide on things in a week"). "Trash out on Thursday" says when by
 * itself, so nobody has to pick it again.
 *
 * - When comes last, in brackets or not, or first with a colon: "Trash out (Thursday)", "Feed the dog every day at 7:30
 *   AM", "Thursday: trash out". A line with a day alone, "Thursday", is for the lines under it.
 * - A line that says nothing about when is for every day.
 * - Words that may be part of the task are left in it: "Get ready for Friday" is for Fridays and keeps its name.
 * - A date has no year: it is the next one to come, or the one its day of the week fits. One gone by is left out.
 */
import { daysBetween } from "./countdowns";
import { cleanLine } from "./clean-line";
import { MAX_GUIDE_AHEAD, type GuideTask } from "./guide";

export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export type TypedTask = Omit<GuideTask, "id" | "at">;
type TypedWhen = Omit<TypedTask, "title">;

const DAY = "(?:sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)(?:day)?s?";
const DAY_LIST = new RegExp(`^(?:every |on )?(${DAY}(?:(?:,? and |, ?| ?& ?| )${DAY})*)$`);
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DATE = new RegExp(`^(?:on )?(?:(${DAY}),? )?(?:(${MONTHS.join("|")})[a-z]*\\.? (\\d{1,2})(?:st|nd|rd|th)?|(\\d{1,2})/(\\d{1,2}))$`);
const CLOCK = "(\\d{1,2})(?::([0-5]\\d))? ?([ap])\\.?m\\.?";
const TIME = new RegExp(`(?:^|,? )(?:at )?${CLOCK}$`);
const TIME_FIRST = new RegExp(`^(?:at )?(${CLOCK}),? (.+)$`);
const dayOf = (word: string): number => DAYS.findIndex((d) => d.toLowerCase().startsWith(word.slice(0, 3)));

/** "every day at 7:30 AM", "Monday and Thursday", "Tuesday, January 5". Null when it isn't a time at all, "past" for a day gone by. */
function readWhen(text: string, today: string): TypedWhen | "past" | null {
  let s = text.toLowerCase().replace(TIME_FIRST, "$5 at $1").replace(/[.,;]$/, "");
  let time: string | undefined;
  const t = TIME.exec(s);
  if (t) {
    const h = Number(t[1]);
    if (h < 1 || h > 12) return null;
    time = `${String((h % 12) + (t[3] === "p" ? 12 : 0)).padStart(2, "0")}:${t[2] ?? "00"}`;
    s = s.slice(0, t.index);
  }
  const at = time ? { time } : {};
  if (/^(every ?day|daily)$/.test(s) || (s === "" && time)) return { when: "daily", ...at };
  const span = /^(?:every |on )?(weekday|weekend)s?$/.exec(s)?.[1];
  if (span) return { when: "weekly", days: span === "weekday" ? [1, 2, 3, 4, 5] : [0, 6], ...at };
  const list = DAY_LIST.exec(s)?.[1];
  if (list) {
    const days = [...new Set(list.split(/[^a-z]+/).filter((w) => w !== "and").map(dayOf))].sort();
    return days.length === 7 ? { when: "daily", ...at } : { when: "weekly", days, ...at };
  }
  const d = DATE.exec(s);
  if (!d) return null;
  const month = d[2] ? MONTHS.indexOf(d[2]) + 1 : Number(d[4]);
  const year = Number(today.slice(0, 4));
  const near = [year - 1, year, year + 1].flatMap((y) => {
    const date = `${y}-${String(month).padStart(2, "0")}-${(d[3] ?? d[5]!).padStart(2, "0")}`;
    const ahead = daysBetween(today, date);
    return ahead === null || ahead > MAX_GUIDE_AHEAD ? [] : [{ date, ahead, fits: d[1] !== undefined && new Date(`${date}T12:00:00Z`).getUTCDay() === dayOf(d[1]) }];
  });
  const fit = near.filter((n) => n.fits).at(-1) ?? near.find((n) => n.ahead >= 0) ?? near.at(-1);
  if (!fit) return null;
  return fit.ahead < 0 ? "past" : { when: "once", date: fit.date, ...at };
}

/** Words that start a when and are no part of the task. */
const STARTS = /^(on|every|everyday|daily|at|\d{1,2}(:\d\d)?([ap]\.?m\.?)?)$/i;
/** Words that may be both. */
const MAY_START = new RegExp(`^((sun|mon|tues|wednes|thurs|fri|satur)days?|weekdays|weekends|january|february|march|april|june|july|august|september|october|november|december),?$`, "i");

function split(line: string, today: string): { title: string; when: TypedWhen | "past" } | null {
  const inBrackets = /^(.*\S)\s*\(([^()]*)\)[.,;]?$/.exec(line);
  const said = inBrackets && readWhen(inBrackets[2]!.trim(), today);
  if (said) return { title: inBrackets[1]!, when: said };
  const first = /^(.{3,60}?): (.+)$/.exec(line);
  const lead = first && readWhen(first[1]!, today);
  if (lead) return { title: first[2]!, when: lead };
  const words = line.split(" ");
  for (let i = Math.max(1, words.length - 14); i < words.length; i++) {
    const starts = STARTS.test(words[i]!);
    if (!starts && !MAY_START.test(words[i]!)) continue;
    const when = readWhen(words.slice(i).join(" "), today);
    if (when) return { title: starts ? words.slice(0, i).join(" ").replace(/[,;:]$/, "") : line, when };
  }
  return null;
}

/** The lines as tasks, in order. `past`: at least one was for a day gone by, and is not among them. */
export function readTasks(lines: string[], today: string): { tasks: TypedTask[]; past: boolean } {
  const tasks: TypedTask[] = [];
  let past = false;
  let under: TypedWhen | "past" = { when: "daily" };
  for (const l of lines) {
    const line = cleanLine(l.replace(/^\s*[-*\u2022\u25CF\u2610\u2611]\s*/, ""), Infinity);
    if (!line) continue;
    const alone = readWhen(line.replace(/:$/, ""), today);
    if (alone) {
      under = alone;
      continue;
    }
    const got = split(line, today) ?? { title: line, when: under };
    // "at 7 PM" alone, under a day, is that day's.
    const when = got.when !== "past" && got.when.when === "daily" && got.when.time && under !== "past" && !/\b(every ?day|daily)\b/i.test(line) ? { ...under, time: got.when.time } : got.when;
    if (when === "past") past = true;
    else tasks.push({ title: got.title, ...when });
  }
  return { tasks, past };
}
