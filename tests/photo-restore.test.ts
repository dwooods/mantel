import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BACKUP_MARKER } from "../src/photo-backup.js";
import { restoreUploads, timeFromName } from "../src/photo-restore.js";

let root: string;
let share: string;
let cache: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "restore-"));
  share = path.join(root, "share");
  cache = path.join(root, "cache");
  await mkdir(share, { recursive: true });
  await mkdir(cache, { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const mark = () => writeFile(path.join(share, BACKUP_MARKER), "");
const NOW = 1_764_604_800; // the time the share stamped on every copy (it does not keep the backup's time)
const backup = async (name: string, body = "jpeg") => {
  await writeFile(path.join(share, name), body);
  await utimes(path.join(share, name), NOW, NOW);
};
const cached = async () => (await readdir(cache)).sort();

describe("timeFromName", () => {
  it("reads the Pi's local time out of an upload or USB name", () => {
    const t = timeFromName("upload-20261129-135620-50f047.jpg");
    expect(t && [t.getFullYear(), t.getMonth() + 1, t.getDate(), t.getHours(), t.getMinutes(), t.getSeconds()]).toEqual([2026, 11, 29, 13, 56, 20]);
    expect(timeFromName("usb-20250101-000000-abcdef.jpg")?.getFullYear()).toBe(2025);
  });
  it("gives nothing for a name without a time that exists", () => {
    for (const n of ["upload-20261131-120000-abcdef.jpg", "upload-20261129-250000-abcdef.jpg", "upload-test-1.jpg", "IMG_0001.HEIC.jpg", "upload-20261129-135620-50f047.png"]) {
      expect(timeFromName(n), n).toBeNull();
    }
  });
});

describe("restoreUploads", () => {
  it("lists what would come back and copies nothing without --copy", async () => {
    await mark();
    await backup("upload-20261129-135620-50f047.jpg");
    const r = await restoreUploads({ from: share, to: cache, copy: false });
    expect(r.restored).toEqual(["upload-20261129-135620-50f047.jpg"]);
    expect(await cached()).toEqual([]);
  });

  it("copies each missing photo with the time from its name, not the share's", async () => {
    await mark();
    await backup("upload-20261129-135620-50f047.jpg", "one");
    await backup("usb-20261130-090000-aaaaaa.jpg", "two");
    const r = await restoreUploads({ from: share, to: cache, copy: true });
    expect(r).toMatchObject({ outcome: "done", failed: 0, present: 0 });
    expect(await cached()).toEqual(["upload-20261129-135620-50f047.jpg", "usb-20261130-090000-aaaaaa.jpg"]);
    expect(await readFile(path.join(cache, "upload-20261129-135620-50f047.jpg"), "utf8")).toBe("one");
    const m = (await stat(path.join(cache, "upload-20261129-135620-50f047.jpg"))).mtime;
    expect(m.getTime()).toBe(new Date(2026, 10, 29, 13, 56, 20).getTime());
  });

  it("keeps the backup's time for a name with none in it", async () => {
    await mark();
    await backup("upload-test-1.jpg");
    await restoreUploads({ from: share, to: cache, copy: true });
    expect(Math.floor((await stat(path.join(cache, "upload-test-1.jpg"))).mtimeMs / 1000)).toBe(NOW);
  });

  it("never overwrites a photo already on the Pi, and leaves NAS photos, hidden files and other files alone", async () => {
    await mark();
    await backup("upload-20261129-135620-50f047.jpg", "from the share");
    await writeFile(path.join(cache, "upload-20261129-135620-50f047.jpg"), "on the Pi");
    await backup("IMG_0001.HEIC.jpg");
    await backup(".DS_Store");
    await backup("upload-20261129-135620-50f047.txt");
    const r = await restoreUploads({ from: share, to: cache, copy: true });
    expect(r).toMatchObject({ restored: [], present: 1, failed: 0 });
    expect(await readFile(path.join(cache, "upload-20261129-135620-50f047.jpg"), "utf8")).toBe("on the Pi");
    expect(await cached()).toEqual(["upload-20261129-135620-50f047.jpg"]);
  });

  it("does nothing without the marker (an unmounted share is an empty folder)", async () => {
    await backup("upload-20261129-135620-50f047.jpg");
    expect((await restoreUploads({ from: share, to: cache, copy: true })).outcome).toBe("no-share");
    expect(await cached()).toEqual([]);
  });

  it("never changes the backup", async () => {
    await mark();
    await backup("upload-20261129-135620-50f047.jpg");
    await restoreUploads({ from: share, to: cache, copy: true });
    expect(Math.floor((await stat(path.join(share, "upload-20261129-135620-50f047.jpg"))).mtimeMs / 1000)).toBe(NOW);
    expect((await readdir(share)).sort()).toEqual([BACKUP_MARKER, "upload-20261129-135620-50f047.jpg"]);
  });

  it("counts a photo it cannot copy and leaves no temporary file", async () => {
    await mark();
    await backup("upload-20261129-135620-50f047.jpg");
    await rm(cache, { recursive: true });
    await writeFile(cache, "not a folder");
    const r = await restoreUploads({ from: share, to: cache, copy: true });
    expect(r.failed).toBe(1);
  });
});
