import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scanMedia } from "../src/media.js";
import {
  haveConvert,
  haveHeicDecoder,
  havePillowHeif,
  identifyTool,
  imSync,
  imTool,
  inCI,
  realConverter,
} from "./helpers/imagemagick.js";
import {
  imageMagickConverter,
  syncPhotos,
  type Converter,
} from "../src/photo-sync.js";

let root: string;
let source: string;
let dest: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "photo-sync-"));
  source = path.join(root, "nas");
  dest = path.join(root, "cache");
  await mkdir(source, { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Stand-in converter: output text names the input it was given. */
const fake: Converter & { calls: string[]; thumbCalls: string[] } = Object.assign(
  async (input: string, output: string) => {
    // Thumbnails are made from the cache, not the source; they are recorded apart so the
    // photo tests below keep counting photos only.
    if (input.startsWith(`jpeg:${dest}${path.sep}`)) fake.thumbCalls.push(input);
    else fake.calls.push(input);
    await writeFile(output, `converted:${input}`);
  },
  { calls: [] as string[], thumbCalls: [] as string[] },
);
beforeEach(() => {
  fake.calls.length = 0;
  fake.thumbCalls.length = 0;
});

async function put(rel: string, body = "x", mtimeSeconds?: number) {
  const full = path.join(source, rel);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, body);
  if (mtimeSeconds !== undefined) await utimes(full, mtimeSeconds, mtimeSeconds);
}

async function listAll(dir: string, rel = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(path.join(dir, rel), { withFileTypes: true })) {
    const child = rel ? path.join(rel, e.name) : e.name;
    // The thumbnail folder has its own tests at the end of this file.
    if (rel === "" && e.name === ".thumbs") continue;
    if (e.isDirectory()) out.push(...(await listAll(dir, child)));
    else out.push(child);
  }
  return out.sort();
}

const run = (extra: object = {}) =>
  syncPhotos({ source, dest, convert: fake, ...extra });

describe("what goes into the cache", () => {
  it("takes images only, and skips videos, NAS metadata folders, hidden files and symlinks", async () => {
    await put("a.jpg");
    await put("b.HEIC");
    await put("sub/c.png");
    await put("clip.MOV");
    await put("notes.txt");
    await put("@eaDir/thumb.jpg");
    await put("#recycle/old.jpg");
    await put(".hidden.jpg");
    await symlink(path.join(source, "a.jpg"), path.join(source, "link.jpg"));

    const result = await run();

    expect(await listAll(dest)).toEqual([
      "a.jpg.jpg",
      "b.HEIC.jpg",
      path.join("sub", "c.png.jpg"),
    ]);
    expect(result.converted).toBe(3);
  });

  it("keeps a.HEIC and a.jpg as two photos", async () => {
    await put("a.HEIC");
    await put("a.jpg");
    await run();
    expect(await listAll(dest)).toEqual(["a.HEIC.jpg", "a.jpg.jpg"]);
  });

  it("names the decoder from the extension, never from the file's bytes", async () => {
    await put("a.HEIC");
    await put("b.jpeg");
    await run();
    expect(fake.calls.map((c) => c.split(":")[0]).sort()).toEqual([
      "heic",
      "jpeg",
    ]);
  });

  it("skips zero-byte files", async () => {
    await put("empty.jpg", "");
    await put("real.jpg");
    await run();
    expect(await listAll(dest)).toEqual(["real.jpg.jpg"]);
  });
});

