/**
 * "Who are you?", asked once on each phone and kept in the family room (`who:<sub>`). Notes, Polls and Trivia ask it the
 * same way when the phone has no name yet, each on its own page so the person ends up where they were going. The name
 * must be one of Skylight's people; the caller saves it with room.setName.
 */
import { escape, pickList } from "./page-shell";

export const WHO_STYLE = `.who-line{display:flex;justify-content:space-between;align-items:center;gap:.5rem;color:var(--soft);font-size:var(--t-small);margin:0}.who-line a{display:inline-flex;align-items:center;min-height:var(--tap);color:var(--accent);font-weight:700}`;

export const whoLine = (me: string, base: string): string => `<p class="who-line"><span>You are ${escape(me)}</span><a href="${base}?name=1">Not you?</a></p>`;

/** The names as a list; a tap saves. `use`: what the name is for. `problem` and `carry` (hidden fields): already-escaped HTML. */
export function whoForm(base: string, names: string[], current: string | null, use: string, problem = "", carry = ""): string {
  if (names.length === 0) return `<p class="error">Couldn't read who is on the calendar just now. Try again in a minute.</p>`;
  return `<div class="card"><h2>Who are you?</h2>${problem}<p class="note">${escape(use)}</p>${pickList(`${base}/name`, "name", names.map((n) => ({ value: n, label: n })), current, carry)}</div>`;
}

/** The person a sent form names, as Skylight spells it, or null when it is none of them. */
export function pickedName(form: URLSearchParams, names: string[]): string | null {
  const want = (form.get("name") ?? "").trim().toLowerCase();
  return names.find((n) => n.toLowerCase() === want) ?? null;
}
