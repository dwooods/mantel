import http from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  createScreenServer,
  hostAllowed,
  isInputEvent,
  parseConnectStatus,
  parseWlopm,
  RETRY_MS,
  rpiConnectShare,
  SHARE_SETTLE_MS,
  ScreenService,
  setVerified,
  TOUCH_SETTLE_MS,
  watchInputs,
  wlopmSwitch,
  type Power,
  type ScreenShare,
  type ScreenSwitch,
  type Target,
} from "../src/screen.js";

/** A screen that does what it is told, unless told to misbehave. */
class FakeScreen implements ScreenSwitch {
  actual: Target = "on";
  /** What read() says; null means the truth. */
  reads: Power | null = null;
  /** set() calls that throw and do nothing, counted down. */
  refuse = 0;
  calls: string[] = [];
  async read(): Promise<Power> {
    this.calls.push("read");
    return this.reads ?? this.actual;
  }
  async set(t: Target): Promise<void> {
    this.calls.push(t);
    if (this.refuse > 0) {
      this.refuse -= 1;
      throw new Error("refused");
    }
    this.actual = t;
  }
}

describe("reading wlopm", () => {
  it("reads one output's state", () => {
    expect(parseWlopm("HDMI-A-1 on\n")).toBe("on");
    expect(parseWlopm("HDMI-A-1 off\n")).toBe("off");
  });
  it("is unknown when it cannot tell", () => {
    expect(parseWlopm("")).toBe("unknown");
    expect(parseWlopm("HDMI-A-1 on\nHDMI-A-2 off\n")).toBe("unknown");
    expect(parseWlopm("ERROR: something\n")).toBe("unknown");
  });
  it("runs wlopm with the right arguments", async () => {
    const seen: string[][] = [];
    const sw = wlopmSwitch(async (cmd, args) => {
      seen.push([cmd, ...args]);
      return "HDMI-A-1 off\n";
    });
    await sw.set("off");
    await sw.set("on");
    expect(await sw.read()).toBe("off");
    expect(seen).toEqual([["wlopm", "--off", "*"], ["wlopm", "--on", "*"], ["wlopm"]]);
  });
  it("a wlopm that fails to run reads as unknown", async () => {
    const sw = wlopmSwitch(async () => {
      throw new Error("no display");
    });
    expect(await sw.read()).toBe("unknown");
  });
});

describe("switching with a read-back", () => {
  it("one switch when the screen does as asked", async () => {
    const s = new FakeScreen();
    expect(await setVerified(s, "off")).toBe("off");
    expect(s.calls).toEqual(["off", "read"]);
  });
  it("a refused off (stale 'off' state, as seen on the Pi) goes through on, then off", async () => {
    const s = new FakeScreen();
    s.refuse = 1;
    expect(await setVerified(s, "off")).toBe("off");
    expect(s.calls).toEqual(["off", "read", "on", "off", "read"]);
    expect(s.actual).toBe("off");
  });
  it("tries once more only, and reports what the screen says", async () => {
    const s = new FakeScreen();
    s.refuse = 99;
    const lines: string[] = [];
    expect(await setVerified(s, "off", (l) => lines.push(l))).toBe("on");
    expect(s.calls.filter((c) => c !== "read")).toHaveLength(3);
    expect(lines.at(-1)).toContain("still reads on");
  });
});