describe("keeping the cache in step", () => {
  it("converts nothing the second time, and only the changed photo after an edit", async () => {
    await put("a.jpg", "x", 1_700_000_000);
    await put("b.jpg", "x", 1_700_000_000);
    await run();
    fake.calls.length = 0;

    const again = await run();
    expect(again.converted).toBe(0);
    expect(again.skipped).toBe(2);
    expect(fake.calls).toEqual([]);

    await put("b.jpg", "edited", 1_700_000_500);
    const third = await run();
    expect(third.converted).toBe(1);
    expect(fake.calls[0]).toContain("b.jpg");
  });

  it("reconverts when the source is replaced by an older file", async () => {
    await put("a.jpg", "x", 1_700_000_000);
    await run();
    await put("a.jpg", "restored", 1_600_000_000);
    const again = await run();
    expect(again.converted).toBe(1);
  });

  it("removes a photo from the cache when it is deleted at the source, and its empty folder", async () => {
    await put("keep.jpg");
    await put("album/gone.jpg");
    await run();
    expect(await listAll(dest)).toContain(path.join("album", "gone.jpg.jpg"));

    await rm(path.join(source, "album"), { recursive: true });
    const result = await run();

    expect(result.removed).toBe(1);
    expect(await listAll(dest)).toEqual(["keep.jpg.jpg"]);
    await expect(stat(path.join(dest, "album"))).rejects.toThrow();
  });

  it("stamps the cached copy with the source's time", async () => {
    await put("a.jpg", "x", 1_700_000_000);
    await run();
    const info = await stat(path.join(dest, "a.jpg.jpg"));
    expect(Math.round(info.mtimeMs / 1000)).toBe(1_700_000_000);
  });
});

describe("when the source cannot be trusted", () => {
  it("changes nothing when the source is missing (NAS off), and does not convert", async () => {
    await put("a.jpg");
    await run();
    await rm(source, { recursive: true });
    fake.calls.length = 0;

    const result = await run();

    expect(result.unavailable).toBe(true);
    expect(await listAll(dest)).toEqual(["a.jpg.jpg"]);
    expect(fake.calls).toEqual([]);
  });

  it("changes nothing when one folder cannot be read, even though the others list fine", async () => {
    await put("a.jpg");
    await put("album/b.jpg");
    await run();
    await rm(path.join(source, "a.jpg"));
    const failing = ((p: string, o: object) =>
      p.endsWith("album")
        ? Promise.reject(new Error("EIO"))
        : readdir(p, o as never)) as unknown as typeof readdir;

    const result = await run({ readDir: failing });

    expect(result.unavailable).toBe(true);
    expect(await listAll(dest)).toEqual([
      path.join("album", "b.jpg.jpg"),
      "a.jpg.jpg",
    ].sort());
  });

  it("refuses to delete everything when the source lists no photos, unless told", async () => {
    await put("a.jpg");
    await put("b.jpg");
    await run();
    await rm(path.join(source, "a.jpg"));
    await rm(path.join(source, "b.jpg"));

    const refused = await run();
    expect(refused.refusedEmpty).toBe(true);
    expect(await listAll(dest)).toEqual(["a.jpg.jpg", "b.jpg.jpg"]);

    const allowed = await run({ allowEmpty: true });
    expect(allowed.removed).toBe(2);
    expect(await listAll(dest)).toEqual([]);
  });

  it("an empty source with an empty cache is simply empty", async () => {
    const result = await run();
    expect(result.refusedEmpty).toBe(false);
    expect(result.unavailable).toBe(false);
  });
});

