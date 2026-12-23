/**
 * The web links in a meal's instructions and note, for the phone's Meals pages (David's brief, 2026-12-22: recipe
 * links). The text itself stays plain text; a link found in it is offered beside it as its own button.
 *
 * The words are family-typed, so a link is only ever https, with no sign-in or port in it, and the button names the
 * site it opens (URL.hostname, so a look-alike name shows as its xn-- form). The phone's own browser opens it, in a
 * tab that gets no handle on this one and no address of ours.
 */
import { escape } from "./html";

const MAX_LINKS = 3;

export function linksIn(...texts: (string | null | undefined)[]): URL[] {
  const found = new Map<string, URL>();
  for (const word of texts.flatMap((t) => (t ?? "").match(/https:\/\/[^\s<>"]+/gi) ?? [])) {
    // A full stop or bracket that ends the sentence isn't part of the address, unless the address opened the bracket.
    let raw = word.replace(/[.,;:!?'*]+$/, "");
    while (/[)\]]$/.test(raw) && !raw.includes(raw.endsWith(")") ? "(" : "[")) raw = raw.slice(0, -1).replace(/[.,;:!?'*]+$/, "");
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.username || url.password || url.port || !url.hostname.includes(".")) continue;
    found.set(url.href, url);
  }
  return [...found.values()].slice(0, MAX_LINKS);
}

export function linkButtons(...texts: (string | null | undefined)[]): string {
  return linksIn(...texts)
    .map((u) => `<a class="btn" href="${escape(u.href)}" target="_blank" rel="noopener noreferrer">Open ${escape(u.hostname.replace(/^www\./, ""))}</a>`)
    .join("");
}
