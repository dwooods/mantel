/**
 * Home control on the Pi (src/home.ts and the /api/control routes) and on the wall (panel-render.mjs), against
 * a fake Worker. The Pi holds no vendor key: it passes checked fields to the Worker and rebuilds its answers.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { checkLight, checkThermostat, WorkerHome, type HomeControl } from "../src/home.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";
// @ts-expect-error plain JS module shared with the browser
import * as R from "../public/panel-render.mjs";

const KEY = "a1".repeat(8); // a 16-hex device key
const TOKEN = { clientId: "id.access", clientSecret: "pi-secret-never-out" };
const thermo = (over: Record<string, unknown> = {}) => ({ key: KEY, label: "Upstairs", online: true, scale: "F", ambient: 69, humidity: 41, mode: "heat", modes: ["heat", "cool", "heatcool", "off"], eco: false, hvac: "heating", heat: 68, cool: null, min: 50, max: 90, step: 1, ...over });
const light = (over: Record<string, unknown> = {}) => ({ key: "b2".repeat(8), label: "Outdoor lights", online: true, on: false, canSwitch: true, kind: "light", ...over });

type Seen = { url: string; init: RequestInit };
function fakeWorker(answer: (url: string, body: any) => { status: number; body: unknown }) {
  const seen: Seen[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    const a = answer(url, init.body ? JSON.parse(String(init.body)) : undefined);
    return new Response(JSON.stringify(a.body), { status: a.status });
  }) as unknown as typeof fetch;
  return { seen, home: new WorkerHome({ baseUrl: "https://worker.example.com", ...TOKEN, fetchFn }) };
}

describe("the Pi's home control client", () => {
  it("reads through the service token and rebuilds the answer field by field", async () => {
    const { seen, home } = fakeWorker(() => ({
      status: 200,
      body: { status: "ok", nest: { state: "ok", thermostats: [{ ...thermo(), name: "enterprises/x/devices/y", label: "x".repeat(80) }] }, lights: { state: "weird", devices: [light({ id: "ebtuya", kind: "<b>socket</b>" }), { key: "nope" }], renewBy: "soon", renewSoon: true } },
    }));
    const r = await home.read();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.nest.thermostats[0]).not.toHaveProperty("name");
    expect(r.data.nest.thermostats[0]!.label).toHaveLength(40);
    expect(r.data.lights.state).toBe("unavailable");
    expect(r.data.lights.devices).toEqual([light()]);
    expect(r.data.lights.renewBy).toBeNull();
    const h = new Headers(seen[0]!.init.headers as Record<string, string>);
    expect(seen[0]!.url).toBe("https://worker.example.com/app/home");
    expect(h.get("CF-Access-Client-Secret")).toBe(TOKEN.clientSecret);
    expect(seen[0]!.init.redirect).toBe("manual");
  });

  it("sends only {key, on} or {key, mode} or {key, heat, cool}, with the Worker's own Origin", async () => {
    const { seen, home } = fakeWorker((url, body) => ({ status: 200, body: { ok: true, data: url.endsWith("switch") ? light({ on: body.on }) : thermo(body) } }));
    expect(await home.setLight({ key: light().key, on: true, extra: "x" })).toEqual({ ok: true, light: light({ on: true }) });
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({ key: light().key, on: true });
    expect(new Headers(seen[0]!.init.headers as Record<string, string>).get("Origin")).toBe("https://worker.example.com");
    const t = await home.setThermostat({ key: KEY, heat: 70 });
    expect(t.ok && t.thermostat.heat).toBe(70);
    expect(JSON.parse(String(seen[1]!.init.body))).toEqual({ key: KEY, heat: 70 });
    // Nothing that is not checked goes out.
    expect(await home.setThermostat({ key: KEY, mode: "heat", heat: 70 })).toEqual({ ok: false, reason: "invalid" });
    expect(await home.setLight({ key: "x", on: true })).toEqual({ ok: false, reason: "invalid" });
    expect(seen).toHaveLength(2);
  });

  it("passes on the Worker's reason from a fixed list only", async () => {
    const { home } = fakeWorker(() => ({ status: 409, body: { ok: false, error: { code: "eco", message: "leak-check" } } }));
    expect(await home.setThermostat({ key: KEY, heat: 70 })).toEqual({ ok: false, reason: "eco" });
    const other = fakeWorker(() => ({ status: 500, body: { ok: false, error: { code: "<b>weird</b>" } } }));
    expect(await other.home.setLight({ key: KEY, on: true })).toEqual({ ok: false, reason: "unavailable" });
  });

  it("checks fields the same way the Worker does", () => {
    expect(checkThermostat({ key: KEY, cool: 75 })).toEqual({ key: KEY, cool: 75 });
    expect(checkThermostat({ key: KEY })).toBeNull();
    expect(checkThermostat({ key: KEY, heat: "70" })).toBeNull();
    expect(checkThermostat({ key: KEY, mode: "eco" })).toBeNull();
    expect(checkThermostat({ key: KEY, eco: true })).toEqual({ key: KEY, eco: true });
    expect(checkThermostat({ key: KEY, eco: "on" })).toBeNull();
    expect(checkThermostat({ key: KEY, eco: true, heat: 70 })).toBeNull();
    expect(checkThermostat({ key: KEY, fan: 30 })).toEqual({ key: KEY, fan: 30 });
    expect(checkThermostat({ key: KEY, fan: 0 })).toEqual({ key: KEY, fan: 0 });
    for (const fan of [20, 90, "15", -15]) expect(checkThermostat({ key: KEY, fan })).toBeNull();
    expect(checkThermostat({ key: KEY, fan: 15, mode: "heat" })).toBeNull();
    expect(checkLight({ key: KEY, on: "true" })).toBeNull();
  });
});

describe("the Pi's /api/control routes", () => {
  let server: http.Server | null = null;
  afterEach(() => server?.close());

  async function boot(home?: HomeControl) {
    const dir = await mkdtemp(path.join(tmpdir(), "mantel-control-"));
    server = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir, SCREENSAVER_PORT: "0" }), new MediaLibrary(dir), undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, home);
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    return (server.address() as AddressInfo).port;
  }
  function req(port: number, method: string, p: string, body?: string, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const r = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
      });
      r.on("error", reject);
      r.end(body);
    });
  }

  it("says not configured with no Worker, and refuses a write from another page or not as JSON", async () => {
    const calls: unknown[] = [];
    const home: HomeControl = {
      read: async () => ({ ok: true, data: { nest: { state: "not_set_up", thermostats: [] }, lights: { state: "not_set_up", devices: [], renewBy: null, renewSoon: false } } }),
      setThermostat: async (i) => (calls.push(i), { ok: false, reason: "invalid" }),
      setLight: async (i) => (calls.push(i), { ok: true, light: light() as never }),
    };
    let port = await boot();
    expect(JSON.parse((await req(port, "GET", "/api/control")).body)).toEqual({ ok: false, reason: "not_configured" });
    server!.close();
    port = await boot(home);
    const body = JSON.stringify({ key: KEY, on: true });
    const origin = `http://127.0.0.1:${port}`;
    expect((await req(port, "POST", "/api/control/switch", body, { "Content-Type": "application/json", Origin: "http://evil.example" })).status).toBe(403);
    expect((await req(port, "POST", "/api/control/switch", body, { "Content-Type": "text/plain", Origin: origin })).status).toBe(403);
    expect(calls).toHaveLength(0);
    const ok = await req(port, "POST", "/api/control/switch", body, { "Content-Type": "application/json", Origin: origin, Host: `127.0.0.1:${port}` });
    expect(ok.status).toBe(200);
    expect(calls).toEqual([{ key: KEY, on: true }]);
    expect((await req(port, "GET", "/api/control/switch")).status).toBe(405);
  });
});

describe("the House screen", () => {
  const read = (over: Record<string, unknown> = {}) => ({ ok: true, data: { nest: { state: "ok", thermostats: [thermo()] }, lights: { state: "ok", devices: [light()], renewBy: null, renewSoon: false }, ...over } });

  it("escapes names, and offers only the modes a thermostat has", () => {
    const html = R.renderHouse(read({ nest: { state: "ok", thermostats: [thermo({ label: "<img src=x>", modes: ["heat", "off"] })] } }), null, { open: KEY });
    expect(html).toContain("&lt;img src=x&gt;");
    expect(html).not.toContain("<img");
    expect(html).toContain('data-house-mode="heat"');
    expect(html).not.toContain('data-house-mode="cool"');
  });

  it("shows Eco's own range instead of a set point while Eco is on, with Eco off one tap away", () => {
    const html = R.renderHouse(read({ nest: { state: "ok", thermostats: [thermo({ eco: true, canEco: true, ecoHeat: 62, ecoCool: 81 })] } }), null, { open: KEY });
    expect(html).not.toContain("data-house-set");
    expect(html).toContain("Keeps above 62° and below 81°");
    expect(R.renderHouse(read({ nest: { state: "ok", thermostats: [thermo({ eco: true, canEco: true })] } }))).toContain("Heat · Eco on");
    expect(html).toMatch(/seg-btn" data-house-eco="off"/);
    expect(html).toMatch(/seg-btn on" data-house-eco="on"/);
    expect(R.renderHouse(read(), null, { open: KEY })).not.toContain("data-house-eco");
  });

  it("makes the set point the biggest thing, says Heating in warm only while heating, and Inside under it", () => {
    const heating = R.renderHouse(read());
    expect(heating).toMatch(/house-status house-status-heat"><svg[^]*?<\/svg>Heating</);
    expect(heating).toMatch(/house-target">68°</);
    expect(heating).toContain("Inside 69° · Humidity 41%");
    expect(R.renderHouse(read({ nest: { state: "ok", thermostats: [thermo({ hvac: "off" })] } }))).toMatch(/house-status-quiet">Idle</);
    expect(R.renderHouse(read({ nest: { state: "ok", thermostats: [thermo({ mode: "off", hvac: "off" })] } }))).toMatch(/house-status-quiet">Off</);
  });

  it("offers the fan only where there is one, and says when a running timer ends", () => {
    expect(R.renderHouse(read(), null, { open: KEY })).not.toContain("data-house-fan");
    const idle = R.renderHouse(read({ nest: { state: "ok", thermostats: [thermo({ fan: true, fanUntil: null })] } }), null, { open: KEY });
    for (const m of ["15", "30", "60"]) expect(idle).toContain(`data-house-fan="${m}"`);
    const now = Date.UTC(2026, 11, 3, 6, 0);
    const running = R.renderHouse(read({ nest: { state: "ok", thermostats: [thermo({ fan: true, fanUntil: now + 30 * 60000 })] } }), null, { tz: "America/Los_Angeles", now, open: KEY });
    expect(running).toContain("On until 10:30 PM");
    expect(running).toContain('data-house-fan="0"');
    // A timer that has run out shows the choices again, without waiting for the next read.
    expect(R.renderHouse(read({ nest: { state: "ok", thermostats: [thermo({ fan: true, fanUntil: now - 1 })] } }), null, { now, open: KEY })).toContain('data-house-fan="15"');
    expect(R.renderHouse(read({ nest: { state: "ok", thermostats: [thermo({ fan: true, fanUntil: null })] } }), { key: KEY, fan: 15 }, { tz: "America/Los_Angeles", now, open: KEY })).toContain("On until 10:15 PM");
  });

  it("keeps Mode, Eco and the fan behind More, with one line saying how they stand", () => {
    const now = Date.UTC(2026, 11, 3, 6, 0);
    const closed = R.renderHouse(read({ nest: { state: "ok", thermostats: [thermo({ canEco: true, fan: true, fanUntil: now + 15 * 60000 })] } }), null, { tz: "America/Los_Angeles", now });
    expect(closed).not.toContain("data-house-mode");
    expect(closed).not.toContain("data-house-eco");
    expect(closed).not.toContain("data-house-fan");
    expect(closed).toContain("Heat · Fan until 10:15 PM");
    expect(closed).toMatch(/data-house-more="open" data-house-key="a1a1a1a1a1a1a1a1" aria-expanded="false">More</);
    const open = R.renderHouse(read({ nest: { state: "ok", thermostats: [thermo({ canEco: true })] } }), null, { open: KEY });
    expect(open).toContain('data-house-mode="heat"');
    expect(open).toContain('data-house-eco="on"');
    expect(open).toMatch(/data-house-more="close"[^>]*aria-expanded="true">Less</);
    // The set point stays on the card either way.
    expect(closed).toContain("data-house-set");
  });

  it("puts lights that can be switched first, and offline ones after", () => {
    const html = R.renderHouse(read({ lights: { state: "ok", renewBy: null, renewSoon: false, devices: [light({ key: "c3".repeat(8), label: "Xmas plug", online: false }), light({ label: "Outdoor lights" })] } }));
    expect(html.indexOf("Outdoor lights")).toBeLessThan(html.indexOf("Xmas plug"));
  });

  it("makes each light one button that switches it, warm when on", () => {
    const off = R.renderHouse(read());
    expect(off).toMatch(/<button type="button" class="house-card house-light house-light-btn" [^>]*data-house-light="on"[^>]*aria-pressed="false"/);
    const on = R.renderHouse(read({ lights: { state: "ok", devices: [light({ on: true })], renewBy: null, renewSoon: false } }));
    expect(on).toMatch(/house-light-on[^>]*data-house-light="off"[^>]*aria-pressed="true"/);
    expect(R.renderHouse(read({ lights: { state: "ok", devices: [light({ online: false })], renewBy: null, renewSoon: false } }))).not.toContain("data-house-light");
  });

  it("draws a plug icon for a plug and a bulb for anything else, whatever the name says", () => {
    const plug = 'd="M9 2v5';
    const bulb = 'd="M9 18h6';
    expect(R.renderHouse(read({ lights: { state: "ok", devices: [light({ kind: "plug", label: "Lamp" })], renewBy: null, renewSoon: false } }))).toContain(plug);
    expect(R.renderHouse(read({ lights: { state: "ok", devices: [light({ kind: "plug", online: false })], renewBy: null, renewSoon: false } }))).toContain(plug);
    const lit = R.renderHouse(read({ lights: { state: "ok", devices: [light({ label: "Xmas plug" })], renewBy: null, renewSoon: false } }));
    expect(lit).toContain(bulb);
    expect(lit).not.toContain(plug);
  });

  it("stops the set point at the thermostat's range", () => {
    const html = R.renderHouse(read({ nest: { state: "ok", thermostats: [thermo({ heat: 90 })] } }));
    expect(html).toMatch(/data-house-to="90" aria-label="Heat to 90°" disabled/);
    expect(html).toMatch(/data-house-to="89"/);
  });

  it("shows a change being sent as already made", () => {
    expect(R.renderHouse(read(), { key: light().key, on: true })).toMatch(/house-light-on[^>]*data-house-light="off"/);
    expect(R.renderHouse(read(), { key: KEY, heat: 72 })).toContain(">72°<");
  });

  it("says a section could not be read, never shows its last values, and leaves out what is not set up", () => {
    const html = R.renderHouse(read({ nest: { state: "not_set_up", thermostats: [] }, lights: { state: "signed_out", devices: [light()], renewBy: null, renewSoon: false } }));
    expect(html).not.toContain("Heating and cooling");
    expect(html).toContain("Save them again on the setup page.");
    expect(html).not.toContain("Outdoor lights");
    expect(html).toContain("data-house-retry");
  });

  it("says when Tuya's free plan has ended or run out of calls, on a read and on a tap (2026-12-14)", async () => {
    for (const [state, words] of [["lapsed", "Tuya's free plan has ended"], ["quota", "used up this month's calls"]] as const) {
      const { home } = fakeWorker(() => ({ status: 200, body: { status: "ok", nest: { state: "not_set_up", thermostats: [] }, lights: { state, devices: [], renewBy: null, renewSoon: false } } }));
      const r = await home.read();
      expect(r.ok && r.data.lights.state).toBe(state);
      const html = R.renderHouse(read({ lights: { state, devices: [], renewBy: null, renewSoon: false } }));
      expect(html).toContain(words);
      expect(html).not.toContain("Couldn't reach the lights");
      const tap = fakeWorker(() => ({ status: 503, body: { ok: false, error: { code: state } } }));
      expect(await tap.home.setLight({ key: KEY, on: true })).toEqual({ ok: false, reason: state });
    }
  });

  it("warns under the header only when the free plan ends soon", () => {
    expect(R.houseBanner(read({ lights: { state: "ok", devices: [], renewBy: "2027-01-02", renewSoon: true } }))).toContain("Light control stops on Jan 2");
    expect(R.houseBanner(read({ lights: { state: "ok", devices: [], renewBy: "2027-01-02", renewSoon: false } }))).toBe("");
  });

  it("puts Home in the rail only once something is set up", () => {
    expect(R.houseSetUp(read({ nest: { state: "not_set_up", thermostats: [] }, lights: { state: "not_set_up", devices: [] } }))).toBe(false);
    expect(R.houseSetUp(read({ nest: { state: "signed_out", thermostats: [] }, lights: { state: "not_set_up", devices: [] } }))).toBe(true);
    expect(R.houseSetUp({ ok: false, reason: "unavailable" })).toBe(false);
  });
});
