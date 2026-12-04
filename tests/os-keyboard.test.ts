/**
 * The Pi's own keyboard (squeekboard), put away by Close (David, 2026-12-03; the bar's keyboard button was removed the
 * same day at his word). It is driven through busctl with fixed arguments. Checked against a fake busctl; that the real
 * keyboard hides was seen on the Pi (2026-12-03, YouTube's search box still focused).
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { parseVisible, squeekboard, type Run } from "../src/os-keyboard.js";
import { createScreenServer, ScreenService, type ScreenSwitch } from "../src/screen.js";
import { Viewer } from "../src/viewer.js";
import * as R from "../public/panel-render.mjs";

function fakeBus(start: boolean | "broken") {
  const calls: string[][] = [];
  let up = start === true;
  const run: Run = async (file, args) => {
    calls.push([file, ...args]);
    await new Promise((r) => setTimeout(r, 5));
    if (start === "broken") throw new Error("no bus");
    if (args[1] === "get-property") return `b ${up}\n`;
    if (args[1] === "call") { up = args[args.length - 1] === "true"; return ""; }
    throw new Error("unexpected");
  };
  return { run, calls, isUp: () => up };
}

describe("the Pi's keyboard through busctl", () => {
  it("reads busctl's answer and nothing else", () => {
    expect(parseVisible("b true\n")).toBe(true);
    expect(parseVisible("b false")).toBe(false);
    expect(parseVisible("s \"true\"")).toBeNull();
    expect(parseVisible("")).toBeNull();
    expect(parseVisible("b true extra")).toBeNull();
    expect(parseVisible("xb false")).toBeNull();
  });
  it("hides and shows with fixed arguments", async () => {
    const bus = fakeBus(true);
    const kb = squeekboard(bus.run);
    expect(await kb.visible()).toBe(true);
    expect(await kb.setVisible(false)).toBe(true);
    expect(bus.isUp()).toBe(false);
    expect(bus.calls[1]).toEqual(["busctl", "--user", "call", "sm.puri.OSK0", "/sm/puri/OSK0", "sm.puri.OSK0", "SetVisible", "b", "false"]);
  });
  it("no session bus: unknown, and a failed set says so", async () => {
    const kb = squeekboard(fakeBus("broken").run);
    expect(await kb.visible()).toBeNull();
    expect(await kb.setVisible(false)).toBe(false);
  });
});

class StillScreen implements ScreenSwitch {
  async state() { return "on" as const; }
  async set() {}
}

describe("Close and the Pi's keyboard on the screen service", () => {
  const servers: http.Server[] = [];
  afterEach(() => { for (const s of servers.splice(0)) s.close(); });
  async function start(withKeyboard = true) {
    const bus = fakeBus(true);
    const kills: [number, string][] = [];
    const viewer = new Viewer({
      sites: () => [{ host: "example.org" }], profileDir: "/tmp/x", idleMs: 60_000,
      spawn: () => ({ pid: 100, once: () => undefined }) as never, kill: (pid, sig) => { kills.push([pid, sig]); },
    } as never);
    const service = new ScreenService({ screen: new StillScreen(), failSafeMs: 120_000 });
    const server = createScreenServer(service, { origin: "http://127.0.0.1:8787", port: 0, viewer, keyboard: withKeyboard ? squeekboard(bus.run) : undefined });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    return { bus, port: (server.address() as AddressInfo).port };
  }
  function call(port: number, method: string, p: string, headers: Record<string, string>, body?: string) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, method, path: p, headers }, (res) => {
        let b = "";
        res.on("data", (c) => (b += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
      });
      req.on("error", reject);
      req.end(body);
    });
  }
  const host = "127.0.0.1:0";
  const wall = { host, origin: "http://127.0.0.1:8787", "content-type": "text/plain" };

  it("Close also puts the keyboard away", async () => {
    const { port, bus } = await start();
    expect((await call(port, "POST", "/viewer/open", wall, JSON.stringify({ url: "https://example.org/a" }))).status).toBe(200);
    expect((await call(port, "POST", "/viewer/close", wall)).status).toBe(200);
    await new Promise((r) => setTimeout(r, 30));
    expect(bus.isUp()).toBe(false);
  });

  it("there is no keyboard route: nothing on the wall shows or hides it but Close", async () => {
    const { port } = await start();
    expect((await call(port, "GET", "/viewer/keyboard", { host })).status).toBe(404);
    expect((await call(port, "POST", "/viewer/keyboard", wall, '{"visible":false}')).status).toBe(404);
  });
});

describe("the Close bar", () => {
  it("has no keyboard button, whatever the keyboard is doing (David, 2026-12-03)", () => {
    for (const v of [{ status: "open", host: "youtube.com", keyboard: true }, { status: "open", host: "youtube.com", keyboard: false, kbHidden: true }]) {
      const html = R.renderViewerBar(v);
      expect(html).not.toContain("keyboard");
      expect(html).toContain('data-viewer="close"');
    }
  });
});
