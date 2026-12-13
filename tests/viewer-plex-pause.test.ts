/**
 * Plex Web's own player can loop on a first play, pausing and playing the video dozens of times a second (found at
 * the wall, 2026-12-13). The guard's page-limits script swallows the page's own pauses once they come 4 in 3 seconds
 * with no touch, and always lets a pause near a real touch or key through. This runs the script against a fake page
 * with a fake clock; real media elements are checked in Chromium by scripts/plex-pause-chrome.mjs.
 */
import { describe, expect, it } from "vitest";
import { GUARD_PAGE_LIMITS } from "../src/viewer-guard.js";

function plexPage(url = "https://app.plex.tv/desktop/", top = true) {
  let now = 1_000_000;
  const handlers: Record<string, ((e: { isTrusted: boolean }) => void)[]> = {};
  const doc = { addEventListener: (t: string, f: (e: { isTrusted: boolean }) => void) => { (handlers[t] ??= []).push(f); } };
  const win: Record<string, unknown> = {};
  win.top = top ? win : {};
  let paused = 0;
  class HTMLMediaElement { tagName = "VIDEO"; pause() { paused++; } }
  const clock = { now: () => now };
  const run = new Function("window", "document", "location", "Element", "Document", "HTMLMediaElement", "Date", GUARD_PAGE_LIMITS);
  run(win, doc, new URL(url), function Element() {}, function Document() {}, HTMLMediaElement, clock);
  const video = new HTMLMediaElement();
  return {
    video,
    audio: Object.assign(new HTMLMediaElement(), { tagName: "AUDIO" }),
    get paused() { return paused; },
    wait: (ms: number) => { now += ms; },
    touch: (trusted = true) => { for (const f of handlers.pointerdown ?? []) f({ isTrusted: trusted }); },
  };
}

/** The page pauses the video `n` times, `gap` ms apart; returns how many pauses reached the real element. */
function loop(p: ReturnType<typeof plexPage>, n: number, gap = 50, el = p.video): number {
  const before = p.paused;
  for (let i = 0; i < n; i++) { el.pause(); p.wait(gap); }
  return p.paused - before;
}

describe("Plex's own pause loop is broken", () => {
  it("a loop of the page's own pauses gets 3 through, then none", () => {
    expect(loop(plexPage(), 50)).toBe(3);
  });
  it("on the NAS's own copy (port 32400) too", () => {
    expect(loop(plexPage("http://192.168.1.50:32400/web/index.html"), 50)).toBe(3);
  });
  it("pauses come through again once the page has been quiet for 3 seconds", () => {
    const p = plexPage();
    loop(p, 20);
    p.wait(3100);
    expect(loop(p, 1)).toBe(1);
  });
  it("slow, separate pauses always go through", () => {
    expect(loop(plexPage(), 10, 1100)).toBe(10);
  });
  it("the family's own Pause goes through, even mid-loop", () => {
    const p = plexPage();
    loop(p, 20);
    p.touch();
    expect(loop(p, 1)).toBe(1);
  });
  it("a touch the page made up (not trusted) does not count", () => {
    const p = plexPage();
    loop(p, 20);
    p.touch(false);
    expect(loop(p, 1)).toBe(0);
  });
  it("audio, other sites and frames are left alone", () => {
    const p = plexPage();
    expect(loop(p, 50, 50, p.audio)).toBe(50);
    expect(loop(plexPage("https://www.youtube.com/watch"), 50)).toBe(50);
    expect(loop(plexPage("https://app.plex.tv.example.com/desktop/"), 50)).toBe(50);
    expect(loop(plexPage("https://app.plex.tv/desktop/", false), 50)).toBe(50);
  });
});
