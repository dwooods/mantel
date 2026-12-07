/**
 * Rings from ring.com's browser alerts (src/ring-alerts.ts) and the doorbell service's side of them (src/ring.ts).
 * The dbus-monitor text below is the shape seen on the Pi on 2026-12-07 for a real ring (paths and name made up).
 */
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { browserArgs, MONITOR_ARGS, NotifyReader, ringFrom, type Notify } from "../src/ring-alerts.js";
import { ALERTS_QUIET_MS, createRingServer, Doorbell, SAME_RING_MS } from "../src/ring.js";
import { doorbellFor, type RingCameraLike } from "../src/ring-cli.js";

const notify = (app: string, summary: string, body: string) => [
  "method call time=1796669965.715217 sender=:1.50 -> destination=org.freedesktop.Notifications serial=57 path=/org/freedesktop/Notifications; interface=org.freedesktop.Notifications; member=Notify",
  `   string "${app}"`,
  "   uint32 0",
  '   string "file:///tmp/org.chromium.Chromium.scoped_dir.x/logo.png"',
  `   string "${summary}"`,
  `   string "${body}"`,
  "   array [",
  '      string "default"',
  '      string "Activate"',
  "   ]",
  "   array [",
  "      dict entry(",
  '         string "urgency"',
  "         variant             byte 1",
  "      )",
  "   ]",
  "   int32 -1",
];
const DING_BODY = "account.ring.com\n\n🔔 Someone is at your Front Door";
const lines = (...blocks: string[][]) => blocks.flat().join("\n").split("\n");

function read(input: string[]): Notify[] {
  const got: Notify[] = [];
  const r = new NotifyReader((n) => got.push(n));
  for (const l of input) r.line(l);
  r.end();
  return got;
}

describe("reading dbus-monitor", () => {
  it("reads a ring's Notify call, its text running over several lines", () => {
    expect(read(lines(notify("Chromium", "Ding Alert", DING_BODY)))).toEqual([{ app: "Chromium", summary: "Ding Alert", body: DING_BODY }]);
  });
  it("finishes a call when the next message starts, and skips signals and replies", () => {
    const signal = ["signal time=1796669980.73 sender=:1.20 -> destination=:1.50 serial=146 path=/org/freedesktop/Notifications; interface=org.freedesktop.Notifications; member=NotificationClosed", "   uint32 17", "   uint32 1"];
    const got = read(lines(["signal time=1.0 sender=org.freedesktop.DBus -> destination=:1.51 serial=2 path=/org/freedesktop/DBus; interface=org.freedesktop.DBus; member=NameAcquired", '   string ":1.51"'], notify("Chromium", "Ding Alert", DING_BODY), signal, notify("Chromium", "Motion Alert", "account.ring.com\n\nThere is motion at your Front Door")));
    expect(got.map((n) => n.summary)).toEqual(["Ding Alert", "Motion Alert"]);
  });
  it("keeps quotes inside a string", () => {
    expect(read(lines(notify("Chromium", 'Say "hi"', "x")))[0]?.summary).toBe('Say "hi"');
  });
  it("drops a call too long to be an alert", () => {
    expect(read(lines(notify("Chromium", "Ding Alert", "account.ring.com\n" + "a\n".repeat(10_000))))).toEqual([]);
  });
  it("ignores a Notify method return and a broken call", () => {
    expect(read(["method return time=1 sender=:1.20 -> destination=:1.50 serial=9 reply_serial=57", "   uint32 17"])).toEqual([]);
    expect(read(notify("Chromium", "Ding Alert", DING_BODY).slice(0, 4))).toEqual([]);
  });
});

