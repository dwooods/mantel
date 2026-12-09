/**
 * The wall's Windows parts (David, 2026-12-09: the wall moves from the Pi to a Windows 10 PC). Everything here runs
 * against fakes in Node on Linux: the PowerShell display helper, Windows' display state, touches, the touch keyboard,
 * removable drives, netsh and taskkill are all faked. None of it has run on Windows yet; the runbook
 * (docs/windows.md) lists what must be seen on the PC.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chromeBinary, taskkillArgs } from "../src/chrome-windows.js";
import { currentPlatform, isSafeAbsolute } from "../src/platform.js";
import { setVerified } from "../src/screen.js";
import { DisplayHelper, parseDisplayState, watchIdle, windowsSwitch, windowsTouchKeyboard, type HelperProcess } from "../src/screen-windows.js";
import { PhotoAdder, type UploadOptions } from "../src/upload.js";
import { UsbImport } from "../src/usb.js";
import { parseRemovable, removableDrives } from "../src/usb-windows.js";
import { viewerArgs } from "../src/viewer.js";
import { parseActiveSsid, parseNetshSsid } from "../src/wifi-name.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A fake helper process. `answer` decides the reply to each line (undefined: never answers); replies come after
 * `delayMs`, so ordering is tested with answers in flight, not instantly.
 */
function fakeHelper(answer: (cmd: string, n: number) => string | undefined, delayMs = 5) {
  const started: { lines: string[]; killed: boolean; exit: () => void }[] = [];
  const start = (): HelperProcess => {
    const lineListeners: ((l: string) => void)[] = [];
    const exitListeners: (() => void)[] = [];
    const me = { lines: [] as string[], killed: false, exit: () => exitListeners.forEach((l) => l()) };
    started.push(me);
    return {
      write(line) {
        me.lines.push(line);
        const reply = answer(line, me.lines.length);
        if (reply !== undefined) setTimeout(() => !me.killed && lineListeners.forEach((l) => l(reply)), delayMs);
      },
      onLine: (l) => void lineListeners.push(l),
      onExit: (l) => void exitListeners.push(l),
      kill() {
        me.killed = true;
        setTimeout(me.exit, 1);
      },
    };
  };
  return { start, started };
}

describe("platform", () => {
  it("only win32 is Windows; everything else stays the Pi", () => {
    expect(currentPlatform("win32")).toBe("windows");
    expect(currentPlatform("linux")).toBe("pi");
    expect(currentPlatform("darwin")).toBe("pi");
  });

  it("keeps the Pi's path check exactly, and takes drive paths on Windows without '..'", () => {
    expect(isSafeAbsolute("/etc/mantel/apps.json", "pi")).toBe(true);
    expect(isSafeAbsolute("/etc/../apps.json", "pi")).toBe(false);
    expect(isSafeAbsolute("C:\\ProgramData\\Mantel\\apps.json", "pi")).toBe(false);
    expect(isSafeAbsolute("C:\\ProgramData\\Mantel\\apps.json", "windows")).toBe(true);
    expect(isSafeAbsolute("C:/ProgramData/Mantel/apps.json", "windows")).toBe(true);
    expect(isSafeAbsolute("C:\\ProgramData\\..\\Windows\\x.json", "windows")).toBe(false);
    expect(isSafeAbsolute("\\\\nas\\share\\x.json", "windows")).toBe(false);
    expect(isSafeAbsolute("apps.json", "windows")).toBe(false);
    expect(isSafeAbsolute("/etc/x.json", "windows")).toBe(false);
  });
});

describe("DisplayHelper", () => {
  it("gives each question its own answer, in order, while answers are in flight", async () => {
    const f = fakeHelper((cmd) => (cmd === "read" ? "on" : cmd === "input" ? "7" : "ok"), 10);
    const h = new DisplayHelper({ start: f.start });
    const answers = await Promise.all([h.ask("read"), h.ask("input"), h.ask("off"), h.ask("read")]);
    expect(answers).toEqual(["on", "7", "ok", "on"]);
    expect(f.started).toHaveLength(1);
    expect(f.started[0]?.lines).toEqual(["read", "input", "off", "read"]);
  });

  it("ends a helper that does not answer, fails the call, and starts a fresh one for the next", async () => {
    let asked = 0;
    const f = fakeHelper((cmd) => (++asked === 1 ? undefined : cmd === "read" ? "off" : "ok"));
    const h = new DisplayHelper({ start: f.start, timeoutMs: 40, respawnMs: 0 });
    await expect(h.ask("read")).rejects.toThrow(/timed out/);
    expect(f.started[0]?.killed).toBe(true);
    await expect(h.ask("read")).resolves.toBe("off");
    expect(f.started).toHaveLength(2);
  });

  it("fails waiting calls when the helper exits, and does not restart it faster than respawnMs", async () => {
    let t = 0;
    const f = fakeHelper(() => undefined);
    const h = new DisplayHelper({ start: f.start, timeoutMs: 5000, respawnMs: 1000, now: () => t });
    const waiting = h.ask("read");
    await sleep(5);
    f.started[0]?.exit();
    await expect(waiting).rejects.toThrow(/stopped/);
    t = 500;
    await expect(h.ask("read")).rejects.toThrow(/restarting/);
    expect(f.started).toHaveLength(1);
    t = 1500;
    void h.ask("ping").catch(() => undefined);
    await sleep(5);
    expect(f.started).toHaveLength(2);
    h.stop();
  });
});

