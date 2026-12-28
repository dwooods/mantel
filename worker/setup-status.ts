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
import { escape, LEVEL_WORDS, renderPage, statusMeta, type Level } from "./page-shell";
import { nasFromReport, wallFromReport, worst, type StoredHealth } from "./wall-health";
import { NOT_CHOSEN, noSkylight } from "./household";
import { sessionFor } from "./session";
import { LIST_STYLE as CAL_STYLE, subscribedPanel } from "./calendar-links";
import { HOME_STYLE, homePanel } from "./home-setup";
import { backupStatus, photoBackupPanel, photoBackupRow } from "./photo-backup-setup";
import { fallbackPanel } from "./fallback-setup";
import { newEventsPanel, skylightPanel } from "./setup";
import { LIST_STYLE as TEXT_STYLE, textsPanel } from "./texts-people";

const READ_TIMEOUT_MS = 8000;
/** The wall calls about every 30 seconds (texts) while awake; quieter than this means look at it. */
const WALL_QUIET_MS = 15 * 60_000;

export interface Row {
  name: string;
  href: string | null;
  level: Level;
  words: string;
  /** Said in place of the level's own words, when those would be wrong: a plan to renew is not "Having trouble". */
  state?: string;
}
/** The Smart Life plan's last week, and after its date while the lights still answer (David, 2026-12-23: never red). */
export const RENEW_SOON = "Renew soon";

const STYLE =
  `.build{margin:1.6rem 0 0;color:var(--soft);font-size:var(--t-small)}` +
  // Status sits in one box with its Refresh button, the tiles spread across the full width (David, 2026-12-06:
  // "spread this out across the screen", "put a box around them, inside the box is the refresh button").
  `.st-box{padding:.7rem 1rem .9rem}.st-top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.75rem}` +
  `.st-top h2{margin:0;font-size:1rem}.st-top .btn{width:auto;margin:0;min-height:2.75rem;padding:0 1rem}` +
  // One row of tiles: colour, a symbol and the name, never colour alone (WCAG 1.4.1).
  // Three to a row on a phone, so every name is whole words at a size people can read.
  `.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(max(28%,4.6rem),1fr));gap:.5rem;list-style:none;margin:.7rem 0 .5rem;padding:0}` +
  `.tile{min-width:0;min-height:4.6rem;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.15rem;border-radius:.6em;border:2px solid transparent;text-align:center;padding:.2rem}` +
  `.tile .sym{font-size:1.3rem;font-weight:700;line-height:1}.tile .nm{font-size:var(--t-small);font-weight:700;line-height:1.1;overflow-wrap:anywhere}` +
  `.tile.ok{background:var(--ok-fill);color:var(--on-fill)}.tile.warn{background:var(--flame);color:var(--on-flame);border-color:var(--flame-ink)}.tile.bad{background:var(--bad-fill);color:var(--on-fill)}.tile.off{background:var(--card);color:var(--soft);border-color:var(--soft)}` +
  `.st-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}` +
  `@media (min-width:40rem){.tiles{grid-template-columns:repeat(auto-fit,minmax(5rem,1fr))}}` +
  `.checked{margin:0;color:var(--soft);font-size:var(--t-small)}.issues{list-style:none;margin:.4rem 0 0;padding:0;font-size:.9rem}.issues li{margin:.2rem 0}`;

/** The tile's short name; the full name stays in the words a screen reader hears. */
const SHORT: Record<string, string> = {
  Skylight: "Skylight",
  "Google Calendar": "Google",
  "Where changes go": "Changes",
  "Thermostats (Nest)": "Nest",
  "Lights and plugs (Smart Life)": "Smart Life",
  "Thermostats and lights": "Home",
  "Photo backup": "Photos",
};
/** Worst first under the tiles. */
const ORDER: Record<Level, number> = { bad: 0, warn: 1, off: 2, ok: 3 };
const SYMBOL: Record<Level, string> = { ok: "✓", warn: "~", bad: "!", off: "–" };

/**
 * One status tile (David, 2026-12-05: "square boxes that are green, all in a row"). Colour, symbol and name together, as
 * status design systems ask (Carbon, Dynatrace: never colour alone); the full sentence is in the tile for screen
 * readers and as its hover title. Problems are also spelled out under the row, so nothing that needs action hides.
 */
function tile(r: Row): string {
  const said = `${r.name}: ${r.state ?? LEVEL_WORDS_FOR[r.level]}. ${r.words}`;
  return `<li class="tile ${r.level}" title="${escape(said)}"><span class="sym" aria-hidden="true">${SYMBOL[r.level]}</span><span class="nm" aria-hidden="true">${escape(SHORT[r.name] ?? r.name)}</span><span class="st-sr">${escape(said)}</span></li>`;
}
const LEVEL_WORDS_FOR = LEVEL_WORDS;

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

