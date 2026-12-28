import { backendOf, sameOrigin, todayIn } from "./events";
import type { Env } from "./env";
import { googleFor } from "./google";
import { noSkylight } from "./household";
import { renderPage, statusMeta, tapSwitch } from "./page-shell";
import { sessionFor, type Result } from "./session";

/**
 * Manage's switch for running without Skylight (David, 2026-12-26: "having it ready on a switch makes sense", "build
 * now, keep off"). On: the calendar is Google's and meals are Mantel's own (session.ts, setFallback). Off, the state it
 * ships in: nothing changes.
 *
 * - A person turns it on and off. Nothing turns it on by itself: a short Skylight fault would then swap the calendar.
 * - It turns on only after a real read of every Google calendar it would show, so it can't swap a broken calendar for
 *   another broken one. Turning it off always works.
 * - The tap is the save (David, 2026-12-24). A signed-in person only, from this Worker's own page.
 */
export const FALLBACK_SETUP = "/app/setup/fallback";
const TAB = "/app/setup?tab=skylight";
const MAX_BODY = 200;
const READ_TIMEOUT_MS = 8000;

type Ready = "ready" | "not_set_up" | "unreadable";

/** Whether the switch could be turned on now. */
async function readiness(env: Env): Promise<Ready> {
  const google = googleFor(env);
  const today = todayIn(env.SKYLIGHT_TIMEZONE ?? "");
  if (backendOf(env) !== "skylight" || !google || !today) return "not_set_up";
  try {
    const slow = new Promise<null>((resolve) => setTimeout(() => resolve(null), READ_TIMEOUT_MS));
    const read = await Promise.race([google.household({ from: today, to: today }) as Promise<Result<unknown>>, slow]);
    return read?.ok ? "ready" : "unreadable";
  } catch {
    return "unreadable";
  }
}

const WORDS: Record<Ready, string> = {
  ready: "Google Calendar answers, so this can be turned on when it is needed.",
  not_set_up: "This needs Google Calendar, which isn't set up in the Worker's settings.",
  unreadable: "Google Calendar can't be read right now. Every calendar must still be shared with Mantel.",
};

/** "Sat, Dec 26, 8:10 PM". */
function copyTime(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(at));
}

/** The switch, as the Skylight tab shows it. */
export async function fallbackPanel(env: Env): Promise<string> {
  const session = sessionFor(env);
  // Nothing to switch in a household with no Skylight.
  if (!session || noSkylight(env)) return "";
  const [on, ready, copy] = await Promise.all([session.fallback(), readiness(env), session.mealCopy()]);
  const status = ready === "ready" ? (on ? "" : `<p>${WORDS.ready}</p>`) : `<p class="status-line">${statusMeta(ready === "not_set_up" ? "off" : "bad", WORDS[ready])}</p>`;
  const from = copy
    ? `Meals start from a copy of the next eight weeks in Skylight, last made ${copyTime(copy.at, env.SKYLIGHT_TIMEZONE ?? "")}.`
    : "There is no copy of Skylight's meals yet, so meals would start empty.";
  const what = on
    ? `<p class="note">Events come from Google Calendar, and meals are kept here. Repeating events can only be added or changed in Google Calendar. Turn this off when Skylight works again. Meals added while it is on stay here and are not copied to Skylight.</p>`
    : `<p class="note">Turn this on only if Skylight stops working. Events then come from Google Calendar, and meals are kept here. ${from} Subscribed calendars don't show, and neither do events kept only in Skylight.</p>`;
  return `<h2>If Skylight stops working</h2>${status}<div class="card">${on || ready === "ready" ? tapSwitch(FALLBACK_SETUP, "on", "Run without Skylight", on) : ""}${what}</div>`;
}

/** POST only: on or off, then back to the Skylight tab. */
export async function handleFallbackSetup(request: Request, env: Env, user: string | null): Promise<Response> {
  const plain = (status: number, body: string, extra: Record<string, string> = {}) => new Response(body, { status, headers: { "Cache-Control": "no-store", ...extra } });
  if (request.method !== "POST") return plain(405, "Method not allowed", { Allow: "POST" });
  if (!user) return plain(403, "Manage is for a signed-in family member.");
  if (!sameOrigin(request)) return plain(403, "Request refused.");
  if (!(request.headers.get("Content-Type") ?? "").startsWith("application/x-www-form-urlencoded")) return plain(400, "Bad request.");
  const text = await request.text();
  const value = text.length <= MAX_BODY ? new URLSearchParams(text).getAll("on").pop() : null;
  if (value !== "on" && value !== "off") return plain(400, "Bad request.");
  const problem = (words: string) =>
    renderPage(503, { title: "Manage", heading: "Not changed", section: "setup", body: `<p class="error">${words}</p><a class="btn main" href="${TAB}">Back</a>` });
  const session = sessionFor(env);
  if (!session) return problem("Mantel isn't set up yet.");
  if (noSkylight(env)) return problem("Mantel is set up without Skylight, so there is nothing to turn on or off.");
  if (value === "on") {
    const ready = await readiness(env);
    if (ready !== "ready") return problem(WORDS[ready]);
  }
  try {
    await session.setFallback(value === "on");
  } catch {
    return problem("That couldn't be saved just now. Try again in a minute.");
  }
  console.log(JSON.stringify({ mantel: "skylight-fallback", on: value === "on", user }));
  return new Response(null, { status: 303, headers: { Location: TAB, "Cache-Control": "no-store" } });
}
