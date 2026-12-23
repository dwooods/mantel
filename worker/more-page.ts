/**
 * You and settings: /app/more, behind the profile button (David's brief, 2026-12-22; it was the More tab before). First
 * what is about this person and this phone, then what is about the household, then signing out. The address is the old
 * one, so nothing that links here breaks.
 *
 * Who this phone is (/app/more/name) is the family room's `who:<sub>`, the same name Polls and Trivia use. Signing out is
 * Cloudflare Access's own address: Mantel keeps no session of its own to end.
 */
import { askShown } from "./ask-page";
import type { Env } from "./env";
import { readBody, sameOrigin } from "./events";
import { roomFor } from "./family-room";
import { backTo, escape, icon, type IconName, renderPage } from "./page-shell";
import { skylightNames } from "./texts-people";

const BASE = "/app/more";
export const SIGN_OUT = "/cdn-cgi/access/logout";

const item = (href: string, ic: IconName, name: string, meta: string): string =>
  `<li><a class="item" href="${escape(href)}">${icon(ic)}<span class="item-text"><span class="item-name">${escape(name)}</span><span class="item-meta">${escape(meta)}</span></span></a></li>`;
const page = (status: number, heading: string, body: string): Response => renderPage(status, { title: heading, heading, section: "more", body });
const error = (words: string): string => `<p class="error">${escape(words)}</p>`;

function nameForm(names: string[], current: string | null, problem = ""): string {
  if (!names.length) return `${error("Mantel could not read Skylight's people just now. Try again in a minute.")}${backTo(BASE, "Settings")}`;
  return (
    `${problem ? error(problem) : ""}<form method="post" action="${BASE}/name"><fieldset><legend class="field-label">This phone belongs to</legend><div class="chips">` +
    names.map((n) => `<label class="chip"><input type="radio" name="name" value="${escape(n)}"${n === current ? " checked" : ""} required>${escape(n)}</label>`).join("") +
    `</div></fieldset><p class="note">Notes, polls and trivia use this name.</p><button type="submit" class="btn main">Save</button></form>${backTo(BASE, "Settings")}`
  );
}

export async function handleMorePage(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  const naming = pathname === `${BASE}/name`;
  if (request.method !== "GET" && !(naming && request.method === "POST")) return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: naming ? "GET, POST" : "GET" } });
  if (!user) return page(403, "Settings", error("Settings are for a signed-in family member."));
  const room = roomFor(env);
  let me: string | null = null;
  try {
    me = (await room?.whoIs(user)) ?? null;
  } catch {
    // The page still opens; the row says no one is picked.
  }
  if (naming) {
    if (!room) return page(503, "Who are you?", `${error("Names are not set up on this Mantel yet.")}${backTo(BASE, "Settings")}`);
    if (request.method === "GET") return page(200, "Who are you?", nameForm(await skylightNames(env), me));
    if (!sameOrigin(request)) return page(403, "Who are you?", error("Request refused. Open this page again and retry."));
    const text = await readBody(request);
    const names = await skylightNames(env);
    const want = new URLSearchParams(text ?? "").get("name") ?? "";
    const name = names.find((n) => n === want);
    if (!name) return page(names.length ? 400 : 503, "Who are you?", nameForm(names, me, "Pick one of the people from Skylight."));
    let saved = false;
    try {
      saved = (await room.setName(user, name)) === "ok";
    } catch {
      saved = false;
    }
    if (!saved) return page(503, "Who are you?", nameForm(names, me, "That could not be saved. Try again in a minute."));
    return new Response(null, { status: 303, headers: { Location: BASE, "Cache-Control": "no-store" } });
  }
  return page(
    200,
    "Settings",
    `<h2>You</h2><ul class="list">` +
      item(`${BASE}/name`, "person", me ?? "Who are you?", me ? "The name this phone uses" : "Pick your name for this phone") +
      item("/app/notifications", "notifications", "Notifications", "Events, notes and poll votes, on this phone") +
      `</ul><h2>Household</h2><ul class="list">` +
      item("/app/setup?tab=calendars", "calendar", "Calendars", "Subscribe to one, and where new events go") +
      item("/app/setup?tab=texts", "note", "Who can text the wall", "Names and numbers") +
      ((await askShown(env, user)).settings ? item("/app/ask/people", "ask", "Ask Mantel", "Who can use it, and what it costs") : "") +
      item("/app/setup", "setup", "Manage", "What is working, sign-ins and keys") +
      `</ul><a class="btn" href="${SIGN_OUT}">Sign Out</a>`,
  );
}