/**
 * The wall's tile. From its own health report when it sends one (wall-health.ts: calls timed on the Pi to the last
 * byte, so a sick link shows); otherwise, for a wall on older software, from when it last called.
 */
export function wallRow(env: Env, seen: number | null, health: StoredHealth | null, now: number): Row {
  const name = "Mantel";
  // The wall can only be seen once its own sign-in is set; until then it is not set up, not broken.
  if (!env.DISPLAY_CLIENT_ID) return { name, href: null, level: "off", words: "Its sign-in isn't set in the Worker." };
  if (health) return { name, href: null, ...wallFromReport(health, now) };
  if (seen === null) return { name, href: null, level: "bad", words: "Not seen yet. Check that it is on and online." };
  return { name, href: null, level: now - seen <= WALL_QUIET_MS ? "ok" : "bad", words: `Last called ${ago(now - seen)}.${now - seen > WALL_QUIET_MS ? " Check that it is on and online." : ""}` };
}

/**
 * Photos: the off-site backup's row, joined with the NAS part of the wall's report when the wall has a NAS (David,
 * 2026-12-09: "is that checking against the NAS"). With no NAS it is the backup's row unchanged.
 */
export function photosRow(backup: Row, health: StoredHealth | null, now: number): Row {
  const nas = nasFromReport(health, now);
  if (!nas) return backup;
  const level = backup.level === "off" ? nas.level : worst(nas.level, backup.level);
  return { name: "Photos", href: backup.href, level, words: `${nas.words} Backup: ${backup.words}` };
}

/** The calendar in Skylight's place while the fallback is on, read for real. */
async function googleRow(session: NonNullable<ReturnType<typeof sessionFor>>, env: Env, now: number): Promise<Row> {
  const name = "Google Calendar";
  const today = todayIn(env.SKYLIGHT_TIMEZONE ?? "") ?? new Date(now).toISOString().slice(0, 10);
  const read = (await withTimeout(Promise.resolve(session.events({ from: today, to: today })) as Promise<unknown>, READ_TIMEOUT_MS).catch(() => null)) as { ok: boolean } | null;
  return read?.ok ? { name, href: null, level: "ok", words: "Today's calendar can be read." } : { name, href: null, level: "bad", words: "Today's calendar couldn't be read." };
}

export async function skylightRows(env: Env, now: number, readToday = true): Promise<Row[]> {
  const href = "/app/setup?tab=skylight";
  const session = sessionFor(env);
  if (!session) return [{ name: "Skylight", href, level: "off", words: NOT_CHOSEN }];
  const rows: Row[] = [];
  let fallback = false;
  try {
    fallback = await withTimeout(session.fallback(), READ_TIMEOUT_MS);
    const status = await withTimeout(session.status(), READ_TIMEOUT_MS);
    if (fallback) {
      // Whether Skylight is signed in doesn't matter now; whether the calendar in its place answers does.
      if (!noSkylight(env)) rows.push({ name: "Skylight", href, level: "off", state: "Turned off", words: "Mantel is running without it." });
      if (readToday) rows.push(await googleRow(session, env, now));
    } else if (!status.signedIn) rows.push({ name: "Skylight", href, level: "bad", words: "Signed out. Sign in again in Manage, Skylight tab." });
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
    // A Worker setting with nothing to change on the phone, so a plain row with no page (David, 2026-12-05: it and the
    // Skylight row both opened the same page).
    name: "Where changes go",
    href: null,
    level: backend === null ? "bad" : "ok",
    words: fallback && backend === "skylight" ? "Events in Google Calendar. Meals are kept here." : backend === "skylight" ? "Skylight. Events, meals and calendars can be changed." : backend === "google" ? "Google Calendar. Meals can't be changed." : "Refused: the write setting isn't a known one.",
  });
  try {
    const [seen, health] = await withTimeout(Promise.all([session.wallSeen(), session.wallHealth()]), READ_TIMEOUT_MS);
    rows.unshift(wallRow(env, seen, health as StoredHealth | null, now));
  } catch {
    rows.unshift({ name: "Mantel", href: null, level: "bad", words: "Couldn't be checked." });
  }
  return rows;
}

const SECTION_WORDS: Record<string, string> = {
  signed_out: "Signed out. Connect again in Manage, Home tab.",
  unavailable: "Didn't answer just now.",
  rate_limited: "Asked too often; try again in a minute.",
  busy: "Busy; try again in a minute.",
  lapsed: "Tuya's free plan has ended. Renew it on the Tuya site.",
  quota: "Tuya's free plan has used up this month's calls.",
};

