import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { MediaLibrary } from "../src/media.js";
import { createServer } from "../src/server.js";
import { joinReason, okPassword, okSsid, parseNetworks, splitTerse, WifiControl, type Nmcli } from "../src/wifi.js";

// Placeholder names only; never the household's networks.
const HOME = "Example Home";
const NEW = "Example: Guest\\5G";
const PASSWORD = "correct horse battery";

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const terse = (s: string) => s.replace(/\\/g, "\\\\").replace(/:/g, "\\:");

/**
 * A small NetworkManager: saved profiles, one active, networks in the air with their passwords. Every answer
 * waits a few ms, so overlapping calls really overlap. Records each call's arguments and standard input.
 */
function fakeNm(opts: { wrongJoinsAnyway?: boolean; scanDenied?: boolean; slowBack?: number; savedRefused?: string[] } = {}) {
  let n = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  const air = [
    { ssid: HOME, signal: 61, security: "WPA2", password: "home-pass-123" },
    { ssid: HOME, signal: 40, security: "WPA2", password: "home-pass-123" },
    { ssid: NEW, signal: 80, security: "WPA2 WPA3", password: PASSWORD },
    { ssid: "Example Cafe", signal: 30, security: "", password: "" },
    { ssid: "Example Office", signal: 50, security: "WPA2 802.1X", password: "" },
    { ssid: "", signal: 70, security: "WPA2", password: "" },
  ];
  const homeProfile = { uuid: uuid(), ssid: HOME };
  const state = {
    profiles: [homeProfile] as { uuid: string; ssid: string }[],
    active: homeProfile as { uuid: string; ssid: string } | null,
    /** Still connecting: listed by `--active`, but not up yet. */
    activating: null as { uuid: string; ssid: string } | null,
    /** Looks at `--active` left before a slow "up" is really up (as at the wall, 2026-12-02). */
    upAfterLooks: 0,
  };
  const calls: { args: string[]; input: string }[] = [];
  const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
  const nmcli: Nmcli = async (args, o = {}) => {
    calls.push({ args, input: o.input ?? "" });
    await delay(5);
    const a = args.join(" ");
    if (a === "-t -f DEVICE,TYPE device status") return ok("eth0:ethernet\nwlan0:wifi\nlo:loopback\n");
    if (a.startsWith("-t -f IN-USE,SSID,SIGNAL,SECURITY device wifi list")) {
      if (opts.scanDenied && a.includes("--rescan yes")) return { code: 1, stdout: "", stderr: "Error: Scanning not allowed: not authorized.\n" };
      return ok(air.map((x) => `${state.active && x.ssid === state.active.ssid ? "*" : " "}:${terse(x.ssid)}:${x.signal}:${x.security}`).join("\n") + "\n");
    }
    if (a === "-t -f UUID,TYPE,STATE connection show --active") {
      if (state.activating && --state.upAfterLooks <= 0) {
        state.active = state.activating;
        state.activating = null;
      }
      if (state.activating) return ok(`${state.activating.uuid}:802-11-wireless:activating\n`);
      return ok(state.active ? `${state.active.uuid}:802-11-wireless:activated\n` : "");
    }
    if (a === "-t -f UUID connection show") return ok(state.profiles.map((p) => p.uuid).join("\n") + "\n");
    if (a === "-t -f UUID,TYPE,TIMESTAMP connection show") {
      return ok(["32b07fcb-b90f-3b3c-bb12-32d3f0edab0b:802-3-ethernet:0", ...state.profiles.map((p, i) => `${p.uuid}:802-11-wireless:${1000 + i}`)].join("\n") + "\n");
    }
    if (a.startsWith("-g 802-11-wireless.ssid connection show uuid ")) {
      const p = state.profiles.find((x) => x.uuid === args[args.length - 1]);
      return p ? ok(`${terse(p.ssid)}\n`) : { code: 10, stdout: "", stderr: "Error: unknown connection.\n" };
    }
    if (args.includes("connect")) {
      const ssid = args[args.indexOf("connect") + 1];
      const net = air.find((x) => x.ssid === ssid);
      if (!net) return { code: 10, stdout: "", stderr: `Error: No network with SSID '${ssid}' found.\n` };
      await delay(20);
      let p = state.profiles.find((x) => x.ssid === ssid);
      if (!p) {
        p = { uuid: uuid(), ssid };
        state.profiles.push(p);
      }
      const typed = (o.input ?? "").replace(/\n$/, "");
      if (net.password && typed !== net.password && !opts.wrongJoinsAnyway) {
        state.active = null;
        return { code: 4, stdout: "", stderr: "Error: Connection activation failed: Secrets were required, but not provided.\n" };
      }
      state.active = p;
      return ok(`Device 'wlan0' successfully activated with '${p.uuid}'.\n`);
    }
    if (args[0] === "connection" && args[1] === "delete") {
      state.profiles = state.profiles.filter((p) => p.uuid !== args[3]);
      return ok();
    }
    if (args.includes("up")) {
      const p = state.profiles.find((x) => x.uuid === args[args.indexOf("uuid") + 1]);
      if (!p) return { code: 10, stdout: "", stderr: "Error: unknown connection.\n" };
      await delay(10);
      if (opts.savedRefused?.includes(p.ssid)) {
        // The router has a new password: the saved one is turned away.
        state.active = null;
        return { code: 4, stdout: "", stderr: "Error: Connection activation failed: Secrets were required, but not provided.\n" };
      }
      if (opts.slowBack) {
        // The ask times out; NetworkManager keeps trying and gets there a few looks later.
        state.activating = p;
        state.upAfterLooks = opts.slowBack;
        return { code: 4, stdout: "", stderr: "Error: Connection activation failed: (7) Secrets were required, but not provided.\n" };
      }
      state.active = p;
      return ok();
    }
    return { code: 2, stdout: "", stderr: "Error: unexpected call.\n" };
  };
  return { nmcli, calls, state, homeProfile };
}

