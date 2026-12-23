/**
 * Where a person came from, kept while they open, change or delete one event or meal (David, 2026-12-23): Back goes
 * there, and View Calendar opens the view, day and person that were on screen, not the plain list.
 *
 * It travels in the address of each step, so nothing is stored and two open pages can't mix. Only the place is in it:
 * a view, a day, and a person's place in Skylight's list. Never an id, a name or a title, and never an address to go
 * to: the way back is built here from parts that are checked, so a made-up address can't send anyone off the site.
 */
import { parseDate } from "./google-events";

const CALENDAR = "/app/calendar";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const WHO = /^[1-9]\d?$/;

/** What a link or a form's address carries when it starts on Home. */
export const FROM_HOME = "from=home";

/** The same when it starts under an answer (ask-page.ts). The answer itself is not kept, so Back opens a fresh page. */
export const FROM_ASK = "from=ask";

/** The same for a Calendar page. `at` is its day ("" for today), so it never reads as the add form's own date. */
export const fromCalendar = (view: string, at: string, who: number): string =>
  new URLSearchParams({ from: "calendar", ...(view === "list" ? {} : { view }), ...(at ? { at } : {}), ...(who ? { who: String(who) } : {}) }).toString();

/** The same for Meals. `at` is the first day on screen ("" for today). */
export const fromMeals = (at: string): string => new URLSearchParams({ from: "meals", ...(at ? { at } : {}) }).toString();

/** What to carry on, where Back goes, and what View Calendar opens; null when the address says nothing usable. */
export function cameFrom(url: URL): { carry: string; back: string; name: string; calendar: string } | null {
  const q = url.searchParams;
  if (q.get("from") === "home") return { carry: FROM_HOME, back: "/app/", name: "Home", calendar: CALENDAR };
  if (q.get("from") === "ask") return { carry: FROM_ASK, back: "/app/ask", name: "Ask Mantel", calendar: CALENDAR };
  const asked = q.get("at") ?? "";
  const at = DATE.test(asked) && parseDate(asked) !== null ? asked : "";
  if (q.get("from") === "meals") return { carry: fromMeals(at), back: `/app/meal-plan${at ? `?date=${at}` : ""}`, name: "Meals", calendar: CALENDAR };
  if (q.get("from") !== "calendar") return null;
  const view = ["week", "month"].find((v) => v === q.get("view")) ?? "list";
  const who = WHO.test(q.get("who") ?? "") ? Number(q.get("who")) : 0;
  const place = new URLSearchParams({ ...(view === "list" ? {} : { view }), ...(at ? { date: at } : {}), ...(who ? { who: String(who) } : {}) }).toString();
  const calendar = `${CALENDAR}${place ? `?${place}` : ""}`;
  return { carry: fromCalendar(view, at, who), back: calendar, name: "Calendar", calendar };
}

/**
 * One finished page with its way back filled in: every step's form carries the place on, Back returns to it, and
 * View Calendar opens it. Done here, on the page as drawn, so a step added later can't forget it. Family text can't
 * match: it is escaped, so it holds no quote mark and no tag. The tabs are left alone.
 */
export async function keepPlace(request: Request, page: Response): Promise<Response> {
  const came = cameFrom(new URL(request.url));
  if (!came || !(page.headers.get("Content-Type") ?? "").startsWith("text/html")) return page;
  const attr = (s: string): string => s.replaceAll("&", "&amp;");
  const html = (await page.text())
    .replace(/((?:form)?action="\/app\/(?:calendar|meal-plan|add)\/[a-z/]+)"/g, `$1?${attr(came.carry)}"`)
    .replace(/(<div class="nav-bar"><a class="up" href=")[^"]*("><svg.*?<\/svg><span class="sr">Back to <\/span><span>)[^<]*/, `$1${attr(came.back)}$2${came.name}`)
    .replace(/(<div class="nav-bar"><a class="up cancel" href=")[^"]*/, `$1${attr(came.back)}`)
    .replace(/(<a class="btn(?: main)?" href=")\/app\/calendar(")/g, `$1${attr(came.calendar)}$2`)
    .replace(/(<a class="btn" href="\/app\/add)(")/g, `$1?${attr(came.carry)}$2`);
  return new Response(html, page);
}