export async function homeRows(env: Env, now: number): Promise<Row[]> {
  const href = "/app/setup?tab=home";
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
    const left = l.renewBy ? daysUntil(l.renewBy, now) : 0;
    const renew = l.renewBy ? ` Plan ${left < 0 ? "ended" : "ends"} ${shortDate(l.renewBy, new Date(now).getUTCFullYear())}${left < 0 ? "" : ` (in ${count(left, "day")})`}.` : "";
    const lights: Row =
      l.state === "ok"
        ? { name: "Lights and plugs (Smart Life)", href, level: l.renewSoon ? "warn" : "ok", words: `${online} of ${l.devices.length} online.${renew}`, ...(l.renewSoon ? { state: RENEW_SOON } : {}) }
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
 * The red strip at the top of Home when a Manage check fails, and nothing when all is well. Calendar and Meals show it
 * only when their own read failed, to say why (2026-12-22). Never throws.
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
    `<ul>${items.map((i) => `<li>${escape(i.name)}: ${escape(i.words)}</li>`).join("")}</ul><span class="go">Open Manage</span></a>`
  );
}

function count(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function row(r: Row): string {
  const inner =
    `<span class="item-text"><span class="item-name">${escape(r.name)}</span>` +
    `<span class="item-meta">${statusMeta(r.level, r.words, r.state)}</span></span>`;
  return r.href ? `<li><a class="item" href="${r.href}">${inner}</a></li>` : `<li><div class="item fixed">${inner}</div></li>`;
}

function clockIn(now: number, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: timezone || "UTC" }).format(new Date(now));
  } catch {
    return new Date(now).toISOString().slice(11, 16);
  }
}

/** Manage's tabs, in order; the first is open when ?tab= names none of them. */
const TABS = [
  { id: "home", label: "Home" },
  { id: "skylight", label: "Skylight" },
  { id: "photos", label: "Photos" },
] as const;

/**
 * CSS-only tabs: one radio per tab before the strip and the panels, so ~ shows the checked tab's panel and marks its
 * label with no script (the strict CSP allows none). Radios stay in the tab order, so arrow keys switch tabs.
 */
const PART_STYLE = `.part{margin-top:2rem;padding-top:1rem;border-top:1px solid var(--line)}`;
const TAB_STYLE =
  `.st-tabs>.st-radio{position:absolute;opacity:0;pointer-events:none}` +
  `.tab-strip{display:flex;flex-wrap:wrap;gap:.3rem;margin:1.6rem 0 .4rem;border-bottom:1px solid var(--line)}` +
  `.tab-strip label{flex:1 1 auto;min-height:2.75rem;display:flex;align-items:center;justify-content:center;padding:0 .15rem;font-size:var(--t-small);font-weight:700;color:var(--soft);border-bottom:3px solid transparent;cursor:pointer;white-space:nowrap}` +
  `.panel{display:none}.panel>h2:first-child{margin-top:1rem}` +
  TABS.map(
    (t) =>
      `#tab-${t.id}:checked~.panel-${t.id}{display:block}` +
      `#tab-${t.id}:checked~.tab-strip label[for=tab-${t.id}]{color:var(--accent);border-bottom-color:var(--accent)}` +
      `#tab-${t.id}:focus-visible~.tab-strip label[for=tab-${t.id}]{outline:3px solid var(--accent);outline-offset:-3px}`,
  ).join("");

/**
 * Set up (David, 2026-12-05: "Status should be a display ... then a separate section for action ... all on the same
 * page"; card: "Tabs"). Status is read-only rows with no links; every action sits in a tab below it, all
 * rendered in this one load so switching tabs reads nothing more. The old settings pages' addresses open their tab.
 *
 * Calendars and Who can text the wall are the family's own settings, so each is a page of its own at its old address
 * (?tab=calendars, ?tab=texts; David's brief, 2026-12-22: "Do not expose sensitive infrastructure configuration to
 * ordinary family members"). They show no status, keys or sign-ins, and run none of the connection checks.
 */
