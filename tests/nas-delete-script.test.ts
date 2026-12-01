import { execFileSync } from "node:child_process";
import { lutimes, mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The script runs on the NAS, so this runs the real script with sh against temp folders.
const SCRIPT = path.resolve("deploy/nas/mantel-delete-requests.sh");
let base: string;
let photos: string;
let reqs: string;

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "nas-del-"));
  photos = path.join(base, "photo");
  reqs = path.join(base, "requests");
  await mkdir(photos, { recursive: true });
  await mkdir(reqs, { recursive: true });
  await writeFile(path.join(reqs, ".mantel-requests"), "");
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const T = 1700000000;
async function photo(rel: string, mtime = T): Promise<string> {
  const full = path.join(photos, rel);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, "x");
  await utimes(full, mtime, mtime);
  return full;
}
async function request(lines: string[], header = "# mantel delete requests v1"): Promise<void> {
  await writeFile(path.join(reqs, "delete-requests.txt"), `${[header, ...lines].join("\n")}\n`);
}
function run(env: Record<string, string> = {}): void {
  execFileSync("sh", [SCRIPT], {
    env: { PATH: process.env.PATH ?? "", PHOTOS: photos, REQUESTS: reqs, LOG: path.join(reqs, "delete-log.txt"), ...env },
  });
}
const exists = (p: string) => stat(p).then(() => true, () => false);
const log = () => readFile(path.join(reqs, "delete-log.txt"), "utf8").catch(() => "");

describe("deploy/nas/mantel-delete-requests.sh", () => {
  it("deletes a requested photo whose time still matches, in a folder or not, and logs it", async () => {
    const a = await photo("a.HEIC");
    const b = await photo("trip/b.jpg");
    const keep = await photo("c.jpg");
    await request([`a.HEIC\t${T}`, `trip/b.jpg\t${T}`]);
    run();
    expect(await exists(a)).toBe(false);
    expect(await exists(b)).toBe(false);
    expect(await exists(keep)).toBe(true);
    expect(await log()).toContain("deleted a.HEIC");
  });

  it("keeps a photo that changed since it was hidden", async () => {
    const a = await photo("a.jpg", T + 500);
    await request([`a.jpg\t${T}`]);
    run();
    expect(await exists(a)).toBe(true);
    expect(await log()).toContain("kept a.jpg");
  });

  it("treats a photo that is already gone as done", async () => {
    await request([`gone.jpg\t${T}`]);
    run();
    expect(await log()).toBe("");
  });

  it("does nothing without the marker, with an unknown header, or with no photo folder", async () => {
    const a = await photo("a.jpg");
    await request([`a.jpg\t${T}`]);
    await rm(path.join(reqs, ".mantel-requests"));
    run();
    expect(await exists(a)).toBe(true);
    await writeFile(path.join(reqs, ".mantel-requests"), "");
    await request([`a.jpg\t${T}`], "# something else");
    run();
    expect(await exists(a)).toBe(true);
    await request([`a.jpg\t${T}`]);
    run({ PHOTOS: path.join(base, "nope") });
    expect(await exists(a)).toBe(true);
  });

  it("refuses paths that climb out, absolute paths, hidden parts, non-images, links and folders", async () => {
    const outside = path.join(base, "secret.jpg");
    await writeFile(outside, "x");
    await utimes(outside, T, T);
    const hidden = await photo(".h/a.jpg");
    const text = await photo("notes.txt");
    const real = await photo("real.jpg");
    await symlink(real, path.join(photos, "link.jpg"));
    await lutimes(path.join(photos, "link.jpg"), T, T); // its own time matches, so only the regular-file check stops it
    await mkdir(path.join(photos, "dir.jpg"));
    await symlink(base, path.join(photos, "out"));
    await request([
      `../secret.jpg\t${T}`,
      `${outside}\t${T}`,
      `.h/a.jpg\t${T}`,
      `notes.txt\t${T}`,
      `link.jpg\t${T}`,
      `dir.jpg\t${T}`,
      `out/secret.jpg\t${T}`,
      `a//b.jpg\t${T}`,
    ]);
    run();
    for (const p of [outside, hidden, text, real, path.join(photos, "dir.jpg")]) expect(await exists(p)).toBe(true);
    expect(await exists(path.join(photos, "link.jpg"))).toBe(true);
  });

  it("refuses a bad time", async () => {
    const a = await photo("a.jpg");
    await request(["a.jpg\tsoon", "a.jpg\t", "a.jpg"]);
    run();
    expect(await exists(a)).toBe(true);
  });

  it("deletes at most MAX_PER_RUN photos in one run", async () => {
    const files: string[] = [];
    for (let i = 0; i < 5; i++) files.push(await photo(`p${i}.jpg`));
    await request(files.map((_, i) => `p${i}.jpg\t${T}`));
    run({ MAX_PER_RUN: "2" });
    const left = (await Promise.all(files.map(exists))).filter(Boolean).length;
    expect(left).toBe(3);
    expect(await log()).toContain("limit of 2 reached");
  });

  it("DRY_RUN deletes nothing", async () => {
    const a = await photo("a.jpg");
    await request([`a.jpg\t${T}`]);
    run({ DRY_RUN: "1" });
    expect(await exists(a)).toBe(true);
    expect(await log()).toContain("would delete a.jpg");
  });
});
