import { describe, expect, it } from "vitest";
import { KioskWatchdog } from "../src/kiosk-watchdog.js";
import { ScreenService, type Power, type ScreenSwitch } from "../src/screen.js";

const MIN = 60_000;

function setup(over: { restart?: (() => Promise<void>) | null } = {}) {
  const clock = { t: 1_000_000 };
  const lines: string[] = [];
  let restarts = 0;
  const restart = over.restart === undefined ? async () => void (restarts += 1) : over.restart;
  const dog = new KioskWatchdog({
    silentMs: 2 * MIN,
    backoffMs: 10 * MIN,
    maxBackoffMs: 60 * MIN,
    restart,
    now: () => clock.t,
    log: (l) => lines.push(l),
  });
  return { clock, lines, dog, count: () => restarts };
}

describe("the wall page going silent restarts the browser", () => {
  it("does nothing while the page keeps asking", async () => {
    const s = setup();
    for (let i = 0; i < 100; i += 1) {
      s.clock.t += 5_000;
      expect(await s.dog.tick(s.clock.t - 5_000)).toBe("ok");
    }
    expect(s.count()).toBe(0);
  });

  it("does not restart before the page has been silent for the whole time", async () => {
    const s = setup();
    const lastAsked = s.clock.t;
    s.clock.t += 2 * MIN - 1;
    expect(await s.dog.tick(lastAsked)).toBe("ok");
    expect(s.count()).toBe(0);
  });

  it("restarts once when the page has been silent long enough, and says so", async () => {
    const s = setup();
    const lastAsked = s.clock.t;
    s.clock.t += 2 * MIN;
    expect(await s.dog.tick(lastAsked)).toBe("restarted");
    expect(s.count()).toBe(1);
    expect(s.lines.join("\n")).toMatch(/silent for 120 s; restarting the browser/);
  });

  it("a page that stays silent is not restarted every tick: the wait doubles, up to the cap", async () => {
    const s = setup();
    const lastAsked = s.clock.t;
    const at: number[] = [];
    const start = s.clock.t;
    // Four hours of 5-second ticks with a page that never comes back.
    for (let i = 0; i < (4 * 60 * MIN) / 5_000; i += 1) {
      s.clock.t += 5_000;
      if ((await s.dog.tick(lastAsked)) === "restarted") at.push((s.clock.t - start) / MIN);
    }
    // 2 min, then 10, 20, 40, 60, 60 minutes apart.
    expect(at).toEqual([2, 12, 32, 72, 132, 192]);
  });

  it("the page coming back resets the wait, so a later death is handled at once", async () => {
    const s = setup();
    let lastAsked = s.clock.t;
    s.clock.t += 2 * MIN;
    expect(await s.dog.tick(lastAsked)).toBe("restarted");
    // The new page asks 20 seconds later, and keeps asking for an hour.
    s.clock.t += 20_000;
    lastAsked = s.clock.t;
    expect(await s.dog.tick(lastAsked)).toBe("ok");
    expect(s.lines.join("\n")).toMatch(/wall page is asking again/);
    s.clock.t += 60 * MIN;
    lastAsked = s.clock.t;
    // It dies again: two minutes of silence is enough, not two minutes plus a doubled wait.
    s.clock.t += 2 * MIN;
    expect(await s.dog.tick(lastAsked)).toBe("restarted");
    expect(s.count()).toBe(2);
  });

  it("a page that dies again within the wait is not restarted until the wait is over", async () => {
    const s = setup();
    let lastAsked = s.clock.t;
    s.clock.t += 2 * MIN;
    await s.dog.tick(lastAsked);
    s.clock.t += 20_000;
    lastAsked = s.clock.t; // back
    await s.dog.tick(lastAsked);
    s.clock.t += 2 * MIN; // silent again, 2 min 20 s after the restart
    expect(await s.dog.tick(lastAsked)).toBe("waiting");
    expect(s.count()).toBe(1);
    s.clock.t += 8 * MIN; // 10 min 20 s after the restart
    expect(await s.dog.tick(lastAsked)).toBe("restarted");
  });

  it("after several failed tries, the page coming back brings the wait down to the first one again", async () => {
    const s = setup();
    let lastAsked = s.clock.t;
    const start = s.clock.t;
    // Silent through three restarts: at 2, 12 and 32 minutes. The next would be 40 minutes later.
    while (s.clock.t - start < 33 * MIN) {
      s.clock.t += 5_000;
      await s.dog.tick(lastAsked);
    }
    expect(s.count()).toBe(3);
    // The page comes back, then dies again.
    lastAsked = s.clock.t;
    expect(await s.dog.tick(lastAsked)).toBe("ok");
    s.clock.t = start + 43 * MIN; // 11 minutes after the last restart, 10 minutes silent
    expect(await s.dog.tick(lastAsked)).toBe("restarted");
    expect(s.count()).toBe(4);
  });

  it("two ticks while a restart is still running start only one", async () => {
    let release: () => void = () => undefined;
    let started = 0;
    const s = setup({
      restart: () => {
        started += 1;
        return new Promise<void>((r) => (release = r));
      },
    });
    const lastAsked = s.clock.t;
    s.clock.t += 2 * MIN;
    const first = s.dog.tick(lastAsked);
    s.clock.t += 5_000;
    expect(await s.dog.tick(lastAsked)).toBe("waiting");
    release();
    expect(await first).toBe("restarted");
    expect(started).toBe(1);
  });

  it("a restart command that fails is logged, does not throw, and waits like any other try", async () => {
    let tries = 0;
    const s = setup({
      restart: async () => {
        tries += 1;
        throw new Error("no such file");
      },
    });
    const lastAsked = s.clock.t;
    s.clock.t += 2 * MIN;
    expect(await s.dog.tick(lastAsked)).toBe("failed");
    expect(s.lines.join("\n")).toMatch(/restart failed \(no such file\)/);
    s.clock.t += 5_000;
    expect(await s.dog.tick(lastAsked)).toBe("waiting");
    expect(tries).toBe(1);
  });

  it("with no restart command it only says so, once", async () => {
    const s = setup({ restart: null });
    const lastAsked = s.clock.t;
    s.clock.t += MIN;
    for (let i = 0; i < 50; i += 1) {
      s.clock.t += MIN;
      expect(await s.dog.tick(lastAsked)).toBe("disabled");
    }
    expect(s.lines.filter((l) => /no restart command/.test(l))).toHaveLength(1);
  });
});

