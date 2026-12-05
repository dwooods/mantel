import { spawn } from "node:child_process";
import { networkInterfaces } from "node:os";

/**
 * Wi-Fi settings on the wall (David, 2026-11-29 and 2026-12-02): see the networks nearby, join one, and if it
 * does not join, go back to the network the wall was on, so a typo cannot strand it.
 *
 * Everything goes through NetworkManager's `nmcli`, run as the server's own user. The server may not change
 * system settings by itself (`NoNewPrivileges`); a polkit rule (`deploy/pi/50-mantel-wifi.rules`) lets only the
 * `mantel` user scan and change Wi-Fi connections. David chose that over a root helper on 2026-12-02.
 *
 * The password:
 * - goes to nmcli on its standard input (`--ask`), never on its command line, where any user on the Pi could
 *   read it in the process list while it runs;
 * - is never logged, stored by Mantel or sent back by any route; NetworkManager keeps it in its own profile;
 * - is never put in an error: nmcli's error text is matched to a reason and then dropped.
 * Network names are not logged either (they are the household's own).
 *
 * A join is only for a network seen in the wall's last scan, with the security that scan gave. Enterprise
 * (802.1X) networks and hidden networks are not offered.
 */

export type NmcliResult = { code: number; stdout: string; stderr: string };
export type Nmcli = (args: string[], opts?: { input?: string; timeoutMs?: number }) => Promise<NmcliResult>;

export type WifiNetwork = {
  ssid: string;
  /** 0 to 100, as NetworkManager reports it. */
  signal: number;
  /** A password is needed (WPA or WEP). */
  secure: boolean;
  /** 802.1X sign-in: shown but cannot be joined from the wall. */
  enterprise: boolean;
  /** The network the wall is on now. */
  current: boolean;
};

/** A network from a scan, marked when the Pi has a saved profile for it (joined again without a password). */
export type ScannedNetwork = WifiNetwork & { saved: boolean };

export type WifiReason =
  | "wrong_password"
  | "not_found"
  | "stale"
  | "failed"
  | "busy"
  | "not_allowed"
  | "unavailable"
  | "unsupported"
  | "invalid";

/**
 * A failed join. `tried`: NetworkManager was asked to join (false when the wall refused first, so nothing
 * changed). After a try, `back` is the network the wall is on once the undo has settled (null when none yet),
 * and `previous` the one it was on before (null when none), so the screen can say "still getting back on".
 */
export type JoinFailure = { ok: false; reason: WifiReason; back: string | null; tried: boolean; previous: string | null };
export type JoinResult = { ok: true; current: string } | JoinFailure;

/** Splits one line of `nmcli -t` output: `:` separates fields, `\:` is a colon and `\\` a backslash. */
export function splitTerse(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\" && i + 1 < line.length) {
      cur += line[++i];
    } else if (c === ":") {
      out.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  out.push(cur);
  return out;
}

/** A network name the wall may show and join: printable, at most 32 bytes (the most an SSID can be). */
export function okSsid(name: unknown): name is string {
  if (typeof name !== "string" || name.trim() === "") return false;
  if (Buffer.byteLength(name, "utf8") > 32) return false;
  return !/[\u0000-\u001f\u007f]/.test(name);
}

/**
 * A password NetworkManager can take for a WPA network: 8 to 63 printable ASCII characters, or 64 hex digits.
 * WEP keys are not checked here (rare; NetworkManager refuses a bad one).
 */
export function okPassword(pw: unknown): pw is string {
  if (typeof pw !== "string") return false;
  if (/^[0-9a-fA-F]{64}$/.test(pw)) return true;
  return pw.length >= 8 && pw.length <= 63 && /^[\x20-\x7e]+$/.test(pw);
}

/**
 * Parses `nmcli -t -f IN-USE,SSID,SIGNAL,SECURITY device wifi list`. One entry per name (several access points
 * of one network become one, at the strongest signal), hidden networks left out, strongest first, at most 20.
 */
