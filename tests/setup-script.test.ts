/** npm run setup, run as a person runs it, with its answers piped in and a file of its own. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { householdPeople } from "../worker/household";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mantel-setup-"));
  file = join(dir, "wrangler.local.jsonc");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup(...answers: string[]) {
  const r = spawnSync(process.execPath, ["scripts/setup.mjs"], { input: answers.map((a) => `${a}\n`).join(""), env: { ...process.env, MANTEL_SETUP_FILE: file }, encoding: "utf8", timeout: 20_000 });
  return { code: r.status, said: r.stdout };
}
const saved = () => JSON.parse(readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1")) as { vars: Record<string, string>; durable_objects: unknown };
const CAL = "family_calendar@calendar.example.com";

describe("npm run setup", () => {
  it("no Skylight: writes the Google Calendar path and never asks for a frame id (fails if the answer were ignored)", () => {
    const r = setup("n", "America/Chicago", "Avery, Blake", CAL, "one@example.com, two@example.com");
    expect(r.code).toBe(0);
    expect(saved().vars).toMatchObject({ SKYLIGHT_FRAME_ID: "none", WRITE_BACKEND: "google", SKYLIGHT_TIMEZONE: "America/Chicago", HOUSEHOLD_PEOPLE: "Avery;Blake", GOOGLE_CALENDAR_ID: CAL, GOOGLE_READ_CALENDARS: "one@example.com,two@example.com" });
    expect(saved().durable_objects).toBeDefined();
    expect(householdPeople(saved().vars.HOUSEHOLD_PEOPLE).map((p) => p.label)).toEqual(["Avery", "Blake"]);
    expect(r.said).not.toContain("Frame ID");
    expect(r.said).toContain("GOOGLE_SERVICE_ACCOUNT_KEY");
    expect(r.said).not.toContain("/app/setup/skylight");
  });

  it("Skylight: writes that path and never asks about Google (fails if the paths crossed)", () => {
    const r = setup("yes", "America/Chicago", "1234567");
    expect(r.code).toBe(0);
    expect(saved().vars).toMatchObject({ SKYLIGHT_FRAME_ID: "1234567", WRITE_BACKEND: "skylight" });
    expect(saved().vars.HOUSEHOLD_PEOPLE).toBeUndefined();
    expect(r.said).not.toContain("GOOGLE");
    expect(r.said).toContain("/app/setup/skylight");
  });

  it("Return is no answer to the first question, and stopping early saves nothing (fails with a default)", () => {
    const r = setup("", "maybe");
    expect(r.code).toBe(1);
    expect(r.said.match(/Do you have Skylight\?/g)).toHaveLength(3);
    expect(existsSync(file)).toBe(false);
  });

  it("asks again after an answer the Worker would refuse, and lists what was left for later", () => {
    const r = setup("n", "Mars/Base", "America/Chicago", "Avery, avery", "Avery", "not a calendar", "", "");
    expect(r.code).toBe(0);
    expect(saved().vars).toMatchObject({ SKYLIGHT_TIMEZONE: "America/Chicago", HOUSEHOLD_PEOPLE: "Avery", GOOGLE_CALENDAR_ID: "your_calendar_id" });
    expect(r.said).toContain("Put your Calendar ID in GOOGLE_CALENDAR_ID");
  });

  it("never changes settings that are already there (fails without the check)", () => {
    writeFileSync(file, "mine");
    const r = setup("n", "", "Avery", CAL, "");
    expect(r.code).toBe(1);
    expect(r.said).not.toContain("Do you have Skylight?");
    expect(readFileSync(file, "utf8")).toBe("mine");
  });
});
