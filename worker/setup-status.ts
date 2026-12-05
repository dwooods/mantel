/**
 * Set up: /app/setup (design review 2026-12-04, finding 1: "No page tells you whether Mantel is working"). One page
 * that checks every connection live when it opens and links to the page that fixes each one.
 *
 * - Skylight: signed in or not, then a real read of today's calendar, timed. A read that fails says so.
 * - The wall: when the display last called the Worker (any route, noted at most once a minute; index.ts).
 * - Nest and Smart Life: the same read the House page makes, counted; the Smart Life plan's end date.
 * - The Worker build, when the optional version_metadata binding is set.
 * - Each status is words first ("Working", "Needs attention", "Not set up"); the dot only repeats it.
 * - Reads only. Nothing here changes anything, so nothing here needs a preview or a person.
 */
import type { Env } from "./env";
import { backendOf, todayIn } from "./events";
import { daysUntil, homeFor } from "./home";
import { shortDate } from "./home-words";
import { escape, renderPage } from "./page-shell";
import { sessionFor } from "./session";

const READ_TIMEOUT_MS = 8000;
/** The wall calls about every 30 seconds (texts) while awake; quieter than this means look at it. */
const WALL_QUIET_MS = 15 * 60_000;

type Level = "ok" | "bad" | "off";
interface Row {
  name: string;
  href: string | null;
  level: Level;
  words: string;
}

const LEVEL_WORDS: Record<Level, string> = { ok: "Working", bad: "Needs attention", off: "Not set up" };

const STYLE =
  `.fold{margin:.8rem 0}.fold summary{min-height:2.75rem;display:flex;align-items:center;color:var(--accent);font-weight:700;cursor:pointer}` +
  `.dot{display:inline-block;width:.6rem;height:.6rem;border-radius:50%;margin-right:.4rem;vertical-align:.05rem}` +
  `.dot.ok{background:#2e7d4f}.dot.bad{background:var(--bad)}.dot.off{background:var(--line);border:1px solid var(--soft)}` +
  `.state{font-weight:700;color:var(--ink)}.state.bad{color:var(--bad)}` +
  `.foot{margin-top:1.2rem}.lead{font-weight:700;margin:.2rem 0 .4rem}`;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);
}