describe("the screen service", () => {
  const make = (failSafeMs = 120_000) => {
    let t = 1_000_000;
    const screen = new FakeScreen();
    const service = new ScreenService({ screen, failSafeMs, now: () => t });
    return { screen, service, advance: (ms: number) => (t += ms) };
  };

  it("off then on, at the page's asking", async () => {
    const { screen, service } = make();
    await service.start();
    expect((await service.request("off", 0)).ok).toBe(true);
    expect(screen.actual).toBe("off");
    expect((await service.request("on")).ok).toBe(true);
    expect(screen.actual).toBe("on");
    expect(service.status().wakes).toBe(0);
  });

  it("a touch while off turns it on and counts a wake", async () => {
    const { screen, service, advance } = make();
    await service.request("off", 0);
    advance(TOUCH_SETTLE_MS);
    await service.touched();
    expect(screen.actual).toBe("on");
    expect(service.status()).toEqual({ power: "on", wakes: 1 });
  });

  it("the finger lifting off the Sleep button does not turn the screen straight back on", async () => {
    const { screen, service, advance } = make();
    await service.request("off", 0);
    advance(TOUCH_SETTLE_MS - 1);
    await service.touched();
    expect(screen.actual).toBe("off");
    advance(1);
    await service.touched();
    expect(screen.actual).toBe("on");
  });

  it("a touch while on does nothing", async () => {
    const { screen, service } = make();
    await service.start();
    await service.touched();
    expect(screen.calls).toEqual(["read"]);
    expect(service.status().wakes).toBe(0);
  });

  it("an off sent before the page saw a touch-wake is refused, so the touch is not undone", async () => {
    const { screen, service, advance } = make();
    await service.request("off", 0);
    advance(TOUCH_SETTLE_MS);
    await service.touched();
    const r = await service.request("off", 0);
    expect(r.ok).toBe(false);
    expect(screen.actual).toBe("on");
    expect((await service.request("off", 1)).ok).toBe(true);
  });

  it("turns the screen on when the page has not asked for the fail-safe time", async () => {
    const { screen, service, advance } = make(120_000);
    await service.request("off", 0);
    advance(119_000);
    await service.check();
    expect(screen.actual).toBe("off");
    service.asked();
    advance(119_000);
    await service.check();
    expect(screen.actual).toBe("off");
    advance(2_000);
    await service.check();
    expect(screen.actual).toBe("on");
    expect(service.status().wakes).toBe(1);
  });

  it("the fail-safe leaves an on screen alone", async () => {
    const { screen, service, advance } = make(120_000);
    await service.start();
    advance(10 * 60_000);
    await service.check();
    // Reads only (at start, and the check's own read): never a switch.
    expect(screen.calls).toEqual(["read", "read"]);
  });

  it("a touch and an off never interleave their commands", async () => {
    const { screen, service, advance } = make();
    await service.request("off", 0);
    advance(TOUCH_SETTLE_MS);
    screen.calls = [];
    await Promise.all([service.touched(), service.request("off", 0)]);
    expect(screen.calls).toEqual(["on", "read"]);
    expect(screen.actual).toBe("on");
  });
});

describe("the service reads the screen again, not only at start (2026-11-28)", () => {
  const make = () => {
    let t = 1_000_000;
    const screen = new FakeScreen();
    const lines: string[] = [];
    const service = new ScreenService({ screen, failSafeMs: 120_000, now: () => t, log: (l) => lines.push(l) });
    return { screen, service, lines };
  };

  it("a wrong 'off' read at start is corrected at the next check, so sleep hours can turn the screen off", async () => {
    const { screen, service, lines } = make();
    screen.reads = "off"; // what the Pi reported after the 7:35 restart, with the screen lit
    await service.start();
    expect(service.status().power).toBe("off");
    screen.reads = null; // the truth: on
    await service.check();
    expect(service.status().power).toBe("on");
    expect(lines).toContain("screen: reads on (was off)");
    // Now the page's off goes through.
    expect((await service.request("off", 0)).ok).toBe(true);
    expect(screen.actual).toBe("off");
  });

  it("logs only when the reading changes", async () => {
    const { service, lines } = make();
    await service.start();
    await service.check();
    await service.check();
    expect(lines.filter((l) => l.startsWith("screen: reads"))).toEqual([]);
  });

  it("a screen switched by something else is noticed, and a touch then wakes it", async () => {
    const { screen, service, lines } = make();
    await service.start();
    screen.actual = "off"; // someone ran wlopm --off by hand
    await service.check();
    expect(service.status().power).toBe("off");
    expect(lines).toContain("screen: reads off (was on)");
    await service.touched();
    expect(screen.actual).toBe("on");
  });
});

