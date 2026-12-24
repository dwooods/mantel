/**
 * The screen is called Mantel, never "the wall" (David, 2026-12-24: "It's called Mantel not wall"). Reads every string
 * the phone app, the upload page and the kitchen screen can show; comments, code names, routes, stored keys and log
 * lines keep "wall". Real walls (the trivia bank, the word lists, history and jokes) are not read.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");
const under = (dir: string, end: string): string[] =>
  readdirSync(path.join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(end) && !f.includes(`vendor${path.sep}`))
    .map((f) => path.join(dir, f));

const SCRIPTS = [...under("worker", ".ts"), ...under("public", ".mjs"), "src/demo/wall.ts", "src/ring-signin.ts"]
  .filter((f) => path.basename(f) !== "trivia-bank.ts");
const PAGES = under("public", ".html");

/** "the wall", "to wall", "Wall volume": the device by its old name, in words a person reads. */
const OLD = /\b(?:the|this|to|a) wall\b(?!-)|^Wall\b|>Wall\b/i;
/** Not words: an address, a path or a key ("/app/photo-inbox/wall", "#wall", "wall"). */
const CODE = /^[\w./:#-]*$/;

/** Every piece of text in a script, a line at a time; a line that is a comment inside a page's script is skipped. */
function texts(file: string): Array<{ line: number; text: string }> {
  const source = ts.createSourceFile(file, readFileSync(path.join(ROOT, file), "utf8"), ts.ScriptTarget.Latest, true, file.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  const out: Array<{ line: number; text: string }> = [];
  const visit = (n: ts.Node): void => {
    if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddleOrTemplateTail(n)) {
      const first = source.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      n.text.split("\n").forEach((text, i) => { if (!/^\s*\/\//.test(text)) out.push({ line: first + i, text }); });
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
  return out;
}

const old = (text: string): boolean => !CODE.test(text) && OLD.test(text);

describe("the screen is called Mantel", () => {
  it("no text on the phone or the kitchen screen calls it the wall (fails if one came back)", () => {
    const read = SCRIPTS.flatMap((f) => texts(f).map((t) => ({ ...t, f })));
    expect(read.length).toBeGreaterThan(3000);
    expect(read.filter((t) => old(t.text)).map((t) => `${t.f}:${t.line} ${t.text.slice(0, 120)}`)).toEqual([]);
  });

  it("nor does a page's own markup and script", () => {
    expect(PAGES).toContain(path.join("public", "upload.html"));
    const found = PAGES.flatMap((f) =>
      readFileSync(path.join(ROOT, f), "utf8")
        .replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, (c) => c.replace(/[^\n]/g, " "))
        .split("\n")
        .flatMap((text, i) => (OLD.test(text) ? [`${f}:${i + 1} ${text.trim()}`] : [])));
    expect(found).toEqual([]);
  });

  it("the check itself catches the old words and leaves code alone", () => {
    for (const t of ["It shows on the wall beside today", "Back to wall", "Wall volume", "<h3>Wall volume</h3>", "The wall's sign-in"]) expect(old(t), t).toBe(true);
    for (const t of ["/app/photo-inbox/wall", "#wall", "wall", "wall-seen", "./wall-health", "It shows on Mantel"]) expect(old(t), t).toBe(false);
  });
});
