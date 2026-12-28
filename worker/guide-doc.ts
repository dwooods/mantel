/**
 * The house guide as a Google Doc: a copy a sitter can open from a link, and a second place to edit it (David, 2026-12-27:
 * "can we also make they a backup on google doc that can be shared as well", then "i should be able to updaed the doc and
 * it updates mantel house guide"). The family room (family-room.ts) looks at the Doc every two minutes and after each
 * change to the guide; GoogleSession (google.ts) does the reading and the writing.
 *
 * Rules kept here:
 * - The Doc is one the family made, empty, and shared with Mantel's Google account. A Doc that doesn't start with the
 *   guide's title is never read or changed: a wrong link must not wipe somebody's document, or fill the guide with it.
 * - What changed since both last agreed wins (mergeDoc). If the phone and the Doc changed the same box, the phone's stays:
 *   the Doc keeps its own old versions, the phone doesn't. Tasks are compared one by one, so both sides' changes hold.
 * - A change made in the Doc never makes Mantel write to it: somebody may still be typing there.
 * - The guest Wi-Fi's name and password are never put in it. It sends a guest to the code on House (David, 2026-12-28).
 *   Whatever the family put under Guest Wi-Fi QR code, such as a picture of it, is left alone and never read. Ticks aren't in the Doc: they are for one day, on Mantel.
 * - Words from the Doc are family text, cleaned and limited as if typed on the phone.
 * - Google drops some characters by itself, which would shift every style after them, so they are dropped here first.
 *   Lengths are UTF-16 units, as Google counts and as JavaScript does.
 */
import { MAX_GUIDE_TASKS, MAX_GUIDE_TITLE, cleanLines, type GuidePage, type GuideTask } from "./guide";
import { guideLines, linkAddress } from "./guide-text";
import { DAYS, readTasks, type TypedTask } from "./guide-when";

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

