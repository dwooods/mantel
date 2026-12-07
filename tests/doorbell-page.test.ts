/**
 * The doorbell on the wall page (public/panel-render.mjs; David, 2026-12-06). Properties: a ring shows once and for two
 * minutes; the doorbell's name is escaped; the picture shows only when the service says it is ready; the Settings lines
 * show only where the service is installed; the setting saves.
 */
import { describe, expect, it } from "vitest";
import { applyPatch, DEFAULTS } from "../src/settings.js";
// @ts-expect-error - plain browser module, no types
import * as R from "../public/panel-render.mjs";

const NOW = 1_765_000_000_000;
const answer = (ding: Record<string, unknown> | null, state = "ok") => ({ state, ding });
const ring = (extra: Record<string, unknown> = {}) => ({ id: "0123456789abcdef", at: NOW - 5_000, name: "Front Door", picture: "waiting", ...extra });

describe("which ring shows", () => {
  it("shows a new ring", () => {
    expect(R.dingToShow(answer(ring()), null, NOW)).toMatchObject({ id: "0123456789abcdef", name: "Front Door", picture: "waiting" });
  });
  it("shows a ring once: not again after Close", () => {
    expect(R.dingToShow(answer(ring()), "0123456789abcdef", NOW)).toBeNull();
  });
  it("does not show a ring older than two minutes (a page loaded later)", () => {
    expect(R.dingToShow(answer(ring({ at: NOW - R.DING_SHOW_MS - 1 })), null, NOW)).toBeNull();
    expect(R.dingToShow(answer(ring({ at: NOW - R.DING_SHOW_MS + 1_000 })), null, NOW)).not.toBeNull();
  });
  it("ignores anything malformed", () => {
    expect(R.dingToShow(null, null, NOW)).toBeNull();
    expect(R.dingToShow(answer(null), null, NOW)).toBeNull();
    expect(R.dingToShow(answer(ring({ id: "../../x" })), null, NOW)).toBeNull();
    expect(R.dingToShow(answer(ring({ at: "soon" })), null, NOW)).toBeNull();
    expect(R.dingToShow(answer(ring({ picture: "<b>" })), null, NOW).picture).toBe("waiting");
  });
  it("stays up two minutes from the ring", () => {
    expect(R.dingStillUp(ring(), NOW)).toBe(true);
    expect(R.dingStillUp(ring({ at: NOW - R.DING_SHOW_MS }), NOW)).toBe(false);
  });
});

describe("the sheet", () => {
  it("names the doorbell and the time, with Close and no main action", () => {
    const html = R.renderDoorbell(ring({ at: Date.UTC(2026, 11, 6, 22, 12) }), "America/Chicago", "http://127.0.0.1:8790/ding/0123456789abcdef.jpg") as string;
    expect(html).toContain("Someone's at the door");
    expect(html).toContain("Front Door · 4:12 PM");
    expect(html).toContain('data-ding="close"');
    expect(html).not.toContain("btn-primary");
    expect(html).toContain("Getting the picture");
    expect(html).not.toContain("<img");
  });
  it("shows the picture only when it is ready, and says so when there is none", () => {
    const url = "http://127.0.0.1:8790/ding/0123456789abcdef.jpg";
    expect(R.renderDoorbell(ring({ picture: "ready" }), "UTC", url)).toContain(`<img src="${url}"`);
    const none = R.renderDoorbell(ring({ picture: "none" }), "UTC", url) as string;
    expect(none).toContain("No picture from the doorbell.");
    expect(none).not.toContain("<img");
  });
  it("escapes the doorbell's name (family text)", () => {
    const html = R.renderDoorbell(ring({ name: '<img src=x onerror="alert(1)">' }), "UTC", "u") as string;
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img");
  });
});

describe("Settings", () => {
  const base = { week: {}, photos: 0, persistent: true, readingNow: false, wifi: null };
  it("has a Doorbell line and switch only where the service answered", () => {
    const without = R.renderSettings(DEFAULTS, { ...base, doorbell: null }, "sections") as string;
    expect(without).not.toContain("Doorbell");
    expect(R.renderSettings(DEFAULTS, { ...base, doorbell: null }, "display")).not.toContain("Doorbell");
    const withIt = R.renderSettings(DEFAULTS, { ...base, doorbell: answer(null) }, "sections") as string;
    expect(withIt).toContain('data-set="doorbell"');
    expect(R.renderSettings(DEFAULTS, { ...base, doorbell: answer(null, "signed_out") }, "display")).toContain("Signed out: sign in again on the Pi");
  });
  it("says each state in words", () => {
    expect(R.doorbellStatus(answer(null, "ok"))).toBe("Working");
    expect(R.doorbellStatus(answer(null, "not_set_up"))).toBe("Not set up");
    expect(R.doorbellStatus(answer(null, "unavailable"))).toBe("Can't reach Ring right now");
    expect(R.doorbellStatus(answer(null, "<script>"))).toBe("Not set up");
  });
  it("says when ring alerts are off, unless the sign-in needs doing first", () => {
    const off = (state: string) => ({ ...answer(null, state), alerts: "off" });
    expect(R.doorbellStatus(off("ok"))).toBe("Not getting rings: check the Ring browser on the Pi");
    expect(R.doorbellStatus(off("unavailable"))).toBe("Not getting rings: check the Ring browser on the Pi");
    expect(R.doorbellStatus(off("signed_out"))).toBe("Signed out: sign in again on the Pi");
    expect(R.doorbellStatus({ ...answer(null, "ok"), alerts: "on" })).toBe("Working");
  });
  it("the Doorbell switch saves, and nothing but true or false", () => {
    expect(DEFAULTS.doorbell).toBe(true);
    const off = applyPatch(DEFAULTS, { doorbell: false });
    expect(off.ok && off.settings.doorbell).toBe(false);
    expect(applyPatch(DEFAULTS, { doorbell: "no" }).ok).toBe(false);
  });
});

describe("the doorbell chime (David, 2026-12-07)", () => {
  const base = { week: {}, photos: 0, persistent: true, readingNow: false, wifi: null };
  it("has its own switch, on by default, shown only where the service answered, saving only true or false", () => {
    expect(DEFAULTS.doorbellSound).toBe(true);
    const off = applyPatch(DEFAULTS, { doorbellSound: false });
    expect(off.ok && off.settings.doorbellSound).toBe(false);
    expect(off.ok && off.settings.doorbell).toBe(true);
    expect(applyPatch(DEFAULTS, { doorbellSound: 1 }).ok).toBe(false);
    expect(R.renderSettings(DEFAULTS, { ...base, doorbell: answer(null) }, "sections")).toContain('data-set="doorbellSound"');
    expect(R.renderSettings(DEFAULTS, { ...base, doorbell: null }, "sections")).not.toContain("doorbellSound");
  });
  it("chimes only when both the popup and the sound are on", () => {
    expect(R.chimeOn(DEFAULTS)).toBe(true);
    expect(R.chimeOn({ ...DEFAULTS, doorbellSound: false })).toBe(false);
    expect(R.chimeOn({ ...DEFAULTS, doorbell: false })).toBe(false);
    expect(R.chimeOn(null)).toBe(false);
  });
  it("is two falling notes, the second after the first", () => {
    expect(R.CHIME).toHaveLength(2);
    expect(R.CHIME[1].at).toBeGreaterThan(R.CHIME[0].at);
    expect(R.CHIME[1].hz).toBeLessThan(R.CHIME[0].hz);
  });
});
