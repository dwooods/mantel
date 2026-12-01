import { mkdtemp, mkdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readHidden } from "../src/hidden-photos.js";
import { MediaLibrary, scanMedia } from "../src/media.js";

let root: string;
let outside: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "fd-root-"));
  outside = await mkdtemp(path.join(tmpdir(), "fd-out-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe("scanMedia", () => {
  it("lists supported photos and videos recursively and skips the rest", async () => {
    await mkdir(path.join(root, "2024", "trip"), { recursive: true });
    await writeFile(path.join(root, "a.jpg"), "x");
    await writeFile(path.join(root, "2024", "trip", "b.PNG"), "x");
    await writeFile(path.join(root, "2024", "clip.mp4"), "x");
    await writeFile(path.join(root, "notes.txt"), "x");
    await writeFile(path.join(root, "photo.heic"), "x");
    await writeFile(path.join(root, ".hidden.jpg"), "x");
    await writeFile(path.join(root, "empty.jpg"), "");
    const items = await scanMedia(root);
    expect(items.map((i) => [path.basename(i.file), i.type]).sort()).toEqual([
      ["a.jpg", "image"],
      ["b.PNG", "image"],
      ["clip.mp4", "video"],
    ]);
  });

  it("gives stable ids that do not contain the file path", async () => {
    await writeFile(path.join(root, "family-secret-name.jpg"), "x");
    const [one] = await scanMedia(root);
    const [two] = await scanMedia(root);
    expect(one?.id).toBe(two?.id);
    expect(one?.id).toMatch(/^[0-9a-f]{16}$/);
    expect(one?.id).not.toContain("secret");
  });

  it("never lists symlinks that point outside the media root", async () => {
    await writeFile(path.join(outside, "private.jpg"), "x");
    await mkdir(path.join(outside, "dir"));
    await writeFile(path.join(outside, "dir", "deep.jpg"), "x");
    await symlink(path.join(outside, "private.jpg"), path.join(root, "link.jpg"));
    await symlink(path.join(outside, "dir"), path.join(root, "linkdir"));
    expect(await scanMedia(root)).toEqual([]);
  });

  it("accepts a media root that is itself a symlink (a mount point)", async () => {
    await writeFile(path.join(outside, "ok.jpg"), "x");
    const link = path.join(root, "mount");
    await symlink(outside, link);
    expect((await scanMedia(link)).length).toBe(1);
  });
});

describe("MediaLibrary.resolve", () => {
  it("refuses a file swapped for an escaping symlink after the scan", async () => {
    const file = path.join(root, "a.jpg");
    await writeFile(file, "x");
    await writeFile(path.join(outside, "secret.jpg"), "secret");
    const lib = new MediaLibrary(root);
    await lib.refresh();
    const id = lib.list()[0]?.id as string;
    expect(await lib.resolve(id)).not.toBeNull();

    await rm(file);
    await symlink(path.join(outside, "secret.jpg"), file);
    expect(await lib.resolve(id)).toBeNull();
  });

  it("returns null for unknown ids", async () => {
    const lib = new MediaLibrary(root);
    await lib.refresh();
    expect(await lib.resolve("0000000000000000")).toBeNull();
  });
});

