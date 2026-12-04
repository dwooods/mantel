/**
 * A Google Doc opened read-only at /preview must never hold focus for typing: on the Pi a focused text box brings up
 * the OS keyboard over the wall's Close bar (seen at the wall, 2026-12-03). The guard's page-limits script lets go of
 * that focus on /preview pages only; a Form keeps it, and so does any other site. This runs the script against a
 * small fake page in Node; real focus, editable areas and frames are checked in Chromium by
 * scripts/docs-keyboard-chrome.mjs.
 */
import { describe, expect, it } from "vitest";
import { GUARD_PAGE_LIMITS } from "../src/viewer-guard.js";

type El = { tagName: string; isContentEditable?: boolean; blur: () => void };

async function focusAfter(url: string, tagName: string, editable = false, frameIn?: string): Promise<boolean> {
  const handlers: Record<string, ((e: { target: El }) => void)[]> = {};
  const doc: { activeElement: El | null; addEventListener: (t: string, f: (e: { target: El }) => void) => void } = {
    activeElement: null,
    addEventListener: (t, f) => { (handlers[t] ??= []).push(f); },
  };
  const own = new URL(url);
  const win: Record<string, unknown> = {};
  win.top = frameIn ? { location: new URL(frameIn) } : win;
  const run = new Function("window", "document", "location", "Element", "Document", GUARD_PAGE_LIMITS);
  run(win, doc, own, function Element() {}, function Document() {});
  const el: El = { tagName, isContentEditable: editable, blur: () => { if (doc.activeElement === el) doc.activeElement = null; } };
  doc.activeElement = el;
  for (const f of handlers.focusin ?? []) f({ target: el });
  await new Promise((r) => setTimeout(r, 10));
  return doc.activeElement === el;
}

const doc = "https://docs.google.com/document/d/abcdefghij1234/preview";

describe("Docs preview never holds focus for typing", () => {
  it("a doc, sheet or slides preview lets go of a text box, a select or an editable area", async () => {
    expect(await focusAfter(doc, "TEXTAREA")).toBe(false);
    expect(await focusAfter("https://docs.google.com/spreadsheets/d/abcdefghij1234/preview", "INPUT")).toBe(false);
    expect(await focusAfter("https://docs.google.com/presentation/d/abcdefghij1234/preview/", "SELECT")).toBe(false);
    expect(await focusAfter(doc, "DIV", true)).toBe(false);
  });
  it("a blank frame inside the preview judges by the page around it", async () => {
    expect(await focusAfter("about:blank", "TEXTAREA", false, doc)).toBe(false);
    expect(await focusAfter("about:blank", "TEXTAREA", false, "https://docs.google.com/forms/d/e/abcdefghij1234/viewform")).toBe(true);
  });
  it("something that takes no typing keeps focus", async () => {
    expect(await focusAfter(doc, "BUTTON")).toBe(true);
  });
  it("a Google Form keeps its typing", async () => {
    expect(await focusAfter("https://docs.google.com/forms/d/e/abcdefghij1234/viewform", "TEXTAREA")).toBe(true);
  });
  it("an edit page (not opened by the wall) and other sites are left alone", async () => {
    expect(await focusAfter("https://docs.google.com/document/d/abcdefghij1234/edit", "TEXTAREA")).toBe(true);
    expect(await focusAfter("https://www.example.com/document/d/abcdefghij1234/preview", "TEXTAREA")).toBe(true);
    expect(await focusAfter("https://docs.google.com.example.com/document/d/abcdefghij1234/preview", "TEXTAREA")).toBe(true);
  });
});

describe("Enter ends typing in a one-line box, on any site (David, 2026-12-03)", () => {
  async function afterKey(tagName: string, key: string, composing = false): Promise<boolean> {
    const handlers: Record<string, ((e: unknown) => void)[]> = {};
    const doc: { activeElement: El | null; addEventListener: (t: string, f: (e: unknown) => void) => void } = {
      activeElement: null,
      addEventListener: (t, f) => { (handlers[t] ??= []).push(f); },
    };
    const win: Record<string, unknown> = {};
    win.top = win;
    const run = new Function("window", "document", "location", "Element", "Document", GUARD_PAGE_LIMITS);
    run(win, doc, new URL("https://www.youtube.com/"), function Element() {}, function Document() {});
    const el: El = { tagName, blur: () => { if (doc.activeElement === el) doc.activeElement = null; } };
    doc.activeElement = el;
    for (const f of handlers.keydown ?? []) f({ key, isComposing: composing, target: el });
    expect(doc.activeElement).toBe(el); // the page gets the key first, with the box still focused
    await new Promise((r) => setTimeout(r, 10));
    return doc.activeElement === el;
  }
  it("Enter in a search box lets go of it, after the page has had the key", async () => {
    expect(await afterKey("INPUT", "Enter")).toBe(false);
  });
  it("other keys, a multi-line box and a key mid-composition keep focus", async () => {
    expect(await afterKey("INPUT", "a")).toBe(true);
    expect(await afterKey("TEXTAREA", "Enter")).toBe(true);
    expect(await afterKey("INPUT", "Enter", true)).toBe(true);
  });
});