describe("a switch that does not take is not hammered (2026-12-01, the white screen)", () => {
  // A screen that ignores every switch and always reads "off", as the Pi's did for 83 minutes.
  const make = () => {
    let t = 1_000_000;
    const screen = new FakeScreen();
    screen.reads = "off";
    const lines: string[] = [];
    const service = new ScreenService({ screen, failSafeMs: 120_000, now: () => t, log: (l) => lines.push(l) });
    return { screen, service, lines, advance: (ms: number) => (t += ms) };
  };
  const switches = (s: FakeScreen) => s.calls.filter((c) => c !== "read");

  it("the page asking every 5 seconds for a minute switches once, through the opposite state once", async () => {
    const { screen, service, advance } = make();
    await service.start();
    for (let i = 0; i < 12; i += 1) {
      expect((await service.request("on")).ok).toBe(false);
      advance(5_000);
    }
    expect(switches(screen)).toEqual(["on", "off", "on"]);
  });

  it("after RETRY_MS it tries again, the switch alone, never through off", async () => {
    const { screen, service, advance } = make();
    await service.start();
    await service.request("on");
    for (let t = 0; t <= 3 * RETRY_MS; t += 5_000) {
      advance(5_000);
      await service.request("on");
    }
    const sw = switches(screen);
    expect(sw.slice(0, 3)).toEqual(["on", "off", "on"]);
    expect(sw.slice(3)).toEqual(["on", "on", "on"]);
  });

  it("logs at most one line a minute while it fails", async () => {
    const { service, lines, advance } = make();
    await service.start();
    for (let i = 0; i < 120; i += 1) {
      await service.request("on");
      advance(5_000);
    }
    // 10 minutes: the first try logs two lines, each later try one.
    expect(lines.length).toBeLessThanOrEqual(2 + 10);
  });

  it("the fail-safe is bounded the same way", async () => {
    const { screen, service, advance } = make();
    await service.start();
    advance(200_000); // the page has gone quiet
    for (let i = 0; i < 12; i += 1) {
      await service.check();
      advance(5_000);
    }
    expect(switches(screen)).toEqual(["on", "off", "on"]);
  });

  it("a touch is a person: it tries at once, even inside the wait", async () => {
    const { screen, service, advance } = make();
    await service.start();
    await service.request("on");
    advance(TOUCH_SETTLE_MS + 1);
    screen.calls = [];
    await service.touched();
    expect(switches(screen)).toEqual(["on"]);
  });

  it("once a switch takes, the next failure starts afresh", async () => {
    const { screen, service, advance } = make();
    await service.start();
    await service.request("on");
    screen.reads = null; // the screen behaves again
    advance(RETRY_MS);
    expect((await service.request("on")).ok).toBe(true);
    expect((await service.request("off", 0)).ok).toBe(true);
    screen.reads = "on"; // and now an off will not take
    screen.calls = [];
    advance(5_000);
    expect((await service.request("off", 0)).ok).toBe(false);
    expect(switches(screen)).toEqual(["off", "on", "off"]);
  });
});

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * A screen while Raspberry Pi Connect shares it (2026-12-01/03): it reads "off" and ignores every switch
 * while a session is open. Restarting wayvnc (slowly, as the real one takes time) ends the session.
 */