describe("the Windows screen switch", () => {
  it("reads dimmed as lit, and anything unexpected as unknown", () => {
    expect(parseDisplayState("on")).toBe("on");
    expect(parseDisplayState("dimmed")).toBe("on");
    expect(parseDisplayState("off")).toBe("off");
    expect(parseDisplayState("unknown")).toBe("unknown");
    expect(parseDisplayState("error COMException")).toBe("unknown");
  });

  it("an off Windows did not take reads back as still on, so the screen service sees the failure", async () => {
    // Windows reports the state it really has; here the off is ignored (as a busy driver might).
    let lit = true;
    const f = fakeHelper((cmd) => (cmd === "read" ? (lit ? "on" : "off") : cmd === "on" ? ((lit = true), "ok") : "ok"));
    const sw = windowsSwitch(new DisplayHelper({ start: f.start }));
    expect(await setVerified(sw, "off", () => undefined, { opposite: false })).toBe("on");
    // And one that takes reads back as off.
    const g = fakeHelper((cmd) => (cmd === "read" ? (lit ? "on" : "off") : cmd === "off" ? ((lit = false), "ok") : "ok"));
    expect(await setVerified(windowsSwitch(new DisplayHelper({ start: g.start })), "off")).toBe("off");
  });

  it("a set the helper refuses throws, and a dead helper reads unknown", async () => {
    const f = fakeHelper((cmd) => (cmd === "read" ? undefined : "error Win32Exception"));
    const sw = windowsSwitch(new DisplayHelper({ start: f.start, timeoutMs: 30, respawnMs: 0 }));
    await expect(sw.set("off")).rejects.toThrow(/Win32Exception/);
    expect(await sw.read()).toBe("unknown");
  });
});

describe("touches on Windows", () => {
  it("counts a rise in the helper's input count as a touch, not the first answer or a restarted helper's count", async () => {
    const counts = ["5", "5", "6", "9", "error x", "2", "3"];
    let i = 0;
    const f = fakeHelper(() => counts[i++] ?? "3", 1);
    let touches = 0;
    const w = watchIdle({ helper: new DisplayHelper({ start: f.start }), onInput: () => touches++, pollMs: 60_000 });
    for (let k = 0; k < counts.length; k++) await w.scan();
    w.stop();
    // 5 (baseline), 5, 6 (touch), 9 (touch), error, 2 (fresh helper: new baseline), 3 (touch)
    expect(touches).toBe(3);
  });
});

describe("the Windows touch keyboard", () => {
  it("puts it away, reports it, and never tries to bring it up", async () => {
    const f = fakeHelper((cmd) => (cmd === "osk" ? "visible" : cmd === "osk-hide" ? "ok" : undefined));
    const kb = windowsTouchKeyboard(new DisplayHelper({ start: f.start }));
    expect(await kb.visible()).toBe(true);
    expect(await kb.setVisible(false)).toBe(true);
    expect(await kb.setVisible(true)).toBe(false);
    expect(f.started[0]?.lines).toEqual(["osk", "osk-hide"]);
  });

  it("with no keyboard window it is not visible and there is nothing to put away", async () => {
    const f = fakeHelper(() => "none");
    const kb = windowsTouchKeyboard(new DisplayHelper({ start: f.start }));
    expect(await kb.visible()).toBe(false);
    expect(await kb.setVisible(false)).toBe(true);
  });
});

