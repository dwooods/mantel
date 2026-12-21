// Wood for the wall chess set, painted at start-up on canvases (no image files): the board's 64 squares with their
// letters and numbers on the frame, the frame's sides, and the table under it. Seeded, so the grain is the same
// every time. Two board looks (David's picture: warm maple and walnut; or a darker rosewood and boxwood).
import * as THREE from "three";

export const BOARDS = {
  walnut: { light: [214, 172, 112], dark: [132, 68, 34], frame: [44, 28, 20], ink: [226, 205, 170], table: [138, 96, 66] },
  rosewood: { light: [236, 214, 170], dark: [98, 50, 34], frame: [26, 18, 15], ink: [214, 192, 150], table: [120, 82, 58] },
};

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rgb = (c, k = 1, a = 1) => `rgba(${Math.round(Math.min(255, c[0] * k))},${Math.round(Math.min(255, c[1] * k))},${Math.round(Math.min(255, c[2] * k))},${a})`;

/**
 * Grain in the rectangle (x, y, w, h): long wavy lines along `horizontal` or vertical, in the colour `c`, made
 * darker and lighter in streaks. Drawn clipped to the rectangle.
 */
function grain(ctx, x, y, w, h, c, horizontal, rand, density = 1) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = rgb(c);
  ctx.fillRect(x, y, w, h);
  // Soft broad bands first, then fine lines.
  const len = horizontal ? w : h;
  const across = horizontal ? h : w;
  const bands = Math.ceil(across / 10) + 2;
  for (let i = 0; i < bands; i++) {
    const off = (i / bands) * across + rand() * 8;
    ctx.fillStyle = rgb(c, 0.86 + rand() * 0.22, 0.35);
    const t = 2 + rand() * 9;
    if (horizontal) ctx.fillRect(x, y + off, w, t);
    else ctx.fillRect(x + off, y, t, h);
  }
  const lines = Math.ceil((across / 3) * density);
  const phase = rand() * 10;
  const wave = 0.004 + rand() * 0.006;
  for (let i = 0; i < lines; i++) {
    const base = rand() * across;
    const amp = 2 + rand() * 6;
    ctx.strokeStyle = rgb(c, 0.55 + rand() * 0.3, 0.12 + rand() * 0.2);
    ctx.lineWidth = 0.6 + rand() * 1.4;
    ctx.beginPath();
    for (let s = 0; s <= len; s += 8) {
      const d = base + Math.sin(s * wave + phase + base * 0.05) * amp + Math.sin(s * wave * 3.1 + i) * amp * 0.25;
      if (horizontal) (s ? ctx.lineTo(x + s, y + d) : ctx.moveTo(x + s, y + d));
      else (s ? ctx.lineTo(x + d, y + s) : ctx.moveTo(x + d, y + s));
    }
    ctx.stroke();
  }
  // Pores: short dark flecks along the grain.
  const pores = Math.ceil((w * h) / 900);
  ctx.fillStyle = rgb(c, 0.5, 0.18);
  for (let i = 0; i < pores; i++) {
    const px = x + rand() * w, py = y + rand() * h;
    if (horizontal) ctx.fillRect(px, py, 2 + rand() * 5, 0.8);
    else ctx.fillRect(px, py, 0.8, 2 + rand() * 5);
  }
  ctx.restore();
}

function texture(canvas, repeat = 1) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat !== 1) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat, repeat);
  }
  return t;
}

/**
 * The board's top: the frame's border with the files and ranks, and the 64 squares. `frac` is the playing area's
 * share of the top's width (the rest is frame). White's labels read from White's side, Black's from Black's.
 */
