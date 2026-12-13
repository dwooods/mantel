/**
 * The throughput watchdog (deploy/pi/mantel-wifi-throughput.sh) runs the real script with bash, with curl, ping, nmcli,
 * modprobe and systemctl replaced by fakes on PATH and a made-up /sys tree. What matters:
 * - it never acts on one bad check, on a dead internet (the router answers, the internet does not), or when off Wi-Fi;
 * - it acts after about 3 minutes, not 9, and between the 15-minute downloads it pings the router every minute, so a
 *   link that is joined but passes nothing (2026-12-13: the router silent too) is caught and acted on;
 * - a confirmed stall reloads the driver first (holders such as brcmfmac_cyw removed before brcmfmac), and reboots only
 *   if that did not help;
 * - the daily caps hold across runs (they live in the state file), and watch mode changes nothing.
 * The fakes answer instantly; timing on the real chip is unverified until it runs on the Pi.
 */
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = path.resolve("deploy/pi/mantel-wifi-throughput.sh");
let base: string;
let fake: string;
let bin: string;
let sys: string;
let state: string;

const FAST = "0 0.9 2000000";
const SLOW = "0 9.5 2000000";
const TIMEOUT = "28 20.0 400000";

async function tool(name: string, body: string): Promise<void> {
  const p = path.join(bin, name);
  await writeFile(p, `#!/bin/bash\nF=${JSON.stringify(fake)}\necho "${name} $*" >> "$F/calls"\n${body}\n`);
  await chmod(p, 0o755);
}

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "wifi-tp-"));
  fake = path.join(base, "fake");
  bin = path.join(base, "bin");
  sys = path.join(base, "sys");
  state = path.join(base, "state");
  await mkdir(fake, { recursive: true });
  await mkdir(bin, { recursive: true });
  await mkdir(path.join(sys, "module/brcmfmac/holders"), { recursive: true });
  await mkdir(path.join(sys, "module/brcmfmac_cyw"), { recursive: true });
  await symlink(path.join(sys, "module/brcmfmac_cyw"), path.join(sys, "module/brcmfmac/holders/brcmfmac_cyw"));
  await mkdir(path.join(sys, "class/net/wlan0/device/driver"), { recursive: true });
  await symlink(path.join(sys, "module/brcmfmac"), path.join(sys, "class/net/wlan0/device/driver/module"));
  await writeFile(path.join(fake, "nm"), "lo:loopback:connected (externally)\nwlan0:wifi:connected\n");
  await writeFile(path.join(fake, "nm-after"), "wlan0:wifi:connected\n");
  await writeFile(path.join(fake, "ping"), "0");
  await writeFile(path.join(fake, "route"), "default via 192.168.1.1 proto dhcp src 192.168.1.50 metric 600\n");
  await writeFile(path.join(fake, "uptime"), "7200.12 100.00\n");
  // curl: answers from the queue, one line per call ("exit seconds bytes"); the last line repeats.
  await tool(
    "curl",
    `line=$(head -n 1 "$F/curl"); [ "$(wc -l < "$F/curl")" -gt 1 ] && sed -i 1d "$F/curl"
set -- $line; printf '%s %s' "$2" "$3"; exit "$1"`,
  );
  // ping: "$F/ping-<host>" when it exists, else "$F/ping" (the exit code).
  await tool("ping", `h="\${@: -1}"; if [ -f "$F/ping-$h" ]; then exit "$(cat "$F/ping-$h")"; fi; exit "$(cat "$F/ping")"`);
  await tool("ip", `cat "$F/route"`);
  await tool("nmcli", `cat "$F/nm"`);
  await tool(
    "modprobe",
    `if [ "$1" = -r ]; then echo "wlan0:wifi:unavailable" > "$F/nm"; else cp "$F/nm-after" "$F/nm"; fi`,
  );
  await tool("systemctl", "exit 0");
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

function curlAnswers(...lines: string[]): Promise<void> {
  return writeFile(path.join(fake, "curl"), `${lines.join("\n")}\n`);
}
function run(env: Record<string, string> = {}): { out: string; code: number } {
  try {
    const out = execFileSync("bash", [SCRIPT], {
      env: {
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        STATE_DIRECTORY: state,
        WT_SYS: sys,
        WT_UPTIME_FILE: path.join(fake, "uptime"),
        WT_SLEEP: "true",
        ...env,
      },
      encoding: "utf8",
    });
    return { out, code: 0 };
  } catch (e) {
    const err = e as { stdout?: string; status?: number };
    return { out: err.stdout ?? "", code: err.status ?? -1 };
  }
}
const calls = async () => (await readFile(path.join(fake, "calls"), "utf8").catch(() => "")).split("\n").filter(Boolean);
const acted = async () => (await calls()).filter((c) => c.startsWith("modprobe") || c.startsWith("systemctl"));
const actions = () => readFile(path.join(state, "actions"), "utf8").catch(() => "");

