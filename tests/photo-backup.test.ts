import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BACKUP_MARKER, backupUploads } from "../src/photo-backup.js";

let root: string;
let cache: string;
let share: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "backup-"));
  cache = path.join(root, "cache");
  share = path.join(root, "share");
  await mkdir(path.join(cache, ".thumbs"), { recursive: true });
  await mkdir(share, { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const mark = () => writeFile(path.join(share, BACKUP_MARKER), "");
const put = async (name: string, body = "jpeg", when = 1_700_000_000) => {
  const full = path.join(cache, name);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, body);
  await utimes(full, when, when);
};
const names = async () => (await readdir(share)).filter((n) => n !== BACKUP_MARKER).sort();

describe("backupUploads", () => {
  it("copies phone uploads and USB imports, with their bytes and their dates", async () => {
    await mark();
    await put("upload-20261130-101010-aaaaaa.jpg", "one", 1_700_000_100);
    await put("usb-20261130-101011-bbbbbb.jpg", "two", 1_700_000_200);
    const result = await backupUploads({ source: cache, dest: share });
    expect(result).toMatchObject({ outcome: "done", copied: 2, skipped: 0, failed: 0 });
    expect(await names()).toEqual(["upload-20261130-101010-aaaaaa.jpg", "usb-20261130-101011-bbbbbb.jpg"]);
    expect(await readFile(path.join(share, "upload-20261130-101010-aaaaaa.jpg"), "utf8")).toBe("one");
    expect(Math.floor((await stat(path.join(share, "usb-20261130-101011-bbbbbb.jpg"))).mtimeMs / 1000)).toBe(1_700_000_200);
  });

  it("leaves NAS photos, thumbnails, hidden files and folders alone", async () => {
    await mark();
    await put("IMG_0001.HEIC.jpg");
    await put("trip/upload-20261130-101010-aaaaaa.jpg");
    await put(".thumbs/upload-20261130-101010-aaaaaa.jpg");
    await put(".tmp-abcdef.jpg");
    await put(".hidden-photos.json", "[]");
    await put("upload-20261130-101010-aaaaaa.txt");
    await put("upload-empty.jpg", "");
    expect(await backupUploads({ source: cache, dest: share })).toMatchObject({ copied: 0, skipped: 0, failed: 0 });
    expect(await names()).toEqual([]);
  });

  it("writes nothing without the marker (an unmounted share is an empty folder)", async () => {
    await put("upload-20261130-101010-aaaaaa.jpg");
    const logs: string[] = [];
    const result = await backupUploads({ source: cache, dest: share, log: (m) => logs.push(m) });
    expect(result.outcome).toBe("no-share");
    expect(await readdir(share)).toEqual([]);
    expect(logs[0]).toMatch(/not mounted/);
  });

  it("is add-only: a second run copies nothing, and an existing backup is never overwritten", async () => {
    await mark();
    await put("upload-20261130-101010-aaaaaa.jpg", "new bytes");
    await writeFile(path.join(share, "upload-20261130-101010-aaaaaa.jpg"), "kept");
    const first = await backupUploads({ source: cache, dest: share });
    expect(first).toMatchObject({ copied: 0, skipped: 1 });
    expect(await readFile(path.join(share, "upload-20261130-101010-aaaaaa.jpg"), "utf8")).toBe("kept");
    await put("upload-20261130-101011-cccccc.jpg");
    expect(await backupUploads({ source: cache, dest: share })).toMatchObject({ copied: 1, skipped: 1 });
    expect(await backupUploads({ source: cache, dest: share })).toMatchObject({ copied: 0, skipped: 2 });
  });

  it("keeps the backup when the photo is deleted on the wall", async () => {
    await mark();
    await put("upload-20261130-101010-aaaaaa.jpg");
    await backupUploads({ source: cache, dest: share });
    await rm(path.join(cache, "upload-20261130-101010-aaaaaa.jpg"));
    await backupUploads({ source: cache, dest: share });
    expect(await names()).toEqual(["upload-20261130-101010-aaaaaa.jpg"]);
  });

  it("counts a failed copy, leaves no temporary file, and carries on with the rest", async () => {
    await mark();
    await put("upload-20261130-101010-aaaaaa.jpg");
    await put("upload-20261130-101011-bbbbbb.jpg");
    const copy = (async (from: string, to: string) => {
      if (String(from).includes("aaaaaa")) {
        await writeFile(to, "half");
        throw new Error("disk full");
      }
      await copyFile(from, to);
    }) as typeof copyFile;
    const logs: string[] = [];
    const result = await backupUploads({ source: cache, dest: share, copy, log: (m) => logs.push(m) });
    expect(result).toMatchObject({ copied: 1, failed: 1 });
    expect(await names()).toEqual(["upload-20261130-101011-bbbbbb.jpg"]);
    expect(logs.join("\n")).toMatch(/could not back up upload-20261130-101010-aaaaaa\.jpg/);
  });

  it("does not trust a copy whose size differs", async () => {
    await mark();
    await put("upload-20261130-101010-aaaaaa.jpg", "full bytes");
    const copy = (async (_from: string, to: string) => writeFile(to, "short")) as typeof copyFile;
    expect(await backupUploads({ source: cache, dest: share, copy })).toMatchObject({ copied: 0, failed: 1 });
    expect(await names()).toEqual([]);
  });

  it("reports an unreadable photo folder as a failure, not as nothing to do", async () => {
    await mark();
    expect(await backupUploads({ source: path.join(root, "missing"), dest: share })).toMatchObject({ failed: 1, copied: 0 });
  });
});
