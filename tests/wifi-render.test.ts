import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module shared with the browser
import * as R from "../public/panel-render.mjs";

const net = (ssid: string, signal: number, extra: Record<string, boolean> = {}) => ({ ssid, signal, secure: true, enterprise: false, current: false, ...extra });
const listed = (networks: unknown[], current: string | null = "Example Home") => ({ ...R.newWifi(current), ...R.wifiResults({ ok: true, networks }) });

describe("the Wi-Fi sheet", () => {
  it("lists networks with their names escaped, the one in use and enterprise ones not tappable", () => {
    const w = listed([net("<b>Guest</b>", 80), net("Example Home", 61, { current: true }), net("Example Office", 50, { enterprise: true }), net("Cafe", 20, { secure: false })]);
    const html = R.renderWifi(w);
    expect(html).toContain("&lt;b&gt;Guest&lt;/b&gt;");
    expect(html).not.toContain("<b>Guest");
    expect(html).toMatch(/data-wifi-pick="1" aria-disabled="true">.*On now/);
    expect(html).toMatch(/data-wifi-pick="2" aria-disabled="true">.*Can't join from the wall/);
    expect(html).toMatch(/Cafe<\/span><span class="wifi-meta">Open · Weak/);
    expect(html).toContain("Now on Example Home.");
  });

  it("marks a saved network Saved, and it joins with no password typed", () => {
    const w = listed([net("Example Saved", 70, { saved: true }), net("Example New", 60)]);
    expect(w.networks[0].saved).toBe(true);
    const html = R.renderWifi(w);
    expect(html).toMatch(/Example Saved<\/span><span class="wifi-meta">Saved · Strong/);
    expect(html).toMatch(/Example New<\/span><span class="wifi-meta">Password · Good/);
    expect(R.wifiCanJoin({ ...w, pick: w.networks[0], text: "" })).toBe(true);
    expect(R.wifiCanJoin({ ...w, pick: w.networks[1], text: "" })).toBe(false);
  });

  it("shows six networks a page with ‹ Page 1 of 2 ›", () => {
    const w = listed(Array.from({ length: 8 }, (_v, i) => net(`Net ${i}`, 90 - i)));
    const html = R.renderWifi(w);
    expect(html.match(/data-wifi-pick=/g)).toHaveLength(6);
    expect(html).toContain("Page 1 of 2");
    const p2 = R.renderWifi({ ...w, page: 1 });
    expect(p2.match(/data-wifi-pick=/g)).toHaveLength(2);
    expect(p2).toContain('data-wifi-pick="7"');
  });

  it("shows the password as dots unless Show is On, never in an attribute, and Join only for a usable one", () => {
    const pick = net("Example Guest", 80);
    const typed = { ...R.newWifi("Example Home"), step: "password", pick, text: "secret&1" };
    const hidden = R.renderWifi(typed);
    expect(hidden).not.toContain("secret");
    expect(hidden).toContain("•".repeat(8));
    expect(hidden).toMatch(/data-wifi="join">Join/);
    const shown = R.renderWifi({ ...typed, show: true });
    expect(shown).toContain("secret&amp;1");
    expect(shown).not.toMatch(/="[^"]*secret/);
    expect(R.renderWifi({ ...typed, text: "short" })).toMatch(/data-wifi="join" disabled>Join/);
    expect(R.wifiCanJoin({ ...typed, text: "z".repeat(64) })).toBe(false);
    expect(R.wifiCanJoin({ ...typed, text: "a".repeat(63) })).toBe(true);
    expect(R.wifiCanJoin({ ...typed, text: "ab".repeat(32) })).toBe(true);
  });

  it("can type every printable character a WPA password may hold, letters page plus symbols page", () => {
    const base = { ...R.newWifi("Example Home"), step: "password", pick: net("Example Guest", 80) };
    const keys = (html: string) => [...html.matchAll(/data-key="([^"]*)"/g)].map((m) => m[1].replace(/&#(\d+);/g, (_e, n) => String.fromCharCode(Number(n))).replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
    const letters = R.renderWifi(base);
    const symbols = R.renderWifi({ ...base, sym: true });
    const can = new Set([...keys(letters), ...keys(letters).map((k) => k.toUpperCase()), ...keys(symbols), " "]);
    const missing = Array.from({ length: 95 }, (_v, i) => String.fromCharCode(32 + i)).filter((c) => !can.has(c));
    expect(missing).toEqual([]);
    expect(letters).toContain('data-key-act="sym" aria-label="Symbols">#+=');
    expect(symbols).toContain('aria-label="Letters">ABC');
    expect(symbols).not.toContain('data-key-act="shift"');
  });

  it("leaves the other sheets' keyboard as it was, with no symbols key", () => {
    expect(R.renderHome(R.newHome(null))).not.toContain('data-key-act="sym"');
  });

  it("says where the wall is after a failed join, and offers Try again", () => {
    const pick = net("Example Guest", 80);
    const tried = { ok: false, reason: "wrong_password", back: "Example Home", tried: true, previous: "Example Home" };
    const w = { ...R.newWifi("Example Home"), step: "done", pick, result: tried };
    const html = R.renderWifi(w);
    expect(html).toContain("The wall couldn't join Example Guest. The password may be wrong, or the wall can't connect to that network.");
    expect(html).toContain("The wall is back on Example Home.");
    expect(html).toContain('data-wifi="retry"');
    expect(R.renderWifi({ ...w, result: { ...tried, back: "Example Cafe" } })).toContain("The wall is on Example Cafe now.");
    const slow = R.renderWifi({ ...w, result: { ...tried, back: null } });
    expect(slow).toContain("The wall is still getting back on Example Home.");
    expect(slow).not.toContain("isn't on Wi-Fi");
    const lost = R.renderWifi({ ...w, result: { ok: false, reason: "failed", back: null, tried: true, previous: null } });
    expect(lost).toContain("The wall isn't on Wi-Fi now.");
    expect(R.renderWifi({ ...w, result: { ok: false, reason: "who knows", back: null } })).toContain("can't reach its Wi-Fi settings");
  });

  it("says nothing changed when the wall refused before trying, never that it is off Wi-Fi", () => {
    const pick = net("Example Guest", 80);
    const w = { ...R.newWifi("Example Home"), step: "done", pick, result: { ok: false, reason: "stale", back: null, tried: false, previous: null } };
    const html = R.renderWifi(w);
    expect(html).toContain("This list is out of date. Look again.");
    expect(html).toContain("Nothing changed. The wall is still on Example Home.");
    expect(html).not.toContain("isn't on Wi-Fi");
    expect(html).toContain('data-wifi="list"');
    expect(R.renderWifi({ ...w, result: { ok: false, reason: "busy", back: null } })).toContain("still on Example Home");
  });

  it("has no Close while joining, so the result is not lost", () => {
    const w = { ...R.newWifi("Example Home"), step: "joining", pick: net("Example Guest", 80) };
    const html = R.renderWifi(w);
    expect(html).not.toContain('data-wifi="close"');
    expect(html).toContain("goes back to Example Home");
    expect(html).toContain("up to 3 minutes");
  });

  it("reads a malformed scan answer as a failure, not a partial list", () => {
    expect(R.wifiResults({ ok: true })).toMatchObject({ status: "failed", reason: "unavailable" });
    expect(R.wifiResults({ ok: false, reason: "not_allowed" })).toMatchObject({ status: "failed", reason: "not_allowed" });
    expect(R.renderWifi({ ...R.newWifi(null), status: "failed", reason: "not_allowed" })).toContain("isn't set up to change Wi-Fi yet");
  });
});

describe("the Settings line", () => {
  const settings = {
    screensaver: { weather: true, clock: true, events: true, meals: true },
    schedule: { enabled: false, weekdays: [], weekends: [] },
    sleep: { enabled: false, from: 1200, to: 420 },
    idleSeconds: 300,
    slideshow: { order: "shuffle", fit: "fit", blur: true, seconds: 10 },
    calendar: { weekStart: "sunday", dimPast: true, shadeWeekends: false },
    textSize: "medium",
  };
  const status = { week: {}, photos: 0, persistent: true, readingNow: false };

  it("is there only when the wall has Wi-Fi settings, with the network's name escaped", () => {
    expect(R.renderSettings(settings, status, "general")).not.toContain("data-wifi-open");
    const on = R.renderSettings(settings, { ...status, wifi: { available: true, current: "A&B", busy: false } }, "general");
    expect(on).toMatch(/data-wifi-open>A&amp;B ›/);
    expect(R.renderSettings(settings, { ...status, wifi: { available: false, current: null, busy: false } }, "general")).toMatch(/data-wifi-open disabled>No Wi-Fi on the wall/);
    expect(R.wifiLabel({ available: true, current: null, busy: true })).toBe("Joining...");
  });
});