describe("a failing or slow conversion", () => {
  it("keeps going, keeps the previous copy, and leaves no temp file", async () => {
    await put("good.jpg", "x", 1_700_000_000);
    await put("bad.jpg", "x", 1_700_000_000);
    await run();
    await put("bad.jpg", "edited", 1_700_000_900);
    await put("new.jpg");

    const picky: Converter = async (input, output, options) => {
      if (input.includes("bad.jpg")) throw new Error("decode failed");
      return fake(input, output, options);
    };
    const result = await syncPhotos({ source, dest, convert: picky });

    expect(result.failed).toBe(1);
    expect(result.converted).toBe(1);
    expect(await listAll(dest)).toEqual([
      "bad.jpg.jpg",
      "good.jpg.jpg",
      "new.jpg.jpg",
    ]);
    expect(await readFile(path.join(dest, "bad.jpg.jpg"), "utf8")).toContain(
      "converted:",
    );
  });

  it("never exposes a half-written photo to the screensaver", async () => {
    await put("a.jpg");
    let seenDuring: string[] | null = null;
    const watching: Converter = async (input, output, options) => {
      await writeFile(output, "partial");
      // Only the photo's own conversion is watched; the thumbnail is made after the photo is in place.
      seenDuring ??= (await scanMedia(dest)).map((item) => item.file);
      await fake(input, output, options);
    };
    await syncPhotos({ source, dest, convert: watching });

    expect(seenDuring).toEqual([]);
    expect((await scanMedia(dest)).length).toBe(1);
  });

  it("clears old temp files and leaves recent ones", async () => {
    await put("a.jpg");
    await run();
    const old = path.join(dest, ".tmp-old.jpg");
    const fresh = path.join(dest, ".tmp-fresh.jpg");
    await writeFile(old, "x");
    await writeFile(fresh, "x");
    const twoHoursAgo = Date.now() / 1000 - 7200;
    await utimes(old, twoHoursAgo, twoHoursAgo);

    await run();

    await expect(stat(old)).rejects.toThrow();
    await expect(stat(fresh)).resolves.toBeTruthy();
  });
});

// The tests below run the real ImageMagick. Locally they skip where it or its
// HEIC decoder is missing. In CI a skip must not pass: the guard test fails.
it.runIf(inCI)("CI has the real image tools, so no real-decoder test is silently skipped", () => {
  expect({ haveConvert, haveHeicDecoder, havePillowHeif }).toEqual({
    haveConvert: true,
    haveHeicDecoder: true,
    havePillowHeif: true,
  });
});

/** ImageMagick 6 cannot write the EXIF orientation tag, so splice one in. */
async function setExifOrientation(file: string, value: number) {
  const jpeg = await readFile(file);
  const app1 = Buffer.from([
    0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, value, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
  await writeFile(file, Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]));
}

async function dims(file: string): Promise<string> {
  return (
    identifyTool(["-format", "%wx%h", file]) ?? "unreadable"
  ).trim();
}

describe.skipIf(!haveConvert)("real ImageMagick", () => {
  it("applies the camera's rotation once, shrinks to the long edge, strips metadata", async () => {
    const input = path.join(source, "portrait.jpg");
    // Stored 4000x3000 and marked "rotate 90": a portrait photo.
    imSync(["-size", "4000x3000", "gradient:red-blue", input]);
    await setExifOrientation(input, 6);
    expect(identifyTool(["-format", "%[orientation]", input])).toBe(
      "RightTop",
    );

    const result = await syncPhotos({ source, dest, convert: realConverter() });
    const out = path.join(dest, "portrait.jpg.jpg");

    expect(result.failed).toBe(0);
    expect(await dims(out)).toBe("1440x1920");
    expect(
      identifyTool(["-format", "%[exif:Orientation]", out])?.trim() ?? "",
    ).toBe("");
  });

  it("never enlarges a small photo", async () => {
    imSync([
      "-size", "800x600", "xc:green", path.join(source, "small.jpg"),
    ]);
    await syncPhotos({ source, dest, convert: realConverter() });
    expect(await dims(path.join(dest, "small.jpg.jpg"))).toBe("800x600");
  });

  it("lays a transparent PNG on white", async () => {
    imSync([
      "-size", "50x50", "xc:none", path.join(source, "clear.png"),
    ]);
    await syncPhotos({ source, dest, convert: realConverter() });
    const pixel = imTool([
      path.join(dest, "clear.png.jpg"), "-format", "%[pixel:p{10,10}]", "info:",
    ]);
    expect(pixel).toMatch(/white|gray\(255\)|srgb\(255,255,255\)/i);
  });

  it("fails, and leaves the previous copy, when the file is not the image its name says", async () => {
    await put("fake.jpg", "this is not a jpeg");
    const result = await syncPhotos({ source, dest, convert: realConverter() });
    expect(result.failed).toBe(1);
    expect(await listAll(dest)).toEqual([]);
  });

  it("does not let a file's contents pick another decoder", async () => {
    // A PNG saved as .jpg must be refused: the name says jpeg, so only the jpeg
    // decoder runs.
    const png = path.join(root, "real.png");
    imSync(["-size", "20x20", "xc:red", png]);
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, "disguised.jpg"), await readFile(png));
    const result = await syncPhotos({ source, dest, convert: realConverter() });
    expect(result.failed).toBe(1);
  });
});

