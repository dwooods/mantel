/**
 * The Mac script that dates a Skylight export's photos from its manifest, run on a temp folder.
 * Real files and real file times; no Skylight involved.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript module with no type declarations
import { entryFileName, entryTime, run } from "../scripts/skylight-photo-dates.mjs";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TODAY = Date.parse("2026-12-18T16:00:00Z");

function makeExport(entries: unknown, files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "skylight-export-"));
  mkdirSync(join(dir, "files"));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, "files", name), body);
  writeFileSync(join(dir, "manifest.json"), typeof entries === "string" ? entries : JSON.stringify(entries));
  return dir;
}

const mtime = (dir: string, name: string) => statSync(join(dir, "files", name)).mtimeMs;

describe("skylight-photo-dates", () => {
  it("sets each named file's modified time to its created_at, both manifest spellings", async () => {
    const dir = makeExport(
      [
        { id: "1", type: "photo", created_at: "2024-08-15T10:00:00.000Z", file: "2024-08-15_1.jpg" },
        { id: "2", type: "photo", created_at: "2025-01-26T08:30:00.000Z", file: "files/2025-01-26_2.jpg" },
      ],
      { "2024-08-15_1.jpg": "a", "2025-01-26_2.jpg": "b" },
    );
    const r = await run(dir);
    expect(r).toMatchObject({ dated: 2, unchanged: 0, skipped: 0 });
    expect(Math.round(mtime(dir, "2024-08-15_1.jpg"))).toBe(Date.parse("2024-08-15T10:00:00.000Z"));
    expect(Math.round(mtime(dir, "2025-01-26_2.jpg"))).toBe(Date.parse("2025-01-26T08:30:00.000Z"));
    expect(readFileSync(join(dir, "files", "2024-08-15_1.jpg"), "utf8")).toBe("a");
    // A second run finds nothing to change.
    expect(await run(dir)).toMatchObject({ dated: 0, unchanged: 2, skipped: 0 });
  });

  it("a dry run changes nothing", async () => {
    const dir = makeExport([{ created_at: "2024-08-15T10:00:00Z", file: "x.jpg" }], { "x.jpg": "a" });
    const before = mtime(dir, "x.jpg");
    expect(await run(dir, { dryRun: true })).toMatchObject({ dated: 1 });
    expect(mtime(dir, "x.jpg")).toBe(before);
  });

  it("never reaches outside files/ and skips entries it cannot use", async () => {
    const dir = makeExport(
      [
        { created_at: "2024-08-15T10:00:00Z", file: "../manifest.json" },
        { created_at: "2024-08-15T10:00:00Z", file: "files/../../etc/passwd" },
        { created_at: "2024-08-15T10:00:00Z", file: "/etc/passwd" },
        { created_at: "not a date", file: "ok.jpg" },
        { created_at: "2024-08-15T10:00:00Z", file: "missing.jpg" },
        { created_at: "2024-08-15T10:00:00Z" },
        null,
      ],
      { "ok.jpg": "a" },
    );
    const manifestBefore = statSync(join(dir, "manifest.json")).mtimeMs;
    const okBefore = mtime(dir, "ok.jpg");
    const r = await run(dir);
    expect(r).toMatchObject({ dated: 0, skipped: 7 });
    expect(statSync(join(dir, "manifest.json")).mtimeMs).toBe(manifestBefore);
    expect(mtime(dir, "ok.jpg")).toBe(okBefore);
  });

  it("refuses a folder with no readable manifest", async () => {
    const dir = makeExport("{not json", {});
    await expect(run(dir)).rejects.toThrow(/No readable manifest\.json/);
    const notList = makeExport({ items: [] }, {});
    await expect(run(notList)).rejects.toThrow(/not a list/);
  });

  it("parses names and dates strictly", () => {
    expect(entryFileName("files/a.jpg")).toBe("a.jpg");
    expect(entryFileName("a.jpg")).toBe("a.jpg");
    expect(entryFileName("sub/a.jpg")).toBeNull();
    expect(entryFileName("..")).toBeNull();
    expect(entryFileName("a\\b.jpg")).toBeNull();
    expect(entryTime("2024-08-15T10:00:00Z")).toBe(Date.parse("2024-08-15T10:00:00Z"));
    expect(entryTime("1723716000000")).toBeNull();
    expect(entryTime("")).toBeNull();
  });
});
