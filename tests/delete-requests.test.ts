import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MAX_REQUESTS,
  REQUESTS_FILE,
  REQUESTS_HEADER,
  REQUESTS_MARKER,
  requestablePath,
  writeDeleteRequests,
} from "../src/delete-requests.js";
import { syncPhotos, type Converter } from "../src/photo-sync.js";

let root: string;
let source: string;
let dest: string;
let reqs: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "del-req-"));
  source = path.join(root, "nas");
  dest = path.join(root, "cache");
  reqs = path.join(root, "reqs");
  await mkdir(source, { recursive: true });
  await mkdir(reqs, { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const text = () => readFile(path.join(reqs, REQUESTS_FILE), "utf8");
const mark = () => writeFile(path.join(reqs, REQUESTS_MARKER), "");

describe("requestablePath", () => {
  it("accepts plain relative paths and refuses anything a deleting script should not trust", () => {
    expect(requestablePath("a.jpg")).toBe(true);
    expect(requestablePath("trip/a b.HEIC")).toBe(true);
    for (const bad of ["", "/a.jpg", "../a.jpg", "a/../b.jpg", "a//b.jpg", ".h/a.jpg", "a/.b.jpg", "a\tb.jpg", "a\nb.jpg", "a\\b.jpg", "x/"]) {
      expect(requestablePath(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(requestablePath("a".repeat(401))).toBe(false);
  });
});

describe("writeDeleteRequests", () => {
  it("writes the header and one tab-separated line per request, sorted", async () => {
    await mark();
    expect(await writeDeleteRequests(reqs, [{ path: "b.jpg", mtimeSeconds: 5 }, { path: "a/x.jpg", mtimeSeconds: 7 }])).toBe("written");
    expect(await text()).toBe(`${REQUESTS_HEADER}\na/x.jpg\t7\nb.jpg\t5\n`);
    expect((await readdir(reqs)).sort()).toEqual([REQUESTS_MARKER, REQUESTS_FILE]);
  });

  it("writes nothing when the marker is missing (an unmounted share is an empty folder)", async () => {
    expect(await writeDeleteRequests(reqs, [{ path: "a.jpg", mtimeSeconds: 5 }])).toBe("no-share");
    expect(await readdir(reqs)).toEqual([]);
    expect(await writeDeleteRequests(path.join(root, "absent"), [])).toBe("no-share");
  });

  it("drops unsafe paths and bad times, and caps the list", async () => {
    await mark();
    const many = Array.from({ length: MAX_REQUESTS + 30 }, (_, i) => ({ path: `p${String(i).padStart(4, "0")}.jpg`, mtimeSeconds: 9 }));
    await writeDeleteRequests(reqs, [{ path: "../x.jpg", mtimeSeconds: 5 }, { path: "ok.jpg", mtimeSeconds: 0 }, { path: "ok2.jpg", mtimeSeconds: 1.5 }, ...many]);
    const lines = (await text()).trimEnd().split("\n");
    expect(lines).toHaveLength(MAX_REQUESTS + 1);
    expect(lines.join("\n")).not.toContain("..");
    expect(lines.join("\n")).not.toContain("ok");
  });

  it("an empty list clears the old requests", async () => {
    await mark();
    await writeDeleteRequests(reqs, [{ path: "a.jpg", mtimeSeconds: 5 }]);
    await writeDeleteRequests(reqs, []);
    expect(await text()).toBe(`${REQUESTS_HEADER}\n`);
  });

  it("reports failed, and leaves no temp file, when the share cannot be written", async () => {
    await mark();
    await mkdir(path.join(reqs, REQUESTS_FILE)); // a folder where the file goes: the rename fails
    expect(await writeDeleteRequests(reqs, [{ path: "a.jpg", mtimeSeconds: 5 }])).toBe("failed");
    expect((await readdir(reqs)).filter((n) => n.startsWith(".tmp-"))).toEqual([]);
  });
});

describe("the photo job asks the NAS to delete hidden photos", () => {
  const fake: Converter = async (_i, output) => {
    await writeFile(output, "x");
  };
  const put = async (rel: string, mtime: number) => {
    const full = path.join(source, rel);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, "photo");
    await utimes(full, mtime, mtime);
  };
  const hide = async (...names: string[]) => {
    await mkdir(dest, { recursive: true });
    await writeFile(path.join(dest, ".hidden-photos.json"), JSON.stringify(names));
  };
  const run = (extra: Record<string, unknown> = {}) =>
    syncPhotos({ source, dest, convert: fake, log: () => {}, requestsDir: reqs, ...extra });

  it("lists each hidden photo that is still on the NAS, by source path and time, and not the others", async () => {
    await mark();
    await put("a.HEIC", 1700000000);
    await put("trip/b.jpg", 1700000100);
    await put("c.jpg", 1700000200);
    await hide("a.HEIC.jpg", "trip/b.jpg.jpg", "gone.jpg.jpg");
    await run();
    expect(await text()).toBe(`${REQUESTS_HEADER}\na.HEIC\t1700000000\ntrip/b.jpg\t1700000100\n`);
  });

  it("clears the list once the originals are gone", async () => {
    await mark();
    await put("a.jpg", 1700000000);
    await put("c.jpg", 1700000000);
    await hide("a.jpg.jpg");
    await run();
    await rm(path.join(source, "a.jpg"));
    await run();
    expect(await text()).toBe(`${REQUESTS_HEADER}\n`);
  });

  it("writes nothing without requestsDir, and does not touch an existing list when the source lists nothing", async () => {
    await mark();
    await put("a.jpg", 1700000000);
    await hide("a.jpg.jpg");
    await run({ requestsDir: undefined });
    expect(await readdir(reqs)).toEqual([REQUESTS_MARKER]);
    await run();
    const before = await text();
    await rm(path.join(source, "a.jpg"));
    await run({ allowEmpty: true });
    expect(await text()).toBe(before);
  });

  it("a request failure does not fail the run", async () => {
    await put("a.jpg", 1700000000);
    await hide("a.jpg.jpg");
    const result = await run(); // no marker
    expect(result.failed).toBe(0);
    expect(await readdir(reqs)).toEqual([]);
  });
});