export async function handleSetupStatus(request: Request, env: Env, user: string | null): Promise<Response> {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
  // Set up holds settings forms, so the display's service token never opens it; the wall has no use for it.
  if (!user) return renderPage(403, { title: "Manage", heading: "Manage", section: "setup", body: "<p>Manage is for a signed-in family member.</p>" });
  const now = Date.now();
  const asked = new URL(request.url).searchParams.get("tab");
  // Each panel catches its own failures; one that can't be read must not take the page down.
  const safe = (p: Promise<string>) => p.catch(() => `<p class="error">This couldn't be read just now.</p>`);
  if (asked === "calendars") {
    const [newEvents, subscribed] = await Promise.all([safe(newEventsPanel(env)), safe(subscribedPanel(env, user))]);
    return renderPage(200, { title: "Calendars", heading: "Calendars", section: "setup", body: `<h2>New events go to</h2>${newEvents}<div class="part">${subscribed}</div>`, style: PART_STYLE + CAL_STYLE });
  }
  if (asked === "texts") return renderPage(200, { title: "Who can send texts", heading: "Who can send texts", section: "setup", body: await safe(textsPanel(env, user)), style: TEXT_STYLE });
  const open = TABS.find((t) => t.id === asked)?.id ?? TABS[0].id;
  const [sky, home, backup] = await Promise.all([
    skylightRows(env, now),
    homeRows(env, now),
    backupStatus(env).catch(() => ({ state: "unreadable" }) as const),
  ]);
  const [homeTab, skylight, fallback] = await Promise.all([safe(homePanel(request, env, home)), safe(skylightPanel(env)), safe(fallbackPanel(env))]);
  const health = await (sessionFor(env)?.wallHealth() as Promise<StoredHealth | null> | undefined)?.catch(() => null) ?? null;
  const rows = [...sky, ...home, photosRow(photoBackupRow(backup, now), health, now)];
  const problems = rows.filter((r) => r.level === "bad").length;
  const struggling = rows.filter((r) => r.level === "warn" && !r.state).length;
  const toDo = rows.filter((r) => r.level === "warn" && r.state).length;
  const unset = rows.filter((r) => r.level === "off" && !r.state).length;
  // The headline never says everything works while something is broken or not there (rubric re-score 2026-12-05).
  const summary =
    problems > 0
      ? `${problems} thing${problems === 1 ? " needs" : "s need"} attention.`
      : struggling > 0
        ? `${struggling} thing${struggling === 1 ? " is" : "s are"} having trouble.`
      : toDo > 0
        ? `Everything set up is working. ${toDo} thing${toDo === 1 ? "" : "s"} to do soon.`
      : unset === 0
        ? "All working."
        : `Everything set up is working. ${unset} ${unset === 1 ? "thing is" : "things are"} not set up.`;
  const v = env.CF_VERSION_METADATA;
  const build = v?.id ? `Worker build ${escape(v.tag || v.id.slice(0, 8))}${v.timestamp ? `, deployed ${escape(v.timestamp.slice(0, 16).replace("T", " "))} UTC` : ""}. ` : "";
  const panels: Record<(typeof TABS)[number]["id"], string> = {
    home: homeTab,
    skylight: `<h2>${noSkylight(env) ? "Skylight" : "Skylight sign-in"}</h2>${skylight}${fallback}`,
    photos: photoBackupPanel(backup, now),
  };
  const notOk = rows.filter((r) => r.level !== "ok");
  const refresh = `<a class="btn" href="/app/setup${open === TABS[0].id ? "" : `?tab=${open}`}">Refresh</a>`;
  const body =
    `<section class="card st-box"><div class="st-top"><h2>Status</h2>${refresh}</div><ul class="tiles">${rows.map(tile).join("")}</ul>` +
    `<p class="checked">${escape(summary)} Checked ${escape(clockIn(now, env.SKYLIGHT_TIMEZONE ?? ""))}.</p>` +
    // What needs action is always in words, worst first (status-design guidance: show problems, don't hide them).
    (notOk.length
      ? `<ul class="issues">${[...notOk].sort((a, b) => ORDER[a.level] - ORDER[b.level]).map((r) => `<li>${statusMeta(r.level, `${r.name}: ${r.words}`, r.state)}</li>`).join("")}</ul>`
      : "") +
    `</section>` +
    `<div class="st-tabs">` +
    TABS.map((t) => `<input class="st-radio" type="radio" name="tab" id="tab-${t.id}" value="${t.id}"${t.id === open ? " checked" : ""}>`).join("") +
    `<div class="tab-strip">${TABS.map((t) => `<label for="tab-${t.id}">${t.label}</label>`).join("")}</div>` +
    TABS.map((t) => `<section class="panel panel-${t.id}" aria-label="${t.label}">${panels[t.id]}</section>`).join("") +
    `</div>` +
    // Build details are for whoever deploys: small grey text at the very bottom, always shown, no fold (David, 2026-12-05:
    // "small font somewhere, no need to say advance or have to click on it").
    (build ? `<p class="build">${build}</p>` : "");
  // Composed here, not at module top: home-setup.ts imports this module, so its exports aren't ready at load time.
  const style = STYLE + TAB_STYLE + HOME_STYLE;
  return renderPage(200, { title: "Manage", heading: "Manage", section: "setup", body, style });
}
