/**
 * The Pi's server waits for the network at boot (2026-12-01: its first week read failed with EAI_AGAIN at boot, before
 * Wi-Fi was up). Wants, never Requires: without Wi-Fi the server must still start, so photos show offline.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function unitSection(file: string): Map<string, string[]> {
  const text = readFileSync(new URL(`../deploy/pi/${file}`, import.meta.url), "utf8");
  const out = new Map<string, string[]>();
  let section = "";
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[")) { section = line; continue; }
    if (section !== "[Unit]" || !line || line.startsWith("#")) continue;
    const [key, value] = line.split("=", 2) as [string, string];
    out.set(key, [...(out.get(key) ?? []), ...value.split(/\s+/).filter(Boolean)]);
  }
  return out;
}

describe("mantel-screensaver.service at boot", () => {
  const unit = unitSection("mantel-screensaver.service");

  it("starts after the network is online, and pulls that target in", () => {
    expect(unit.get("After")).toContain("network-online.target");
    expect(unit.get("Wants")).toContain("network-online.target");
  });

  it("does not require the network, so it still starts (and serves photos) without Wi-Fi", () => {
    expect(unit.get("Requires") ?? []).not.toContain("network-online.target");
    expect(unit.get("BindsTo") ?? []).not.toContain("network-online.target");
    expect(unit.get("Requisite") ?? []).not.toContain("network-online.target");
  });
});

describe("the journal drop-in", () => {
  const text = readFileSync(new URL("../deploy/pi/journald-mantel.conf", import.meta.url), "utf8");
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));

  it("keeps the log on disk, in the [Journal] section", () => {
    expect(lines[0]).toBe("[Journal]");
    expect(lines).toContain("Storage=persistent");
  });

  it("caps its size, so the SD card cannot fill", () => {
    const max = lines.find((l) => l.startsWith("SystemMaxUse="));
    expect(max).toMatch(/^SystemMaxUse=\d{1,3}M$/);
  });
});

describe("the WirePlumber volume drop-in", () => {
  const text = readFileSync(new URL("../deploy/pi/wireplumber-mantel-volume.conf", import.meta.url), "utf8");
  const body = text.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");

  it("starts a new sound output at full volume, not WirePlumber's 0.40", () => {
    expect(body).toMatch(/wireplumber\.settings\s*=\s*\{[^}]*device\.routes\.default-sink-volume\s*=\s*1\.0\s*\}/);
  });

  it("sets nothing else, and no software gain above 1.0", () => {
    const keys = [...body.matchAll(/^\s*([a-z][\w.-]*)\s*=/gm)].map((m) => m[1]);
    expect(keys).toEqual(["wireplumber.settings", "device.routes.default-sink-volume"]);
  });
});