export function parseNetworks(out: string): WifiNetwork[] {
  const byName = new Map<string, WifiNetwork>();
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    const [inUse, ssid, signalText, security = ""] = splitTerse(line);
    if (!okSsid(ssid)) continue;
    const signal = Math.max(0, Math.min(100, Number.parseInt(signalText ?? "", 10) || 0));
    const sec = security.trim();
    const secure = sec !== "" && sec !== "--";
    const enterprise = /802\.1X|EAP/i.test(sec);
    const current = inUse === "*";
    const had = byName.get(ssid);
    if (!had) byName.set(ssid, { ssid, signal, secure, enterprise, current });
    else byName.set(ssid, { ssid, signal: Math.max(had.signal, signal), secure: had.secure || secure, enterprise: had.enterprise || enterprise, current: had.current || current });
  }
  return [...byName.values()].sort((a, b) => b.signal - a.signal || a.ssid.localeCompare(b.ssid)).slice(0, 20);
}

/** What went wrong, from nmcli's exit code and error text (read in the C locale). The text itself is dropped. */
export function joinReason(r: NmcliResult): WifiReason {
  const text = `${r.stderr}\n${r.stdout}`;
  if (/not authori[sz]ed|insufficient privileges|permission denied/i.test(text)) return "not_allowed";
  // "Secrets were required" is also what NetworkManager says when the access point never let the wall
  // associate (seen at the wall 2026-12-02: a band the Pi could not use), so the screen does not blame the password.
  if (/secrets were required|802-11-wireless-security\.psk|invalid passphrase|wrong password|psk: property is invalid/i.test(text)) return "wrong_password";
  if (/no network with ssid|not found/i.test(text)) return "not_found";
  if (r.code === -1) return "failed";
  return "failed";
}

/**
 * nmcli's environment: untranslated messages (so they can be matched) in UTF-8. Plain "C" is ASCII, and nmcli
 * then prints every other character of a network name as "?" (an iPhone hotspot's curly apostrophe), so the
 * wall would show, and try to join, a name that does not exist.
 */
export const NMCLI_ENV = { LC_ALL: "C.UTF-8", LANG: "C.UTF-8" } as const;

/** Runs nmcli with untranslated UTF-8 output (`NMCLI_ENV`), with the password, if any, on standard input. */
export const runNmcli: Nmcli = (args, opts = {}) =>
  new Promise((resolve) => {
    let child;
    try {
      child = spawn("nmcli", args, { env: { ...process.env, ...NMCLI_ENV }, stdio: ["pipe", "pipe", "pipe"] });
    } catch {
      resolve({ code: -2, stdout: "", stderr: "" });
      return;
    }
    let stdout = "";
    let stderr = "";
    let done = false;
    const finish = (code: number) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish(-1);
    }, opts.timeoutMs ?? 10_000);
    child.stdout.on("data", (d: Buffer) => { if (stdout.length < 256 * 1024) stdout += d.toString("utf8"); });
    child.stderr.on("data", (d: Buffer) => { if (stderr.length < 16 * 1024) stderr += d.toString("utf8"); });
    child.on("error", () => finish(-2));
    child.on("close", (code) => finish(code ?? -1));
    child.stdin.on("error", () => undefined);
    child.stdin.end(opts.input ?? "");
  });

type Options = {
  nmcli?: Nmcli;
  log?: (m: string) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  joinSeconds?: number;
  /** How long after a failed join to keep checking for the old network (NetworkManager retries every ~25 s). */
  backSeconds?: number;
  /** Does the device have an IPv4 address in the kernel now? For tests; the real one reads the kernel. */
  hasIpv4?: (dev: string) => boolean;
};

/**
 * The kernel's view, not NetworkManager's: on 2026-12-04 the Pi's address expired 24 hours after boot although
 * NetworkManager had logged two renewals, and NetworkManager still called the device "connected".
 */
const kernelHasIpv4 = (dev: string): boolean => (networkInterfaces()[dev] ?? []).some((a) => a.family === "IPv4" && !a.internal);

const refuse = (reason: WifiReason): JoinFailure => ({ ok: false, reason, back: null, tried: false, previous: null });

export class WifiControl {
  private readonly nmcli: Nmcli;
  private readonly log: (m: string) => void;
  private readonly now: () => number;
  private readonly joinSeconds: number;
  private readonly backSeconds: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly hasIpv4: (dev: string) => boolean;
  private seen: { at: number; networks: ScannedNetwork[]; saved: Map<string, string> } | null = null;
  private joining = false;

