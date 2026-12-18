import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { applyMatrix, labwcTouch, OrientationService, parseWlrRandr, TOUCH_MATRIX, TRANSFORM, VIEWER_SIZE, type Orientation, type OutputControl, type OutputState, type TouchControl } from "../src/orientation.js";
import { createScreenServer, ScreenService, type Power, type ScreenSwitch } from "../src/screen.js";

const SAMPLE = `HDMI-A-1 "Example Display (HDMI-A-1)"
  Enabled: no
  Modes:
    1920x1080 px, 60.000000 Hz (preferred, current)
  Position: 0,0
  Transform: normal
  Scale: 1.000000
HDMI-A-2 "Example Display (HDMI-A-2)"
  Enabled: yes
  Modes:
    1920x1080 px, 60.000000 Hz (preferred, current)
  Position: 0,0
  Transform: 90
  Scale: 1.000000
`;

/** A compositor that turns outputs when told, with a delay so overlapping asks really overlap. */
class FakeOutputs implements OutputControl {
  outputs: OutputState[] = [
    { name: "HDMI-A-1", enabled: false, transform: "normal" },
    { name: "HDMI-A-2", enabled: true, transform: "normal" },
  ];
  sets: string[] = [];
  /** set calls that do nothing (a compositor that ignores the ask). */
  ignore = false;
  failRead = false;
  /** Delay of each set call in turn (ms); after the list runs out, 10 ms. A slow first set lets a later one overtake it. */
  setDelays: number[] = [];
  async read(): Promise<OutputState[]> {
    await new Promise((r) => setTimeout(r, 5));
    if (this.failRead) throw new Error("no compositor");
    return this.outputs.map((o) => ({ ...o }));
  }
  async setTransform(output: string, transform: string): Promise<void> {
    await new Promise((r) => setTimeout(r, this.setDelays.shift() ?? 10));
    this.sets.push(`${output}=${transform}`);
    if (this.ignore) return;
    const o = this.outputs.find((x) => x.name === output);
    if (o) o.transform = transform;
  }
}

describe("parseWlrRandr", () => {
  it("reads each output's name, whether it is on, and its transform", () => {
    expect(parseWlrRandr(SAMPLE)).toEqual([
      { name: "HDMI-A-1", enabled: false, transform: "normal" },
      { name: "HDMI-A-2", enabled: true, transform: "90" },
    ]);
  });
  it("reads nothing from nothing", () => {
    expect(parseWlrRandr("")).toEqual([]);
  });
});

describe("OrientationService", () => {
  it("turns only the enabled output and reports what it reads after", async () => {
    const fake = new FakeOutputs();
    const svc = new OrientationService({ control: fake });
    const r = await svc.request("left");
    expect(r).toEqual({ ok: true, status: { want: "left", actual: "left" } });
    expect(fake.sets).toEqual([`HDMI-A-2=${TRANSFORM.left}`]);
  });

  it("the two portrait directions turn the picture opposite ways", () => {
    expect(TRANSFORM.left).not.toBe(TRANSFORM.right);
    expect(TRANSFORM.landscape).toBe("normal");
  });

  it("does not touch an output already showing what was asked", async () => {
    const fake = new FakeOutputs();
    const svc = new OrientationService({ control: fake });
    await svc.request("landscape");
    expect(fake.sets).toEqual([]);
  });

  it("says not ok when the compositor ignores the ask", async () => {
    const fake = new FakeOutputs();
    fake.ignore = true;
    const svc = new OrientationService({ control: fake });
    const r = await svc.request("right");
    expect(r.ok).toBe(false);
    expect(r.status).toEqual({ want: "right", actual: "landscape" });
  });

  it("says not ok when the outputs cannot be read", async () => {
    const fake = new FakeOutputs();
    fake.failRead = true;
    const svc = new OrientationService({ control: fake });
    const r = await svc.request("left");
    expect(r).toEqual({ ok: false, status: { want: "left", actual: null } });
  });

  it("puts the asked-for orientation back after something reset the output", async () => {
    const fake = new FakeOutputs();
    const svc = new OrientationService({ control: fake });
    await svc.request("left");
    fake.outputs[1]!.transform = "normal";
    await svc.check();
    expect(fake.outputs[1]!.transform).toBe(TRANSFORM.left);
  });

  it("puts nothing back before the page has asked", async () => {
    const fake = new FakeOutputs();
    const svc = new OrientationService({ control: fake });
    fake.outputs[1]!.transform = "90";
    await svc.check();
    expect(fake.sets).toEqual([]);
  });

  it("two quick asks end on the newest one", async () => {
    const fake = new FakeOutputs();
    fake.setDelays = [40, 5];
    const svc = new OrientationService({ control: fake });
    const a = svc.request("left");
    const b = svc.request("right");
    await Promise.all([a, b]);
    expect(fake.outputs[1]!.transform).toBe(TRANSFORM.right);
    expect(svc.status()).toEqual({ want: "right", actual: "right" });
  });
});

