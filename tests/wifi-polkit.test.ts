/**
 * The polkit rule that lets the wall change Wi-Fi (deploy/pi/50-mantel-wifi.rules). Run here with a fake `polkit`
 * object: polkit itself is not in the sandbox, so whether the Pi's polkit loads it is checked on the Pi (runbook).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type Rule = (action: { id: string }, subject: { user: string }) => string;
function loadRule(): Rule {
  const text = readFileSync(new URL("../deploy/pi/50-mantel-wifi.rules", import.meta.url), "utf8");
  const rules: Rule[] = [];
  const polkit = { Result: { YES: "yes", NO: "no", NOT_HANDLED: "not_handled" }, addRule: (f: Rule) => rules.push(f) };
  new Function("polkit", text)(polkit);
  expect(rules).toHaveLength(1);
  return rules[0];
}

const NM = "org.freedesktop.NetworkManager.";
describe("50-mantel-wifi.rules", () => {
  const rule = loadRule();

  it("lets the mantel user scan, join and save a Wi-Fi profile", () => {
    for (const a of ["wifi.scan", "network-control", "settings.modify.system"]) expect(rule({ id: NM + a }, { user: "mantel" })).toBe("yes");
  });

  it("gives that user nothing else", () => {
    for (const a of [NM + "enable-disable-wifi", NM + "enable-disable-network", NM + "settings.modify.hostname", NM + "sleep-wake", NM + "reload", "org.freedesktop.login1.reboot", "org.freedesktop.systemd1.manage-units"]) {
      expect(rule({ id: a }, { user: "mantel" })).toBe("not_handled");
    }
  });

  it("gives no other user anything", () => {
    for (const u of ["root", "pi", "mantelx", "", "Mantel"]) expect(rule({ id: NM + "network-control" }, { user: u })).toBe("not_handled");
  });
});