const dated = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });
/** "every day at 7:30 AM", "Thursday", "Monday, December 28 at 9:00 AM": never "today", which would be wrong tomorrow. */
function when(t: TypedTask): string {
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

const taskLine = (t: TypedTask): string => clean(`${t.title} (${when(t)})`);

const WIFI_HEADING = "Guest Wi-Fi QR code";
/** The start of what Mantel says for itself. Any line that starts so is not the family's. */
const OWN = ["Mantel keeps this page up to date", "Change this page here or"];
/** What to type under each heading. Never the family's words, but what they type on the same line is. */
const HINT = {
  contacts: "Who to call, one on each line with the phone number: you, a neighbor, the vet, the doctor.",
  notes: "What a sitter should know: the dog, meals, bedtime, packages, how things work.",
  todo: "One thing on each line, with its days: Feed the dog (every day at 7:30 AM), Trash out (Thursday).",
  wifi: "No guest Wi-Fi yet. Add it in the phone app, in House guide.",
};
const WIFI_LINE = "Go to House on Mantel in the kitchen and scan the QR code.";
/** Also what Mantel wrote there before 2026-12-28, so a Doc that has it gets the new line. */
const PROMPTS = [...Object.values(HINT), WIFI_LINE, "Scan the code on Mantel in the kitchen.", "Paste a picture of the Wi-Fi code here."];

/** The Doc's paragraphs, in order. The headings are always there, so there is a place to type under each. `kept`: the last part is the family's own and stays as it is. */
export function docLines(g: Pick<GuidePage, "contacts" | "notes" | "tasks">, wifi: boolean, kept = false): DocLine[] {
  const text = (words: string): DocLine => ({ kind: "text", text: words });
  const under = (lines: DocLine[], hint = ""): DocLine[] => (lines.length ? lines : [text(hint)]);
  return [
    { kind: "title", text: DOC_TITLE },
    text("Change this page here or in the phone app, and Mantel updates the other in a few minutes. Keep the title and the headings."),
    { kind: "heading", text: "Contacts" },
    ...under(typed(g.contacts), HINT.contacts),
    { kind: "heading", text: "Instructions" },
    ...under(typed(g.notes), HINT.notes),
    { kind: "heading", text: "To do" },
    text(HINT.todo),
    ...under(g.tasks.map((t) => ({ kind: "task", text: taskLine(t) }))),
    ...(kept ? [] : [{ kind: "heading", text: WIFI_HEADING } as const, text(wifi ? WIFI_LINE : HINT.wifi)]),
  ];
}

// ----- reading it -----

interface RawParagraph {
  paragraphStyle?: { namedStyleType?: unknown };
  bullet?: unknown;
  elements?: {
    textRun?: { content?: unknown; textStyle?: { bold?: unknown; link?: { url?: unknown } } };
    richLink?: { richLinkProperties?: { title?: unknown; uri?: unknown } };
    person?: { personProperties?: { name?: unknown; email?: unknown } };
    dateElement?: { dateElementProperties?: { displayText?: unknown } };
    inlineObjectElement?: unknown;
  }[];
}
interface RawBlock {
  endIndex?: unknown;
  sectionBreak?: unknown;
  paragraph?: RawParagraph;
  table?: { tableRows?: { tableCells?: { content?: { paragraph?: RawParagraph }[] }[] }[] };
}
/** A Doc as documents.get answers with DOC_FIELDS. */
export interface RawDoc {
  revisionId?: unknown;
  body?: { content?: RawBlock[] };
}
const PARAGRAPH =
  "paragraph(paragraphStyle/namedStyleType,bullet/listId,elements(textRun(content,textStyle(bold,link/url)),richLink/richLinkProperties(title,uri),person/personProperties(name,email),dateElement/dateElementProperties/displayText,inlineObjectElement/inlineObjectId))";
export const DOC_FIELDS = `revisionId,body/content(endIndex,sectionBreak,${PARAGRAPH},table/tableRows/tableCells/content/${PARAGRAPH})`;

/** Only the letters of a paragraph; null for one with anything else in it, such as a picture. */
function plain(p: RawParagraph | undefined): string | null {
  const runs = p?.elements;
  return runs && runs.every((e) => typeof e.textRun?.content === "string") ? runs.map((e) => e.textRun!.content as string).join("").trim() : null;
}

/** A paragraph as the guide keeps it: bold in its marks, a link as its address, a chip as its words. */
function words(p: RawParagraph): string {
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  const runs: { text: string; bold: boolean }[] = [];
  const put = (text: string, bold: boolean): void => {
    if (runs.at(-1)?.bold === bold) runs.at(-1)!.text += text;
    else if (text) runs.push({ text, bold });
  };
  const heading = /^(TITLE|HEADING_\d)$/.test(str(p.paragraphStyle?.namedStyleType));
  const all = p.elements ?? [];
  let said = "";
  all.forEach((e, i) => {
    const bold = !heading && e.textRun?.textStyle?.bold === true;
    const chip = e.richLink?.richLinkProperties;
    const who = e.person?.personProperties;
    if (chip) return put([str(chip.title), linkAddress(str(chip.uri))].filter(Boolean).join(" "), false);
    if (who) return put(str(who.name) || str(who.email), false);
    if (e.dateElement) return put(str(e.dateElement.dateElementProperties?.displayText), false);
    // A line break inside a paragraph is \v.
    const text = str(e.textRun?.content).replace(/\n$/, "").replace(/\v/g, "\n");
    put(text, bold);
    const link = str(e.textRun?.textStyle?.link?.url);
    said = link ? said + text : "";
    if (!link || str(all[i + 1]?.textRun?.textStyle?.link?.url) === link) return;
    // The guide shows an address as itself, so words that hide one are followed by it.
    const to = linkAddress(link);
    if (to && linkAddress(said.trim()) !== to) put(` ${to}`, bold);
    said = "";
  });
  return runs
    .map((r) => (r.bold ? r.text.replace(/[^\n]+/g, (l) => l.replace(/^(\s*)(.*?)(\s*)$/, (_m, a: string, core: string, z: string) => (core ? `${a}**${core}**${z}` : a + z))) : r.text))
    .join("");
}

/** What a person can change in the Doc, as it stands there. */
export interface DocParts {
  contacts: string;
  notes: string;
  /** To do, line by line. */
  todo: string[];
}
export const NO_PARTS: DocParts = { contacts: "", notes: "", todo: [] };
export interface DocLook {
  /** Null for a blank Doc. */
  parts: DocParts | null;
  /** One past the Doc's last character. */
  end: number;
  /** Where Guest Wi-Fi QR code starts, when the family put something of their own under it: from here on the Doc is theirs. */
  keepFrom: number | null;
}

const SECTIONS: [RegExp, keyof DocParts | "wifi"][] = [
  [/^contacts?$/, "contacts"],
  [/^instructions?$/, "notes"],
  [/^(to[- ]?dos?|tasks?)$/, "todo"],
  [/^((guest )?wi-?fi( (qr )?code)?|qr code)$/, "wifi"],
];

/** The Doc's parts; "not_ours" for one that has something in it and doesn't start with the guide's title; null for an answer that makes no sense. */
export function readDoc(doc: RawDoc): DocLook | "not_ours" | null {
  const content = doc.body?.content ?? [];
  const end = content.at(-1)?.endIndex;
  if (typeof end !== "number" || !Number.isInteger(end) || end < 2) return null;
  const blocks = content.map((b, i) => ({ ...b, from: i ? content[i - 1]!.endIndex : 1 })).filter((b) => !b.sectionBreak);
  const first = blocks.findIndex((b) => plain(b.paragraph) !== "");
  if (first < 0) return { parts: null, end, keepFrom: null };
  if (plain(blocks[first]!.paragraph) !== DOC_TITLE) return "not_ours";

  const lines = { contacts: [] as string[], notes: [] as string[], todo: [] as string[] };
  // Words above the first heading, or under one of the family's own, are instructions.
  let part: keyof DocParts | "wifi" = "notes";
  let wifiFrom: number | null = null;
  let theirs = false;
  for (const b of blocks.slice(first + 1)) {
    const p = b.paragraph;
    const text = plain(p);
    const style = p?.paragraphStyle?.namedStyleType;
    const section = style === "HEADING_1" && text !== null ? SECTIONS.find(([re]) => re.test(text.toLowerCase().replace(/\s*:$/, "")))?.[1] : undefined;
    if (section) {
      part = section;
      if (section === "wifi") wifiFrom ??= typeof b.from === "number" ? b.from : null;
      // A section put after Guest Wi-Fi is read, so it can't also be left alone.
      else if (wifiFrom !== null) [wifiFrom, theirs] = [null, false];
      continue;
    }
    if (text !== null && OWN.some((w) => text.startsWith(w))) continue;
    const hint = PROMPTS.find((h) => text?.startsWith(h));
    const rest = hint && text!.slice(hint.length).trim();
    if (rest === "") continue;
    if (part === "wifi") {
      if (text !== "") theirs = true;
      continue;
    }
    if (b.table) {
      // A row is a line.
      for (const r of b.table.tableRows ?? []) lines[part].push((r.tableCells ?? []).map((c) => (c.content ?? []).map((x) => (x.paragraph ? words(x.paragraph) : "")).join(" ").trim()).filter(Boolean).join("  "));
    } else if (p) {
      const line = rest ?? words(p);
      if (part === "todo") lines.todo.push(...line.split("\n"));
      else if (line.trim() && typeof style === "string" && /^(TITLE|HEADING_\d)$/.test(style)) lines[part].push(`# ${line.trim()}`);
      else lines[part].push(p.bullet && line.trim() ? `\u2022 ${line}` : line);
    }
  }
  return {
    parts: { contacts: lines.contacts.join("\n").trim(), notes: lines.notes.join("\n").trim(), todo: lines.todo.map((l) => l.replace(/\*\*/g, "").trim()).filter(Boolean) },
    end,
    keepFrom: theirs ? wifiFrom : null,
  };
}

/** The same Doc, as Google would answer once `lines` are in it. */
export const asRaw = (lines: DocLine[]): RawDoc => {
  let end = 1;
  return {
    body: {
      content: lines.map((l) => {
        const cuts = [...new Set([0, l.text.length, ...(l.marks ?? []).flatMap((m) => [m.from, m.to])])].sort((a, b) => a - b);
        const runs = cuts.slice(1).map((to, i) => ({ text: l.text.slice(cuts[i], to), mark: l.marks?.find((m) => m.from <= cuts[i]! && m.to >= to) }));
        end += l.text.length + 1;
        return {
          endIndex: end,
          paragraph: {
            paragraphStyle: { namedStyleType: STYLE[l.kind] },
            ...(l.kind === "task" ? { bullet: {} } : {}),
            elements: [...runs.map((r) => ({ textRun: { content: r.text, textStyle: { bold: r.mark?.bold === true, ...(r.mark?.url ? { link: { url: r.mark.url } } : {}) } } })), { textRun: { content: "\n" } }],
          },
        };
      }),
    },
  };
};

// ----- the two together -----

/** What each side said when they last agreed. */
export interface Agreed {
  doc: DocParts;
  guide: Pick<GuidePage, "contacts" | "notes">;
}

/** The Doc's lines, after any of the guide's that it doesn't have. */
function allLines(guide: string, doc: string): string {
  const has = new Set(doc.split("\n").map((l) => l.trim()));
  const missing = guide.split("\n").filter((l) => l.trim() && !has.has(l.trim()));
  return [...missing, doc].join("\n");
}

/**
 * The guide with what changed in the Doc since `last`, and what the two agree on now. A box both changed keeps the guide's
 * words, and stays in `last` as it was. With no `last`, the two have never met: a box with words on both sides keeps every
 * line of both, since neither is a change to the other. "too_long" when the Doc holds more than the guide can: nothing is taken.
 */
export function mergeDoc(guide: GuidePage, doc: DocParts, met: Agreed | undefined, today: string, now: number): { page: GuidePage; last: Agreed } | "too_long" {
  const page = { ...guide };
  const last = met ?? { doc: NO_PARTS, guide: { contacts: "", notes: "" } };
  const agreed: Agreed = { doc: { ...last.doc, todo: doc.todo }, guide: { ...last.guide } };
  for (const part of ["contacts", "notes"] as const) {
    if (doc[part] === last.doc[part] || (met && guide[part] !== last.guide[part])) continue;
    const text = cleanLines(met ? doc[part] : allLines(guide[part], doc[part]));
    if (text === null) return "too_long";
    page[part] = agreed.guide[part] = text;
    agreed.doc[part] = doc[part];
  }
  const byLine = (lines: string[]): Map<string, TypedTask> => new Map(readTasks(lines, today).tasks.map((t) => [taskLine(t), t]));
  const [is, was] = [byLine(doc.todo), byLine(last.doc.todo)];
  if ([...is.values()].some((t) => Array.from(t.title).length > MAX_GUIDE_TITLE)) return "too_long";
  const gone = guide.tasks.filter((t) => was.has(taskLine(t)) && !is.has(taskLine(t)));
  const have = new Set(guide.tasks.map(taskLine));
  const kept = guide.tasks.filter((t) => !gone.includes(t));
  const added = [...is].filter(([line]) => !was.has(line) && !have.has(line)).map(([, t], i): GuideTask => {
    // The same thing at another time is still the same task, so today's tick stays.
    const same = gone.findIndex((g) => g.title === t.title);
    const [old] = same < 0 ? [] : gone.splice(same, 1);
    return { ...t, id: old?.id ?? crypto.randomUUID(), at: old?.at ?? now + i };
  });
  page.tasks = [...kept, ...added];
  return page.tasks.length > MAX_GUIDE_TASKS ? "too_long" : { page, last: agreed };
}

// ----- writing it -----

const STYLE = { title: "TITLE", heading: "HEADING_1", sub: "HEADING_2", task: "NORMAL_TEXT", text: "NORMAL_TEXT" } as const;

/**
 * The one batch that turns a Doc ending at `end` into `lines`, or the part of it before `keepFrom`. Google applies all of a
 * batch or none of it, so a sitter never opens half a page. The Doc's last line break can't be deleted; what it kept of the
 * old last line is cleared.
 */
export function docRequests(lines: DocLine[], end: number, keepFrom: number | null = null): object[] {
  const range = (startIndex: number, endIndex: number): object => ({ startIndex, endIndex });
  const out: object[] = [];
  const upTo = keepFrom ?? end - 1;
  if (upTo > 1) out.push({ deleteContentRange: { range: range(1, upTo) } });
  const words = lines.map((l) => l.text).join("\n");
  // What is kept starts on a line of its own.
  const text = keepFrom === null ? words : `${words}\n`;
  const all = range(1, 1 + words.length + 1);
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
  /** The page the Doc last agreed with, as a digest: the same page is not sent again. */
  digest: string | null;
  /** When it was last known to be up to date, epoch ms. */
  at: number | null;
  problem: DocProblem | null;
  tries: number;
  /** Not there until the first write, nor on one kept before edits came back from the Doc. */
  last?: Agreed;
}
export const DOC_PROBLEMS = ["docs_off", "doc_not_shared", "doc_not_found", "doc_not_ours", "doc_too_long", "google_signed_out", "unavailable"] as const;
export type DocProblem = (typeof DOC_PROBLEMS)[number];

/** Soon after a change, so several in a row are one write. */
export const DOC_SOON_MS = 5_000;
/** How often Mantel looks for changes typed in the Doc. A task for one day goes from the Doc by the same look. */
export const DOC_LOOK_MS = 2 * 60_000;
/** When to look again: null for what only a person can put right, somewhere other than in the Doc. */
export const docNextMs = (problem: DocProblem | null, tries: number): number | null =>
  problem === null || problem === "doc_not_ours" || problem === "doc_too_long" ? DOC_LOOK_MS
  : problem === "unavailable" ? [1, 5, 15, 60][Math.min(tries, 4) - 1]! * 60_000
  : null;
