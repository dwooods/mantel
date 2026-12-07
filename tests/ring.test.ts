/**
 * The doorbell service (src/ring.ts, src/ring-cli.ts) against fakes: no Ring account, no network, no ffmpeg.
 * Properties that matter: an old picture is never shown as the ring; a new token is saved, whole, mode 600; a refused
 * token reads "signed out" and is not tried again; live view always ends; only the wall page may ask.
 */
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanName, createRingServer, Doorbell, isSignedOutError, KEEP_MS, pictureFits, readToken, saveToken } from "../src/ring.js";
import { alertKind, frameFromLiveView, libraryLine, run, type LiveCallLike, type RingApiLike, type RingCameraLike, type RingModule } from "../src/ring-cli.js";

const jpeg = (fill = 1, n = 64) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(n, fill), Buffer.from([0xff, 0xd9])]);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Waits until `ok` holds (or 3 s pass), so a busy CI machine does not fail a check that is only slow. */
async function until(ok: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + 3_000;
  while (!(await ok()) && Date.now() < end) await wait(5);
}

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "mantel-ring-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe("which picture shows", () => {
  const at = 1_700_000_000_000;
  it("shows a whole JPEG taken at or after the ring", () => {
    expect(pictureFits({ jpeg: jpeg(), takenAt: at }, at)).toBe(true);
    expect(pictureFits({ jpeg: jpeg(), takenAt: at + 8_000 }, at)).toBe(true);
  });
  it("never shows a picture from before the ring", () => {
    expect(pictureFits({ jpeg: jpeg(), takenAt: at - 60_000 }, at)).toBe(false);
    expect(pictureFits({ jpeg: jpeg(), takenAt: NaN }, at)).toBe(false);
  });
  it("never shows a picture cut short, or something that is not a JPEG", () => {
    expect(pictureFits({ jpeg: jpeg().subarray(0, 30), takenAt: at }, at)).toBe(false);
    expect(pictureFits({ jpeg: Buffer.from("<svg onload=x>"), takenAt: at }, at)).toBe(false);
    expect(pictureFits(null, at)).toBe(false);
  });
});

describe("a ring", () => {
  it("shows at once, then its picture when it comes", async () => {
    const d = new Doorbell();
    d.setState("ok");
    let give!: (p: { jpeg: Buffer; takenAt: number }) => void;
    const ding = d.ring("Front Door", Date.now(), () => new Promise((r) => { give = r; }));
    expect(d.status().ding).toMatchObject({ id: ding.id, name: "Front Door", picture: "waiting" });
    expect(d.picture(ding.id)).toBeNull();
    give({ jpeg: jpeg(7), takenAt: Date.now() });
    await wait(5);
    expect(d.status().ding?.picture).toBe("ready");
    expect(d.picture(ding.id)?.equals(jpeg(7))).toBe(true);
  });

  it("says there is no picture when the one that came is older than the ring", async () => {
    const d = new Doorbell();
    const at = Date.now();
    const ding = d.ring("Front Door", at, async () => ({ jpeg: jpeg(), takenAt: at - 120_000 }));
    await wait(5);
    expect(d.status().ding?.picture).toBe("none");
    expect(d.picture(ding.id)).toBeNull();
  });

  it("drops a late picture for a ring that a newer one replaced", async () => {
    const d = new Doorbell();
    let give!: (p: { jpeg: Buffer; takenAt: number }) => void;
    const first = d.ring("Front Door", Date.now(), () => new Promise((r) => { give = r; }));
    const second = d.ring("Front Door", Date.now(), () => new Promise(() => undefined));
    give({ jpeg: jpeg(), takenAt: Date.now() });
    await wait(5);
    expect(d.status().ding?.id).toBe(second.id);
    expect(d.status().ding?.picture).toBe("waiting");
    expect(d.picture(first.id)).toBeNull();
  });

  it("forgets the ring and its picture after KEEP_MS", async () => {
    let now = 1_000_000;
    const d = new Doorbell({ now: () => now });
    const ding = d.ring("Front Door", now, async () => ({ jpeg: jpeg(), takenAt: now }));
    await wait(5);
    expect(d.picture(ding.id)).not.toBeNull();
    now += KEEP_MS + 1;
    expect(d.status().ding).toBeNull();
    expect(d.picture(ding.id)).toBeNull();
  });

  it("cleans the doorbell's name (it is family text)", () => {
    expect(cleanName("Front‮ Door\n")).toBe("Front Door");
    expect(cleanName("")).toBe("Doorbell");
    expect(cleanName(42)).toBe("Doorbell");
    expect(Array.from(cleanName("x".repeat(100)))).toHaveLength(40);
  });
});