describe("the /orientation route", () => {
  const ORIGIN = "http://127.0.0.1:8787";
  // Configured with port 0, so the Host it accepts is "127.0.0.1:0" (as in screen-service.test.ts).
  const HOST = "127.0.0.1:0";
  const servers: http.Server[] = [];
  afterEach(() => servers.splice(0).forEach((s) => s.close()));

  const screen: ScreenSwitch = { read: async (): Promise<Power> => "on", set: async () => undefined };

  async function start(withOrientation = true) {
    const fake = new FakeOutputs();
    const orientation = withOrientation ? new OrientationService({ control: fake }) : undefined;
    const service = new ScreenService({ screen, failSafeMs: 60_000 });
    const server = createScreenServer(service, { origin: ORIGIN, port: 0, orientation });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    return { fake, port: (server.address() as AddressInfo).port };
  }

  function call(port: number, method: string, pathname: string, headers: Record<string, string>) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, method, path: pathname, headers }, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on("error", reject);
      req.end();
    });
  }

  it("turns the screen for the wall page and answers what it reads", async () => {
    const { fake, port } = await start();
    const r = await call(port, "POST", "/orientation?to=right", { host: HOST, origin: ORIGIN });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ want: "right", actual: "right" });
    expect(fake.outputs[1]!.transform).toBe(TRANSFORM.right);
    const read = await call(port, "GET", "/orientation", { host: HOST, origin: ORIGIN });
    expect(JSON.parse(read.body)).toEqual({ want: "right", actual: "right" });
  });

  it("answers 409 when the screen does not turn", async () => {
    const { fake, port } = await start();
    fake.ignore = true;
    const r = await call(port, "POST", "/orientation?to=left", { host: HOST, origin: ORIGIN });
    expect(r.status).toBe(409);
  });

  it("refuses another page, no page, and a value that is not one of the three", async () => {
    const { fake, port } = await start();
    expect((await call(port, "POST", "/orientation?to=left", { host: HOST, origin: "https://evil.example" })).status).toBe(403);
    expect((await call(port, "POST", "/orientation?to=left", { host: HOST })).status).toBe(403);
    expect((await call(port, "POST", "/orientation?to=upside", { host: HOST, origin: ORIGIN })).status).toBe(400);
    expect(fake.sets).toEqual([]);
  });

  it("answers 404 when the service has no orientation control", async () => {
    const { port } = await start(false);
    expect((await call(port, "GET", "/orientation", { host: HOST })).status).toBe(404);
  });
});

class FakeTouch implements TouchControl {
  matrices: string[] = [];
  fail = false;
  async turn(o: Orientation): Promise<void> {
    await new Promise((r) => setTimeout(r, 3));
    if (this.fail) throw new Error("no rc.xml");
    this.matrices.push(TOUCH_MATRIX[o]);
  }
}