  constructor(opts: Options = {}) {
    this.nmcli = opts.nmcli ?? runNmcli;
    this.log = opts.log ?? (() => undefined);
    this.now = opts.now ?? Date.now;
    this.joinSeconds = opts.joinSeconds ?? 60;
    this.backSeconds = opts.backSeconds ?? 90;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.hasIpv4 = opts.hasIpv4 ?? kernelHasIpv4;
  }

  /** The Wi-Fi device's name (`wlan0`), or null when there is none or nmcli cannot be asked. */
  private async device(): Promise<string | null> {
    const r = await this.nmcli(["-t", "-f", "DEVICE,TYPE", "device", "status"]);
    if (r.code !== 0) return null;
    for (const line of r.stdout.split("\n")) {
      const [dev, type] = splitTerse(line);
      if (type === "wifi" && dev && /^[A-Za-z0-9_.-]{1,15}$/.test(dev)) return dev;
    }
    return null;
  }

  /** The name of the network the wall is on now, without a new scan. */
  private async currentName(): Promise<string | null> {
    const r = await this.nmcli(["-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY", "device", "wifi", "list", "--rescan", "no"]);
    if (r.code !== 0) return null;
    return parseNetworks(r.stdout).find((n) => n.current)?.ssid ?? null;
  }

  /**
   * The saved Wi-Fi profile that is up now (fully activated, not still connecting), by its UUID, or null.
   * `--active` also lists profiles still activating, which are not "on" yet.
   */
  private async activeProfile(): Promise<string | null> {
    const r = await this.nmcli(["-t", "-f", "UUID,TYPE,STATE", "connection", "show", "--active"]);
    if (r.code !== 0) return null;
    for (const line of r.stdout.split("\n")) {
      const [uuid, type, state] = splitTerse(line);
      if (type === "802-11-wireless" && state === "activated" && uuid && /^[0-9a-f-]{36}$/i.test(uuid)) return uuid;
    }
    return null;
  }

  private async profiles(): Promise<Set<string>> {
    const r = await this.nmcli(["-t", "-f", "UUID", "connection", "show"]);
    const out = new Set<string>();
    if (r.code !== 0) return out;
    for (const line of r.stdout.split("\n")) if (/^[0-9a-f-]{36}$/i.test(line.trim())) out.add(line.trim());
    return out;
  }

  /**
   * The saved Wi-Fi profiles by network name, the most recently used one for each name. A profile's name can
   * differ from its network's, so each profile's network name is read from the profile itself.
   */
  private async savedProfiles(): Promise<Map<string, string>> {
    const out = new Map<string, { uuid: string; at: number }>();
    const r = await this.nmcli(["-t", "-f", "UUID,TYPE,TIMESTAMP", "connection", "show"]);
    if (r.code !== 0) return new Map();
    for (const line of r.stdout.split("\n")) {
      const [uuid, type, ts] = splitTerse(line);
      if (type !== "802-11-wireless" || !uuid || !/^[0-9a-f-]{36}$/i.test(uuid)) continue;
      const g = await this.nmcli(["-g", "802-11-wireless.ssid", "connection", "show", "uuid", uuid]);
      if (g.code !== 0) continue;
      const ssid = splitTerse(g.stdout.replace(/\n+$/, ""))[0] ?? "";
      if (!okSsid(ssid)) continue;
      const at = Number.parseInt(ts ?? "", 10) || 0;
      const had = out.get(ssid);
      if (!had || at > had.at) out.set(ssid, { uuid, at });
    }
    return new Map([...out].map(([ssid, v]) => [ssid, v.uuid]));
  }

  /**
   * After a failed join: ask for the old profile, then keep checking until a Wi-Fi profile is fully up or
   * `backSeconds` have passed. At the wall (2026-12-02) the first ask timed out and NetworkManager's own retry
   * got the old network back 20 s later, so one ask and one look said "not on Wi-Fi" while it was rejoining.
   * Returns the network's name, or null when none is up by then.
   */
  private async goBack(oldProfile: string | null, oldName: string | null): Promise<string | null> {
    if (!oldProfile) return this.currentName();
    const deadline = this.now() + this.backSeconds * 1000;
    await this.nmcli(["--wait", "30", "connection", "up", "uuid", oldProfile], { timeoutMs: 45_000 });
    for (;;) {
      const active = await this.activeProfile();
      if (active) {
        const name = active === oldProfile && oldName ? oldName : await this.currentName();
        if (name) return name;
      }
      if (this.now() >= deadline) return null;
      await this.sleep(3_000);
    }
  }