class SharedScreen implements ScreenSwitch, ScreenShare {
  actual: Target = "on";
  open = 1;
  /** A restart that does not end the session (a viewer who reconnects at once). */
  stubborn = false;
  restartFails = false;
  /** As seen on the Pi (2026-12-03): `wlopm --off` exits cleanly while the session holds the screen. */
  cleanExit = false;
  /** null: sessions() cannot read rpi-connect status. */
  statusReadable = true;
  calls: string[] = [];
  restarts = 0;
  async read(): Promise<Power> {
    this.calls.push("read");
    await delay(2);
    return this.open > 0 ? "off" : this.actual;
  }
  async set(t: Target): Promise<void> {
    this.calls.push(t);
    await delay(2);
    if (this.open > 0) {
      if (this.cleanExit) return;
      throw new Error("output power is held");
    }
    this.actual = t;
  }
  async sessions(): Promise<number | null> {
    this.calls.push("status");
    await delay(2);
    return this.statusReadable ? this.open : null;
  }
  async restart(): Promise<void> {
    this.calls.push("restart");
    this.restarts += 1;
    await delay(15);
    if (this.restartFails) throw new Error("Failed to restart rpi-connect-wayvnc.service");
    if (!this.stubborn) this.open = 0;
  }
}

describe("a Connect screen-sharing session that holds the screen at sleep (2026-12-03)", () => {
  const make = () => {
    let t = 1_000_000;
    const screen = new SharedScreen();
    const lines: string[] = [];
    const slept: number[] = [];
    const service = new ScreenService({
      screen,
      share: screen,
      failSafeMs: 120_000,
      now: () => t,
      log: (l) => lines.push(l),
      sleep: async (ms) => {
        slept.push(ms);
        screen.calls.push(`sleep ${ms}`);
        await delay(5);
      },
    });
    return { screen, service, lines, slept, advance: (ms: number) => (t += ms) };
  };

  it("a failed off with a session open restarts wayvnc once, waits, then switches and reads once more", async () => {
    const { screen, service, slept } = make();
    await service.start();
    screen.calls = [];
    const r = await service.request("off", 0);
    expect(r.ok).toBe(true);
    expect(r.status.power).toBe("off");
    expect(screen.actual).toBe("off");
    expect(screen.restarts).toBe(1);
    expect(slept).toEqual([SHARE_SETTLE_MS]);
    const after = screen.calls.slice(screen.calls.indexOf("restart"));
    expect(after).toEqual(["restart", `sleep ${SHARE_SETTLE_MS}`, "off", "read"]);
  });

  it("an off with no session open asks Connect once and never restarts wayvnc", async () => {
    const { screen, service } = make();
    screen.open = 0;
    await service.start();
    screen.calls = [];
    expect((await service.request("off", 0)).ok).toBe(true);
    expect(screen.restarts).toBe(0);
    expect(screen.calls.filter((c) => c === "status")).toHaveLength(1);
  });

  it("as on the Pi: an off that exits cleanly and reads off with a session open still ends the session", async () => {
    const { screen, service } = make();
    screen.cleanExit = true;
    await service.start();
    screen.calls = [];
    const r = await service.request("off", 0);
    expect(r.ok).toBe(true);
    expect(screen.restarts).toBe(1);
    expect(screen.actual).toBe("off");
    expect(screen.calls.slice(screen.calls.indexOf("restart"))).toEqual(["restart", `sleep ${SHARE_SETTLE_MS}`, "off", "read"]);
  });

  it("an on that fails with a session open leaves wayvnc alone", async () => {
    const { screen, service } = make();
    await service.start();
    expect((await service.request("on")).ok).toBe(false);
    expect(screen.restarts).toBe(0);
    expect(screen.calls).not.toContain("status");
  });

  it("no session open: a failed off is only bounded, as before", async () => {
    const { screen, service } = make();
    await service.start();
    screen.open = 0;
    // The screen is lit but this one ignores the switch for another reason.
    screen.set = async (t) => {
      screen.calls.push(t);
    };
    screen.read = async () => {
      screen.calls.push("read");
      return "on";
    };
    expect((await service.request("off", 0)).ok).toBe(false);
    expect(screen.calls).toContain("status");
    expect(screen.restarts).toBe(0);
  });

  it("Connect's status unreadable: wayvnc is left alone and that is logged", async () => {
    const { screen, service, lines } = make();
    screen.statusReadable = false;
    await service.start();
    expect((await service.request("off", 0)).ok).toBe(false);
    expect(screen.restarts).toBe(0);
    expect(lines.some((l) => l.includes("could not read rpi-connect status"))).toBe(true);
  });

  it("a restart that fails is logged and nothing more is tried", async () => {
    const { screen, service, lines, slept } = make();
    screen.restartFails = true;
    await service.start();
    screen.calls = [];
    expect((await service.request("off", 0)).ok).toBe(false);
    expect(screen.restarts).toBe(1);
    expect(slept).toEqual([]);
    expect(screen.calls.slice(screen.calls.indexOf("restart"))).toEqual(["restart"]);
    expect(lines.some((l) => l.startsWith("screen: restarting wayvnc failed"))).toBe(true);
  });

  it("at most one restart per try: the page asking every 5 seconds inside RETRY_MS restarts once, the next try once more", async () => {
    const { screen, service, advance } = make();
    screen.stubborn = true; // the session survives the restart
    await service.start();
    for (let i = 0; i < 12; i += 1) {
      expect((await service.request("off", 0)).ok).toBe(false);
      advance(5_000);
    }
    expect(screen.restarts).toBe(1);
    advance(RETRY_MS);
    await service.request("off", 0);
    expect(screen.restarts).toBe(2);
  });

  it("a touch during the restart waits its turn: nothing switches between the restart and the last read", async () => {
    const { screen, service, advance } = make();
    await service.start();
    screen.calls = [];
    const off = service.request("off", 0);
    await delay(20); // inside the restart
    expect(screen.calls).toContain("restart");
    advance(TOUCH_SETTLE_MS + 1);
    const touch = service.touched();
    expect((await off).ok).toBe(true);
    await touch;
    const after = screen.calls.slice(screen.calls.indexOf("restart"));
    expect(after).toEqual(["restart", `sleep ${SHARE_SETTLE_MS}`, "off", "read"]);
  });
});

