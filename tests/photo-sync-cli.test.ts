/**
 * The photo job as systemd runs it (src/photo-sync-cli.ts), built and run as a real process. A home with no NAS
 * (David, 2026-12-06): no PHOTO_SOURCE_DIR means no mirror, the cache is left as it is, and the job still backs up.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BACKUP_MARKER } from "../src/photo-backup.js";
import { readPhotoJobStatus, writePhotoJobStatus } from "../src/wall-health.js";

let out: string;
let root: string;
let cache: string;

beforeAll(async () => {
  out = await mkdtemp(path.join(tmpdir(), "cli-build-"));
  execFileSync("npx", ["tsc", "-p", "tsconfig.json", "--outDir", out], { stdio: "pipe" });
  // The built files are ES modules, like dist/ beside the repo's package.json.
  await writeFile(path.join(out, "package.json"), '{ "type": "module" }\n');
}, 120_000);
afterAll(async () => {
  await rm(out, { recursive: true, force: true });
});
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "cli-"));
  cache = path.join(root, "cache");
  await mkdir(cache, { recursive: true });
});

function run(env: Record<string, string>) {
  const r = spawnSync(process.execPath, [path.join(out, "photo-sync-cli.js")], {
    env: { PATH: process.env.PATH ?? "", ...env },
    encoding: "utf8",
    timeout: 30_000,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("photo-sync-cli with no NAS", () => {
  it("leaves the cache as it is and exits 0, with no mirror and no 'unavailable' line", async () => {
    await writeFile(path.join(cache, "upload-20261129-135620-50f047.jpg"), "one");
    await writeFile(path.join(cache, "usb-20261201-193000-bbbbbb.jpg"), "two");
    const r = run({ PHOTO_CACHE_DIR: cache });
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(/unavailable/);
    // The photos are untouched; the one new file is the job's hidden result for Manage (2026-12-09).
    expect((await readdir(cache)).filter((n) => !n.startsWith(".")).sort()).toEqual(["upload-20261129-135620-50f047.jpg", "usb-20261201-193000-bbbbbb.jpg"]);
    expect((await readPhotoJobStatus(cache))?.nas).toBe("none");
  });

  it("still backs uploads up to a folder (a USB drive, say) when one is set", async () => {
    const drive = path.join(root, "drive");
    await mkdir(drive);
    await writeFile(path.join(drive, BACKUP_MARKER), "");
    await writeFile(path.join(cache, "upload-20261129-135620-50f047.jpg"), "one");
    const r = run({ PHOTO_CACHE_DIR: cache, PHOTO_BACKUP_DIR: drive });
    expect(r.code, r.out).toBe(0);
    expect((await readdir(drive)).sort()).toEqual([BACKUP_MARKER, "upload-20261129-135620-50f047.jpg"]);
  });

  it("refuses to start without the cache", () => {
    expect(run({}).code).toBe(64);
  });

  it("a wrong cloud backup setting never stops the folder backup: logged, skipped, exit 1", async () => {
    const drive = path.join(root, "drive");
    await mkdir(drive);
    await writeFile(path.join(drive, BACKUP_MARKER), "");
    await writeFile(path.join(cache, "upload-20261129-135620-50f047.jpg"), "one");
    for (const extra of [
      { PHOTO_CLOUD_BACKUP: "yes" },
      { PHOTO_CLOUD_BACKUP: "on" },
      { PHOTO_CLOUD_BACKUP: "on", MANTEL_WORKER_URL: "https://mantel.example.com" },
      { PHOTO_CLOUD_BACKUP: "on", MANTEL_WORKER_URL: "http://mantel.example.com", MANTEL_ACCESS_CLIENT_ID: "a", MANTEL_ACCESS_CLIENT_SECRET: "b" },
    ]) {
      await rm(path.join(drive, "upload-20261129-135620-50f047.jpg"), { force: true });
      const r = run({ PHOTO_CACHE_DIR: cache, PHOTO_BACKUP_DIR: drive, ...extra });
      expect(r.code, r.out).toBe(1);
      expect(r.out).toMatch(/cloud backup not written/);
      expect(r.out).not.toMatch(/mantel\.example\.com/);
      expect((await readdir(drive)).sort()).toEqual([BACKUP_MARKER, "upload-20261129-135620-50f047.jpg"]);
    }
  });

  it("with the cloud backup off, makes no request even when the Worker settings are there; on, it tries", async () => {
    await writeFile(path.join(cache, "upload-20261129-135620-50f047.jpg"), "one");
    const worker = {
      PHOTO_CACHE_DIR: cache,
      MANTEL_WORKER_URL: "https://mantel.invalid",
      MANTEL_ACCESS_CLIENT_ID: "0123456789abcdef0123456789abcdef.access",
      MANTEL_ACCESS_CLIENT_SECRET: "x",
    };
    const off = run({ ...worker, PHOTO_CLOUD_BACKUP: "off" });
    expect(off.code, off.out).toBe(0);
    expect(off.out).not.toMatch(/cloud/);
    const on = run({ ...worker, PHOTO_CLOUD_BACKUP: "on" });
    expect(on.code, on.out).toBe(0);
    expect(on.out).toMatch(/cloud backup not written: the Worker could not be reached/);
    expect(on.out).not.toMatch(/mantel\.invalid/);
  });
});

describe("photo-sync-cli saves what it saw of the NAS, for Manage's Photos tile (2026-12-09)", () => {
  it("a NAS out of reach is still exit 0, but saved as unreachable, keeping when it was last read", async () => {
    await writePhotoJobStatus(cache, { at: 1000, nas: "ok", nasOkAt: 1000, failed: 0 });
    const r = run({ PHOTO_CACHE_DIR: cache, PHOTO_SOURCE_DIR: path.join(root, "no-such-share") });
    expect(r.code, r.out).toBe(0);
    const s = await readPhotoJobStatus(cache);
    expect(s?.nas).toBe("unreachable");
    expect(s?.nasOkAt).toBe(1000);
    expect(s!.at).toBeGreaterThan(1000);
  });

  it("a NAS that was read is saved as read now", async () => {
    const share = path.join(root, "share");
    await mkdir(share);
    const before = Date.now();
    const r = run({ PHOTO_CACHE_DIR: cache, PHOTO_SOURCE_DIR: share });
    expect(r.code, r.out).toBe(0);
    const s = await readPhotoJobStatus(cache);
    expect(s?.nas).toBe("ok");
    expect(s!.nasOkAt).toBeGreaterThanOrEqual(before);
  });
});
