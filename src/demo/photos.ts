/**
 * Demo mode's photos: landscapes drawn here, pixel by pixel, at start (sky, sun, layered hills, water). Nothing is
 * downloaded and no picture of anyone is used: the product page may show every one of them.
 */
import { deflateSync } from "node:zlib";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

type RGB = [number, number, number];

interface Scene {
  name: string;
  skyTop: RGB;
  skyLow: RGB;
  sun: RGB | null;
  /** Sun's place, fractions of width and height. */
  sunAt: [number, number];
  /** Hill colours from the far ridge to the near one. */
  hills: RGB[];
  /** Water below the horizon (fraction of height), or null for land to the bottom. */
  water: number | null;
  stars?: boolean;
  snow?: boolean;
}

const SCENES: Scene[] = [
  { name: "sunset-lake", skyTop: [38, 52, 110], skyLow: [252, 160, 96], sun: [255, 222, 150], sunAt: [0.62, 0.36], hills: [[120, 88, 130], [86, 62, 104], [52, 40, 74]], water: 0.66 },
  { name: "morning-hills", skyTop: [120, 176, 230], skyLow: [228, 238, 246], sun: [255, 250, 220], sunAt: [0.24, 0.26], hills: [[150, 190, 170], [96, 150, 112], [58, 112, 74], [34, 80, 50]], water: null },
  { name: "ocean-dusk", skyTop: [22, 30, 72], skyLow: [236, 120, 120], sun: [255, 200, 170], sunAt: [0.5, 0.5], hills: [[70, 50, 90]], water: 0.62 },
  { name: "desert", skyTop: [90, 150, 220], skyLow: [250, 214, 170], sun: [255, 246, 214], sunAt: [0.78, 0.2], hills: [[226, 170, 112], [204, 132, 82], [168, 98, 60]], water: null },
  { name: "snow-peaks", skyTop: [70, 110, 170], skyLow: [196, 214, 236], sun: null, sunAt: [0.5, 0.3], hills: [[210, 222, 238], [160, 178, 204], [96, 116, 148]], water: null, snow: true },
  { name: "night-lake", skyTop: [8, 12, 34], skyLow: [40, 56, 110], sun: [236, 238, 250], sunAt: [0.7, 0.22], hills: [[30, 40, 76], [18, 26, 54]], water: 0.7, stars: true },
  { name: "autumn", skyTop: [150, 190, 226], skyLow: [246, 226, 196], sun: [255, 236, 190], sunAt: [0.36, 0.34], hills: [[214, 150, 90], [190, 100, 60], [140, 64, 42], [90, 44, 34]], water: null },
  { name: "green-valley-lake", skyTop: [96, 160, 220], skyLow: [214, 232, 240], sun: [255, 252, 230], sunAt: [0.8, 0.18], hills: [[120, 170, 150], [70, 130, 96], [40, 96, 66]], water: 0.72 },
];

const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** A ridge line: height as a fraction of the picture at x (0..1), smooth and different for each layer. */
function ridge(x: number, layer: number, layers: number, seed: number, snow: boolean): number {
  const base = 0.42 + (layer / Math.max(1, layers)) * 0.22;
  const s = seed * 13.7 + layer * 5.1;
  if (snow) {
    // Mountains: a few sharp peaks (triangles with a little wobble), the far range tallest.
    const amp = 0.24 - layer * 0.06;
    let peak = 0;
    for (let k = 0; k < 4; k++) {
      const cx = ((Math.sin(s + k * 2.3) + 1) / 2) * 1.1 - 0.05;
      const width = 0.18 + 0.08 * Math.abs(Math.sin(s * 1.3 + k));
      peak = Math.max(peak, (1 - Math.abs(x - cx) / width) * (0.6 + 0.4 * Math.abs(Math.cos(s + k))));
    }
    return base + 0.06 - amp * Math.max(0, peak) - 0.01 * Math.sin(x * 40 + s);
  }
  const amp = 0.07 * (1 - layer / (layers + 1)) + 0.02;
  return base - amp * (Math.sin(x * 4.3 + s) * 0.5 + Math.sin(x * 9.7 + s * 2.1) * 0.25 + Math.sin(x * 23.1 + s * 0.7) * 0.08);
}