describe("reading nmcli", () => {
  it("splits terse lines with escaped colons and backslashes", () => {
    expect(splitTerse("*:a\\:b\\\\c:70:WPA2")).toEqual(["*", "a:b\\c", "70", "WPA2"]);
  });

  it("lists one entry per network, strongest first, hidden ones left out", () => {
    const out = ["*:Home:61:WPA2", " :Home:40:WPA2", " :Guest\\:5G:80:WPA2 WPA3", " ::90:WPA2", " :Cafe:30:", " :Office:50:WPA2 802.1X", " :Bad\u0007:99:"].join("\n");
    expect(parseNetworks(out)).toEqual([
      { ssid: "Guest:5G", signal: 80, secure: true, enterprise: false, current: false },
      { ssid: "Home", signal: 61, secure: true, enterprise: false, current: true },
      { ssid: "Office", signal: 50, secure: true, enterprise: true, current: false },
      { ssid: "Cafe", signal: 30, secure: false, enterprise: false, current: false },
    ]);
  });

  it("takes names up to 32 bytes and WPA passwords of 8 to 63 characters or 64 hex digits", () => {
    expect(okSsid("x".repeat(32))).toBe(true);
    expect(okSsid("x".repeat(33))).toBe(false);
    expect(okSsid("é".repeat(17))).toBe(false);
    expect(okPassword("1234567")).toBe(false);
    expect(okPassword("12345678")).toBe(true);
    expect(okPassword("a".repeat(63))).toBe(true);
    expect(okPassword("a".repeat(64))).toBe(true);
    expect(okPassword("g".repeat(64))).toBe(false);
    expect(okPassword("pass\nword")).toBe(false);
  });

  it("names the reason, never the text", () => {
    expect(joinReason({ code: 4, stdout: "", stderr: "Error: Connection activation failed: Secrets were required, but not provided." })).toBe("wrong_password");
    expect(joinReason({ code: 10, stdout: "", stderr: "Error: No network with SSID 'x' found." })).toBe("not_found");
    expect(joinReason({ code: 1, stdout: "", stderr: "Error: Not authorized to control networking." })).toBe("not_allowed");
    expect(joinReason({ code: -1, stdout: "", stderr: "" })).toBe("failed");
  });
});

