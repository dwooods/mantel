/**
 * The HDMI hold (deploy/pi/mantel-hdmi-hold.sh) runs the real script with bash against a made-up /sys/class/drm.
 * What matters: it holds the port that has the monitor, whichever that is, and never an empty one (a held empty port
 * would give the desktop a second, invisible screen); it waits for a monitor that is slow at boot; it fails out loud.
 * The files here are plain files: that the kernel keeps a held port connected was seen on the Pi, not here.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = path.resolve("deploy/pi/mantel-hdmi-hold.sh");
let drm: string;

const file = (port: string) => path.join(drm, port, "status");
const port = async (name: string, status: string) => {
  await mkdir(path.join(drm, name), { recursive: true });
  await writeFile(file(name), `${status}\n`);
};
const read = async (name: string) => (await readFile(file(name), "utf8")).trim();
const env = (tries: number, pause: string) => ({ ...process.env, HH_DRM: drm, HH_TRIES: String(tries), HH_PAUSE: pause });
const run = (...args: string[]) => spawnSync("bash", [SCRIPT, ...args], { env: env(2, "0"), encoding: "utf8" });

beforeEach(async () => {
  drm = await mkdtemp(path.join(tmpdir(), "hdmi-hold-"));
});
afterEach(async () => {
  await rm(drm, { recursive: true, force: true });
});

describe("the HDMI hold", () => {
  it.each([
    ["card1-HDMI-A-1", "card1-HDMI-A-2"],
    ["card1-HDMI-A-2", "card1-HDMI-A-1"],
  ])("holds %s when the monitor is there, and leaves %s alone", async (used, empty) => {
    await port(used, "connected");
    await port(empty, "disconnected");
    const r = run("hold");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`holding ${used}`);
    expect(await read(used)).toBe("on");
    expect(await read(empty)).toBe("disconnected");
  });

  it("leaves other kinds of output alone", async () => {
    await port("card1-HDMI-A-2", "connected");
    await port("card1-Writeback-1", "connected");
    expect(run("hold").status).toBe(0);
    expect(await read("card1-Writeback-1")).toBe("connected");
  });

  it("waits for a monitor that shows up late", async () => {
    await port("card1-HDMI-A-2", "disconnected");
    const child = spawn("bash", [SCRIPT, "hold"], { env: env(100, "0.05") });
    const done = new Promise<number | null>((resolve) => child.on("close", resolve));
    await new Promise((r) => setTimeout(r, 300));
    expect(await read("card1-HDMI-A-2")).toBe("disconnected");
    await port("card1-HDMI-A-2", "connected");
    expect(await done).toBe(0);
    expect(await read("card1-HDMI-A-2")).toBe("on");
  });

  it("fails and says so when no monitor ever shows up", async () => {
    await port("card1-HDMI-A-1", "disconnected");
    const r = run("hold");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no monitor found");
    expect(await read("card1-HDMI-A-1")).toBe("disconnected");
  });

  it("release puts every HDMI port back to noticing the monitor", async () => {
    await port("card1-HDMI-A-1", "disconnected");
    await port("card1-HDMI-A-2", "connected");
    expect(run("release").status).toBe(0);
    expect(await read("card1-HDMI-A-1")).toBe("detect");
    expect(await read("card1-HDMI-A-2")).toBe("detect");
  });

  it("does nothing without a known command", async () => {
    await port("card1-HDMI-A-2", "connected");
    expect(run().status).toBe(2);
    expect(await read("card1-HDMI-A-2")).toBe("connected");
  });
});
