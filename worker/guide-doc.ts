/**
 * The house guide as a Google Doc a sitter can open from a link (David, 2026-12-27: "can we also make they a backup on google
 * doc that can be shared as well"). Mantel owns every word of that Doc: after each change to the guide the family room
 * (family-room.ts) sends the whole page again, and GoogleSession (google.ts) replaces what was there.
 *
 * Rules kept here:
 * - The Doc is one the family made, empty, and shared with Mantel's Google account. A Doc with anything else in it is
 *   never touched (mayReplace): a wrong link must not wipe somebody's document.
 * - The guest Wi-Fi's name and password are never in it. Ticks aren't either: they are for one day, on Mantel.
 * - Family text goes in as text. Google drops some characters by itself, which would shift every style after them, so
 *   they are dropped here first. Lengths are UTF-16 units, as Google counts and as JavaScript does.
 */
import type { GuidePage, GuideTask } from "./guide";
import { guideLines } from "./guide-text";

export const DOC_TITLE = "House instructions and contacts";
/** The Doc's address or its bare id, as Google's Share button copies it. */
const DOC_LINK = /^https:\/\/docs\.google\.com\/document\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,100})(?:[/?#]|$)/;
export const DOC_ID = /^[A-Za-z0-9_-]{20,100}$/;

export function docIdFrom(link: unknown): string | null {
  return typeof link === "string" ? (DOC_LINK.exec(link.trim())?.[1] ?? null) : null;
}
export const docUrl = (id: string): string => `https://docs.google.com/document/d/${id}/edit`;

export interface DocLine {
  kind: "title" | "heading" | "sub" | "task" | "text";
  text: string;
  /** Bold and links within the text, by UTF-16 position (guide-text.ts). */
  marks?: { from: number; to: number; bold?: true; url?: string }[];
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const dated = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });
/** "every day at 7:30 AM", "Thursday", "Monday, December 28 at 9:00 AM": never "today", which would be wrong tomorrow. */
function when(t: GuideTask): string {
  const day = t.when === "daily" ? "every day" : t.when === "weekly" ? (t.days ?? []).map((d) => DAYS[d]).join(", ").replace(/, (\w+)$/, " and $1") : dated.format(new Date(`${t.date}T12:00:00Z`));
  if (!t.time) return day;
  const [h, m] = t.time.split(":").map(Number) as [number, number];
  return `${day} at ${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** What Google would take out by itself, taken out first; and half of a broken emoji, which it would refuse. */
const clean = (s: string): string => s.replace(/[\u0000-\u001F\uE000-\uF8FF]/g, " ").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");

/** Contacts or instructions, line by line, with their headings, bold and links. */
const typed = (text: string): DocLine[] =>
  guideLines(text).map(({ heading, pieces }) => {
    let words = "";
    const marks: NonNullable<DocLine["marks"]> = [];
    for (const p of pieces) {
      const from = words.length;
      words += clean(p.text);
      if ((p.bold || p.url) && words.length > from) marks.push({ from, to: words.length, ...(p.bold ? { bold: true as const } : {}), ...(p.url ? { url: p.url } : {}) });
    }
    return { kind: heading ? "sub" : "text", text: words, ...(marks.length ? { marks } : {}) };
  });

/** The Doc's paragraphs, in order. */
export function docLines(g: Pick<GuidePage, "contacts" | "notes" | "tasks">, wifi: boolean): DocLine[] {
  const lines: DocLine[] = [
    { kind: "title", text: DOC_TITLE },
    { kind: "text", text: "Mantel keeps this page up to date. Change it in the phone app: anything typed here is replaced." },
  ];
  const part = (heading: string, under: DocLine[]): void => {
    if (under.length) lines.push({ kind: "heading", text: heading }, ...under);
  };
  part("Contacts", typed(g.contacts));
  part("To do", g.tasks.map((t) => ({ kind: "task", text: clean(`${t.title} (${when(t)})`) })));
  part("Instructions", typed(g.notes));
  part("Guest Wi-Fi", wifi ? [{ kind: "text", text: "Scan the code on Mantel in the kitchen." }] : []);
  return lines;
}

/** A Doc as documents.get answers with DOC_FIELDS. */
export interface RawDoc {
  revisionId?: unknown;
  body?: { content?: { endIndex?: unknown; sectionBreak?: unknown; paragraph?: { elements?: { textRun?: { content?: unknown } }[] } }[] };
}
/** Enough to tell a blank Doc from one in use, and where it ends. A table or a picture shows as an entry with no text run. */
export const DOC_FIELDS = "revisionId,body/content(endIndex,sectionBreak,paragraph(elements(endIndex,textRun/content)))";

/** Whether Mantel may replace what is in this Doc: it is blank, or it starts with the guide's own title. */
export function mayReplace(doc: RawDoc): boolean {
  const content = doc.body?.content ?? [];
  const words = (c: (typeof content)[number]): string | null => {
    if (c.sectionBreak) return "";
    const runs = c.paragraph?.elements;
    return runs && runs.every((e) => typeof e.textRun?.content === "string") ? runs.map((e) => e.textRun!.content as string).join("") : null;
  };
  const all = content.map(words);
  if (all.every((w) => w !== null && w.trim() === "")) return true;
  return all.find((w) => w !== "")?.trim() === DOC_TITLE;
}

/** One past the Doc's last character, or null for an answer that makes no sense. */
export function docEnd(doc: RawDoc): number | null {
  const end = doc.body?.content?.at(-1)?.endIndex;
  return typeof end === "number" && Number.isInteger(end) && end >= 2 ? end : null;
}

const STYLE = { title: "TITLE", heading: "HEADING_1", sub: "HEADING_2", task: "NORMAL_TEXT", text: "NORMAL_TEXT" } as const;

/**
 * The one batch that turns a Doc ending at `end` into `lines`. Google applies all of a batch or none of it, so a sitter
 * never opens half a page. The Doc's last line break can't be deleted; what it kept of the old last line is cleared.
 */
export function docRequests(lines: DocLine[], end: number): object[] {
  const range = (startIndex: number, endIndex: number): object => ({ startIndex, endIndex });
  const out: object[] = [];
  if (end > 2) out.push({ deleteContentRange: { range: range(1, end - 1) } });
  const text = lines.map((l) => l.text).join("\n");
  const all = range(1, 1 + text.length + 1);
  out.push(
    { deleteParagraphBullets: { range: range(1, 2) } },
    { insertText: { location: { index: 1 }, text } },
    { updateParagraphStyle: { range: all, paragraphStyle: { namedStyleType: "NORMAL_TEXT" }, fields: "namedStyleType,indentStart,indentFirstLine" } },
    { updateTextStyle: { range: all, textStyle: {}, fields: "bold,italic,underline,strikethrough,link,foregroundColor,backgroundColor,fontSize" } },
  );
  let at = 1;
  let firstTask = 0;
  let lastTask = 0;
  for (const l of lines) {
    const next = at + l.text.length + 1;
    if (STYLE[l.kind] !== "NORMAL_TEXT") out.push({ updateParagraphStyle: { range: range(at, next), paragraphStyle: { namedStyleType: STYLE[l.kind] }, fields: "namedStyleType" } });
    for (const m of l.marks ?? []) {
      // Google gives a link its own colour and line under it.
      out.push({ updateTextStyle: { range: range(at + m.from, at + m.to), textStyle: { ...(m.bold ? { bold: true } : {}), ...(m.url ? { link: { url: m.url } } : {}) }, fields: [m.bold && "bold", m.url && "link"].filter(Boolean).join() } });
    }
    if (l.kind === "task") {
      firstTask ||= at;
      lastTask = next;
    }
    at = next;
  }
  if (firstTask) out.push({ createParagraphBullets: { range: range(firstTask, lastTask - 1), bulletPreset: "BULLET_DISC_CIRCLE_SQUARE" } });
  return out;
}

/** What the family room keeps about the Doc. */
export interface GuideDoc {
  id: string;
  /** Goes up with every change to the guide, so a change made during a write is not taken as written. */
  seq: number;
  /** What was last written, as a digest: the same page is not sent again. */
  digest: string | null;
  /** When it was last known to be up to date, epoch ms. */
  at: number | null;
  problem: DocProblem | null;
  tries: number;
}
export const DOC_PROBLEMS = ["docs_off", "doc_not_shared", "doc_not_found", "doc_not_ours", "google_signed_out", "unavailable"] as const;
export type DocProblem = (typeof DOC_PROBLEMS)[number];

/** Soon after a change, so several in a row are one write. */
export const DOC_SOON_MS = 5_000;
/** A task for one day goes from the Doc within this long of its day ending. */
export const DOC_CHECK_MS = 6 * 60 * 60_000;
/** Only an outage is tried again by itself; the rest need a person. */
export const docRetryMs = (tries: number): number => [1, 5, 15, 60][Math.min(tries, 4) - 1]! * 60_000;