describe("MediaLibrary.remove (delete from the wall)", () => {
  async function library(): Promise<MediaLibrary> {
    const lib = new MediaLibrary(root);
    await lib.refresh();
    return lib;
  }
  const idOf = (lib: MediaLibrary, name: string): string => lib.list().find((i) => path.basename(i.file) === name)?.id as string;
  const exists = (p: string): Promise<boolean> => stat(p).then(() => true, () => false);

  it("removes a phone upload and a USB import, and each one's small copy", async () => {
    await mkdir(path.join(root, ".thumbs"));
    for (const n of ["upload-20261130-101010-abc123.jpg", "usb-20261130-101010-def456.jpg"]) {
      await writeFile(path.join(root, n), "x");
      await writeFile(path.join(root, ".thumbs", n), "t");
    }
    const lib = await library();
    for (const n of ["upload-20261130-101010-abc123.jpg", "usb-20261130-101010-def456.jpg"]) {
      expect(await lib.remove(idOf(lib, n))).toBe("removed");
      expect(await exists(path.join(root, n))).toBe(false);
      expect(await exists(path.join(root, ".thumbs", n))).toBe(false);
    }
    expect(lib.list()).toHaveLength(0);
  });

  it("hides a NAS photo, also one in a folder: its copy goes and the name goes on the hidden list", async () => {
    await mkdir(path.join(root, ".thumbs", "2024"), { recursive: true });
    await mkdir(path.join(root, "2024"));
    await writeFile(path.join(root, "nas.jpg"), "x");
    await writeFile(path.join(root, "2024", "in-folder.jpg"), "x");
    await writeFile(path.join(root, ".thumbs", "2024", "in-folder.jpg"), "t");
    await mkdir(path.join(root, "upload-trip"));
    await writeFile(path.join(root, "upload-trip", "named-like-upload.jpg"), "x");
    const lib = await library();
    expect(await lib.remove(idOf(lib, "nas.jpg"))).toBe("removed");
    expect(await lib.remove(idOf(lib, "in-folder.jpg"))).toBe("removed");
    expect(await lib.remove(idOf(lib, "named-like-upload.jpg"))).toBe("removed");
    expect(await exists(path.join(root, "nas.jpg"))).toBe(false);
    expect(await exists(path.join(root, "2024", "in-folder.jpg"))).toBe(false);
    expect(await exists(path.join(root, ".thumbs", "2024", "in-folder.jpg"))).toBe(false);
    // The photo job names its copies by path under the folder; that is what is hidden, "/" separated.
    expect((await readHidden(root))).toEqual(new Set(["nas.jpg", "2024/in-folder.jpg", "upload-trip/named-like-upload.jpg"]));
    expect(lib.list()).toHaveLength(0);
  });

  it("does not hide a phone upload or a USB import: those are the wall's own and go for good", async () => {
    await writeFile(path.join(root, "upload-20261130-101010-abc123.jpg"), "x");
    const lib = await library();
    expect(await lib.remove(idOf(lib, "upload-20261130-101010-abc123.jpg"))).toBe("removed");
    expect(await readHidden(root)).toEqual(new Set());
  });

  it("leaves a NAS photo alone when the hidden list cannot be written", async () => {
    await writeFile(path.join(root, "nas.jpg"), "x");
    const lib = await library();
    // A folder where the list's temp file would go is not possible to predict; make the list's own name a folder.
    await mkdir(path.join(root, ".hidden-photos.json"));
    const id = idOf(lib, "nas.jpg");
    expect(await lib.remove(id)).toBe("failed");
    expect(await exists(path.join(root, "nas.jpg"))).toBe(true);
    expect(lib.list()).toHaveLength(1);
  });

  it("never removes a video, even one named like an upload", async () => {
    await writeFile(path.join(root, "upload-20261130-101010-abc123.mp4"), "x");
    const lib = await library();
    expect(await lib.remove(idOf(lib, "upload-20261130-101010-abc123.mp4"))).toBe("not_deletable");
    expect(await exists(path.join(root, "upload-20261130-101010-abc123.mp4"))).toBe(true);
  });

  it("does nothing for an id it does not know, or one already removed", async () => {
    await writeFile(path.join(root, "upload-20261130-101010-abc123.jpg"), "x");
    const lib = await library();
    expect(await lib.remove("0123456789abcdef")).toBe("not_found");
    const id = idOf(lib, "upload-20261130-101010-abc123.jpg");
    expect(await lib.remove(id)).toBe("removed");
    expect(await lib.remove(id)).toBe("not_found");
  });

  it("refuses a file swapped for a link that leads outside the root", async () => {
    const name = "upload-20261130-101010-abc123.jpg";
    await writeFile(path.join(root, name), "x");
    await writeFile(path.join(outside, "precious.jpg"), "keep");
    const lib = await library();
    const id = idOf(lib, name);
    await rm(path.join(root, name));
    await symlink(path.join(outside, "precious.jpg"), path.join(root, name));
    expect(await lib.remove(id)).toBe("not_deletable");
    expect(await exists(path.join(outside, "precious.jpg"))).toBe(true);
  });

  it("keeps the list entry when the file cannot be removed", async () => {
    const name = "upload-20261130-101010-abc123.jpg";
    await writeFile(path.join(root, name), "x");
    const lib = await library();
    const id = idOf(lib, name);
    // A folder in its place: unlink fails, so nothing is reported removed.
    await rm(path.join(root, name));
    await mkdir(path.join(root, name));
    const r = await lib.remove(id);
    expect(["failed", "not_deletable", "not_found"]).toContain(r);
    expect(r).not.toBe("removed");
  });
});
