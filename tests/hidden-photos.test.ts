import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addHidden, hiddenKey, HIDDEN_FILE, pruneHidden, readHidden } from "../src/hidden-photos.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "hidden-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the hidden photos list", () => {
  it("is empty when there is no file, a damaged one, or not a list of names", async () => {
    expect(await readHidden(root)).toEqual(new Set());
    await writeFile(path.join(root, HIDDEN_FILE), "{nope");
    expect(await readHidden(root)).toEqual(new Set());
    await writeFile(path.join(root, HIDDEN_FILE), JSON.stringify({ a: 1 }));
    expect(await readHidden(root)).toEqual(new Set());
    await writeFile(path.join(root, HIDDEN_FILE), JSON.stringify(["a.jpg", 5, null, "", "b.jpg"]));
    expect(await readHidden(root)).toEqual(new Set(["a.jpg", "b.jpg"]));
  });

  it("adds a name once, sorted, with no temp file left behind", async () => {
    await addHidden(root, "b.jpg.jpg");
    await addHidden(root, "a.jpg.jpg");
    await addHidden(root, "b.jpg.jpg");
    expect(JSON.parse(await readFile(path.join(root, HIDDEN_FILE), "utf8"))).toEqual(["a.jpg.jpg", "b.jpg.jpg"]);
    expect(await readdir(root)).toEqual([HIDDEN_FILE]);
  });

  it("keeps names with the same separator whichever way the platform writes it", () => {
    expect(hiddenKey(["sub", "c.png.jpg"].join(path.sep))).toBe("sub/c.png.jpg");
  });

  it("throws, rather than pretend, when it cannot write", async () => {
    await rm(root, { recursive: true });
    await expect(addHidden(root, "a.jpg.jpg")).rejects.toThrow();
  });

  it("drops only what the source no longer lists, and says how many", async () => {
    await addHidden(root, "a.jpg.jpg");
    await addHidden(root, "b.jpg.jpg");
    expect(await pruneHidden(root, new Set(["a.jpg.jpg", "c.jpg.jpg"]))).toBe(1);
    expect(await readHidden(root)).toEqual(new Set(["a.jpg.jpg"]));
    expect(await pruneHidden(root, new Set(["a.jpg.jpg"]))).toBe(0);
  });
});
