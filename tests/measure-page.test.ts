/**
 * Measuring the wall (2026-11-20): the page's recorder. While the Pi says measuring is on, it records
 * the time between frames while a swipe, tap or key is being answered, the browser's own tap-to-screen
 * times (Event Timing) and freezes (long animation frames), and sends them every ten seconds. Numbers
 * and fixed names only. Off, it records and sends nothing.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error - plain browser module, no types
import { createRecorder } from "../public/measure.mjs";

function harness() {
  let t = 0;
  let frame: ((ts: number) => void) | null = null;
  const posted: any[] = [];
  const observers: Record<string, (entries: any[]) => void> = {};
  const rec = createRecorder({
    now: () => t,
    raf: (cb: (ts: number) => void) => { frame = cb; },
    post: async (b: unknown) => { posted.push(b); },
    observe: (type: string, cb: (entries: any[]) => void) => { observers[type] = cb; return true; },
    view: () => "calendar",
  });
  /** Runs frames every `step` ms until `until`. */
  const frames = (until: number, step = 16.7) => {
    while (frame && t < until) {
      t += step;
      const cb = frame;
      frame = null;
      cb(t);
    }
  };
  return { rec, posted, observers, frames, at: (ms: number) => { t = ms; }, get t() { return t; } };
}

describe("frames while a swipe or tap is answered", () => {
  it("a drag over 30 px is a swipe; the gaps between frames are kept until a second after the last input", async () => {
    const h = harness();
    h.rec.pointerDown(100, 100);
    h.rec.pointerMove(160, 102);
    h.frames(200);
    h.rec.pointerUp();
    h.frames(5000, 16.7);
    await h.rec.flush();
    expect(h.posted).toHaveLength(1);
    const g = h.posted[0].frames;
    expect(g).toHaveLength(1);
    expect(g[0].k).toBe("swipe");
    expect(g[0].d.every((d: number) => Math.abs(d - 16.7) < 0.01)).toBe(true);
    // From the first frame to a second after the pointer went up, and no further.
    expect(g[0].d.length).toBeGreaterThan(65);
    expect(g[0].d.length).toBeLessThan(75);
  });

  it("a small movement is a tap, and a slow frame shows as a long gap", async () => {
    const h = harness();
    h.rec.pointerDown(100, 100);
    h.rec.pointerMove(104, 101);
    h.rec.pointerUp();
    h.frames(100);
    h.frames(250, 120);
    h.frames(5000);
    await h.rec.flush();
    const g = h.posted[0].frames[0];
    expect(g.k).toBe("tap");
    expect(Math.max(...g.d)).toBeGreaterThanOrEqual(120);
  });

  it("a flush clears the frames it sent: a second flush with no new input sends nothing", async () => {
    const h = harness();
    h.rec.pointerDown(0, 0);
    h.rec.pointerUp();
    h.frames(5000);
    await h.rec.flush();
    await h.rec.flush();
    expect(h.posted).toHaveLength(1);
  });

  it("with no input, no frames are recorded and nothing is sent", async () => {
    const h = harness();
    h.frames(5000);
    await h.rec.flush();
    expect(h.posted).toEqual([]);
  });
});

describe("the browser's own timings", () => {
  it("keeps tap-to-screen times and freezes as numbers, never anything else from the entry", async () => {
    const h = harness();
    h.observers["event"]!([{ name: "click", duration: 48, target: { textContent: "Dentist" } }, { name: "pointerdown", duration: 40 }]);
    h.observers["long-animation-frame"]!([{ duration: 230, blockingDuration: 180, scripts: [{ sourceURL: "x" }] }]);
    await h.rec.flush();
    expect(h.posted).toEqual([{ v: 1, view: "calendar", frames: [], events: [{ n: "click", d: 48 }, { n: "pointerdown", d: 40 }], loaf: [{ d: 230, b: 180 }] }]);
    expect(JSON.stringify(h.posted)).not.toContain("Dentist");
  });

  it("a flush clears what it sent, and keeps lists bounded between flushes", async () => {
    const h = harness();
    h.observers["event"]!(Array.from({ length: 2000 }, () => ({ name: "click", duration: 20 })));
    await h.rec.flush();
    expect(h.posted[0].events.length).toBe(500);
    await h.rec.flush();
    expect(h.posted).toHaveLength(1);
  });
});