describe("reading Raspberry Pi Connect", () => {
  const status = (n: string) =>
    `Signed in: yes\nSubscribed to events: yes\nScreen sharing: allowed (${n} active)\nRemote shell: allowed (0 sessions active)\n`;
  it("counts the screen-sharing sessions, not the remote shell's", () => {
    expect(parseConnectStatus(status("1 session"))).toBe(1);
    expect(parseConnectStatus(status("0 sessions"))).toBe(0);
    expect(parseConnectStatus(status("2 sessions"))).toBe(2);
  });
  it("is null when it cannot tell", () => {
    expect(parseConnectStatus("")).toBeNull();
    expect(parseConnectStatus("Signed in: no\nRemote shell: allowed (1 session active)\n")).toBeNull();
  });
  it("runs rpi-connect status and restarts the user's wayvnc unit, no sudo", async () => {
    const seen: string[][] = [];
    const share = rpiConnectShare(async (cmd, args) => {
      seen.push([cmd, ...args]);
      return status("1 session");
    });
    expect(await share.sessions()).toBe(1);
    await share.restart();
    expect(seen).toEqual([["rpi-connect", "status"], ["systemctl", "--user", "restart", "rpi-connect-wayvnc.service"]]);
  });
  it("rpi-connect that fails to run reads as null", async () => {
    const share = rpiConnectShare(async () => {
      throw new Error("not found");
    });
    expect(await share.sessions()).toBeNull();
  });
});

