import { Response as MfResponse } from "miniflare";

/**
 * One Google Doc, as far as Mantel uses it, by Google's documented rules: indexes start at 1 and count UTF-16 units, the
 * last line break can't be deleted, a new line takes the style and bullet of the line it was typed in, a batch applies
 * whole or not at all, and only at the revision it names.
 */
export class FakeDoc {
  id = "your_document_id_00000000000000000000";
  /** Always ends in a line break. One style for each line, kept in `lines`. */
  text = "\n";
  lines: { style: string; bullet: boolean }[] = [{ style: "NORMAL_TEXT", bullet: false }];
  /** Bold and links, by position in `text`. */
  marks: { from: number; to: number; style: string }[] = [];
  revision = 1;
  /** Something that isn't text, such as a table, before the words. */
  table = false;
  viewOnly = false;
  /** Answer every call with this status and body. */
  answer: { status: number; body: unknown } | null = null;
  batches = 0;
  /** Runs between Mantel's look and its write. */
  beforeWrite: (() => void) | null = null;

  set(text: string): void {
    this.text = `${text}\n`;
    this.lines = text.split("\n").map(() => ({ style: "NORMAL_TEXT", bullet: false }));
    this.revision++;
  }
  /** Each line as "STYLE text", a bullet as "* ". */
  read(): string[] {
    return this.text.slice(0, -1).split("\n").map((t, i) => `${this.lines[i]!.bullet ? "* " : ""}${this.lines[i]!.style} ${t}`);
  }

  /** The words that are bold or a link: "bold:Vet", "link=https://example.com/:example.com". */
  styled(): string[] {
    return this.marks.map((m) => `${m.style}:${this.text.slice(m.from, m.to)}`);
  }

  handle(method: string, path: string, body: string): MfResponse {
    if (this.answer) return MfResponse.json(this.answer.body, { status: this.answer.status });
    const at = `/v1/documents/${this.id}`;
    if (method === "GET" && path === at) {
      let end = 1;
      const words = this.text.slice(0, -1).split("\n").map((t) => ({ endIndex: (end += t.length + 1), paragraph: { elements: [{ endIndex: end, textRun: { content: `${t}\n` } }] } }));
      return MfResponse.json({ ...(this.viewOnly ? {} : { revisionId: `rev-${this.revision}` }), body: { content: [{ endIndex: 1, sectionBreak: {} }, ...(this.table ? [{ endIndex: 1 }] : []), ...words] } });
    }
    if (method !== "POST" || path !== `${at}:batchUpdate`) return MfResponse.json({ error: { code: 404 } }, { status: 404 });
    this.beforeWrite?.();
    if (this.viewOnly) return MfResponse.json({ error: { code: 403, status: "PERMISSION_DENIED" } }, { status: 403 });
    const { requests, writeControl } = JSON.parse(body) as { requests: Record<string, any>[]; writeControl?: { requiredRevisionId?: string } };
    const before = { text: this.text, lines: this.lines.map((l) => ({ ...l })) };
    try {
      if (writeControl?.requiredRevisionId !== `rev-${this.revision}`) throw new Error("revision");
      for (const r of requests) this.apply(r);
    } catch (error) {
      Object.assign(this, before);
      return MfResponse.json({ error: { code: 400, message: `leak-check-doc ${String(error)}` } }, { status: 400 });
    }
    this.revision++;
    this.batches++;
    return MfResponse.json({ documentId: this.id });
  }

  private apply(r: Record<string, any>): void {
    const [name, a] = Object.entries(r)[0]!;
    const lineAt = (i: number): number => this.text.slice(0, i).split("\n").length - 1;
    const span = (): [number, number] => {
      const [s, e] = [a.range.startIndex - 1, a.range.endIndex - 1];
      if (!(s >= 0 && e > s && e <= this.text.length)) throw new Error(`range ${s} ${e} of ${this.text.length}`);
      return [s, e];
    };
    const each = (fn: (l: { style: string; bullet: boolean }) => void): void => {
      const [s, e] = span();
      for (let i = lineAt(s); i <= lineAt(e - 1); i++) fn(this.lines[i]!);
    };
    if (name === "deleteContentRange") {
      const [s, e] = span();
      if (e === this.text.length) throw new Error("last line break");
      this.lines.splice(lineAt(s), this.text.slice(s, e).split("\n").length - 1);
      this.text = this.text.slice(0, s) + this.text.slice(e);
    } else if (name === "insertText") {
      const i = a.location.index - 1;
      if (!(i >= 0 && i < this.text.length)) throw new Error("index");
      const l = lineAt(i);
      // What Google takes out of the words by itself.
      const words = String(a.text).replace(/[\u0000-\u0008\u000C-\u001F\uE000-\uF8FF]/g, "");
      this.lines.splice(l, 0, ...words.split("\n").slice(1).map(() => ({ ...this.lines[l]! })));
      this.text = this.text.slice(0, i) + words + this.text.slice(i);
    } else if (name === "updateParagraphStyle") each((l) => void (l.style = a.paragraphStyle.namedStyleType));
    else if (name === "createParagraphBullets") each((l) => void (l.bullet = true));
    else if (name === "deleteParagraphBullets") each((l) => void (l.bullet = false));
    else if (name === "updateTextStyle") {
      const [from, to] = span();
      const style = a.textStyle as { bold?: boolean; link?: { url: string } };
      const words = [style.bold && "bold", style.link && `link=${style.link.url}`].filter(Boolean).join(",");
      // Every write clears the whole Doc first.
      if (!words) this.marks = [];
      else this.marks.push({ from, to, style: words });
    }
    else throw new Error(name);
  }
}