describe("touch calibration", () => {
  // Where the picture's own corners sit on the unturned panel (0..1), for each orientation. "left": the picture's
  // top at the panel's left edge, so its top-left corner is at the panel's bottom-left (seen on the wall 2026-12-18).
  const corners: Record<string, Array<[[number, number], [number, number]]>> = {
    landscape: [[[0, 0], [0, 0]], [[1, 0], [1, 0]], [[0, 1], [0, 1]]],
    left: [[[0, 1], [0, 0]], [[0, 0], [1, 0]], [[1, 1], [0, 1]]],
    right: [[[1, 0], [0, 0]], [[1, 1], [1, 0]], [[0, 0], [0, 1]]],
  };
  for (const o of ["landscape", "left", "right"] as const) {
    it(`a touch on the picture's corners lands on those corners (${o})`, () => {
      for (const [panel, picture] of corners[o]!) {
        const [u, v] = applyMatrix(TOUCH_MATRIX[o], panel[0], panel[1]);
        expect([Math.abs(u - picture[0]) < 1e-9, Math.abs(v - picture[1]) < 1e-9]).toEqual([true, true]);
      }
    });
  }

  it("each turn sets the matching matrix once, and the minute check does not set it again", async () => {
    const out = new FakeOutputs();
    const touch = new FakeTouch();
    const svc = new OrientationService({ control: out, touch });
    await svc.request("left");
    await svc.check();
    await svc.request("right");
    await svc.request("landscape");
    expect(touch.matrices).toEqual([TOUCH_MATRIX.left, TOUCH_MATRIX.right, TOUCH_MATRIX.landscape]);
  });

  it("touch follows what the screen shows, not what was asked", async () => {
    const out = new FakeOutputs();
    out.ignore = true;
    const touch = new FakeTouch();
    const svc = new OrientationService({ control: out, touch });
    await svc.request("left");
    expect(touch.matrices).toEqual([TOUCH_MATRIX.landscape]);
  });

  it("a failed write is tried again at the next check", async () => {
    const out = new FakeOutputs();
    const touch = new FakeTouch();
    touch.fail = true;
    const lines: string[] = [];
    const svc = new OrientationService({ control: out, touch, log: (l) => lines.push(l) });
    await svc.request("left");
    expect(lines.some((l) => l.includes("touch not turned"))).toBe(true);
    touch.fail = false;
    await svc.check();
    expect(touch.matrices).toEqual([TOUCH_MATRIX.left]);
  });

  it("labwcTouch rewrites only the matrix and the viewer's size, reloads labwc, and does nothing when they are already there", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "labwc-"));
    const rc = path.join(dir, "rc.xml");
    const original = fs.readFileSync(new URL("../deploy/pi/labwc-rc.xml", import.meta.url), "utf8");
    fs.writeFileSync(rc, original);
    const runs: string[] = [];
    const t = labwcTouch(rc, async (cmd, args) => (runs.push([cmd, ...args].join(" ")), ""));
    await t.turn("left");
    const after = fs.readFileSync(rc, "utf8");
    expect(after).toContain(`<calibrationMatrix>${TOUCH_MATRIX.left}</calibrationMatrix>`);
    expect(after).toContain('<action name="ResizeTo" width="1080" height="1800" />');
    expect(after.replace(TOUCH_MATRIX.left, TOUCH_MATRIX.landscape).replace('width="1080" height="1800"', 'width="1920" height="960"')).toBe(original);
    expect(runs).toEqual(["pkill -HUP -x labwc"]);
    await t.turn("left");
    expect(runs).toHaveLength(1);
    // Back to landscape gives back the installed file exactly.
    await t.turn("landscape");
    expect(fs.readFileSync(rc, "utf8")).toBe(original);
    expect(runs).toHaveLength(2);
    fs.writeFileSync(rc, "<labwc_config/>");
    await expect(t.turn("right")).rejects.toThrow(/calibrationMatrix/);
    expect(runs).toHaveLength(2);
  });

  it("the viewer fits the turned screen under the 120 px Close bar", () => {
    for (const o of ["left", "right"] as const) expect(VIEWER_SIZE[o]).toEqual({ width: 1080, height: 1920 - 120 });
    expect(VIEWER_SIZE.landscape).toEqual({ width: 1920, height: 1080 - 120 });
  });
});

describe("touch follows a turned screen (deploy/pi/labwc-rc.xml)", () => {
  it("maps every touch device to the screen's output, without mouse emulation (a swipe must still scroll)", async () => {
    const fs = await import("node:fs");
    const rc = fs.readFileSync(new URL("../deploy/pi/labwc-rc.xml", import.meta.url), "utf8");
    expect(rc).toMatch(/<touch deviceName="" mapToOutput="[A-Za-z0-9_-]+" \/>/);
    // One touch calibration, landscape as installed; the screen service rewrites it on each turn.
    expect(rc.match(/<calibrationMatrix>/g)).toHaveLength(1);
    expect(rc).toMatch(/<device category="touch">\s*<calibrationMatrix>1 0 0 0 1 0<\/calibrationMatrix>/);
    const install = fs.readFileSync(new URL("../deploy/pi/labwc-install.sh", import.meta.url), "utf8");
    expect(install).toContain('s/mapToOutput=\\"[^\\"]*\\"/mapToOutput=\\"$out\\"/');
  });
});