describe("the token file", () => {
  it("is written whole, mode 600, with nothing left beside it", async () => {
    const file = path.join(dir, "token");
    await saveToken(file, "first");
    await saveToken(file, "second");
    expect(await readToken(file)).toBe("second");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(["token"]);
  });
  it("refuses something that is not one line", async () => {
    await expect(saveToken(path.join(dir, "token"), "a\nb")).rejects.toThrow();
    await expect(saveToken(path.join(dir, "token"), "  ")).rejects.toThrow();
    expect(await readToken(path.join(dir, "token"))).toBeNull();
  });
});

describe("the wall page's questions", () => {
  async function serve(d: Doorbell) {
    const server = createRingServer(d, { origin: "http://127.0.0.1:8787", port: 0 });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    // The server checks Host against the port it was given; give it the real one.
    server.removeAllListeners("request");
    const real = createRingServer(d, { origin: "http://127.0.0.1:8787", port });
    server.on("request", (req, res) => real.emit("request", req, res));
    return { server, base: `http://127.0.0.1:${port}` };
  }

  it("answers the wall page, refuses other pages, other hosts and anything but reading", async () => {
    const d = new Doorbell();
    d.setState("ok");
    const ding = d.ring("Front Door", Date.now(), async () => ({ jpeg: jpeg(3), takenAt: Date.now() }));
    await wait(5);
    const { server, base } = await serve(d);
    try {
      const ok = await fetch(`${base}/ding`, { headers: { Origin: "http://127.0.0.1:8787" } });
      expect(ok.status).toBe(200);
      expect(ok.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:8787");
      expect(await ok.json()).toMatchObject({ state: "ok", ding: { id: ding.id, picture: "ready" } });
      const pic = await fetch(`${base}/ding/${ding.id}.jpg`);
      expect(pic.headers.get("content-type")).toBe("image/jpeg");
      expect(Buffer.from(await pic.arrayBuffer()).equals(jpeg(3))).toBe(true);
      expect((await fetch(`${base}/ding`, { headers: { Origin: "https://evil.example.com" } })).status).toBe(403);
      // A page may never post, not even the wall's own: only a program on the Pi (no Origin) may report a ring.
      expect((await fetch(`${base}/alert`, { method: "POST", headers: { Origin: "http://127.0.0.1:8787", "Content-Type": "application/json" }, body: "{}" })).status).toBe(403);
      expect((await fetch(`${base}/ding`, { method: "PUT" })).status).toBe(405);
      expect((await fetch(`${base}/ding/0000000000000000.jpg`)).status).toBe(404);
      // A page that reaches the Pi under another name (DNS rebinding) is refused by Host.
      const port = Number(new URL(base).port);
      const status = await new Promise<number>((resolve) => {
        http.get({ host: "127.0.0.1", port, path: "/ding", headers: { host: "attacker.example.com" } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      });
      expect(status).toBe(403);
    } finally {
      server.close();
    }
  });
});

/** A fake ring-client-api. Its answers take a little time, as Ring's do. */
function fakeRing(opts: { refuse?: boolean; down?: boolean; profileRefuses?: () => boolean } = {}) {
  const made: { options: Record<string, unknown>; rotate: (t: string) => void; press: () => void; disconnected: boolean }[] = [];
  const mod: RingModule = {
    RingApi: class implements RingApiLike {
      private subs: ((u: { newRefreshToken: string }) => void)[] = [];
      private presses: ((n: unknown) => void)[] = [];
      private entry: (typeof made)[number];
      constructor(options: Record<string, unknown>) {
        this.entry = { options, rotate: (t) => this.subs.forEach((f) => f({ newRefreshToken: t })), press: () => this.presses.forEach((f) => f({})), disconnected: false };
        made.push(this.entry);
      }
      onRefreshTokenUpdated = { subscribe: (f: (u: { newRefreshToken: string }) => void) => this.subs.push(f) };
      async getCameras(): Promise<RingCameraLike[]> {
        await wait(3);
        if (opts.refuse) throw new Error("Refresh token is not valid.  Unable to authenticate with Ring servers.");
        if (opts.down) throw new Error("getaddrinfo EAI_AGAIN api.ring.com");
        const presses = this.presses;
        return [
          { name: "Front Door", isDoorbot: true, onDoorbellPressed: { subscribe: (f) => presses.push(f) }, startLiveCall: () => new Promise(() => undefined) },
          { name: "Garage cam", isDoorbot: false, onDoorbellPressed: { subscribe: () => { throw new Error("a camera is not a doorbell"); } }, startLiveCall: () => new Promise(() => undefined) },
        ];
      }
      async getProfile() {
        await wait(1);
        if (opts.profileRefuses?.()) throw new Error("Failed to fetch oauth token from Ring. Verify that your refresh token is correct.");
        return {};
      }
      disconnect() { this.entry.disconnected = true; }
    },
  };
  return { mod, made };
}

describe("signing in with the saved token", () => {
  it("says not set up while there is no token, and needs no restart once one is saved", async () => {
    const file = path.join(dir, "token");
    const d = new Doorbell();
    const { mod, made } = fakeRing();
    let stopped = false;
    const done = run({ doorbell: d, tokenFile: file, load: async () => mod, log: () => undefined, ffmpegPath: "/usr/bin/ffmpeg", retryMs: 10, checkMs: 10, stop: () => stopped });
    await wait(15);
    expect(d.status().state).toBe("not_set_up");
    expect(made).toHaveLength(0);
    await saveToken(file, "t1");
    await until(() => d.status().state === "ok");
    expect(d.status().state).toBe("ok");
    expect(made[0]!.options).toMatchObject({ refreshToken: "t1", controlCenterDisplayName: "Mantel wall", ffmpegPath: "/usr/bin/ffmpeg" });
    stopped = true;
    await done;
  });

  it("saves every new token Ring hands out", async () => {
    const file = path.join(dir, "token");
    await saveToken(file, "t1");
    const d = new Doorbell();
    const { mod, made } = fakeRing();
    let stopped = false;
    const done = run({ doorbell: d, tokenFile: file, load: async () => mod, log: () => undefined, ffmpegPath: "/x", retryMs: 10, checkMs: 10, stop: () => stopped });
    await until(() => made.length > 0 && d.status().state === "ok");
    made[0]!.rotate("t2");
    await until(async () => (await readToken(file)) === "t2");
    expect(await readToken(file)).toBe("t2");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    stopped = true;
    await done;
  });

  it("tokens handed out close together are saved in order, so the newest stays on disk", async () => {
    const file = path.join(dir, "token");
    await saveToken(file, "t1");
    const d = new Doorbell();
    const { mod, made } = fakeRing();
    let calls = 0;
    // The first save is slow and the second fast, as a busy SD card can make them.
    let finished = 0;
    const save = async (f: string, t: string) => { const slow = calls++ === 0; await wait(slow ? 40 : 1); await saveToken(f, t); finished++; };
    let stopped = false;
    const done = run({ doorbell: d, tokenFile: file, load: async () => mod, log: () => undefined, ffmpegPath: "/x", retryMs: 10, checkMs: 10, save, stop: () => stopped });
    await until(() => made.length > 0 && d.status().state === "ok");
    made[0]!.rotate("t2");
    made[0]!.rotate("t3");
    await until(() => finished === 2);
    expect(finished).toBe(2);
    expect(await readToken(file)).toBe("t3");
    stopped = true;
    await done;
  });

  it("listens to doorbells only, and a press shows a ring", async () => {
    const file = path.join(dir, "token");
    await saveToken(file, "t1");
    const d = new Doorbell();
    const { mod, made } = fakeRing();
    let stopped = false;
    const done = run({ doorbell: d, tokenFile: file, load: async () => mod, log: () => undefined, ffmpegPath: "/x", retryMs: 10, checkMs: 10, stop: () => stopped });
    await until(() => d.status().state === "ok");
    expect(d.status().state).toBe("ok");
    made[0]!.press();
    expect(d.status().ding).toMatchObject({ name: "Front Door", picture: "waiting" });
    stopped = true;
    await done;
  });

  it("a refused token reads signed out and is not tried again until a new one is saved", async () => {
    const file = path.join(dir, "token");
    await saveToken(file, "bad");
    const d = new Doorbell();
    const { mod, made } = fakeRing({ refuse: true });
    let stopped = false;
    const done = run({ doorbell: d, tokenFile: file, load: async () => mod, log: () => undefined, ffmpegPath: "/x", retryMs: 5, checkMs: 5, stop: () => stopped });
    await until(() => d.status().state === "signed_out");
    await wait(60);
    expect(d.status().state).toBe("signed_out");
    expect(made).toHaveLength(1);
    expect(made[0]!.disconnected).toBe(true);
    stopped = true;
    await done;
  });

  it("Ring or the network down reads unavailable, and is tried again", async () => {
    const file = path.join(dir, "token");
    await saveToken(file, "t1");
    const d = new Doorbell();
    const { mod, made } = fakeRing({ down: true });
    let stopped = false;
    const done = run({ doorbell: d, tokenFile: file, load: async () => mod, log: () => undefined, ffmpegPath: "/x", retryMs: 5, checkMs: 5, stop: () => stopped });
    await until(() => d.status().state === "unavailable" && made.length > 1);
    expect(d.status().state).toBe("unavailable");
    expect(made.length).toBeGreaterThan(1);
    stopped = true;
    await done;
  });

  it("a wall removed in the Ring app stops reading Working", async () => {
    const file = path.join(dir, "token");
    await saveToken(file, "t1");
    const d = new Doorbell();
    let removed = false;
    const { mod } = fakeRing({ profileRefuses: () => removed });
    let stopped = false;
    const done = run({ doorbell: d, tokenFile: file, load: async () => mod, log: () => undefined, ffmpegPath: "/x", retryMs: 5, checkMs: 5, stop: () => stopped });
    await until(() => d.status().state === "ok");
    expect(d.status().state).toBe("ok");
    removed = true;
    await until(() => d.status().state === "signed_out");
    expect(d.status().state).toBe("signed_out");
    stopped = true;
    await done;
  });

  it("tells a refused token from Ring being down", () => {
    expect(isSignedOutError(new Error("Refresh token is not valid.  Unable to authenticate"))).toBe(true);
    expect(isSignedOutError(new Error("Your Ring account is configured to use 2-factor authentication (2fa)."))).toBe(true);
    expect(isSignedOutError(new Error("connect ETIMEDOUT"))).toBe(false);
  });
});

/** A fake live view: answers after a delay, then sends ffmpeg's output in pieces. */
function fakeCamera(plan: { pieces?: Buffer[]; failStart?: boolean; never?: boolean }) {
  const calls: { stopped: boolean; args: Parameters<LiveCallLike["startTranscoding"]>[0] | null }[] = [];
  const camera: RingCameraLike = {
    name: "Front Door",
    isDoorbot: true,
    onDoorbellPressed: { subscribe: () => undefined },
    async startLiveCall() {
      await wait(5);
      if (plan.failStart) throw new Error("live view refused");
      const entry = { stopped: false, args: null as Parameters<LiveCallLike["startTranscoding"]>[0] | null };
      calls.push(entry);
      const ended: (() => void)[] = [];
      return {
        onCallEnded: { subscribe: (f: () => void) => ended.push(f) },
        requestKeyFrame: () => undefined,
        stop: () => { entry.stopped = true; ended.forEach((f) => f()); },
        async startTranscoding(args) {
          entry.args = args;
          if (plan.never) return;
          for (const p of plan.pieces ?? []) {
            await wait(3);
            args.stdoutCallback?.(p);
          }
        },
      } satisfies LiveCallLike;
    },
  };
  return { camera, calls };
}

describe("a frame from live view", () => {
  it("is the JPEG ffmpeg writes, whole, with no sound taken, and the call ends", async () => {
    const pic = jpeg(9, 300);
    const { camera, calls } = fakeCamera({ pieces: [pic.subarray(0, 100), pic.subarray(100, 250), pic.subarray(250)] });
    const p = await frameFromLiveView(camera, { timeoutMs: 1_000, now: () => 42 });
    expect(p?.jpeg.equals(pic)).toBe(true);
    expect(p?.takenAt).toBe(42);
    expect(calls[0]!.args!.audio).toEqual(["-an"]);
    expect(calls[0]!.args!.video).toContain("-frames:v");
    expect(calls[0]!.stopped).toBe(true);
  });

  it("is nothing when no frame comes in time, and the call still ends", async () => {
    const { camera, calls } = fakeCamera({ never: true });
    expect(await frameFromLiveView(camera, { timeoutMs: 40 })).toBeNull();
    expect(calls[0]!.stopped).toBe(true);
  });

  it("is nothing when live view is refused", async () => {
    const { camera } = fakeCamera({ failStart: true });
    expect(await frameFromLiveView(camera, { timeoutMs: 200 })).toBeNull();
  });

  it("is nothing when ffmpeg stops part way through a picture", async () => {
    const pic = jpeg(9, 300);
    const { camera } = fakeCamera({ pieces: [pic.subarray(0, 100)] });
    expect(await frameFromLiveView(camera, { timeoutMs: 200 })).toBeNull();
  });
});

describe("the service's files", () => {
  it("the unit runs as its own user with the token folder private", async () => {
    const unit = await readFile(new URL("../deploy/pi/mantel-ring.service", import.meta.url), "utf8");
    const lines = unit.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
    expect(lines).toContain("User=mantel-ring");
    expect(lines).toContain("StateDirectoryMode=0700");
    expect(lines).toContain("UMask=0077");
    expect(lines).toContain("ReadWritePaths=/var/lib/mantel-ring");
    expect(lines).toContain("ProtectSystem=strict");
    // Live view needs the Pi's own addresses (netlink); without it every picture failed on the Pi (2026-12-07).
    expect(lines.find((l) => l.startsWith("RestrictAddressFamilies="))?.split("=")[1]?.split(/\s+/)).toEqual(expect.arrayContaining(["AF_INET", "AF_INET6", "AF_UNIX", "AF_NETLINK"]));
    expect(lines.some((l) => /^Requires=.*network/.test(l))).toBe(false);
  });

  it("ring-client-api is pinned exactly, in ring/ and in the code", async () => {
    const pkg = JSON.parse(await readFile(new URL("../ring/package.json", import.meta.url), "utf8")) as { dependencies: Record<string, string> };
    const lock = JSON.parse(await readFile(new URL("../ring/package-lock.json", import.meta.url), "utf8")) as { packages: Record<string, { version?: string; integrity?: string }> };
    const { RING_CLIENT_VERSION } = await import("../src/ring-cli.js");
    expect(pkg.dependencies["ring-client-api"]).toBe(RING_CLIENT_VERSION);
    expect(lock.packages["node_modules/ring-client-api"]?.version).toBe(RING_CLIENT_VERSION);
    // Every package in the lockfile carries a checksum.
    for (const [name, p] of Object.entries(lock.packages)) if (name) expect(p.integrity, name).toMatch(/^sha512-/);
  });
});

// Not exercised here: Ring itself, its push connection, live view and ffmpeg on the Pi. David's doorbell is the test.

describe("what the Ring library and Ring's alerts may put in the log", () => {
  it("a library line keeps the words, never a token or key", () => {
    const token = "tok_" + "a".repeat(44);
    const line = libraryLine(`\u001b[31mRequest to device failed: refresh ${token} rejected\u001b[39m`);
    expect(line).toBe("ring-client-api: Request to device failed: refresh [cut] rejected");
    expect(line).not.toContain("aaaaaaaa");
    expect(libraryLine(new Error("Failed to connect push notification receiver"))).toBe("ring-client-api: Failed to connect push notification receiver");
    expect(libraryLine("a\nb\u202ec")).toBe("ring-client-api: a b c");
    expect(libraryLine("x".repeat(20) + " ").length).toBeLessThan(60);
    expect(libraryLine("word ".repeat(200)).length).toBeLessThanOrEqual(17 + 300);
  });

  it("an alert's kind is logged, never its contents", () => {
    expect(alertKind({ android_config: { category: "com.ring.pn.live-event.ding" }, data: { body: "x" } })).toBe("com.ring.pn.live-event.ding");
    expect(alertKind({ android_config: { category: "bad <b>" } })).toBe("unknown kind");
    expect(alertKind(null)).toBe("unknown kind");
  });

  it("the library's own errors and alerts reach the service's log", async () => {
    const file = path.join(dir, "token");
    await saveToken(file, "t1");
    const d = new Doorbell();
    const lines: string[] = [];
    const alerts: ((n: unknown) => void)[] = [];
    let libLogger: { logInfo: (...m: unknown[]) => void; logError: (m: unknown) => void } | null = null;
    const mod: RingModule = {
      useLogger: (l) => { libLogger = l; },
      RingApi: class {
        onRefreshTokenUpdated = { subscribe: () => undefined };
        async getCameras() {
          await wait(2);
          libLogger?.logError("Failed to connect push notification receiver");
          libLogger?.logInfo("Ignoring push notification", "received early");
          return [{ name: "Front Door", isDoorbot: true, onDoorbellPressed: { subscribe: () => undefined }, onNewNotification: { subscribe: (f: (n: unknown) => void) => alerts.push(f) }, startLiveCall: () => new Promise<LiveCallLike>(() => undefined) }];
        }
        async getProfile() { return {}; }
        disconnect() {}
      } as unknown as RingModule["RingApi"],
    };
    let stopped = false;
    const done = run({ doorbell: d, tokenFile: file, load: async () => mod, log: (l) => lines.push(l), ffmpegPath: "/x", retryMs: 5, checkMs: 5, stop: () => stopped });
    await until(() => alerts.length > 0);
    alerts[0]!({ android_config: { category: "com.ring.pn.live-event.motion" }, data: { body: "do-not-log" } });
    expect(lines).toContain("ring-client-api: Failed to connect push notification receiver");
    expect(lines).toContain("ring-client-api: Ignoring push notification received early");
    expect(lines).toContain("ring: alert from Front Door: com.ring.pn.live-event.motion");
    expect(lines.join("\n")).not.toContain("do-not-log");
    stopped = true;
    await done;
  });
});