describe("joining a network", () => {
  it("joins a network from the last scan, with the password only on nmcli's standard input", async () => {
    const nm = fakeNm();
    const wifi = new WifiControl({ nmcli: nm.nmcli });
    await wifi.scan();
    expect(await wifi.join(NEW, PASSWORD)).toEqual({ ok: true, current: NEW });
    expect(nm.state.active?.ssid).toBe(NEW);
    for (const c of nm.calls) expect(c.args.join(" ")).not.toContain(PASSWORD);
    const connect = nm.calls.find((c) => c.args.includes("connect"))!;
    expect(connect.args).toContain("--ask");
    expect(connect.input).toBe(`${PASSWORD}\n`);
  });

  it("a wrong password deletes the profile it made and brings the old network back", async () => {
    const logs: string[] = [];
    const nm = fakeNm();
    const wifi = new WifiControl({ nmcli: nm.nmcli, log: (m) => logs.push(m) });
    await wifi.scan();
    const r = await wifi.join(NEW, "not the password");
    expect(r).toEqual({ ok: false, reason: "wrong_password", back: HOME, tried: true, previous: HOME });
    expect(nm.state.active).toEqual(nm.homeProfile);
    expect(nm.state.profiles).toEqual([nm.homeProfile]);
    expect(logs.join("\n")).not.toMatch(/not the password|Example/);
  });

  it("never deletes a profile that was saved before the join", async () => {
    const nm = fakeNm();
    const wifi = new WifiControl({ nmcli: nm.nmcli });
    nm.state.profiles.push({ uuid: "00000000-0000-4000-8000-000000000099", ssid: NEW });
    await wifi.scan();
    await wifi.join(NEW, "not the password");
    expect(nm.state.profiles.map((p) => p.uuid)).toContain("00000000-0000-4000-8000-000000000099");
    expect(nm.calls.some((c) => c.args[1] === "delete")).toBe(false);
  });

  it("marks the networks the Pi has a saved profile for", async () => {
    const nm = fakeNm();
    const wifi = new WifiControl({ nmcli: nm.nmcli });
    const r = await wifi.scan();
    if (!r.ok) throw new Error("scan failed");
    expect(r.networks.filter((n) => n.saved).map((n) => n.ssid)).toEqual([HOME]);
  });

  it("rejoins a saved network with no password typed: its own profile, nothing on standard input, no new profile", async () => {
    const logs: string[] = [];
    const nm = fakeNm();
    const wifi = new WifiControl({ nmcli: nm.nmcli, log: (m) => logs.push(m) });
    await wifi.scan();
    expect(await wifi.join(NEW, PASSWORD)).toEqual({ ok: true, current: NEW });
    const profilesBefore = nm.state.profiles.map((p) => p.uuid);
    await wifi.scan();
    const from = nm.calls.length;
    expect(await wifi.join(HOME, "")).toEqual({ ok: true, current: HOME });
    expect(nm.state.active).toEqual(nm.homeProfile);
    const joinCalls = nm.calls.slice(from);
    const up = joinCalls.find((c) => c.args.includes("up"))!;
    expect(up.args).toEqual(["--wait", "60", "connection", "up", "uuid", nm.homeProfile.uuid, "ifname", "wlan0"]);
    expect(joinCalls.some((c) => c.args.includes("connect") || c.args.includes("--ask") || c.input !== "")).toBe(false);
    expect(nm.state.profiles.map((p) => p.uuid)).toEqual(profilesBefore);
    expect(logs).toContain("wifi: joined a saved network");
  });

  it("still asks for a password for a secured network that is not saved", async () => {
    const nm = fakeNm();
    const wifi = new WifiControl({ nmcli: nm.nmcli });
    await wifi.scan();
    expect(await wifi.join(NEW, "")).toMatchObject({ ok: false, reason: "wrong_password", tried: false });
    expect(nm.calls.some((c) => c.args.includes("up") || c.args.includes("connect"))).toBe(false);
  });

  it("a saved network the router turns away keeps its profile, says wrong password, and goes back", async () => {
    const nm = fakeNm({ savedRefused: [HOME] });
    const wifi = new WifiControl({ nmcli: nm.nmcli });
    await wifi.scan();
    expect(await wifi.join(NEW, PASSWORD)).toEqual({ ok: true, current: NEW });
    await wifi.scan();
    const r = await wifi.join(HOME, "");
    expect(r).toMatchObject({ ok: false, reason: "wrong_password", tried: true, previous: NEW, back: NEW });
    expect(nm.state.profiles.map((p) => p.ssid)).toContain(HOME);
    expect(nm.calls.some((c) => c.args[1] === "delete")).toBe(false);
  });

  it("treats a join that lands on another network as failed and goes back", async () => {
    const nm = fakeNm({ wrongJoinsAnyway: true });
    // Make the fake land on the wrong network: the connect activates, but the active one is then not the asked one.
    const real = nm.nmcli;
    const twisted: Nmcli = async (args, o) => {
      const r = await real(args, o);
      if (args.includes("connect")) nm.state.active = { uuid: "00000000-0000-4000-8000-000000000077", ssid: "Example Cafe" };
      return r;
    };
    const w2 = new WifiControl({ nmcli: twisted });
    await w2.scan();
    const r = await w2.join(NEW, PASSWORD);
    expect(r).toMatchObject({ ok: false, reason: "failed", back: HOME, tried: true });
  });

  it("keeps checking after the undo until the old network is really up, as NetworkManager retries", async () => {
    let t = 0;
    const slept: number[] = [];
    const nm = fakeNm({ slowBack: 4 });
    const wifi = new WifiControl({ nmcli: nm.nmcli, now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; } });
    await wifi.scan();
    const r = await wifi.join(NEW, "not the password");
    expect(r).toEqual({ ok: false, reason: "wrong_password", back: HOME, tried: true, previous: HOME });
    expect(slept.length).toBe(3);
  });

  it("says the old network is not back yet when it is still not up after the wait, and stops waiting", async () => {
    let t = 0;
    const nm = fakeNm({ slowBack: 1000 });
    const wifi = new WifiControl({ nmcli: nm.nmcli, now: () => t, sleep: async (ms) => { t += ms; }, backSeconds: 90 });
    await wifi.scan();
    const r = await wifi.join(NEW, "not the password");
    expect(r).toEqual({ ok: false, reason: "wrong_password", back: null, tried: true, previous: HOME });
    expect(t).toBeGreaterThanOrEqual(90_000);
    expect(t).toBeLessThan(95_000);
  });

  it("joins only a network seen in a recent scan, and never an enterprise one", async () => {
    let t = 0;
    const nm = fakeNm();
    const wifi = new WifiControl({ nmcli: nm.nmcli, now: () => t });
    expect(await wifi.join(NEW, PASSWORD)).toEqual({ ok: false, reason: "stale", back: null, tried: false, previous: null });
    await wifi.scan();
    expect(await wifi.join("Example Office", "")).toMatchObject({ ok: false, reason: "unsupported", tried: false });
    expect(await wifi.join("Not Around", PASSWORD)).toMatchObject({ ok: false, reason: "not_found", tried: false });
    t = 11 * 60_000;
    expect(await wifi.join(NEW, PASSWORD)).toMatchObject({ ok: false, reason: "stale", tried: false });
    expect(nm.calls.some((c) => c.args.includes("connect"))).toBe(false);
  });

  it("checks the password's shape before asking NetworkManager, and joins an open network with none", async () => {
    const nm = fakeNm();
    const wifi = new WifiControl({ nmcli: nm.nmcli });
    await wifi.scan();
    expect(await wifi.join(NEW, "short")).toMatchObject({ ok: false, reason: "wrong_password", back: null, tried: false });
    expect(nm.calls.some((c) => c.args.includes("connect"))).toBe(false);
    expect(await wifi.join("Example Cafe", "anything!")).toMatchObject({ ok: false, reason: "invalid" });
    expect(await wifi.join("Example Cafe", "")).toEqual({ ok: true, current: "Example Cafe" });
    const connect = nm.calls.find((c) => c.args.includes("connect"))!;
    expect(connect.args).not.toContain("--ask");
    expect(connect.input).toBe("");
  });

  it("runs one join at a time; a scan or second join meanwhile is busy", async () => {
    const nm = fakeNm();
    const wifi = new WifiControl({ nmcli: nm.nmcli });
    await wifi.scan();
    const first = wifi.join(NEW, PASSWORD);
    await delay(1);
    expect(await wifi.join(NEW, PASSWORD)).toMatchObject({ ok: false, reason: "busy" });
    expect(await wifi.scan()).toEqual({ ok: false, reason: "busy" });
    expect(await wifi.status()).toMatchObject({ busy: true });
    expect(await first).toEqual({ ok: true, current: NEW });
    expect(nm.calls.filter((c) => c.args.includes("connect"))).toHaveLength(1);
    expect(await wifi.status()).toEqual({ available: true, current: NEW, busy: false });
  });

  it("says when scanning is not allowed (no polkit rule)", async () => {
    const nm = fakeNm({ scanDenied: true });
    const wifi = new WifiControl({ nmcli: nm.nmcli });
    expect(await wifi.scan()).toEqual({ ok: false, reason: "not_allowed" });
  });
});

