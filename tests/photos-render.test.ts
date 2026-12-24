/**
 * The Photos screen's row and the "Add from phone" sheet (David, 2026-11-29). Pure renders: no DOM.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs module without types
import * as R from "../public/panel-render.mjs";
import { qrSvg } from "../src/qr.js";

const pic = (id: string) => ({ id, type: "image" });

describe("the Photos screen", () => {
  it("has no add button of its own: adding is the header's + Add", () => {
    const html = R.renderPhotos([pic("0123456789abcdef")]);
    expect(html).not.toContain("data-phone-open");
    expect(html).not.toContain("Add from phone");
    expect(html).not.toContain("<button type=\"button\" class=\"btn\"");
    expect(R.renderPhotos([])).toContain("No photos yet.");
    expect(R.renderPhotos([])).not.toContain("<button");
  });

  it("puts an X on every photo that can be deleted, never on a video", () => {
    const html = R.renderPhotos([pic("0123456789abcdef"), { id: "fedcba9876543210", type: "video" }]);
    expect(html).toContain('data-photo-del="0123456789abcdef" aria-label="Delete this photo"');
    expect(html).not.toContain('data-photo-del="fedcba9876543210"');
  });

  it("asks before the X deletes, with the grid's own buttons and the photo shown", () => {
    const html = R.renderPhotoDelete({ item: pic("0123456789abcdef"), grid: true });
    expect(html).toContain("Delete this photo?");
    expect(html).toContain('data-photo-del="close"');
    expect(html).toContain('data-photo-del="commit"');
    expect(html).not.toContain("data-show=");
    expect(html).toContain('src="/thumb/0123456789abcdef"');
    expect(R.renderPhotoDelete({ item: pic("x\"><img src=y>"), grid: true })).not.toContain("<img src=y");
    // The slideshow's question is unchanged.
    expect(R.renderPhotoDelete({ item: pic("0123456789abcdef") })).toContain('data-show="delete-commit"');
  });

  it("draws only images with a well-formed id", () => {
    const html = R.renderPhotos([pic("0123456789abcdef"), pic("x\"><script>"), { id: "fedcba9876543210", type: "video" }, null]);
    expect(html.match(/data-photo=/g)).toHaveLength(1);
    expect(html).not.toContain("<script");
  });
});

describe("the QR code the wall shows", () => {
  it("takes the Pi's own code as it is", () => {
    const svg = qrSvg("http://192.168.1.50:8789");
    expect(R.safeQr(svg)).toBe(svg);
  });

  it("refuses anything else, so a bad reply can never put markup on the wall", () => {
    const good = qrSvg("http://192.168.1.50:8789");
    for (const bad of [
      good.replace("</svg>", "<script>alert(1)</script></svg>"),
      good.replace('fill="#000"', 'fill="#000" onload="x()"'),
      good.replace("<path", '<image href="http://evil.example/x.png"/><path'),
      `<img src=x onerror=alert(1)>`,
      "",
      null,
      42,
    ]) expect(R.safeQr(bad)).toBeNull();
  });
});

describe("the Add photos from a phone sheet", () => {
  const ready = { status: "ready", url: "http://192.168.1.50:8789", qr: qrSvg("http://192.168.1.50:8789") };

  it("has a title naming the job and Close only", () => {
    const html = R.renderPhoneUpload(ready);
    expect(html).toContain("<h2>Add photos from a phone</h2>");
    expect(html).toContain('data-phone="close">Close</button>');
    expect(html).not.toContain(">Back<");
    expect(html).not.toContain("btn-primary");
  });

  it("shows the code and the address it holds", () => {
    const html = R.renderPhoneUpload(ready);
    expect(html).toContain(ready.qr);
    expect(html).toContain("http://192.168.1.50:8789");
    expect(html).toContain("home Wi-Fi");
  });

  it("says plainly when it cannot show a code", () => {
    expect(R.renderPhoneUpload({ status: "loading" })).toContain("Getting the code ready...");
    expect(R.renderPhoneUpload({ status: "off" })).toContain("from a phone is not turned on");
    expect(R.renderPhoneUpload({ status: "nonet" })).toContain("Not on the Wi-Fi");
    expect(R.renderPhoneUpload({ status: "failed" })).toContain("try again in a minute");
    // A ready reply with a code that is not the Pi's shows the failure line, never the markup.
    const bad = R.renderPhoneUpload({ ...ready, qr: "<svg onload=x()></svg>" });
    expect(bad).toContain("try again in a minute");
    expect(bad).not.toContain("onload");
    for (const s of ["loading", "off", "nonet", "failed"]) expect(R.renderPhoneUpload({ status: s })).not.toContain("<svg");
  });

  it("shows the nav's Photos drawing above the code, so the sheet reads as being about photos (Q4)", async () => {
    const html = R.renderPhoneUpload(ready);
    const nav = (await import("node:fs")).readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
    expect(nav).toContain(`data-view="photos"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${R.PHOTO_GLYPH}"/>`);
    expect(html).toContain(`<svg class="phone-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="${R.PHOTO_GLYPH}"/></svg><div class="phone-qr">`);
  });

  it("frames portrait photos a quarter of the way down in the grid and the USB picker, where faces are (G8)", async () => {
    const css = (await import("node:fs")).readFileSync(new URL("../public/panel.css", import.meta.url), "utf8");
    for (const sel of [".photos img", ".usb-tile img"]) {
      const rule = css.split("\n").find((l) => l.startsWith(`${sel} {`) && l.includes("object-fit: cover"));
      expect(rule, sel).toContain("object-position: 50% 25%");
    }
  });

  it("escapes the address", () => {
    const html = R.renderPhoneUpload({ ...ready, url: 'http://x"><b>y' });
    expect(html).not.toContain('"><b>');
  });
});

const TZ = "America/Los_Angeles";
// Mon 2026-11-30 12:00 in Los Angeles.
const NOW = Date.parse("2026-11-30T20:00:00Z");
const at = (id: number, ms?: number, source?: string) => ({ id: id.toString(16).padStart(16, "0"), type: "image", source, ...(ms === undefined ? {} : { at: ms }) });
const day = (iso: string) => Date.parse(iso);

describe("the Photos screen is grouped by day, newest first (David, 2026-11-30)", () => {
  it("has no line of text above the grid, only an empty screen says anything", () => {
    const html = R.renderPhotos([at(1, NOW, "nas"), at(2, NOW, "upload")], { now: NOW, tz: TZ });
    expect(html).not.toContain("photos-note");
    expect(html).not.toContain("Touch one");
    expect(R.renderPhotos([], { now: NOW, tz: TZ })).toContain("No photos yet.");
  });

  it("tells a screen reader where each photo came from", () => {
    const html = R.renderPhotos([at(1, NOW, "nas"), at(2, NOW, "upload"), at(3, NOW, "usb"), at(4, NOW, "<script>")], { now: NOW, tz: TZ });
    expect(html).toContain('aria-label="Photo from the NAS"');
    expect(html).toContain('aria-label="Photo added from a phone"');
    expect(html).toContain('aria-label="Photo added from a USB stick"');
    expect(html.match(/aria-label="Photo from the NAS"/g)).toHaveLength(2); // an unknown source reads as the NAS
    expect(html).not.toContain("<script>");
  });

  it("heads each day: Today, Yesterday, then the date, with the year once it is not this year's", () => {
    const items = [
      at(1, day("2026-11-30T18:00:00Z")),
      at(2, day("2026-11-29T18:00:00Z")),
      at(3, day("2026-11-28T18:00:00Z")),
      at(4, day("2025-03-05T18:00:00Z")),
    ];
    const labels = R.photoGroups(items, NOW, TZ).map((g: { label: string }) => g.label);
    expect(labels).toEqual(["Today", "Yesterday", "Sat, Nov 28", "March 2025"]);
  });

  it("groups by age: days for the last 14 days, then weeks in this month, then one heading per month", () => {
    // NOW is Mon Nov 30 2026 in Los Angeles. The last 14 days are Nov 17 to Nov 30.
    const items = [
      at(1, day("2026-11-30T18:00:00Z")),
      at(2, day("2026-11-17T18:00:00Z")), // the 14th day: still a day
      at(3, day("2026-11-16T18:00:00Z")), // Mon: the week starting Sun Nov 15
      at(4, day("2026-11-15T18:00:00Z")), // Sun: the same week
      at(5, day("2026-11-14T18:00:00Z")), // Sat: the week starting Sun Nov 8
      at(6, day("2026-11-02T18:00:00Z")), // Mon: the week of Sun Nov 1
      at(7, day("2026-11-01T18:00:00Z")),
      at(8, day("2026-10-31T18:00:00Z")),
      at(9, day("2026-10-01T18:00:00Z")),
      at(10, day("2026-09-15T18:00:00Z")),
      at(11, day("2025-11-20T18:00:00Z")),
      at(12),
    ];
    const g = R.photoGroups(items, NOW, TZ);
    expect(g.map((x: { label: string }) => x.label)).toEqual([
      "Today", "Tue, Nov 17", "Week of Nov 15", "Week of Nov 8", "Week of Nov 1", "October 2026", "September 2026", "November 2025", "Date unknown",
    ]);
    expect(g.map((x: { items: unknown[] }) => x.items.length)).toEqual([1, 1, 2, 1, 2, 2, 1, 1, 1]);
  });

  it("starts a week on the wall's week start, and never before the 1st of the month", () => {
    const items = [at(1, day("2026-11-16T18:00:00Z")), at(2, day("2026-11-15T18:00:00Z")), at(3, day("2026-11-01T18:00:00Z"))];
    expect(R.photoGroups(items, NOW, TZ, "monday").map((x: { label: string }) => x.label)).toEqual([
      "Week of Nov 16", "Week of Nov 9", "Week of Nov 1",
    ]);
    // Sunday weeks: Nov 1 2026 is itself a Sunday, and Oct 26 would be before the month.
    expect(R.photoGroups([at(1, day("2026-11-03T18:00:00Z"))], NOW, TZ, "monday")[0].label).toBe("Week of Nov 2");
    expect(R.photoGroups([at(1, day("2026-11-01T18:00:00Z"))], NOW, TZ, "monday")[0].label).toBe("Week of Nov 1");
  });

  it("the grid uses the wall's week start for its week headings", () => {
    const html = R.renderPhotos([at(1, day("2026-11-15T18:00:00Z"))], { now: NOW, tz: TZ, weekStart: "monday" });
    expect(html).toContain("Week of Nov 9");
  });

  it("on the 1st of a month, last month becomes one heading after its last 14 days", () => {
    const dec1 = Date.parse("2026-12-01T20:00:00Z");
    const items = [at(1, day("2026-11-30T18:00:00Z")), at(2, day("2026-11-18T18:00:00Z")), at(3, day("2026-11-17T18:00:00Z")), at(4, day("2026-11-02T18:00:00Z"))];
    expect(R.photoGroups(items, dec1, TZ).map((x: { label: string }) => x.label)).toEqual([
      "Yesterday", "Wed, Nov 18", "November 2026",
    ]);
  });

  it("shows every photo of an old month under its one heading, paged like any other run", () => {
    const oct = Array.from({ length: 9 }, (_, k) => at(k + 1, day(`2026-10-${String(20 - k).padStart(2, "0")}T18:00:00Z`)));
    const html = R.renderPhotos(oct, { now: NOW, tz: TZ });
    expect(html.match(/<h3 class="photos-day">/g)).toHaveLength(1);
    expect(html).toContain("October 2026");
    expect(html.match(/data-photo=/g)).toHaveLength(9);
  });

  it("puts photos of one day under one heading, in the order given", () => {
    const g = R.photoGroups([at(1, day("2026-11-30T19:00:00Z")), at(2, day("2026-11-30T18:00:00Z")), at(3, day("2026-11-29T18:00:00Z"))], NOW, TZ);
    expect(g.map((x: { items: unknown[] }) => x.items.length)).toEqual([2, 1]);
    expect(g[0].items.map((i: { id: string }) => i.id)).toEqual(["0000000000000001", "0000000000000002"]);
  });

  it("decides the day in the household's time zone, not UTC", () => {
    // 11:30 PM on Nov 29 in Los Angeles is Nov 30 in UTC: it is Yesterday, not Today.
    const g = R.photoGroups([at(1, day("2026-11-30T07:30:00Z"))], NOW, TZ);
    expect(g[0].label).toBe("Yesterday");
  });

  it("puts a photo with no usable time under Date unknown, never a wrong day", () => {
    const g = R.photoGroups([at(1, NOW), at(2), at(3, 0), at(4, Number.NaN), { ...at(5), at: "yesterday" }], NOW, TZ);
    expect(g.map((x: { label: string }) => x.label)).toEqual(["Today", "Date unknown"]);
    expect(g[1].items).toHaveLength(4);
  });
});

describe("paging the grid (David, 2026-11-30: paged, never an endless scroll)", () => {
  // 4 to a row, a row 110 tall (100 and a 10 gap), a heading 20.
  const m = (capacity: number) => ({ cols: 4, capacity, tileH: 100, headH: 20, gap: 10 });
  const groups = (...sizes: number[]) => sizes.map((n, k) => ({ key: `d${k}`, label: `Day ${k}`, items: Array.from({ length: n }, (_, j) => at(k * 100 + j + 1)) }));
  const cost = (page: { items: unknown[] }[]) => page.reduce((t, g) => t + 20 + Math.ceil(g.items.length / 4) * 110, 0);

  it("is one page when nothing is measured yet", () => {
    expect(R.photoPages(groups(30), null)).toHaveLength(1);
    expect(R.photoPages(groups(30), { ...m(500), cols: 0 })).toHaveLength(1);
    expect(R.photoPages(groups(30), { ...m(500), capacity: Number.NaN })).toHaveLength(1);
    expect(R.photoPages([], m(500))).toEqual([]);
  });

  it("fills a page to what fits and goes on, repeating the heading", () => {
    // 260 fits the heading and two rows: 8 tiles.
    const pages = R.photoPages(groups(10), m(260));
    expect(pages.map((p: { items: unknown[] }[]) => p[0].items.length)).toEqual([8, 2]);
    expect(pages[0][0].cont).toBe(false);
    expect(pages[1][0].cont).toBe(true);
    expect(R.renderPhotos(groups(10)[0].items, { measure: m(260), page: 1, now: NOW, tz: TZ })).toContain("Date unknown (continued)");
  });

  it("never leaves a heading alone at the foot of a page", () => {
    // Day 0 uses 130 of 250; day 1's heading and first row need 130 more, so day 1 starts the next page.
    const pages = R.photoPages(groups(4, 3), m(250));
    expect(pages).toHaveLength(2);
    expect(pages[0]).toHaveLength(1);
    expect(pages[1][0].label).toBe("Day 1");
    // With 260 it fits on one page.
    expect(R.photoPages(groups(4, 3), m(260))).toHaveLength(1);
  });

  it("shows every photo once, in order, and no page is taller than the grid (many shapes)", () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let t = 0; t < 300; t++) {
      const sizes = Array.from({ length: 1 + rnd(6) }, () => 1 + rnd(40));
      const cap = 150 + rnd(900);
      const cols = 1 + rnd(8);
      const mm = { cols, capacity: cap, tileH: 100, headH: 20, gap: 10 };
      const pages = R.photoPages(groups(...sizes), mm);
      const seen = pages.flatMap((p: { items: { id: string }[] }[]) => p.flatMap((g) => g.items.map((i) => i.id)));
      expect(seen).toEqual(groups(...sizes).flatMap((g) => g.items.map((i) => i.id)));
      for (const p of pages) {
        // A row of short runs (same `band`) costs one heading and one row, however many runs share it.
        const seenBands = new Set<number>();
        const used = p.reduce((tt: number, g: { items: unknown[]; band?: number }) => {
          if (g.band) { if (seenBands.has(g.band)) return tt; seenBands.add(g.band); return tt + 20 + 110; }
          return tt + 20 + Math.ceil(g.items.length / cols) * 110;
        }, 0);
        for (const b of seenBands) {
          const run = p.filter((g: { band?: number }) => g.band === b);
          expect(run.reduce((n: number, g: { items: unknown[] }) => n + g.items.length, 0)).toBeLessThanOrEqual(cols);
        }
        // Only a page of a single heading and row may be taller than the grid (a grid too small for one row).
        expect(used <= cap || seenBands.size + p.filter((g: { band?: number }) => !g.band).length === 1 && (p[0].band || Math.ceil(p[0].items.length / cols) === 1)).toBe(true);
      }
    }
    expect(cost([{ items: new Array(4) }])).toBe(130);
  });

  it("puts short runs side by side in one row while the row has room (rubric row 11)", () => {
    // 4 to a row: days of 1, 2 and 1 share one row; a day of 3 next does not fit beside them and starts a row.
    const pages = R.photoPages(groups(1, 2, 1, 3), m(500));
    expect(pages).toHaveLength(1);
    const bands = pages[0].map((g: { band?: number }) => g.band);
    expect(bands[0]).toBe(bands[1]);
    expect(bands[1]).toBe(bands[2]);
    expect(bands[3]).not.toBe(bands[2]);
    // Two rows of one heading each: 2 x (20 + 110) = 260 fits; 259 does not.
    expect(R.photoPages(groups(1, 2, 1, 3), m(260))).toHaveLength(1);
    expect(R.photoPages(groups(1, 2, 1, 3), m(259))).toHaveLength(2);
    // A day of more than a row never shares one.
    const big = R.photoPages(groups(1, 6, 1), m(900))[0];
    expect(big[1].band).toBeUndefined();
    expect(big[0].band).not.toBe(big[2].band);
  });

  it("draws a shared row as runs spanning their photos, each under its own heading", () => {
    const items = [at(1, NOW), at(2, NOW - 86_400_000), at(3, NOW - 86_400_000)];
    const html = R.renderPhotos(items, { measure: m(500), now: NOW, tz: TZ });
    expect(html).toContain('class="photos-band" style="grid-template-columns:repeat(4,minmax(0,1fr))"');
    expect(html).toContain('style="grid-column:span 1"><h3 class="photos-day">Today</h3>');
    expect(html).toContain('style="grid-column:span 2"><h3 class="photos-day">Yesterday</h3>');
    // Not measured yet: plain runs, no shared row.
    expect(R.renderPhotos(items, { now: NOW, tz: TZ })).not.toContain("photos-band");
  });

  it("leaves the bottom-right place empty for the holiday scene, and only there (David, 2026-12-08)", () => {
    // 260 fits the heading and two rows; the scene reaches 60 up and one tile in from the right.
    const corner = { h: 60, n: 1 };
    const pages = R.photoPages(groups(10), { ...m(260), corner });
    expect(pages.map((p: { items: unknown[] }[]) => p[0].items.length)).toEqual([7, 3]);
    // A page whose grid ends above the scene's strip loses nothing: 400 leaves 140 under two rows.
    expect(R.photoPages(groups(8), { ...m(400), corner }).map((p: { items: unknown[] }[]) => p[0].items.length)).toEqual([8]);
    // A full row of short runs at the foot makes room too: days of 2 and 2 share the last row of 4 only without the scene.
    const short = R.photoPages(groups(4, 2, 2), { ...m(260), corner });
    expect(short[0].map((g: { items: unknown[] }) => g.items.length)).toEqual([4, 2]);
    expect(R.photoPages(groups(4, 2, 2), m(260))).toHaveLength(1);
    // No scene, or a scene as wide as the grid, changes nothing.
    expect(R.photoPages(groups(10), { ...m(260), corner: null })).toEqual(R.photoPages(groups(10), m(260)));
    expect(R.photoPages(groups(10), { ...m(260), corner: { h: 60, n: 4 } })).toEqual(R.photoPages(groups(10), m(260)));
  });

  it("never puts a photo under the scene, and shows every photo once in order (many shapes)", () => {
    let seed = 11;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let t = 0; t < 400; t++) {
      const sizes = Array.from({ length: 1 + rnd(6) }, () => 1 + rnd(30));
      const cols = 2 + rnd(7);
      const cap = 150 + rnd(900);
      const corner = { h: 20 + rnd(90), n: 1 + rnd(cols - 1) };
      const pages = R.photoPages(groups(...sizes), { cols, capacity: cap, tileH: 100, headH: 20, gap: 10, corner });
      const seen = pages.flatMap((p: { items: { id: string }[] }[]) => p.flatMap((g) => g.items.map((i) => i.id)));
      expect(seen).toEqual(groups(...sizes).flatMap((g) => g.items.map((i) => i.id)));
      for (const p of pages) {
        // Walk the page as the grid lays it out: each run (or shared row) under its heading.
        let y = 0;
        const done = new Set<number>();
        for (const g of p as { items: unknown[]; band?: number }[]) {
          if (g.band) {
            if (done.has(g.band)) continue;
            done.add(g.band);
            const inRow = (p as { items: unknown[]; band?: number }[]).filter((x) => x.band === g.band).reduce((k, x) => k + x.items.length, 0);
            y += 20 + 110;
            if (y - 10 > cap - corner.h) expect(inRow).toBeLessThanOrEqual(cols - corner.n);
            continue;
          }
          const rows = Math.ceil(g.items.length / cols);
          y += 20 + rows * 110;
          const last = g.items.length - (rows - 1) * cols;
          if (y - 10 > cap - corner.h) expect(last).toBeLessThanOrEqual(cols - corner.n);
        }
      }
    }
  });

  it("shows the page asked for, and keeps a page that is out of range inside the pages there are", () => {
    const items = Array.from({ length: 10 }, (_, j) => at(j + 1, NOW));
    const ids = (html: string) => [...html.matchAll(/data-photo="([0-9a-f]{16})"/g)].map((x) => parseInt(x[1], 16));
    expect(ids(R.renderPhotos(items, { measure: m(260), page: 0, now: NOW, tz: TZ }))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(ids(R.renderPhotos(items, { measure: m(260), page: 1, now: NOW, tz: TZ }))).toEqual([9, 10]);
    expect(ids(R.renderPhotos(items, { measure: m(260), page: 9, now: NOW, tz: TZ }))).toEqual([9, 10]);
    expect(ids(R.renderPhotos(items, { measure: m(260), page: -3, now: NOW, tz: TZ }))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});

describe("the long list (David, 2026-12-18: endless scroll instead of pages)", () => {
  const m = (capacity: number) => ({ cols: 4, capacity, tileH: 100, headH: 20, gap: 10 });
  const items = Array.from({ length: 30 }, (_, j) => at(j + 1, NOW - j * 1000));
  const ids = (html: string) => [...html.matchAll(/data-photo="([0-9a-f]{16})"/g)].map((x) => parseInt(x[1], 16));
  it("draws the newest `limit` photos, uncut by pages, then says more are coming", () => {
    const html = R.renderPhotos(items, { measure: m(260), limit: 12, now: NOW, tz: TZ });
    expect(ids(html)).toEqual(Array.from({ length: 12 }, (_, j) => j + 1));
    expect(html).not.toContain("(continued)");
    expect(html).toContain("data-photos-more");
  });
  it("ends with room for the corner scene, and no Loading line, once everything is drawn", () => {
    const html = R.renderPhotos(items, { measure: m(260), limit: 30, now: NOW, tz: TZ });
    expect(ids(html)).toHaveLength(30);
    expect(html).not.toContain("data-photos-more");
    expect(html).toContain("photos-end");
    expect(ids(R.renderPhotos(items, { measure: m(260), limit: 99, now: NOW, tz: TZ }))).toHaveLength(30);
  });
  it("keeps no corner empty in the middle of the list", () => {
    const corner = { h: 60, n: 2 };
    const a = R.renderPhotos(items, { measure: { ...m(260), corner }, limit: 30, now: NOW, tz: TZ });
    const b = R.renderPhotos(items, { measure: m(260), limit: 30, now: NOW, tz: TZ });
    expect(a).toBe(b);
  });
});

describe("the sheet names the Wi-Fi to join", () => {
  const ready = { status: "ready", url: "http://192.168.1.50:8789", qr: qrSvg("http://192.168.1.50:8789") };

  it("names the network when the Pi knows it, escaped", () => {
    expect(R.renderPhoneUpload({ ...ready, wifi: "Home Net" })).toContain('On a phone on the <span class="phone-wifi">Home Net</span> Wi-Fi');
    const html = R.renderPhoneUpload({ ...ready, wifi: '<img src=x onerror=1>' });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("says the home Wi-Fi otherwise", () => {
    for (const wifi of [null, undefined, "", 42]) expect(R.renderPhoneUpload({ ...ready, wifi })).toContain("On a phone on the home Wi-Fi");
  });

  it("uses the phone's word for its button", () => {
    expect(R.renderPhoneUpload(ready)).toContain("then tap Upload.");
  });
});

describe("a touch in the slideshow (David, 2026-11-29)", () => {
  it("holds a touched or swiped-to photo 20 seconds", () => {
    expect(R.PHOTO_HOLD_MS).toBe(20000);
  });

  it("reads a sideways swipe as next or previous, like the calendar's weeks", () => {
    expect(R.showGesture(-200, 10)).toBe("next"); // right to left: the next photo
    expect(R.showGesture(200, -10)).toBe("prev");
    expect(R.showGesture(-80, 0)).toBe("next");
  });

  it("reads anything else as a tap: a short move, an up-and-down drag, a diagonal", () => {
    for (const [dx, dy] of [[0, 0], [5, 4], [-79, 0], [30, 300], [-120, 100]]) expect(R.showGesture(dx, dy), `${dx},${dy}`).toBe("tap");
  });
});

describe("the slideshow lets a swipe reach the page", () => {
  // Found in Chrome 2026-11-29: without these the browser took a drag for a pan or an image drag, sent
  // pointercancel, and a swipe never ended. jsdom has neither behaviour, so the wiring checks cannot see it;
  // this pins the two rules, and a real-browser run proves the swipe (see the build log).
  it("tells the browser the slideshow handles touches itself, and its pictures cannot be dragged", async () => {
    const css = (await import("node:fs")).readFileSync("public/style.css", "utf8");
    expect(css).toMatch(/#stage\s*\{[^}]*touch-action:\s*none/);
    expect(css).toMatch(/\.layer img, \.layer video\s*\{[^}]*-webkit-user-drag:\s*none[^}]*pointer-events:\s*none/);
  });
});

describe("the Add photos step (+ Add on Photos)", () => {
  it("names the two ways, with Close and no main action", () => {
    const html = R.renderPhotosAdd({ phone: true, usb: true });
    expect(html).toContain("<h2>Add photos</h2>");
    expect(html).toContain('data-photos-add="phone">From a phone</button>');
    expect(html).toContain('data-photos-add="usb">From a USB stick</button>');
    expect(html.indexOf("From a phone")).toBeLessThan(html.indexOf("From a USB stick"));
    expect(html).toContain('data-photos-add="close">Close</button>');
    expect(html).not.toContain("btn-primary");
  });

  it("shows only the ways the Pi has on, and nothing when there is none", () => {
    expect(R.renderPhotosAdd({ phone: true, usb: false })).not.toContain("USB");
    expect(R.renderPhotosAdd({ phone: false, usb: true })).not.toContain("From a phone");
    expect(R.renderPhotosAdd({ phone: false, usb: false })).toBe("");
    expect(R.renderPhotosAdd(null)).toBe("");
    // Only a real true counts: a string or a number from a bad answer is off.
    expect(R.renderPhotosAdd({ phone: "true", usb: 1 })).toBe("");
  });
});

describe("Back on the phone sheet", () => {
  const ready = { status: "ready", url: "http://192.168.1.50:8789", qr: qrSvg("http://192.168.1.50:8789") };
  it("has Back only when it was opened from the Add photos step, and Close always", () => {
    expect(R.renderPhoneUpload({ ...ready, back: true })).toContain('data-phone="back">Back</button>');
    expect(R.renderPhoneUpload(ready)).not.toContain('data-phone="back"');
    expect(R.renderPhoneUpload({ ...ready, back: "yes" })).not.toContain('data-phone="back"');
    expect(R.renderPhoneUpload({ ...ready, back: true })).toContain('data-phone="close">Close</button>');
  });
});

describe("which photos can be deleted from the wall", () => {
  it("any image (David, 2026-11-30), whatever its source; never a video or nothing", () => {
    expect(R.canDeletePhoto({ type: "image", source: "upload" })).toBe(true);
    expect(R.canDeletePhoto({ type: "image", source: "usb" })).toBe(true);
    expect(R.canDeletePhoto({ type: "image", source: "nas" })).toBe(true);
    expect(R.canDeletePhoto({ type: "image" })).toBe(true);
    expect(R.canDeletePhoto({ type: "video", source: "upload" })).toBe(false);
    expect(R.canDeletePhoto({ type: "video", source: "nas" })).toBe(false);
    expect(R.canDeletePhoto(null)).toBe(false);
  });
});

describe("a held photo has no bar", () => {
  it("the bar is gone: a tap leaves and a long press asks (David, 2026-11-30)", () => {
    expect((R as Record<string, unknown>).renderShowBar).toBeUndefined();
    expect(R.LONG_PRESS_MS).toBe(600);
    expect(R.LONG_PRESS_SLOP).toBe(12);
  });
});

describe("Delete this photo?", () => {
  const NOW = Date.UTC(2026, 10, 30, 20, 0);
  const TZ = "America/Los_Angeles";
  it("names the photo by its day, says it is removed from the wall, and has Cancel and one main action", () => {
    const html = R.renderPhotoDelete({ item: { source: "upload", at: NOW - 3600e3 }, now: NOW, tz: TZ });
    expect(html).toContain("<h2>Delete this photo?</h2>");
    expect(html).toContain("From today. It is removed from the slideshow.");
    expect(html).toContain('data-show="close">Cancel</button>');
    expect(html).not.toContain(">Close<");
    expect(html.match(/data-show="delete-commit"/g)).toHaveLength(1);
    expect(html).toContain("btn-danger");
    expect(html).not.toContain("banner");
  });
  it("is the same question for every photo: where it came from, and how the back end deals with it, never show (David, 2026-11-30)", () => {
    const strip = (src: string | undefined): string => R.renderPhotoDelete({ item: { source: src, at: NOW - 3 * 86400e3 }, now: NOW, tz: TZ });
    const nas = strip("nas");
    expect(nas).toContain("From Fri, Nov 27. It is removed from the slideshow.");
    expect(strip("upload")).toBe(nas);
    expect(strip("usb")).toBe(nas);
    expect(strip(undefined)).toBe(nas);
    for (const word of ["NAS", "phone", "USB", "stick", "original", "for good", "hidden"]) expect(nas).not.toContain(word);
  });
  it("says Yesterday in lower case and an older day by its date", () => {
    expect(R.renderPhotoDelete({ item: { source: "upload", at: NOW - 86400e3 }, now: NOW, tz: TZ })).toContain("From yesterday.");
  });
  it("names no day when the date is missing", () => {
    const html = R.renderPhotoDelete({ item: { source: "upload" }, now: NOW, tz: TZ });
    expect(html).toContain('<p class="sheet-note">It is removed from the slideshow.</p>');
    expect(html).not.toContain("Date unknown");
  });
  it("reads Deleting... and is off while the request is out, and one plain sentence on a failure", () => {
    const busy = R.renderPhotoDelete({ item: { source: "upload" }, busy: true });
    expect(busy).toContain("Deleting...");
    expect(busy).toMatch(/data-show="delete-commit" disabled/);
    expect(R.renderPhotoDelete({ item: { source: "upload" } })).not.toMatch(/delete-commit"[^>]*disabled/);
    const bad = R.renderPhotoDelete({ item: { source: "upload" }, error: true });
    expect(bad).toContain("Couldn't delete the photo. Try again.");
    expect(bad).not.toMatch(/error|Error|failed|HTTP/);
  });
});

describe("the USB picker's tiles (rubric tracker row 21)", () => {
  const K = (i: number) => i.toString(16).padStart(16, "0");
  const u = { status: "ready", stick: K(1), photos: [{ id: K(2), at: Date.UTC(2024, 5, 1) }], picked: [], page: 0 };
  it("each tile starts with the loading look and its words come from the stylesheet (fails if a tile were a plain grey square again)", () => {
    expect(R.renderUsbImport(u)).toContain('class="usb-tile usb-loading"');
    const css = readFileSync("public/panel.css", "utf8");
    expect(css).toContain('.usb-tile.usb-loading::before { content: "Loading…"; }');
    expect(css).toContain('.usb-tile.usb-nopreview::before { content: "No preview"; }');
    // The words sit under the picture: the picture is never hidden, so a re-draw does not flash Loading.
    expect(css).toContain(".usb-tile img { position: relative; }");
    expect(css).not.toMatch(/usb-loading img[^{]*\{[^}]*opacity/);
  });
});