describe.skipIf(!haveConvert || !haveHeicDecoder || !havePillowHeif)(
  "real HEIC through ImageMagick",
  () => {
    it("decodes a portrait HEIC, rotated once, as 1440x1920", async () => {
      const heic = path.join(source, "IMG_0001.HEIC");
      // pillow-heif stores the orientation as an image rotation, the way
      // iPhones do: the stored image is 3000x4000 after the rotation is applied.
      execFileSync("python3", [
        "-c",
        [
          "import sys, pillow_heif",
          "from PIL import Image",
          "pillow_heif.register_heif_opener()",
          "im = Image.new('RGB', (4000, 3000), (30, 90, 200))",
          "ex = Image.Exif(); ex[0x0112] = 6",
          "im.save(sys.argv[1], quality=80, exif=ex.tobytes())",
        ].join("\n"),
        heic,
      ]);
      const result = await syncPhotos({ source, dest, convert: realConverter() });
      expect(result.failed).toBe(0);
      expect(await dims(path.join(dest, "IMG_0001.HEIC.jpg"))).toBe("1440x1920");
      // Makes and decodes a real 12-megapixel photo: 2.3 to 4.7 s on GitHub's
      // machines, too close to the usual 5 s limit.
    }, 30_000);
  },
);

describe("thumbnails for the Photos grid", () => {
  const thumbs = async () => (await listAll(path.join(dest, ".thumbs")).catch(() => [])).sort();

  it("makes one small copy per photo, from the cached JPEG, and reports the count", async () => {
    await put("a.jpg");
    await put("trip/b.heic");
    const r = await syncPhotos({ source, dest, convert: fake });
    expect(r.thumbnails).toBe(2);
    expect(await thumbs()).toEqual(["a.jpg.jpg", "trip/b.heic.jpg"].sort());
    expect(fake.thumbCalls).toContain(`jpeg:${path.join(dest, "a.jpg.jpg")}`);
    // The slideshow never lists a thumbnail as a photo.
    expect((await scanMedia(dest)).length).toBe(2);
  });

  it("does not delete thumbnails as if they were stray photos on the next run", async () => {
    await put("a.jpg");
    await syncPhotos({ source, dest, convert: fake });
    const r = await syncPhotos({ source, dest, convert: fake });
    expect(r.removed).toBe(0);
    expect(r.thumbnails).toBe(0);
    expect(await thumbs()).toEqual(["a.jpg.jpg"]);
  });

  it("fills in a missing thumbnail for a photo that is already cached", async () => {
    await put("a.jpg");
    await syncPhotos({ source, dest, convert: fake });
    await rm(path.join(dest, ".thumbs"), { recursive: true, force: true });
    const r = await syncPhotos({ source, dest, convert: fake });
    expect(r.converted).toBe(0);
    expect(r.thumbnails).toBe(1);
    expect(await thumbs()).toEqual(["a.jpg.jpg"]);
  });

  it("removes the thumbnail when the photo is removed, and any thumbnail with no photo", async () => {
    await put("a.jpg");
    await put("b.jpg");
    await syncPhotos({ source, dest, convert: fake });
    await rm(path.join(source, "b.jpg"));
    await writeFile(path.join(dest, ".thumbs", "ghost.jpg.jpg"), "x");
    await syncPhotos({ source, dest, convert: fake });
    expect(await thumbs()).toEqual(["a.jpg.jpg"]);
  });

  it("keeps the photo and does not count a failure when only the thumbnail fails", async () => {
    await put("a.jpg");
    const flaky: Converter = async (input, output) => {
      if (input.startsWith("jpeg:" + dest)) throw new Error("no thumb");
      await writeFile(output, "ok");
    };
    const r = await syncPhotos({ source, dest, convert: flaky });
    expect(r.converted).toBe(1);
    expect(r.failed).toBe(0);
    expect(r.thumbnails).toBe(0);
    expect((await scanMedia(dest)).length).toBe(1);
    expect(await thumbs()).toEqual([]);
  });
});