describe("who may call it", () => {
  it("only this Pi's own address", () => {
    expect(hostAllowed("127.0.0.1:8788", 8788)).toBe(true);
    expect(hostAllowed("localhost:8788", 8788)).toBe(true);
    expect(hostAllowed("192.168.1.5:8788", 8788)).toBe(false);
    expect(hostAllowed("evil.example:8788", 8788)).toBe(false);
    expect(hostAllowed(undefined, 8788)).toBe(false);
  });

  const servers: http.Server[] = [];
  afterEach(() => servers.splice(0).forEach((s) => s.close()));

  async function start() {
    const screen = new FakeScreen();
    const service = new ScreenService({ screen, failSafeMs: 120_000 });
    await service.start();
    const server = createScreenServer(service, { origin: "http://127.0.0.1:8787", port: 0 });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    // Configured with port 0, so the Host it accepts is "127.0.0.1:0"; the requests below send that.
    const port = (server.address() as AddressInfo).port;
    return { screen, port };
  }

  function call(port: number, method: string, pathname: string, headers: Record<string, string>) {
    return new Promise<{ status: number; body: string; acao?: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, method, path: pathname, headers }, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body, acao: res.headers["access-control-allow-origin"] as string | undefined }));
      });
      req.on("error", reject);
      req.end();
    });
  }

  it("the wall page can read and switch; others cannot", async () => {
    const { screen, port } = await start();
    const host = "127.0.0.1:0";
    const wall = { host, origin: "http://127.0.0.1:8787" };
    const read = await call(port, "GET", "/screen", wall);
    expect(read.status).toBe(200);
    expect(read.acao).toBe("http://127.0.0.1:8787");
    expect(JSON.parse(read.body)).toEqual({ power: "on", wakes: 0 });

    expect((await call(port, "POST", "/screen/off?seen=0", wall)).status).toBe(200);
    expect(screen.actual).toBe("off");

    expect((await call(port, "POST", "/screen/on", { host, origin: "https://evil.example" })).status).toBe(403);
    expect((await call(port, "POST", "/screen/on", { host })).status).toBe(403);
    expect((await call(port, "GET", "/screen", { host: "evil.example:0", origin: wall.origin })).status).toBe(403);
    expect(screen.actual).toBe("off");

    expect((await call(port, "GET", "/screen", { host })).status).toBe(200);
    expect((await call(port, "GET", "/nothing", wall)).status).toBe(404);
  });
});

describe("watching the touchscreen", () => {
  it("only the event files", () => {
    expect(isInputEvent("usb-Jieli_Technology_USB_Composite_Device_X-event-if00")).toBe(true);
    expect(isInputEvent("usb-Jieli_Technology_USB_Composite_Device_X-event-mouse")).toBe(true);
    expect(isInputEvent("usb-Jieli_Technology_USB_Composite_Device_X-mouse")).toBe(false);
  });

  it("any read from any of them is a touch, and a file plugged in later is picked up", async () => {
    const streams = new Map<string, PassThrough>();
    let names = ["a-event-if00", "a-mouse"];
    let touches = 0;
    const w = watchInputs({
      dir: "/dev/input/by-id",
      onInput: () => (touches += 1),
      list: async () => names,
      open: (f) => {
        const s = new PassThrough();
        streams.set(f, s);
        return s;
      },
    });
    await w.scan();
    expect([...streams.keys()]).toEqual(["/dev/input/by-id/a-event-if00"]);
    streams.get("/dev/input/by-id/a-event-if00")!.write(Buffer.alloc(24));
    names = [...names, "b-event-mouse"];
    await w.scan();
    await w.scan();
    expect(streams.size).toBe(2);
    streams.get("/dev/input/by-id/b-event-mouse")!.write(Buffer.alloc(24));
    await new Promise((r) => setImmediate(r));
    expect(touches).toBe(2);
    w.stop();
  });

  it("a file that goes away is opened again when it comes back", async () => {
    const opened: string[] = [];
    const last = new Map<string, PassThrough>();
    const w = watchInputs({
      dir: "/d",
      onInput: () => undefined,
      list: async () => ["t-event-if00"],
      open: (f) => {
        opened.push(f);
        const s = new PassThrough();
        last.set(f, s);
        return s;
      },
    });
    await w.scan();
    last.get("/d/t-event-if00")!.destroy();
    await new Promise((r) => setImmediate(r));
    await w.scan();
    expect(opened).toEqual(["/d/t-event-if00", "/d/t-event-if00"]);
    w.stop();
  });
});