  private downSince: number | null = null;

  /**
   * The reconnect watchdog (2026-12-02): call about once a minute. When the Wi-Fi device has sat
   * `disconnected` for `downSeconds` with no join running, ask NetworkManager to bring up the Wi-Fi profile
   * it used last (most recent, set to connect by itself), then wait another `downSeconds` before asking again.
   *
   * Why: at the wall the router turned the Pi away a few times in a row; NetworkManager recorded that as
   * "no secrets" and stopped retrying, so the wall stayed off Wi-Fi for 35 minutes until someone joined by hand.
   * A device still connecting is left alone, and so is a wall with no saved Wi-Fi profile.
   *
   * Also (2026-12-04): a device NetworkManager calls `connected` but that has had no IPv4 address for
   * `downSeconds` is brought up again (the profile that is up, else the last one), which starts a fresh DHCP
   * lease. At the wall the address expired 24 hours after boot while Wi-Fi stayed joined, and the wall sat
   * off the network for 20 minutes until a power cycle, because the check above never saw a disconnect.
   */
  async watch(downSeconds = 120): Promise<"up" | "waiting" | "asked" | "nothing"> {
    if (this.joining) return "waiting";
    const r = await this.nmcli(["-t", "-f", "DEVICE,TYPE,STATE", "device", "status"]);
    if (r.code !== 0) return "nothing";
    let dev: string | null = null;
    let state = "";
    for (const line of r.stdout.split("\n")) {
      const [d, type, st] = splitTerse(line);
      if (type === "wifi" && d && /^[A-Za-z0-9_.-]{1,15}$/.test(d)) {
        dev = d;
        state = (st ?? "").trim();
        break;
      }
    }
    if (!dev) return "nothing";
    if (state === "connected") {
      this.downSince = null;
      if (this.hasIpv4(dev)) {
        this.noAddressSince = null;
        return "up";
      }
      const now = this.now();
      if (this.noAddressSince === null) this.noAddressSince = now;
      if (now - this.noAddressSince < downSeconds * 1000) return "waiting";
      const profile = (await this.activeProfile()) ?? (await this.lastWifiProfile());
      if (!profile) return "nothing";
      this.noAddressSince = now;
      return this.rejoin(profile, dev, "wifi: on Wi-Fi with no address for 2 minutes; asking to rejoin the network");
    }
    this.noAddressSince = null;
    if (state !== "disconnected") {
      this.downSince = null;
      return "waiting";
    }
    const now = this.now();
    if (this.downSince === null) this.downSince = now;
    if (now - this.downSince < downSeconds * 1000) return "waiting";
    const profile = await this.lastWifiProfile();
    if (!profile) return "nothing";
    this.downSince = now;
    return this.rejoin(profile, dev, "wifi: off Wi-Fi for 2 minutes; asking to rejoin the last network");
  }

  private noAddressSince: number | null = null;

  private async rejoin(profile: string, dev: string, line: string): Promise<"asked"> {
    this.joining = true;
    try {
      this.log(line);
      await this.nmcli(["--wait", "30", "connection", "up", "uuid", profile, "ifname", dev], { timeoutMs: 45_000 });
      return "asked";
    } finally {
      this.joining = false;
    }
  }

  /** The Wi-Fi profile used most recently that is set to connect by itself, by UUID, or null. */
  private async lastWifiProfile(): Promise<string | null> {
    const r = await this.nmcli(["-t", "-f", "UUID,TYPE,AUTOCONNECT,TIMESTAMP", "connection", "show"]);
    if (r.code !== 0) return null;
    let best: { uuid: string; at: number } | null = null;
    for (const line of r.stdout.split("\n")) {
      const [uuid, type, auto, ts] = splitTerse(line);
      if (type !== "802-11-wireless" || auto !== "yes" || !uuid || !/^[0-9a-f-]{36}$/i.test(uuid)) continue;
      const at = Number.parseInt(ts ?? "", 10) || 0;
      if (!best || at > best.at) best = { uuid, at };
    }
    return best?.uuid ?? null;
  }

