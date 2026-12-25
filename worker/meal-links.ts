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

/**
 * A meal's text as the pages show it: without its Google Docs links. The family keeps them in Skylight and never opens
 * them from Mantel (David, 2026-12-24: "something we track but not something we need to show"). The words around one
 * stay; a line that only led up to it ("Recipe:") goes with it. For showing only: the change form keeps the whole text,
 * so saving a meal never drops the link. public/panel-render.mjs shownMealText has the same rule.
 */
export function shownMealText(text: string | null | undefined): string {
  if (!text) return "";
  if (!DOCS_LINK.test(text)) return text;
  return text
    .split(/\r?\n/)
    .flatMap((line) => {
      if (!DOCS_LINK.test(line)) return [line];
      const rest = line.replace(DOCS_LINKS, "").replace(/\(\s*\)|\[\s*\]|<\s*>/g, "").replace(/[ \t]{2,}/g, " ").replace(/ ([.,;])/g, "$1").trim();
      return /[\p{L}\p{N}]/u.test(rest) && !/^[^:]{0,30}:$/.test(rest) ? [rest] : [];
    })
    .join("\n")
    .trim();
}

const DOCS_LINK = /https?:\/\/docs\.google\.com(?![\w.-])/i;
const DOCS_LINKS = /https?:\/\/docs\.google\.com(?![\w.-])[^\s<>"'`)\]]*/gi;

export function linksIn(...texts: (string | null | undefined)[]): URL[] {
  const found = new Map<string, URL>();
  for (const word of texts.flatMap((t) => shownMealText(t).match(/https:\/\/[^\s<>"]+/gi) ?? [])) {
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

/** One button per link, naming its site; two links to one site say which of them each is, so no two buttons read the same. */
export function linkButtons(...texts: (string | null | undefined)[]): string {
  const links = linksIn(...texts).map((u) => ({ href: u.href, site: u.hostname.replace(/^www\./, "") }));
  return links
    .map(({ href, site }, i) => {
      const same = links.filter((l) => l.site === site).length;
      const which = same > 1 ? ` (${links.slice(0, i + 1).filter((l) => l.site === site).length} of ${same})` : "";
      return `<a class="btn" href="${escape(href)}" target="_blank" rel="noopener noreferrer">Open ${escape(site)}${which}</a>`;
    })
    .join("");
}