// Photos that other writers put in the same folder (phone uploads, USB imports) are not the
// job's to delete: it removes only what it made from a source photo.
describe("files the job did not make", () => {
  const mine = ["upload-20261129T070000-1.jpg", "usb-20261129T070500-1.jpg"];

  async function seedForeign() {
    await mkdir(path.join(dest, ".thumbs"), { recursive: true });
    for (const name of mine) {
      await writeFile(path.join(dest, name), "theirs");
      await writeFile(path.join(dest, ".thumbs", name), "their thumb");
    }
  }
  const thumbNames = async () => (await readdir(path.join(dest, ".thumbs"))).sort();

  it("keeps upload- and usb- photos and their thumbnails on a normal run", async () => {
    await put("a.jpg");
    await seedForeign();
    const r = await run();
    expect(r.removed).toBe(0);
    expect(await listAll(dest)).toEqual(["a.jpg.jpg", ...mine].sort());
    expect(await thumbNames()).toEqual(["a.jpg.jpg", ...mine].sort());
  });

  it("keeps them when the share lists no photos, with and without allowEmpty", async () => {
    await seedForeign();
    const plain = await run();
    expect(plain.removed).toBe(0);
    expect(plain.refusedEmpty).toBe(false);
    const allowed = await run({ allowEmpty: true });
    expect(allowed.removed).toBe(0);
    expect(await listAll(dest)).toEqual(mine);
    expect(await thumbNames()).toEqual(mine);
  });

  it("keeps them when the NAS photo they were named like is deleted", async () => {
    await put("a.jpg");
    await put("b.jpg");
    await run();
    await seedForeign();
    await rm(path.join(source, "a.jpg"));
    await rm(path.join(source, "b.jpg"));
    const r = await run({ allowEmpty: true });
    expect(r.removed).toBe(2);
    expect(await listAll(dest)).toEqual(mine);
    expect(await thumbNames()).toEqual(mine);
  });

  it("still removes its own photo when the NAS drops it, beside theirs", async () => {
    await put("a.jpg");
    await put("b.jpg");
    await run();
    await seedForeign();
    await rm(path.join(source, "a.jpg"));
    const r = await run();
    expect(r.removed).toBe(1);
    expect(await listAll(dest)).toEqual(["b.jpg.jpg", ...mine].sort());
  });

  it("does not let a NAS photo named upload-… overwrite or claim one of theirs", async () => {
    await seedForeign();
    await put("upload-20261129T070000-1.jpg");
    const r = await run();
    // Its cache name is upload-….jpg.jpg, at the root, in their namespace: not mirrored.
    expect(r.converted).toBe(0);
    expect(await readFile(path.join(dest, mine[0]), "utf8")).toBe("theirs");
    expect(await listAll(dest)).toEqual(mine);
  });

  it("mirrors a NAS photo in a folder that happens to be named upload-…", async () => {
    await put(path.join("upload-trip", "a.jpg"));
    const r = await run();
    expect(r.converted).toBe(1);
    await rm(path.join(source, "upload-trip"), { recursive: true });
    await put("b.jpg");
    const next = await run();
    expect(next.removed).toBe(1);
    expect(await listAll(dest)).toEqual(["b.jpg.jpg"]);
  });
});