/** "just now", "4 min ago", "3 h ago", "2 days ago". */
export function ago(ms: number): string {
  if (ms < 60_000) return "just now";
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} min ago`;
  if (ms < 2 * 86_400_000) return `${Math.floor(ms / 3_600_000)} h ago`;
  return `${Math.floor(ms / 86_400_000)} days ago`;
}

async function skylightRows(env: Env, now: number, readToday = true): Promise<Row[]> {
  const href = "/app/setup/skylight";
  const session = sessionFor(env);
  if (!session) return [{ name: "Skylight", href, level: "off", words: "No household is set in the Worker's settings." }];
  const rows: Row[] = [];
  try {
    const status = await withTimeout(session.status(), READ_TIMEOUT_MS);
    if (!status.signedIn) rows.push({ name: "Skylight", href, level: "bad", words: "Signed out. Sign in again on the Skylight page." });
    else if (!readToday) rows.push({ name: "Skylight", href, level: "ok", words: "Signed in." });
    else {
      const today = todayIn(env.SKYLIGHT_TIMEZONE ?? "") ?? new Date(now).toISOString().slice(0, 10);
      try {
        const read = (await withTimeout(Promise.resolve(session.events({ from: today, to: today })) as Promise<unknown>, READ_TIMEOUT_MS)) as { ok: boolean; data?: unknown[] };
        rows.push(
          read.ok
            ? { name: "Skylight", href, level: "ok", words: "Signed in." }
            : { name: "Skylight", href, level: "bad", words: "Signed in, but today's calendar couldn't be read." },
        );
      } catch {
        rows.push({ name: "Skylight", href, level: "bad", words: "Signed in, but Skylight didn't answer within 8 s." });
      }
    }
  } catch {
    rows.push({ name: "Skylight", href, level: "bad", words: "The sign-in store didn't answer." });
  }
  const backend = backendOf(env);
  rows.push({
    name: "Where changes go",
    href,
    level: backend === null ? "bad" : "ok",
    words: backend === "skylight" ? "Skylight. Events, meals and calendars can be changed." : backend === "google" ? "Google Calendar. Meals can't be changed." : "Refused: the write setting isn't one Mantel knows.",
  });
  try {
    const seen = await withTimeout(session.wallSeen(), READ_TIMEOUT_MS);
    rows.unshift(
      seen === null
        ? { name: "The wall", href: null, level: "off", words: "Not seen since this check was added." }
        : { name: "The wall", href: null, level: now - seen <= WALL_QUIET_MS ? "ok" : "bad", words: `Last called ${ago(now - seen)}.${now - seen > WALL_QUIET_MS ? " Check that it is on and online." : ""}` },
    );
  } catch {
    rows.unshift({ name: "The wall", href: null, level: "bad", words: "Couldn't be checked." });
  }
  return rows;
}

const SECTION_WORDS: Record<string, string> = {
  signed_out: "Signed out. Connect again on Home control.",
  unavailable: "Didn't answer just now.",
  rate_limited: "Asked too often; try again in a minute.",
  busy: "Busy; try again in a minute.",
};

async function homeRows(env: Env, now: number): Promise<Row[]> {
  const href = "/app/setup/home";
  const home = homeFor(env);
  if (!home) return [{ name: "Thermostats and lights", href, level: "off", words: "Home control isn't set up in the Worker." }];
  try {
    const view = await withTimeout(home.home(), READ_TIMEOUT_MS);
    const n = view.nest;
    const l = view.lights;
    const nest: Row =
      n.state === "ok"
        ? { name: "Thermostats (Nest)", href, level: "ok", words: `Connected. ${n.thermostats.length} thermostat${n.thermostats.length === 1 ? "" : "s"} answering.` }
        : n.state === "not_set_up"
          ? { name: "Thermostats (Nest)", href, level: "off", words: "Not connected." }
          : { name: "Thermostats (Nest)", href, level: "bad", words: SECTION_WORDS[n.state] ?? "Not working." };
    const online = l.devices.filter((d) => d.online).length;
    const renew = l.renewBy ? ` Plan ends ${shortDate(l.renewBy, new Date(now).getUTCFullYear())} (in ${count(daysUntil(l.renewBy, now), "day")}).` : "";
    const lights: Row =
      l.state === "ok"
        ? { name: "Lights and plugs (Smart Life)", href, level: l.renewSoon ? "bad" : "ok", words: `${online} of ${l.devices.length} online.${renew}` }
        : l.state === "not_set_up"
          ? { name: "Lights and plugs (Smart Life)", href, level: "off", words: "No keys saved." }
          : { name: "Lights and plugs (Smart Life)", href, level: "bad", words: `${SECTION_WORDS[l.state] ?? "Not working."}${renew}` };
    return [nest, lights];
  } catch {
    return [{ name: "Thermostats and lights", href, level: "bad", words: "Home control didn't answer within 8 s." }];
  }
}

/**
 * What needs attention, for the home page's strip (redesign 2026-12-05: the home page answers "what's broken?").
 * The same checks as this page, except the timed Skylight read: the home page reads the calendar itself and says so
 * when that fails, so a second read here would only double the calls.
 */
export async function attention(env: Env, now: number): Promise<{ name: string; words: string }[]> {
  const [sky, home] = await Promise.all([skylightRows(env, now, false), homeRows(env, now)]);
  return [...sky, ...home].filter((r) => r.level === "bad").map(({ name, words }) => ({ name, words }));
}

/**
 * The red strip at the top of the Calendar and Meals pages when a Set up check fails, and nothing when all is well
 * (David, 2026-12-05: Home dropped; its Needs attention strip moves to the pages people open). Never throws.
 */
export async function attentionStrip(env: Env): Promise<string> {
  let items: { name: string; words: string }[];
  try {
    items = await attention(env, Date.now());
  } catch {
    return "";
  }
  if (!items.length) return "";
  return (
    `<a class="alert" href="/app/setup"><b>${items.length === 1 ? "1 thing needs" : `${items.length} things need`} attention</b>` +
    `<ul>${items.map((i) => `<li>${escape(i.name)}: ${escape(i.words)}</li>`).join("")}</ul><span class="go">Open Set up</span></a>`
  );
}

function count(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function row(r: Row): string {
  const inner =
    `<span class="item-text"><span class="item-name">${escape(r.name)}</span>` +
    `<span class="item-meta"><span class="dot ${r.level}" aria-hidden="true"></span><span class="state${r.level === "bad" ? " bad" : ""}">${LEVEL_WORDS[r.level]}.</span> ${escape(r.words)}</span></span>`;
  return r.href ? `<li><a class="item" href="${r.href}">${inner}</a></li>` : `<li><div class="item fixed">${inner}</div></li>`;
}

function clockIn(now: number, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: timezone || "UTC" }).format(new Date(now));
  } catch {
    return new Date(now).toISOString().slice(11, 16);
  }
}

export async function handleSetupStatus(request: Request, env: Env, _user: string | null): Promise<Response> {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
  const now = Date.now();
  const [sky, home] = await Promise.all([skylightRows(env, now), homeRows(env, now)]);
  const rows = [...sky, ...home];
  const problems = rows.filter((r) => r.level === "bad").length;
  const summary = problems === 0 ? "Everything set up is working." : `${problems} thing${problems === 1 ? " needs" : "s need"} attention.`;
  const v = env.CF_VERSION_METADATA;
  const build = v?.id ? `Worker build ${escape(v.tag || v.id.slice(0, 8))}${v.timestamp ? `, deployed ${escape(v.timestamp.slice(0, 16).replace("T", " "))} UTC` : ""}. ` : "";
  const body =
    `<p class="lead">${escape(summary)}</p>` +
    `<h2 class="sec">Status</h2><ul class="list">${rows.map(row).join("")}</ul>` +
    `<h2 class="sec">More settings</h2><ul class="list">` +
    `<li><a class="item" href="/app/calendar-links"><span class="item-text"><span class="item-name">Subscribed calendars</span><span class="item-meta">School, team and holiday calendars</span></span></a></li>` +
    `<li><a class="item" href="/app/texts/people"><span class="item-text"><span class="item-name">Who can text the wall</span></span></a></li>` +
    `</ul>` +
    `<p class="note foot">Checked at ${escape(clockIn(now, env.SKYLIGHT_TIMEZONE ?? ""))}. <a href="/app/setup">Check again</a></p>` +
    // Build details are for whoever deploys, so they sit folded at the bottom (Gemini review, 2026-12-05).
    (build ? `<details class="fold"><summary>Advanced</summary><p class="note">${build}</p></details>` : "");
  return renderPage(200, { title: "Set up", heading: "Set up", section: "setup", body, style: STYLE });
}