  /** For the Settings line: is there Wi-Fi, and which network is the wall on. */
  async status(): Promise<{ available: boolean; current: string | null; busy: boolean }> {
    if (this.joining) return { available: true, current: null, busy: true };
    const dev = await this.device();
    if (!dev) return { available: false, current: null, busy: false };
    return { available: true, current: await this.currentName(), busy: false };
  }

  /** A fresh scan: the networks nearby, strongest first. Remembered for the join that follows. */
  async scan(): Promise<{ ok: true; networks: ScannedNetwork[] } | { ok: false; reason: WifiReason }> {
    if (this.joining) return { ok: false, reason: "busy" };
    const dev = await this.device();
    if (!dev) return { ok: false, reason: "unavailable" };
    const r = await this.nmcli(["-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY", "device", "wifi", "list", "ifname", dev, "--rescan", "yes"], { timeoutMs: 20_000 });
    if (r.code !== 0) {
      const reason = joinReason(r) === "not_allowed" ? "not_allowed" : "unavailable";
      this.log(`wifi: scan failed (${reason})`);
      return { ok: false, reason };
    }
    const saved = await this.savedProfiles();
    const networks = parseNetworks(r.stdout).map((n) => ({ ...n, saved: saved.has(n.ssid) }));
    this.seen = { at: this.now(), networks, saved };
    return { ok: true, networks };
  }

  /**
   * Join `ssid`, one of the last scan's networks (seen in the last 10 minutes). If it has not joined within
   * `joinSeconds`, the profile this join made is deleted and the old network is brought back up. One at a time.
   */
  async join(ssid: unknown, password: unknown): Promise<JoinResult> {
    if (this.joining) return refuse("busy");
    if (!okSsid(ssid)) return refuse("invalid");
    // The list on screen is too old to trust: the wall asks for a fresh look rather than guessing.
    if (!this.seen || this.now() - this.seen.at >= 10 * 60_000) return refuse("stale");
    const net = this.seen.networks.find((n) => n.ssid === ssid);
    if (!net) return refuse("not_found");
    if (net.enterprise) return refuse("unsupported");
    const pw = typeof password === "string" ? password : "";
    // A saved network rejoins with its saved password (and its saved settings) when none is typed.
    const savedUuid = net.saved && pw === "" ? this.seen.saved.get(ssid) ?? null : null;
    if (net.secure && !savedUuid && !okPassword(pw)) return refuse("wrong_password");
    if (!net.secure && pw !== "") return refuse("invalid");

    this.joining = true;
    try {
      const dev = await this.device();
      if (!dev) return refuse("unavailable");
      const oldName = await this.currentName();
      if (oldName === ssid) return { ok: true, current: ssid };
      const oldProfile = await this.activeProfile();
      const before = await this.profiles();

      const args = ["--wait", String(this.joinSeconds), "device", "wifi", "connect", ssid, "ifname", dev];
      const timeoutMs = (this.joinSeconds + 15) * 1000;
      const r = savedUuid
        ? await this.nmcli(["--wait", String(this.joinSeconds), "connection", "up", "uuid", savedUuid, "ifname", dev], { timeoutMs })
        : net.secure
          ? await this.nmcli(["--ask", ...args], { input: `${pw}\n`, timeoutMs })
          : await this.nmcli(args, { timeoutMs });
      const now = r.code === 0 ? await this.currentName() : null;
      if (r.code === 0 && now === ssid) {
        this.log(savedUuid ? "wifi: joined a saved network" : "wifi: joined a new network");
        return { ok: true, current: ssid };
      }

      const reason = r.code === 0 ? "failed" : joinReason(r);
      // Undo: delete only the profiles this join made (a network saved before keeps its profile), then go back.
      const after = await this.profiles();
      for (const uuid of after) if (!before.has(uuid)) await this.nmcli(["connection", "delete", "uuid", uuid]);
      const back = await this.goBack(oldProfile, oldName);
      this.log(`wifi: join failed (${reason}); ${back ? "back on the previous network" : oldProfile ? "previous network not back yet" : "no previous network"}`);
      return { ok: false, reason, back, tried: true, previous: oldName };
    } finally {
      this.joining = false;
    }
  }
}
