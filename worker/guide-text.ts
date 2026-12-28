/**
 * Bold, headings and links in the house guide's Contacts and Instructions (David, 2026-12-27: "allow for bold, urls,
 * bigger fonts for header info"). They stay plain text wherever they are kept or sent: `**bold**` within a line, and a line
 * that starts with "# " is a heading. The phone's editor (guide-edit-script.ts) shows and writes those marks as the thing
 * itself, so nobody has to know them.
 *
 * It is still family text: nothing in it is HTML, every piece is escaped by the page that shows it, and a link is only
 * https with no sign-in or port in it. public/panel-render.mjs guideLines has the same rules; tests/guide-text.test.ts
 * keeps the two in step.
 */
import { escape } from "./html";

export interface TextPiece {
  text: string;
  bold?: true;
  /** The address, for a piece that is a link. */
  url?: string;
}
export interface TextLine {
  heading: boolean;
  pieces: TextPiece[];
}

const BOLD = /\*\*(\S(?:.*?\S)?)\*\*/g;
const LINK = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;

/** Where a link in family text goes, or null when it is not one to open. */
export function linkAddress(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(/^www\./i.test(raw) ? `https://${raw}` : raw);
  } catch {
    return null;
  }
  return u.protocol === "https:" && !u.username && !u.password && !u.port && u.hostname.includes(".") ? u.href : null;
}

function linked(text: string, bold: boolean): TextPiece[] {
  const out: TextPiece[] = [];
  const add = (t: string, url?: string): void => void (t && out.push({ text: t, ...(bold ? { bold: true as const } : {}), ...(url ? { url } : {}) }));
  let at = 0;
  for (const m of text.matchAll(LINK)) {
    // What ends the sentence, or closes a bracket around the address, is not part of it.
    let raw = m[0].replace(/[.,;:!?*]+$/, "");
    while (/[)\]]$/.test(raw) && !raw.includes(raw.endsWith(")") ? "(" : "[")) raw = raw.slice(0, -1).replace(/[.,;:!?*]+$/, "");
    const url = linkAddress(raw);
    if (!url) continue;
    add(text.slice(at, m.index));
    add(raw, url);
    at = m.index + raw.length;
  }
  add(text.slice(at));
  return out;
}

/** The text line by line. An empty line has no pieces. A heading is bold already, so marks in it are only taken out. */
export function guideLines(text: string): TextLine[] {
  return (text ? text.split("\n") : []).map((line) => {
    if (/^# +\S/.test(line)) return { heading: true, pieces: linked(line.replace(/^# +/, "").replace(BOLD, "$1"), false) };
    const pieces: TextPiece[] = [];
    let at = 0;
    for (const m of line.matchAll(BOLD)) {
      pieces.push(...linked(line.slice(at, m.index), false), ...linked(m[1]!, true));
      at = m.index + m[0].length;
    }
    return { heading: false, pieces: [...pieces, ...linked(line.slice(at), false)] };
  });
}

/** For the phone's page. The phone's own browser opens a link, in a tab that gets no handle on this one. */
export function guideHtml(text: string): string {
  const piece = (p: TextPiece): string => {
    const words = p.url ? `<a href="${escape(p.url)}" target="_blank" rel="noopener noreferrer">${escape(p.text)}</a>` : escape(p.text);
    return p.bold ? `<b>${words}</b>` : words;
  };
  let html = "";
  let open: string[] = [];
  const close = (): void => {
    while (open.at(-1) === "") open.pop();
    if (open.length) html += `<p class="g-text">${open.join("\n")}</p>`;
    open = [];
  };
  for (const l of guideLines(text)) {
    const words = l.pieces.map(piece).join("");
    if (l.heading) {
      close();
      html += `<h4 class="g-sub">${words}</h4>`;
    } else if (words || open.length) open.push(words);
  }
  close();
  return html;
}