describe("deploy/pi/mantel-wifi-throughput.sh", () => {
  it("does nothing more than one probe when the Wi-Fi is fast", async () => {
    await curlAnswers(FAST);
    const r = run();
    expect(r.code).toBe(0);
    expect(r.out).toBe("");
    expect((await calls()).filter((c) => c.startsWith("curl"))).toHaveLength(1);
    expect(await acted()).toEqual([]);
  });

  it("asks for WT_BYTES from the probe address", async () => {
    await curlAnswers("0 0.5 1000000");
    run({ WT_BYTES: "1000000" });
    expect((await calls()).find((c) => c.startsWith("curl"))).toContain("https://speed.cloudflare.com/__down?bytes=1000000");
  });

  it("calls one slow probe followed by a fine one a passing slowdown, and does nothing", async () => {
    await curlAnswers(SLOW, FAST);
    const r = run();
    expect(r.out).toMatch(/recovered by itself; nothing done/);
    expect(await acted()).toEqual([]);
  });

  it("does nothing when the router answers but the internet does not (the internet is down, not the chip)", async () => {
    await curlAnswers(TIMEOUT);
    await writeFile(path.join(fake, "ping-1.1.1.1"), "1");
    const r = run();
    expect(r.out).toMatch(/internet is down/);
    expect(await acted()).toEqual([]);
    expect((await calls()).filter((c) => c.startsWith("curl"))).toHaveLength(1);
  });

  it("does nothing when no Wi-Fi device is connected (the reconnect watchdog's job)", async () => {
    await writeFile(path.join(fake, "nm"), "wlan0:wifi:disconnected\n");
    await curlAnswers(TIMEOUT);
    run();
    expect((await calls()).some((c) => c.startsWith("curl"))).toBe(false);
  });

  it("waits out the first minutes after boot", async () => {
    await writeFile(path.join(fake, "uptime"), "120.5 10.0\n");
    await curlAnswers(TIMEOUT);
    run();
    expect(await calls()).toEqual([]);
  });

  it("does nothing at all when off", async () => {
    await curlAnswers(TIMEOUT);
    run({ WT_MODE: "off" });
    expect(await calls()).toEqual([]);
  });

  it("refuses an unknown mode rather than guessing", async () => {
    await curlAnswers(TIMEOUT);
    const r = run({ WT_MODE: "reboot" });
    expect(r.code).toBe(2);
    expect(await calls()).toEqual([]);
  });

  it("treats a short download as slow even when curl exits 0", async () => {
    await curlAnswers("0 0.4 50000", FAST);
    const r = run();
    expect(r.out).toMatch(/short-50000B/);
    expect(await acted()).toEqual([]);
  });

  it("on a confirmed stall, reloads the driver (holder first), and stops there when that fixes it", async () => {
    await curlAnswers(SLOW, SLOW, SLOW, TIMEOUT, FAST);
    const r = run();
    expect(await acted()).toEqual([
      "modprobe -r brcmfmac_cyw",
      "modprobe -r brcmfmac",
      "modprobe brcmfmac",
      "modprobe brcmfmac_cyw",
    ]);
    expect(r.out).toMatch(/back to normal after the reload/);
    expect(await actions()).toMatch(/^reload \d+\n$/);
  });

  it("acts on a stall that lasts about 3 minutes: the confirmation gaps add up to 180 s, not the old 540", async () => {
    await tool("nap", `exit 0`);
    await curlAnswers(SLOW, SLOW, SLOW, SLOW, FAST);
    run({ WT_SLEEP: path.join(bin, "nap") });
    const c = await calls();
    const before = c.slice(0, c.findIndex((x) => x.startsWith("modprobe")));
    const waited = before.filter((x) => x.startsWith("nap ")).reduce((n, x) => n + Number(x.split(" ")[1]), 0);
    expect(waited).toBeGreaterThanOrEqual(180);
    expect(waited).toBeLessThan(300);
  });

  it("leaves a collapse alone when it clears before the last confirming probe", async () => {
    await curlAnswers(TIMEOUT, SLOW, SLOW, FAST);
    const r = run();
    expect(await acted()).toEqual([]);
    expect(r.out).toMatch(/probe 4 fine/);
  });

  it("after a reload, gives the link a few probes before rebooting", async () => {
    await curlAnswers(SLOW, SLOW, SLOW, SLOW, SLOW, FAST);
    const r = run();
    expect((await acted()).some((x) => x.startsWith("systemctl"))).toBe(false);
    expect(r.out).toMatch(/after the reload, probe 1 slow/);
    expect(r.out).toMatch(/back to normal after the reload/);
  });

  it("needs every confirmation probe slow before it acts", async () => {
    await curlAnswers(SLOW, SLOW, SLOW, FAST);
    run();
    expect(await acted()).toEqual([]);
  });

  it("reboots when the reload did not help", async () => {
    await curlAnswers(SLOW);
    const r = run();
    const a = await acted();
    expect(a.slice(0, 2)).toEqual(["modprobe -r brcmfmac_cyw", "modprobe -r brcmfmac"]);
    expect(a.at(-1)).toBe("systemctl reboot");
    expect(r.out).toMatch(/still slow after the reload/);
    expect(await actions()).toMatch(/^reload \d+\nreboot \d+\n$/);
  });

  it("reboots when the reload left the Pi off Wi-Fi, even past the reboot cap", async () => {
    await curlAnswers(SLOW);
    await writeFile(path.join(fake, "nm-after"), "wlan0:wifi:disconnected\n");
    await mkdir(state, { recursive: true });
    await writeFile(path.join(state, "actions"), `reboot ${Math.floor(Date.now() / 1000) - 60}\n`);
    const r = run({ WT_REJOIN_WAIT: "10" });
    expect((await acted()).at(-1)).toBe("systemctl reboot");
    expect(r.out).toMatch(/not back on Wi-Fi/);
  });

  it("keeps to the reload cap across runs, then reboots instead", async () => {
    await mkdir(state, { recursive: true });
    const t = Math.floor(Date.now() / 1000);
    await writeFile(path.join(state, "actions"), `reload ${t - 3000}\nreload ${t - 2000}\nreload ${t - 1000}\n`);
    await curlAnswers(SLOW);
    const r = run();
    const a = await acted();
    expect(a.some((c) => c.startsWith("modprobe"))).toBe(false);
    expect(a).toEqual(["systemctl reboot"]);
    expect(r.out).toMatch(/cap 3/);
  });

  it("does not reboot twice in a day: past both caps it only logs", async () => {
    await mkdir(state, { recursive: true });
    const t = Math.floor(Date.now() / 1000);
    await writeFile(path.join(state, "actions"), `reload ${t - 9000}\nreload ${t - 8000}\nreload ${t - 7000}\nreboot ${t - 6000}\n`);
    await curlAnswers(SLOW);
    const r = run();
    expect(await acted()).toEqual([]);
    expect(r.out).toMatch(/nothing more done/);
  });

  it("forgets actions older than a day", async () => {
    await mkdir(state, { recursive: true });
    const old = Math.floor(Date.now() / 1000) - 90000;
    await writeFile(path.join(state, "actions"), `reload ${old}\nreload ${old}\nreload ${old}\nreboot ${old}\n`);
    await curlAnswers(SLOW, SLOW, SLOW, SLOW, FAST);
    run();
    expect((await acted())[0]).toBe("modprobe -r brcmfmac_cyw");
  });

  it("in watch mode logs what it would do and changes nothing", async () => {
    await curlAnswers(SLOW);
    const r = run({ WT_MODE: "watch" });
    expect(r.out).toMatch(/watch mode: would reload brcmfmac/);
    expect(await acted()).toEqual([]);
    expect(await actions()).toBe("");
  });

  it("works with whatever Wi-Fi device is connected, and reloads that device's driver", async () => {
    await mkdir(path.join(sys, "module/mt76x0u/holders"), { recursive: true });
    await mkdir(path.join(sys, "class/net/wlx0/device/driver"), { recursive: true });
    await symlink(path.join(sys, "module/mt76x0u"), path.join(sys, "class/net/wlx0/device/driver/module"));
    await writeFile(path.join(fake, "nm"), "wlan0:wifi:unavailable\nwlx0:wifi:connected\n");
    await writeFile(path.join(fake, "nm-after"), "wlx0:wifi:connected\n");
    await curlAnswers(SLOW, SLOW, SLOW, SLOW, FAST);
    run();
    expect(await acted()).toEqual(["modprobe -r mt76x0u", "modprobe mt76x0u"]);
  });

  it("with WT_IFACE set, watches only that device", async () => {
    await writeFile(path.join(fake, "nm"), "wlan0:wifi:connected\n");
    await curlAnswers(TIMEOUT);
    run({ WT_IFACE: "wlx0" });
    expect(await calls()).toEqual(["nmcli -t -f DEVICE,TYPE,STATE device status"]);
  });

  describe("between downloads (the last one under 15 minutes ago)", () => {
    beforeEach(async () => {
      await mkdir(state, { recursive: true });
      await writeFile(path.join(state, "last-probe"), `${Math.floor(Date.now() / 1000) - 120}\n`);
    });

    it("only pings the router, and downloads nothing, when the router answers", async () => {
      await curlAnswers(TIMEOUT);
      const r = run();
      expect(r.out).toBe("");
      const c = await calls();
      expect(c.some((x) => x.startsWith("curl"))).toBe(false);
      expect(c.filter((x) => x.startsWith("ping"))).toEqual(["ping -c 3 -W 2 192.168.1.1"]);
    });

    it("2026-12-13: joined but nothing gets through, router silent too: reloads the driver after about 3 minutes", async () => {
      await tool("nap", `exit 0`);
      await writeFile(path.join(fake, "ping"), "1");
      await curlAnswers(TIMEOUT, TIMEOUT, TIMEOUT, FAST);
      await writeFile(path.join(fake, "nm-after"), "wlan0:wifi:connected\n");
      const r = run({ WT_SLEEP: path.join(bin, "nap") });
      expect(r.out).toMatch(/router did not answer/);
      expect(r.out).toMatch(/the Pi's own link is dead/);
      expect(await acted()).toEqual([
        "modprobe -r brcmfmac_cyw",
        "modprobe -r brcmfmac",
        "modprobe brcmfmac",
        "modprobe brcmfmac_cyw",
      ]);
      const c = await calls();
      const before = c.slice(0, c.findIndex((x) => x.startsWith("modprobe")));
      const waited = before.filter((x) => x.startsWith("nap ")).reduce((n, x) => n + Number(x.split(" ")[1]), 0);
      expect(waited).toBe(180);
    });

    it("leaves a router blip alone when the next checks are fine", async () => {
      await writeFile(path.join(fake, "ping"), "1");
      await curlAnswers(FAST);
      const r = run();
      expect(r.out).toMatch(/recovered by itself; nothing done/);
      expect(await acted()).toEqual([]);
    });

    it("does nothing when the router stops answering but answers again before it acts", async () => {
      await writeFile(path.join(fake, "ping"), "1");
      await curlAnswers(TIMEOUT);
      // The router answers again by the final check, but the internet does not: an outage, not the chip.
      await tool(
        "ping",
        `h="\${@: -1}"; n=$(cat "$F/pings" 2>/dev/null || echo 0); echo $((n + 1)) > "$F/pings"
if [ "$h" = 192.168.1.1 ] && [ "$n" -ge 2 ]; then exit 0; fi; exit 1`,
      );
      const r = run();
      expect(r.out).toMatch(/internet is down/);
      expect(await acted()).toEqual([]);
    });

    it("downloads again once 15 minutes have passed", async () => {
      await writeFile(path.join(state, "last-probe"), `${Math.floor(Date.now() / 1000) - 901}\n`);
      await curlAnswers(FAST);
      run();
      expect((await calls()).filter((x) => x.startsWith("curl"))).toHaveLength(1);
      expect(Number(await readFile(path.join(state, "last-probe"), "utf8"))).toBeGreaterThan(Date.now() / 1000 - 10);
    });

    it("without a router route, skips the ping and waits for the next download", async () => {
      await writeFile(path.join(fake, "route"), "");
      await writeFile(path.join(fake, "ping"), "1");
      await curlAnswers(TIMEOUT);
      run();
      expect(await calls()).toEqual(["nmcli -t -f DEVICE,TYPE,STATE device status", "ip -4 route show default dev wlan0"]);
    });
  });
});

describe("the throughput watchdog's units", () => {
  const unit = (f: string) => readFile(path.resolve("deploy/pi", f), "utf8");

  it("runs as root (it reloads a driver and may reboot), from the installed path, with a state folder", async () => {
    const s = await unit("mantel-wifi-throughput.service");
    expect(s).not.toMatch(/^User=/m);
    expect(s).toMatch(/^ExecStart=\/usr\/local\/sbin\/mantel-wifi-throughput$/m);
    expect(s).toMatch(/^StateDirectory=mantel-wifi-throughput$/m);
    expect(s).toMatch(/^EnvironmentFile=-\/etc\/mantel-wifi-throughput\.env$/m);
  });

  it("first runs 10 minutes after boot (inside the script's boot grace it would do nothing), then every minute", async () => {
    const t = await unit("mantel-wifi-throughput.timer");
    expect(t).toMatch(/^OnBootSec=10min$/m);
    expect(t).toMatch(/^OnUnitInactiveSec=1min$/m);
  });
});