function draw(scene: Scene, seed: number, w: number, h: number): Buffer {
  const rows = Buffer.alloc((w * 3 + 1) * h);
  const ridges = scene.hills.map((_c, layer) => Float64Array.from({ length: w }, (_v, x) => ridge(x / w, layer, scene.hills.length, seed, scene.snow ?? false) * h));
  const horizon = scene.water !== null ? scene.water * h : h;
  const sun = scene.sun;
  const [sx, sy] = [scene.sunAt[0] * w, scene.sunAt[1] * h];
  const sunR = h * 0.06;
  const skyAt = (x: number, y: number): RGB => {
    let c = mix(scene.skyTop, scene.skyLow, Math.min(1, Math.max(0, y / Math.min(horizon, h * 0.7))) ** 1.3);
    if (sun) {
      const d = Math.hypot(x - sx, y - sy);
      if (d < sunR) c = sun;
      else c = mix(c, sun, Math.max(0, 1 - (d - sunR) / (h * 0.45)) ** 3 * 0.55);
    }
    if (scene.stars) {
      const n = Math.sin(x * 12.9898 + y * 78.233 + seed) * 43758.5453;
      if (n - Math.floor(n) > 0.9993 && y < horizon * 0.8) c = [230, 232, 245];
    }
    return c;
  };
  /** The nearest ridge at (x, y), blended over what is behind it along its edge so the line is smooth. */
  const sceneAt = (x: number, y: number, from = scene.hills.length - 1): RGB => {
    for (let layer = from; layer >= 0; layer--) {
      const top = ridges[layer]![x]!;
      const cover = Math.min(1, Math.max(0, y - top + 0.5));
      if (cover <= 0) continue;
      let c = scene.hills[layer]!;
      // Snow above the snow line, which is lower on the far range.
      if (scene.snow && y < h * (0.34 + layer * 0.08)) c = mix(c, [248, 250, 255], 0.8);
      // A little light on the top of each ridge, darker below.
      c = mix(c, [0, 0, 0], Math.min(0.25, ((y - top) / h) * 0.6));
      return cover >= 1 ? c : mix(sceneAt(x, y, layer - 1), c, cover);
    }
    return skyAt(x, y);
  };
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    rows[row] = 0;
    for (let x = 0; x < w; x++) {
      let c: RGB;
      if (y < horizon) c = sceneAt(x, y);
      else {
        // Water: the scene above, mirrored, softened, darker further down, with gentle ripples.
        const depth = (y - horizon) / Math.max(1, h - horizon);
        const my = 2 * horizon - y;
        const ripple = Math.sin(y * 0.35 + Math.sin(x * 0.011) * 2.2) * (2 + depth * 10);
        const at = (dx: number) => sceneAt(Math.min(w - 1, Math.max(0, Math.round(x + ripple + dx))), Math.max(0, my));
        const a = at(-2), b = at(0), d = at(2);
        const above: RGB = [(a[0] + 2 * b[0] + d[0]) / 4, (a[1] + 2 * b[1] + d[1]) / 4, (a[2] + 2 * b[2] + d[2]) / 4];
        c = mix(above, [10, 22, 40], 0.2 + depth * 0.4);
      }
      const i = row + 1 + x * 3;
      // A touch of grain, so it reads as a photo and not a flat drawing.
      let hsh = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
      hsh = Math.imul(hsh ^ (hsh >>> 13), 1274126177);
      const g = (((hsh ^ (hsh >>> 16)) & 7) - 3.5) | 0;
      rows[i] = Math.max(0, Math.min(255, Math.round(c[0]) + g));
      rows[i + 1] = Math.max(0, Math.min(255, Math.round(c[1]) + g));
      rows[i + 2] = Math.max(0, Math.min(255, Math.round(c[2]) + g));
    }
  }
  return png(w, h, rows);
}

const CRC = Uint32Array.from({ length: 256 }, (_v, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** An 8-bit RGB PNG from filtered rows (each row starts with filter byte 0). */
export function png(w: number, h: number, rows: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows, { level: 6 })), chunk("IEND", Buffer.alloc(0))]);
}

/**
 * Writes the demo's photos into `dir` (an empty folder of its own), dated over the last few days from `now` so the
 * Photos screen has a few days to group them by. Returns how many it wrote.
 */
export function writeDemoPhotos(dir: string, now: number, size: { w: number; h: number } = { w: 1920, h: 1080 }): number {
  mkdirSync(dir, { recursive: true });
  SCENES.forEach((scene, i) => {
    const file = path.join(dir, `demo-${String(i + 1).padStart(2, "0")}-${scene.name}.png`);
    writeFileSync(file, draw(scene, i + 1, size.w, size.h));
    const when = new Date(now - Math.floor(i / 3) * 864e5 - i * 3600_000);
    utimesSync(file, when, when);
  });
  return SCENES.length;
}