describe("which alerts are rings", () => {
  it("a ding from ring.com gives the doorbell's name", () => {
    expect(ringFrom({ app: "Chromium", summary: "Ding Alert", body: DING_BODY })).toBe("Front Door");
  });
  it("wording it does not know still rings, as Doorbell", () => {
    expect(ringFrom({ app: "Chromium", summary: "Ding Alert", body: "account.ring.com\n\nSomeone pressed the button" })).toBe("Doorbell");
  });
  it("motion, other sites, other apps and look-alikes are not rings", () => {
    expect(ringFrom({ app: "Chromium", summary: "Motion Alert", body: "account.ring.com\n\nThere is motion at your Front Door" })).toBeNull();
    expect(ringFrom({ app: "Chromium", summary: "Ding Alert", body: "evil.example.com\n\nSomeone is at your Front Door" })).toBeNull();
    expect(ringFrom({ app: "Chromium", summary: "Ding Alert", body: "account.ring.com.evil.example.com\n\nSomeone is at your door" })).toBeNull();
    expect(ringFrom({ app: "notify-send", summary: "Ding Alert", body: DING_BODY })).toBeNull();
    expect(ringFrom({ app: "Chromium", summary: "Ding Alert!", body: DING_BODY })).toBeNull();
  });
  it("cuts a long name", () => {
    expect(Array.from(ringFrom({ app: "Chromium", summary: "Ding Alert", body: "account.ring.com\n\nSomeone is at your " + "x".repeat(500) }) ?? "").length).toBe(60);
  });
  it("watches Notify only, and opens ring.com in its own profile as an app window", () => {
    expect(MONITOR_ARGS).toEqual(["--session", "interface=org.freedesktop.Notifications,member=Notify"]);
    expect(browserArgs("/home/u/.config/mantel-ring-browser")).toEqual(expect.arrayContaining(["--user-data-dir=/home/u/.config/mantel-ring-browser", "--app=https://account.ring.com/"]));
  });
});

describe("the doorbell service's side", () => {
  it("one ring reported twice is one popup; a ring after SAME_RING_MS is a new one", async () => {
    const d = new Doorbell();
    const first = d.ringOnce("Front Door", 1_000, async () => null);
    expect(d.ringOnce("Front Door", 1_000 + SAME_RING_MS - 1, async () => null).id).toBe(first.id);
    expect(d.ringOnce("Front Door", 1_000 + SAME_RING_MS, async () => null).id).not.toBe(first.id);
  });

  it("says alerts are on only while the listener has checked in lately", () => {
    let now = 0;
    const d = new Doorbell({ now: () => now });
    expect(d.status().alerts).toBe("off");
    d.alertsAlive();
    now = ALERTS_QUIET_MS - 1;
    expect(d.status().alerts).toBe("on");
    now = ALERTS_QUIET_MS;
    expect(d.status().alerts).toBe("off");
  });

  it("takes a ring and a check-in only from a program on the Pi, as JSON, small", async () => {
    const d = new Doorbell();
    const alerts: string[] = [];
    const probe = createRingServer(d, { origin: "http://127.0.0.1:8787", port: 0 });
    await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
    const port = (probe.address() as AddressInfo).port;
    probe.removeAllListeners("request");
    const real = createRingServer(d, { origin: "http://127.0.0.1:8787", port, onAlert: (n) => alerts.push(n) });
    probe.on("request", (req, res) => real.emit("request", req, res));
    const base = `http://127.0.0.1:${port}`;
    const post = (p: string, body: string, headers: Record<string, string> = { "Content-Type": "application/json" }) => fetch(base + p, { method: "POST", headers, body }).then((r) => r.status);
    try {
      expect(await post("/alive", "{}")).toBe(200);
      expect(d.status().alerts).toBe("on");
      expect(await post("/alert", JSON.stringify({ name: "Front‮Door" }))).toBe(200);
      expect(alerts).toEqual(["Front Door"]);
      expect(await post("/alert", JSON.stringify({ name: "x" }), { "Content-Type": "application/json", Origin: "https://evil.example.com" })).toBe(403);
      expect(await post("/alert", "name=x", { "Content-Type": "text/plain" })).toBe(415);
      expect(await post("/alert", "not json")).toBe(400);
      expect(await post("/alert", "[]")).toBe(400);
      expect(await post("/alert", JSON.stringify({ name: "x".repeat(2_000) }))).toBe(413);
      expect(await post("/ding", "{}")).toBe(404);
      expect(alerts).toEqual(["Front Door"]);
    } finally {
      probe.close();
    }
  });

  it("a browser ring takes its picture from the doorbell of that name, or the only one", () => {
    const cam = (name: string) => ({ name, isDoorbot: true }) as RingCameraLike;
    const front = cam("Front Door");
    const side = cam("Side Door");
    expect(doorbellFor("Side Door", [front, side])).toBe(side);
    expect(doorbellFor("Doorbell", [front, side])).toBeNull();
    expect(doorbellFor("Doorbell", [front])).toBe(front);
    expect(doorbellFor("Front Door", [])).toBeNull();
  });
});
