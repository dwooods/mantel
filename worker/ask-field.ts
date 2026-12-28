/**
 * The way in to Ask Mantel, for Home and Settings: whether this person has it, and Home's field. Apart from ask-page.ts, which
 * uses the notes form: notes-page.ts uses Home's note card, so Home importing ask-page.ts made a loop, and Home's page was
 * built before the field's style was (2026-12-28).
 */
import type { Env } from "./env";
import { roomFor } from "./family-room";
import { icon } from "./page-shell";
import { sessionFor } from "./session";

export const ASK = "/app/ask";

/** Whether the household's key is set, without saying anything about it. */
export const askReady = (env: Env): boolean => typeof env.ANTHROPIC_API_KEY === "string" && env.ANTHROPIC_API_KEY.trim() !== "" && roomFor(env) !== null && sessionFor(env) !== null;

/**
 * Whether the kitchen may offer Speak (speak.ts): Ask Mantel is set up, Cloudflare's AI is bound, and the family has not
 * switched it off. Never throws; when unsure, no.
 */
export async function speakReady(env: Env): Promise<boolean> {
  try {
    return speakSetUp(env) && (await roomFor(env)!.speakOn());
  } catch {
    return false;
  }
}
export const speakSetUp = (env: Env): boolean => env.AI !== undefined && askReady(env);

/** Whether this person has Ask Mantel, and whether they can open its settings. Never throws; when unsure, no. */
export async function askShown(env: Env, user: string): Promise<{ ask: boolean; settings: boolean }> {
  try {
    if (!askReady(env)) return { ask: false, settings: false };
    const s = await roomFor(env)!.askState(user);
    return { ask: s.allowed, settings: s.allowed || !s.chosen };
  } catch {
    return { ask: false, settings: false };
  }
}

export const ASK_FIELD_STYLE = `.ask-field{display:flex;align-items:center;gap:.6rem;min-height:3rem;margin:0 0 var(--s3);padding:.4rem .9rem;background:var(--card);border:1px solid var(--edge);border-radius:var(--r-s);color:var(--soft);text-decoration:none}.ask-field:active{filter:brightness(.92)}.ask-field .ic{color:var(--accent)}`;
/** Home's way in. It looks like a field and opens the page that has the real one, as a search field does on an iPhone. */
export const askField = (): string => `<a class="ask-field" href="${ASK}">${icon("ask")}<span>Ask about the calendar or meals</span></a>`;