describe("the wall's Wi-Fi routes", () => {
  let dir: string;
  const servers: http.Server[] = [];
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "mantel-wifi-"));
  });
  afterEach(async () => {
    for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
    await rm(dir, { recursive: true, force: true });
  });
  async function serve(wifi?: WifiControl) {
    const lib = new MediaLibrary(dir);
    await lib.refresh();
    const s = createServer(loadConfig({ SCREENSAVER_MEDIA_DIR: dir, SCREENSAVER_PORT: "0" }), lib, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, () => [], async () => null, undefined, wifi);
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    return (s.address() as AddressInfo).port;
  }
  function call(port: number, p: string, opts: { method?: string; body?: string; headers?: Record<string, string> } = {}) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: p, method: opts.method ?? "GET", headers: opts.headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      });
      req.on("error", reject);
      req.end(opts.body);
    });
  }
  const json = (port: number) => ({ "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` });

  it("is off without MANTEL_WIFI", async () => {
    const port = await serve();
    expect((await call(port, "/api/wifi")).status).toBe(404);
    expect((await call(port, "/api/wifi/networks")).status).toBe(404);
  });

  it("scans, joins, and never sends the password back", async () => {
    const nm = fakeNm();
    const port = await serve(new WifiControl({ nmcli: nm.nmcli }));
    expect(JSON.parse((await call(port, "/api/wifi")).body)).toEqual({ available: true, current: HOME, busy: false });
    const list = JSON.parse((await call(port, "/api/wifi/networks")).body);
    expect(list.ok).toBe(true);
    expect(list.networks[0]).toEqual({ ssid: NEW, signal: 80, secure: true, enterprise: false, current: false, saved: false });
    const bad = await call(port, "/api/wifi/join", { method: "POST", headers: json(port), body: JSON.stringify({ ssid: NEW, password: "not the password" }) });
    expect(JSON.parse(bad.body)).toEqual({ ok: false, reason: "wrong_password", back: HOME, tried: true, previous: HOME });
    expect(bad.body).not.toContain("not the password");
    const good = await call(port, "/api/wifi/join", { method: "POST", headers: json(port), body: JSON.stringify({ ssid: NEW, password: PASSWORD }) });
    expect(JSON.parse(good.body)).toEqual({ ok: true, current: NEW });
    expect(good.body).not.toContain(PASSWORD);
  });

  it("joins only from the wall's own page, as JSON, and only by POST", async () => {
    const nm = fakeNm();
    const port = await serve(new WifiControl({ nmcli: nm.nmcli }));
    await call(port, "/api/wifi/networks");
    const body = JSON.stringify({ ssid: NEW, password: PASSWORD });
    expect((await call(port, "/api/wifi/join", { method: "POST", headers: { "Content-Type": "application/json", Origin: "http://example.com" }, body })).status).toBe(403);
    expect((await call(port, "/api/wifi/join", { method: "POST", headers: { "Content-Type": "text/plain", Origin: `http://127.0.0.1:${port}` }, body })).status).toBe(403);
    expect((await call(port, "/api/wifi/join")).status).toBe(405);
    expect((await call(port, "/api/wifi/join", { method: "POST", headers: json(port), body: "x".repeat(2000) })).status).toBe(413);
    expect(nm.calls.some((c) => c.args.includes("connect"))).toBe(false);
  });
});