export function boardTop(look, size, frac) {
  const c = BOARDS[look] || BOARDS.walnut;
  const cv = document.createElement("canvas");
  cv.width = cv.height = size;
  const ctx = cv.getContext("2d");
  const rand = rng(20261220);
  const border = (size * (1 - frac)) / 2;
  // The frame: four mitred strips of dark wood.
  grain(ctx, 0, 0, size, border, c.frame, true, rand, 0.7);
  grain(ctx, 0, size - border, size, border, c.frame, true, rand, 0.7);
  grain(ctx, 0, border, border, size - 2 * border, c.frame, false, rand, 0.7);
  grain(ctx, size - border, border, border, size - 2 * border, c.frame, false, rand, 0.7);
  const sq = (size - 2 * border) / 8;
  for (let f = 0; f < 8; f++) {
    for (let r = 0; r < 8; r++) {
      const light = (f + r) % 2 === 1;
      const x = border + f * sq;
      const y = border + (7 - r) * sq;
      // Neighbouring squares run their grain across each other, as inlaid squares do.
      grain(ctx, x, y, sq, sq, light ? c.light : c.dark, (f + r) % 2 === 0, rand, light ? 0.8 : 1);
    }
  }
  // A thin inlay line round the squares.
  ctx.strokeStyle = rgb(c.ink, 0.75, 0.55);
  ctx.lineWidth = size * 0.0025;
  const pad = size * 0.006;
  ctx.strokeRect(border - pad, border - pad, size - 2 * border + 2 * pad, size - 2 * border + 2 * pad);
  ctx.strokeStyle = "rgba(0,0,0,0.25)";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 8; i++) {
    ctx.beginPath();
    ctx.moveTo(border + i * sq, border);
    ctx.lineTo(border + i * sq, size - border);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(border, border + i * sq);
    ctx.lineTo(size - border, border + i * sq);
    ctx.stroke();
  }
  // Letters and numbers on the frame, like an engraved and filled board.
  ctx.fillStyle = rgb(c.ink);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `600 ${Math.round(border * 0.46)}px "Mantel", sans-serif`;
  const files = "ABCDEFGH";
  for (let i = 0; i < 8; i++) {
    const x = border + (i + 0.5) * sq;
    const y = border + (7 - i + 0.5) * sq;
    ctx.fillText(files[i], x, size - border / 2);
    ctx.fillText(String(i + 1), border / 2, y);
    // The far side and the right read for Black.
    for (const [tx, ty, text] of [[x, border / 2, files[i]], [size - border / 2, y, String(i + 1)]]) {
      ctx.save();
      ctx.translate(tx, ty);
      ctx.rotate(Math.PI);
      ctx.fillText(text, 0, 0);
      ctx.restore();
    }
  }
  return texture(cv);
}

/** Plain grain for the frame's sides. */
export function frameSide(look) {
  const c = BOARDS[look] || BOARDS.walnut;
  const cv = document.createElement("canvas");
  cv.width = 1024;
  cv.height = 64;
  grain(cv.getContext("2d"), 0, 0, 1024, 64, c.frame, true, rng(7), 0.8);
  return texture(cv);
}

/** The table: a wide plank top, repeated. */
export function tableTop(look) {
  const c = BOARDS[look] || BOARDS.walnut;
  const cv = document.createElement("canvas");
  cv.width = cv.height = 1024;
  const ctx = cv.getContext("2d");
  const rand = rng(1);
  const plank = 1024 / 4;
  for (let i = 0; i < 4; i++) {
    grain(ctx, 0, i * plank, 1024, plank, c.table.map((v) => v * (0.92 + rand() * 0.14)), true, rand, 0.6);
    ctx.fillStyle = "rgba(40,20,10,0.35)";
    ctx.fillRect(0, i * plank, 1024, 2);
  }
  return texture(cv, 3);
}

/** A soft round glow (the check marker under a king), white in the middle and clear at the edge. */
export function glow() {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 128;
  const ctx = cv.getContext("2d");
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.45, "rgba(255,255,255,0.55)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return texture(cv);
}

/** A ring (a capture the selected piece can make): a band near the square's edge. */
export function ring() {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 128;
  const ctx = cv.getContext("2d");
  ctx.strokeStyle = "rgba(255,255,255,1)";
  ctx.lineWidth = 12;
  ctx.beginPath();
  ctx.arc(64, 64, 52, 0, Math.PI * 2);
  ctx.stroke();
  return texture(cv);
}