describe("what the watchdog reads from the screen service", () => {
  it("lastAskedAt moves when the page asks, and only then", async () => {
    const clock = { t: 5_000 };
    const fake: ScreenSwitch = { read: async (): Promise<Power> => "on", set: async () => undefined };
    const service = new ScreenService({ screen: fake, failSafeMs: 120_000, now: () => clock.t });
    await service.start();
    expect(service.lastAskedAt()).toBe(5_000);
    clock.t = 9_000;
    await service.check();
    await service.touched();
    expect(service.lastAskedAt()).toBe(5_000);
    service.asked();
    expect(service.lastAskedAt()).toBe(9_000);
    clock.t = 12_000;
    await service.request("on");
    expect(service.lastAskedAt()).toBe(12_000);
  });
});

describe("the restart script", () => {
  it("turns the screen on before it starts the browser, and starts it in a unit of its own", async () => {
    const { readFile } = await import("node:fs/promises");
    const script = await readFile(new URL("../deploy/pi/mantel-kiosk-restart.sh", import.meta.url), "utf8");
    const code = script.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    const on = code.indexOf("wlopm --on");
    const start = code.indexOf("systemd-run --user");
    const stop = code.indexOf("pkill -KILL");
    expect(on).toBeGreaterThan(stop);
    expect(start).toBeGreaterThan(on);
    expect(code).toMatch(/--user-data-dir=\$profile/);
  });
});
