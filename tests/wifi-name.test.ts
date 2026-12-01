import { describe, expect, it } from "vitest";
import { parseActiveSsid, wifiNameReader } from "../src/wifi-name.js";

describe("the Wi-Fi name on the Add from phone sheet", () => {
  it("takes the active network from nmcli's terse list", () => {
    expect(parseActiveSsid("no:Neighbour\nyes:Home Net 5G\nno:Other\n")).toBe("Home Net 5G");
    expect(parseActiveSsid("yes:Cafe\\:Guest\n")).toBe("Cafe:Guest");
  });

  it("gives nothing when no network is active or the name cannot be shown", () => {
    expect(parseActiveSsid("no:A\nno:B\n")).toBeNull();
    expect(parseActiveSsid("")).toBeNull();
    expect(parseActiveSsid("yes:\n")).toBeNull();
    expect(parseActiveSsid("yes:" + "x".repeat(33) + "\n")).toBeNull();
    expect(parseActiveSsid("yes:bad\u0007name\n")).toBeNull();
  });

  it("asks NetworkManager at most once a minute, and treats a failure as no name", async () => {
    let calls = 0;
    let t = 0;
    let fail = false;
    const read = wifiNameReader(async () => { calls++; if (fail) throw new Error("no nmcli"); return "yes:Home\n"; }, () => t);
    expect(await read()).toBe("Home");
    t = 59_000;
    expect(await read()).toBe("Home");
    expect(calls).toBe(1);
    t = 61_000;
    fail = true;
    expect(await read()).toBeNull();
    expect(calls).toBe(2);
  });
});