describe("USB sticks as drive letters", () => {
  it("takes only single drive letters, labels them, and falls back to the letter", () => {
    const out = "E:\tHOLIDAY\r\nF:\t\r\nC:\\Windows\tnope\r\nGG:\tnope\r\n\r\ne:\tdupe\r\nH:\tbad\u0007name\r\n";
    expect(parseRemovable(out)).toEqual([
      { point: "E:\\", label: "HOLIDAY" },
      { point: "F:\\", label: "F:" },
      { point: "H:\\", label: "H:" },
    ]);
  });

  it("asks Windows at most once per keep window", async () => {
    let t = 0;
    let asks = 0;
    const read = removableDrives(async () => { asks++; return "E:\tSTICK\n"; }, () => t, 5000);
    await read();
    t = 4000;
    await read();
    expect(asks).toBe(1);
    t = 5001;
    await read();
    expect(asks).toBe(2);
  });

  it("a failed ask is no sticks, not an error", async () => {
    const read = removableDrives(async () => { throw new Error("no powershell"); });
    expect(await read()).toEqual([]);
  });

  describe("the picker with drive points", () => {
    let base: string;
    beforeEach(async () => { base = await mkdtemp(path.join(tmpdir(), "usbwin-")); });
    afterEach(async () => { await rm(base, { recursive: true, force: true }); });

    it("lists the stick under its own label and imports from it", async () => {
      const stick = path.join(base, "drive");
      const wall = path.join(base, "wall");
      await mkdir(path.join(stick, "DCIM"), { recursive: true });
      await mkdir(wall);
      // A real JPEG header is enough for detectImage.
      await writeFile(path.join(stick, "DCIM", "a.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]));
      const convert: UploadOptions["convert"] = async (_i, o) => { await writeFile(o, "jpeg"); };
      const adder = new PhotoAdder({ dir: wall, convert, freeBytes: async () => 10 * 1024 ** 3 });
      const usb = new UsbImport({ root: "removable", dir: wall, thumbDir: path.join(base, "t"), adder, convert, points: async () => [{ point: stick, label: "HOLIDAY" }] });
      const [s] = await usb.sticks();
      expect(s?.label).toBe("HOLIDAY");
      const photos = await usb.photos(s?.key ?? "");
      expect(photos).toHaveLength(1);
      expect(await usb.importOne(s?.key ?? "", photos?.[0]?.id ?? "")).toBe("added");
    });

    it("a stick pulled out is gone", async () => {
      const stick = path.join(base, "drive");
      await mkdir(stick);
      let present = true;
      const adder = new PhotoAdder({ dir: base, convert: async () => undefined, freeBytes: async () => 10 * 1024 ** 3 });
      const usb = new UsbImport({ root: "removable", dir: base, thumbDir: path.join(base, "t"), adder, points: async () => (present ? [{ point: stick, label: "S" }] : []) });
      const [s] = await usb.sticks();
      present = false;
      expect(await usb.photos(s?.key ?? "")).toBeNull();
      expect(await usb.sticks()).toEqual([]);
    });
  });
});

describe("the Wi-Fi name on Windows", () => {
  const netsh = [
    "There is 1 interface on the system:",
    "",
    "    Name                   : Wi-Fi",
    "    State                  : connected",
    "    SSID                   : Example: Home",
    "    BSSID                  : 00:11:22:33:44:55",
    "",
  ].join("\r\n");

  it("reads the SSID line, not the BSSID line", () => {
    expect(parseNetshSsid(netsh)).toBe("Example: Home");
    expect(parseNetshSsid(netsh.replace(/ {4}SSID.*\r\n/, ""))).toBeNull();
    expect(parseNetshSsid("There is no wireless interface on the system.")).toBeNull();
  });

  it("hands the name on in nmcli's escaped form, which reads back unchanged", () => {
    const name = "Example: Home\\5G";
    const escaped = `yes:${name.replace(/\\/g, "\\\\").replace(/:/g, "\\:")}`;
    expect(parseActiveSsid(escaped)).toBe(name);
  });
});

describe("Chrome on Windows", () => {
  it("finds Chrome in the usual folders, or takes MANTEL_CHROME", () => {
    const pf = "C:\\Program Files";
    const want = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
    expect(chromeBinary({ ProgramFiles: pf }, (p) => p === want)).toBe(want);
    expect(chromeBinary({ ProgramFiles: pf }, () => false)).toBe("chrome.exe");
    expect(chromeBinary({ MANTEL_CHROME: "D:\\chrome.exe", ProgramFiles: pf }, () => true)).toBe("D:\\chrome.exe");
  });

  it("ends the viewer's whole tree, forced only on the second ask, and refuses a bad id", () => {
    expect(taskkillArgs(1234, false)).toEqual(["/PID", "1234", "/T"]);
    expect(taskkillArgs(1234, true)).toEqual(["/PID", "1234", "/T", "/F"]);
    expect(() => taskkillArgs(0, true)).toThrow();
    expect(() => taskkillArgs(-5, true)).toThrow();
  });

  it("the viewer's arguments drop the Pi-only flags on Windows and keep them on the Pi", () => {
    const pi = viewerArgs("https://example.com/", "/home/x/.config/mantel-viewer", ["/opt/guard"], undefined, "pi");
    expect(pi).toContain("--ozone-platform=wayland");
    expect(pi).toContain("--password-store=basic");
    expect(pi).toContain("--load-extension=/opt/guard");
    const win = viewerArgs("https://example.com/", "C:\\Users\\wall\\AppData\\Local\\Mantel\\mantel-viewer", ["C:\\Users\\wall\\AppData\\Local\\Mantel\\mantel-viewer-guard", "/opt/guard"], undefined, "windows");
    expect(win).not.toContain("--ozone-platform=wayland");
    expect(win).not.toContain("--password-store=basic");
    expect(win).toContain("--load-extension=C:\\Users\\wall\\AppData\\Local\\Mantel\\mantel-viewer-guard");
    expect(win).toContain("--disable-notifications");
  });
});