describe("the reconnect watchdog", () => {
  const OLD = "00000000-0000-4000-8000-0000000000a1";
  const LAST = "00000000-0000-4000-8000-0000000000a2";
  const MANUAL = "00000000-0000-4000-8000-0000000000a3";
  const WIRED = "00000000-0000-4000-8000-0000000000a4";
  /** NetworkManager as seen at the wall on 2026-12-02: a saved home profile, the device sat "disconnected". */
  function fakeDown(opts: { profiles?: string } = {}) {
    const st = { state: "disconnected", ups: [] as string[][] };
    const nmcli: Nmcli = async (args) => {
      await delay(5);
      const a = args.join(" ");
      if (a === "-t -f DEVICE,TYPE,STATE device status") return { code: 0, stdout: `eth0:ethernet:unavailable\nwlan0:wifi:${st.state}\nlo:loopback:connected (externally)\n`, stderr: "" };
      if (a === "-t -f UUID,TYPE,STATE connection show --active") {
        return { code: 0, stdout: st.state === "connected" ? `${OLD}:802-11-wireless:activated\n` : "", stderr: "" };
      }
      if (a === "-t -f UUID,TYPE,AUTOCONNECT,TIMESTAMP connection show") {
        return { code: 0, stdout: opts.profiles ?? `${OLD}:802-11-wireless:yes:1700000000\n${LAST}:802-11-wireless:yes:1796270000\n${MANUAL}:802-11-wireless:no:1796279999\n${WIRED}:802-3-ethernet:yes:1796279999\n`, stderr: "" };
      }
      if (args.includes("up")) {
        st.ups.push(args);
        await delay(30);
        return { code: 4, stdout: "", stderr: "Error: Connection activation failed.\n" };
      }
      return { code: 2, stdout: "", stderr: "Error: unexpected call.\n" };
    };
    return { nmcli, st };
  }

  it("asks NetworkManager to rejoin the last network after 2 minutes down, then waits 2 more minutes", async () => {
    let t = 0;
    const logs: string[] = [];
    const nm = fakeDown();
    const wifi = new WifiControl({ nmcli: nm.nmcli, now: () => t, log: (m) => logs.push(m) });
    expect(await wifi.watch()).toBe("waiting");
    t = 119_000;
    expect(await wifi.watch()).toBe("waiting");
    expect(nm.st.ups).toHaveLength(0);
    t = 120_000;
    expect(await wifi.watch()).toBe("asked");
    expect(nm.st.ups).toEqual([["--wait", "30", "connection", "up", "uuid", LAST, "ifname", "wlan0"]]);
    t = 180_000;
    expect(await wifi.watch()).toBe("waiting");
    t = 240_000;
    expect(await wifi.watch()).toBe("asked");
    expect(nm.st.ups).toHaveLength(2);
    expect(logs.join("\n")).not.toMatch(/Example|0000/);
  });

  it("leaves a device that is connecting or connected alone, and a blip starts the count again", async () => {
    let t = 0;
    const nm = fakeDown();
    const wifi = new WifiControl({ nmcli: nm.nmcli, now: () => t, hasIpv4: () => true });
    await wifi.watch();
    t = 100_000;
    nm.st.state = "connecting (configuring)";
    expect(await wifi.watch()).toBe("waiting");
    nm.st.state = "disconnected";
    t = 110_000;
    await wifi.watch();
    t = 200_000;
    expect(await wifi.watch()).toBe("waiting");
    nm.st.state = "connected";
    t = 400_000;
    expect(await wifi.watch()).toBe("up");
    expect(nm.st.ups).toHaveLength(0);
  });

  it("rejoins a device that is connected but has had no IPv4 address for 2 minutes (the 2026-12-04 lease expiry)", async () => {
    let t = 0;
    let addr = false;
    const logs: string[] = [];
    const nm = fakeDown();
    nm.st.state = "connected";
    const wifi = new WifiControl({ nmcli: nm.nmcli, now: () => t, log: (m) => logs.push(m), hasIpv4: (d) => d === "wlan0" && addr });
    expect(await wifi.watch()).toBe("waiting");
    t = 119_000;
    expect(await wifi.watch()).toBe("waiting");
    expect(nm.st.ups).toHaveLength(0);
    t = 120_000;
    expect(await wifi.watch()).toBe("asked");
    // The profile that is up is brought up again, which starts a fresh DHCP lease.
    expect(nm.st.ups).toEqual([["--wait", "30", "connection", "up", "uuid", OLD, "ifname", "wlan0"]]);
    expect(logs.join("\n")).toMatch(/no address/);
    t = 180_000;
    expect(await wifi.watch()).toBe("waiting");
    t = 240_000;
    expect(await wifi.watch()).toBe("asked");
    addr = true;
    t = 300_000;
    expect(await wifi.watch()).toBe("up");
    expect(nm.st.ups).toHaveLength(2);
  });

  it("an address that comes back within 2 minutes starts the count again, and a connected device with an address is left alone", async () => {
    let t = 0;
    let addr = false;
    const nm = fakeDown();
    nm.st.state = "connected";
    const wifi = new WifiControl({ nmcli: nm.nmcli, now: () => t, hasIpv4: () => addr });
    await wifi.watch();
    t = 90_000;
    addr = true;
    expect(await wifi.watch()).toBe("up");
    addr = false;
    t = 100_000;
    expect(await wifi.watch()).toBe("waiting");
    t = 200_000;
    expect(await wifi.watch()).toBe("waiting");
    expect(nm.st.ups).toHaveLength(0);
    addr = true;
    for (t = 300_000; t < 1_000_000; t += 60_000) expect(await wifi.watch()).toBe("up");
    expect(nm.st.ups).toHaveLength(0);
  });

  it("does nothing without a saved Wi-Fi profile that connects by itself", async () => {
    let t = 0;
    const nm = fakeDown({ profiles: `${MANUAL}:802-11-wireless:no:1796279999\n${WIRED}:802-3-ethernet:yes:1796279999\n` });
    const wifi = new WifiControl({ nmcli: nm.nmcli, now: () => t });
    await wifi.watch();
    t = 130_000;
    expect(await wifi.watch()).toBe("nothing");
    expect(nm.st.ups).toHaveLength(0);
  });

  it("never runs alongside a join: a join meanwhile is busy, and the watchdog waits while one runs", async () => {
    // Each `connection up` / `connect` is held open until the test lets it go, so the checks run while the
    // other operation is really in flight. (A fixed sleep here raced the fake's own delays on a slow CI runner.)
    let t = 0;
    const nm = fakeDown();
    let upStarted!: () => void;
    const upRunning = new Promise<void>((r) => (upStarted = r));
    let releaseUp!: () => void;
    const upHeld = new Promise<void>((r) => (releaseUp = r));
    const held: Nmcli = async (args, o) => {
      if (args.includes("up")) { upStarted(); await upHeld; }
      return nm.nmcli(args, o);
    };
    const wifi = new WifiControl({ nmcli: held, now: () => t });
    await wifi.watch();
    t = 130_000;
    const asking = wifi.watch();
    await upRunning;
    expect(await wifi.join("Example Home", "home-pass-123")).toMatchObject({ ok: false, reason: "busy" });
    expect(await wifi.status()).toMatchObject({ busy: true });
    releaseUp();
    expect(await asking).toBe("asked");

    const joinNm = fakeNm();
    let connectStarted!: () => void;
    const connectRunning = new Promise<void>((r) => (connectStarted = r));
    let releaseConnect!: () => void;
    const connectHeld = new Promise<void>((r) => (releaseConnect = r));
    let first = true;
    const slow: Nmcli = async (args, o) => {
      if (args.includes("connect") && first) { first = false; connectStarted(); await connectHeld; }
      return joinNm.nmcli(args, o);
    };
    const w2 = new WifiControl({ nmcli: slow });
    await w2.scan();
    const joining = w2.join(NEW, PASSWORD);
    await connectRunning;
    expect(await w2.watch()).toBe("waiting");
    releaseConnect();
    expect(await joining).toEqual({ ok: true, current: NEW });
  });

});