describe("photos hidden on the wall (David, 2026-11-30)", () => {
  const hidden = async (): Promise<string[]> =>
    JSON.parse(await readFile(path.join(dest, ".hidden-photos.json"), "utf8")) as string[];
  const hide = async (...names: string[]): Promise<void> => {
    await mkdir(dest, { recursive: true });
    await writeFile(path.join(dest, ".hidden-photos.json"), JSON.stringify(names));
  };

  it("does not mirror a hidden photo, in a folder or not, and makes no copy or small copy of it", async () => {
    await put("a.jpg");
    await put("b.HEIC");
    await put("sub/c.png");
    await hide("b.HEIC.jpg", "sub/c.png.jpg");
    const result = await run();
    expect(await listAll(dest)).toEqual([".hidden-photos.json", "a.jpg.jpg"]);
    expect(result.converted).toBe(1);
    expect(fake.calls.map((c) => path.basename(c))).toEqual(["a.jpg"]);
    expect(await readdir(path.join(dest, ".thumbs"))).toEqual(["a.jpg.jpg"]);
  });

  it("removes a hidden photo's copy and small copy that are still there", async () => {
    await put("a.jpg");
    await put("b.jpg");
    await run();
    await hide("b.jpg.jpg");
    const result = await run();
    expect(await listAll(dest)).toEqual([".hidden-photos.json", "a.jpg.jpg"]);
    expect(await readdir(path.join(dest, ".thumbs"))).toEqual(["a.jpg.jpg"]);
    expect(result.removed).toBe(1);
  });

  it("does not take hiding every photo for an empty share", async () => {
    await put("a.jpg");
    await run();
    await hide("a.jpg.jpg");
    const result = await run();
    expect(result.refusedEmpty).toBe(false);
    expect(await listAll(dest)).toEqual([".hidden-photos.json"]);
  });

  it("still refuses an empty listing, and leaves the hidden list as it was", async () => {
    await put("a.jpg");
    await run();
    await hide("a.jpg.jpg", "gone.jpg.jpg");
    await rm(path.join(source, "a.jpg"));
    const result = await run();
    expect(result.refusedEmpty).toBe(true);
    expect(await hidden()).toEqual(["a.jpg.jpg", "gone.jpg.jpg"]);
  });

  it("drops a hidden name once its source photo is gone, and keeps the others", async () => {
    await put("a.jpg");
    await put("b.jpg");
    await hide("b.jpg.jpg", "gone.jpg.jpg");
    await run();
    expect(await hidden()).toEqual(["b.jpg.jpg"]);
    // The photo that was hidden is deleted at the source: its name is free for a new photo.
    await rm(path.join(source, "b.jpg"));
    await run();
    expect(await hidden()).toEqual([]);
    await put("b.jpg");
    await run();
    expect(await listAll(dest)).toEqual([".hidden-photos.json", "a.jpg.jpg", "b.jpg.jpg"]);
  });

  it("changes nothing when the source cannot be read, hidden list included", async () => {
    await put("a.jpg");
    await hide("a.jpg.jpg", "other.jpg.jpg");
    await rm(source, { recursive: true });
    const result = await run();
    expect(result.unavailable).toBe(true);
    expect(await hidden()).toEqual(["a.jpg.jpg", "other.jpg.jpg"]);
  });

  it("keeps the hidden list when the source lists nothing and the cache is empty too", async () => {
    await hide("a.jpg.jpg");
    const result = await run();
    expect(result.refusedEmpty).toBe(false);
    expect(await hidden()).toEqual(["a.jpg.jpg"]);
  });

  it("reads a damaged list as empty rather than failing the run", async () => {
    await put("a.jpg");
    await mkdir(dest, { recursive: true });
    await writeFile(path.join(dest, ".hidden-photos.json"), "{not json");
    const result = await run();
    expect(result.converted).toBe(1);
  });

  it("never touches a phone upload or a USB import because of the list", async () => {
    await mkdir(dest, { recursive: true });
    await writeFile(path.join(dest, "upload-20261130-101010-abc123.jpg"), "u");
    await put("a.jpg");
    await hide("upload-20261130-101010-abc123.jpg");
    await run();
    expect(await listAll(dest)).toContain("upload-20261130-101010-abc123.jpg");
  });
});
