// Duck Dash (the games thread, David 2026-12-14; named by David): Mantel's own lane-crossing game for the wall. A
// duckling has to get from the meadow at the bottom to the nest across the top: over a busy street, along a footpath,
// then over a creek on drifting logs. A car, a splash or being carried off the edge costs a life; each trip has a
// time limit. Five ducklings home clears the level, and the next one is quicker.
//
// Original design: its own name, look and rules (one open nest bank to reach, not slots; a timer per trip; bikes,
// vans and buses; logs only), with no names, art or sounds from any other game.
//
// The rules live here and draw nothing (newGame, hop, tapAt, step), so they are tested in Node; drawHop paints a game
// on a 2D canvas. Units are the game's own: the field is W wide and g.h high (from the screen's shape), y grows down.
// The field is ROWS rows: row 0 is the score line, row 1 the nest bank, rows 2 to 5 the creek, row 6 the footpath,
// rows 7 to 11 the street and row 12 the meadow where each trip starts.

export const W = 1600;
export const ROWS = 13;
export const NEST_ROW = 1;
export const PATH_ROW = 6;
export const START_ROW = 12;
export const RIVER_ROWS = [2, 3, 4, 5];
export const ROAD_ROWS = [7, 8, 9, 10, 11];
/** A sideways hop, in units; the duckling stays this far inside the edges. */
export const STEP_X = 100;
export const EDGE = 50;
export const START_X = W / 2;
/** How long a hop takes in the air; a tap during a hop is kept for when it lands (only one). */
export const HOP_MS = 150;
/** The duckling's half-width when a vehicle hits it, and how far onto a log its middle must be. */
export const BODY = 24;
export const LOG_GRIP = 12;
export const LIVES = 3;
export const HOME_PER_LEVEL = 5;
export const TRIP_MS = 30_000;
export const ROW_POINTS = 10;
export const HOME_POINTS = 100;
/** Points for each whole second left when a duckling gets home, and for clearing a level (times the level). */
export const TIME_POINTS = 5;
export const LEVEL_POINTS = 250;
/** How long a lost life shows before the next duckling, the level banner, and the pause before "game over". */
export const HURT_MS = 1100;
export const BREAK_MS = 2200;
/** A frame longer than this (a stall, a tab coming back) counts as this long, so nothing jumps through the duckling. */
export const MAX_STEP_MS = 100;
/** Lanes wrap round a loop this much wider than the field, so things drive in and out of view. */
export const WRAP = 400;

/** A small seeded generator (mulberry32), so a test can replay a game exactly. */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One row's height, and the middle of row `r`, for a field `h` high. */
export function rowH(h) {
  return h / ROWS;
}
export function rowY(h, r) {
  return (r + 0.5) * rowH(h);
}

/**
 * The lanes for level `n` (from 1): each row's kind, direction (1 right, -1 left), speed in units a second, and how
 * many things of what length go round it. Everything speeds up by a tenth a level (to double); from level 3 the street
 * gets busier and from level 2 the logs get shorter.
 */
export function laneRules(n) {
  const k = Math.min(1 + 0.1 * (n - 1), 2);
  const busy = n >= 3 ? 1 : 0;
  const shrink = Math.max(0.6, 1 - 0.08 * (n - 1));
  return [
    { row: 11, kind: "car", dir: -1, speed: 110 * k, count: 3 + busy, len: 110 },
    { row: 10, kind: "van", dir: 1, speed: 80 * k, count: 2 + busy, len: 190 },
    { row: 9, kind: "car", dir: -1, speed: 165 * k, count: 3, len: 110 },
    { row: 8, kind: "bike", dir: 1, speed: 230 * k, count: 2 + busy, len: 64 },
    { row: 7, kind: "bus", dir: -1, speed: 95 * k, count: 2, len: 300 },
    { row: 5, kind: "log", dir: 1, speed: 70 * k, count: 3, len: Math.round(320 * shrink) },
    { row: 4, kind: "log", dir: -1, speed: 110 * k, count: 3, len: Math.round(230 * shrink) },
    { row: 3, kind: "log", dir: 1, speed: 60 * k, count: 2, len: Math.round(440 * shrink) },
    { row: 2, kind: "log", dir: -1, speed: 135 * k, count: 3, len: Math.round(210 * shrink) },
  ];
}

function makeLanes(g) {
  const loop = W + WRAP;
  return laneRules(g.level).map((r) => {
    const gap = loop / r.count;
    const items = [];
    for (let i = 0; i < r.count; i++) {
      // Evenly spread, nudged a little so lanes don't line up; never closer than a duckling's hop.
      const x = i * gap + g.rand() * Math.max(0, gap - r.len - 140) - WRAP / 2;
      items.push({ x, len: r.len, tint: Math.floor(g.rand() * 4) });
    }
    return { ...r, items };
  });
}

/** A new game on a field `h` units high (the screen's shape), waiting for its first frame. */
export function newGame(h = 900, seed = Date.now()) {
  const g = {
    h: Math.max(600, Math.min(1200, Math.round(h))),
    rand: seeded(seed),
    phase: "play", // "play" | "hurt" (a life just went) | "break" (between levels) | "over"
    paused: false,
    level: 1,
    score: 0,
    lives: LIVES,
    home: 0, // ducklings home this level
    lanes: [],
    duck: null,
    best: START_ROW, // the furthest row reached this trip (fewer is further)
    tripLeft: TRIP_MS,
    timer: 0,
    hurt: null, // "car" | "splash" | "swept" | "time", while phase is "hurt"
    bonus: null, // the last level's bonus, shown on the banner
    pops: [],
    splashes: [],
    time: 0,
  };
  g.lanes = makeLanes(g);
  newDuck(g);
  return g;
}

function newDuck(g) {
  g.duck = { x: START_X, row: START_ROW, face: "up", hopT: 0, fromX: START_X, fromRow: START_ROW, queued: null };
  g.best = START_ROW;
  g.tripLeft = TRIP_MS;
}

function startLevel(g) {
  g.level += 1;
  g.home = 0;
  g.phase = "play";
  g.bonus = null;
  g.lanes = makeLanes(g);
  newDuck(g);
}

/** The lane on row `r`, if it has one. */
export function laneAt(g, r) {
  return g.lanes.find((l) => l.row === r) || null;
}

const MOVES = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

/**
 * A hop "up", "down", "left" or "right". A paused game carries on instead. A hop asked for in the air waits for the
 * landing (the last one asked wins). Returns "resumed", "hop", "queued" or "none".
 */
export function hop(g, dir) {
  if (g.phase === "over") return "none";
  if (g.paused) { g.paused = false; return "resumed"; }
  if (g.phase !== "play" || !MOVES[dir]) return "none";
  const d = g.duck;
  if (d.hopT > 0) { d.queued = dir; return "queued"; }
  const [mx, my] = MOVES[dir];
  const row = Math.max(NEST_ROW, Math.min(START_ROW, d.row + my));
  const x = Math.max(EDGE, Math.min(W - EDGE, d.x + mx * STEP_X));
  d.face = dir;
  if (row === d.row && x === d.x) return "none";
  d.fromX = d.x;
  d.fromRow = d.row;
  d.x = x;
  d.row = row;
  d.hopT = HOP_MS;
  if (row < g.best) {
    g.score += ROW_POINTS * (g.best - row);
    g.best = row;
  }
  return "hop";
}

/**
 * A tap at (x, y) in game units: a hop toward it from the duckling, along whichever way is further (up or down
 * beats sideways when they are even). A tap on the duckling itself hops up. Returns what hop returns.
 */
export function tapAt(g, x, y) {
  if (!(Number.isFinite(x) && Number.isFinite(y))) return "none";
  if (g.paused) return hop(g, "up");
  const d = g.duck;
  const dx = x - d.x;
  const dy = y - rowY(g.h, d.row);
  // Rows are shorter than a sideways hop, so the vertical distance counts for more.
  if (Math.abs(dx) < BODY * 1.5 && Math.abs(dy) < rowH(g.h) / 2) return hop(g, "up");
  if (Math.abs(dy) * 1.4 >= Math.abs(dx)) return hop(g, dy < 0 ? "up" : "down");
  return hop(g, dx < 0 ? "left" : "right");
}

function lose(g, why) {
  g.phase = "hurt";
  g.hurt = why;
  g.timer = HURT_MS;
  g.lives -= 1;
  const d = g.duck;
  d.queued = null;
  if (why === "splash" || why === "swept") g.splashes.push({ x: d.x, y: rowY(g.h, d.row), life: 700 });
}

/** The log under the duckling's middle on its row, if any. */
function logUnder(g) {
  const d = g.duck;
  const lane = laneAt(g, d.row);
  if (!lane || lane.kind !== "log") return null;
  return lane.items.find((it) => d.x >= it.x + LOG_GRIP && d.x <= it.x + it.len - LOG_GRIP) || null;
}

/** A vehicle on the duckling's row touching it, if any. */
function hitBy(g) {
  const d = g.duck;
  const lane = laneAt(g, d.row);
  if (!lane || lane.kind === "log") return null;
  return lane.items.find((it) => d.x + BODY > it.x + 6 && d.x - BODY < it.x + it.len - 6) || null;
}

/** Moves the game on by `ms`. A paused or finished game stands still. */
export function step(g, ms) {
  const dt = Math.max(0, Math.min(ms, MAX_STEP_MS));
  if (g.paused || dt === 0) return g;
  g.time += dt;
  const s = dt / 1000;
  for (const p of g.pops) { p.y -= 40 * s; p.life -= dt; }
  g.pops = g.pops.filter((p) => p.life > 0);
  for (const p of g.splashes) p.life -= dt;
  g.splashes = g.splashes.filter((p) => p.life > 0);
  if (g.phase === "over") return g;

  // Traffic and logs move round their loops whatever the phase, so the picture stays alive.
  const loop = W + WRAP;
  for (const lane of g.lanes) {
    for (const it of lane.items) {
      it.x += lane.dir * lane.speed * s;
      if (lane.dir > 0 && it.x > W + WRAP / 2) it.x -= loop;
      if (lane.dir < 0 && it.x + it.len < -WRAP / 2) it.x += loop;
    }
  }

  if (g.phase === "hurt") {
    g.timer -= dt;
    if (g.timer <= 0) {
      if (g.lives <= 0) { g.phase = "over"; g.hurt = null; }
      else { g.phase = "play"; g.hurt = null; newDuck(g); }
    }
    return g;
  }
  if (g.phase === "break") {
    g.timer -= dt;
    if (g.timer <= 0) startLevel(g);
    return g;
  }

  const d = g.duck;
  g.tripLeft -= dt;
  if (d.hopT > 0) {
    d.hopT = Math.max(0, d.hopT - dt);
    // Traffic can still hit a duckling in the air over the street.
    if (hitBy(g)) { lose(g, "car"); return g; }
    if (d.hopT > 0) return g;
    // Landed.
    if (d.row === NEST_ROW) { homeSafe(g); return g; }
  }
  const lane = laneAt(g, d.row);
  if (lane && lane.kind === "log") {
    const log = logUnder(g);
    if (!log) { lose(g, "splash"); return g; }
    d.x += lane.dir * lane.speed * s;
    if (d.x < EDGE / 2 || d.x > W - EDGE / 2) { lose(g, "swept"); return g; }
  } else if (hitBy(g)) { lose(g, "car"); return g; }
  if (g.tripLeft <= 0) { g.tripLeft = 0; lose(g, "time"); return g; }
  if (d.queued) { const q = d.queued; d.queued = null; hop(g, q); }
  return g;
}

function homeSafe(g) {
  const secs = Math.floor(Math.max(0, g.tripLeft) / 1000);
  const pts = HOME_POINTS + TIME_POINTS * secs;
  g.score += pts;
  g.pops.push({ x: g.duck.x, y: rowY(g.h, NEST_ROW), text: `+${pts}`, life: 900 });
  g.home += 1;
  if (g.home >= HOME_PER_LEVEL) {
    g.bonus = LEVEL_POINTS * g.level;
    g.score += g.bonus;
    g.phase = "break";
    g.timer = BREAK_MS;
    g.duck.queued = null;
    return;
  }
  newDuck(g);
}

/** Where to draw the duckling now: between its last spot and its new one while it is in the air, with a lift. */
export function duckDrawn(g) {
  const d = g.duck;
  const t = d.hopT > 0 ? 1 - d.hopT / HOP_MS : 1;
  const y0 = rowY(g.h, d.fromRow);
  const y1 = rowY(g.h, d.row);
  return { x: d.fromX + (d.x - d.fromX) * t, y: y0 + (y1 - y0) * t, lift: d.hopT > 0 ? Math.sin(Math.PI * t) : 0 };
}

// ---- Drawing ----

const GRASS = "#4f8f3a";
const GRASS_DARK = "#447d32";
const ROAD = "#3b3f47";
const PATH = "#c8ad7f";
const WATER = "#2f78a8";
const WATER_LIGHT = "#4b93c2";
const LOG = "#7b5131";
const LOG_DARK = "#5c3b22";
const PAINT = ["#d94b3d", "#3d7dd9", "#e3b23c", "#8f5bd1"];

/** The still part of the picture (meadow, street, footpath, creek, nest bank), drawn once into its own canvas. */
export function paintBackdrop(ctx, h, seed = 11) {
  const r = seeded(seed);
  const rh = rowH(h);
  const top = (row) => row * rh;
  ctx.fillStyle = "#24331f";
  ctx.fillRect(0, 0, W, rh);
  // The nest bank: grass with reeds, and the nest in the middle.
  ctx.fillStyle = GRASS_DARK;
  ctx.fillRect(0, top(NEST_ROW), W, rh);
  ctx.strokeStyle = "#6d9c3c";
  ctx.lineWidth = 3;
  for (let i = 0; i < 70; i++) {
    const x = r() * W;
    const b = top(NEST_ROW) + rh;
    ctx.beginPath(); ctx.moveTo(x, b); ctx.quadraticCurveTo(x + 6, b - rh * 0.4, x + (r() - 0.5) * 14, b - rh * (0.45 + r() * 0.4)); ctx.stroke();
  }
  // The creek, with soft ripples.
  ctx.fillStyle = WATER;
  ctx.fillRect(0, top(RIVER_ROWS[0]), W, rh * RIVER_ROWS.length);
  ctx.strokeStyle = WATER_LIGHT;
  ctx.lineWidth = 2;
  for (let i = 0; i < 60; i++) {
    const x = r() * W;
    const y = top(RIVER_ROWS[0]) + r() * rh * RIVER_ROWS.length;
    ctx.beginPath(); ctx.arc(x, y, 14 + r() * 10, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke();
  }
  // The footpath, with paving lines.
  ctx.fillStyle = PATH;
  ctx.fillRect(0, top(PATH_ROW), W, rh);
  ctx.strokeStyle = "rgba(90, 70, 40, 0.25)";
  for (let x = 40; x < W; x += 80) { ctx.beginPath(); ctx.moveTo(x, top(PATH_ROW)); ctx.lineTo(x, top(PATH_ROW) + rh); ctx.stroke(); }
  // The street: kerbs and dashed lines between lanes.
  ctx.fillStyle = ROAD;
  ctx.fillRect(0, top(ROAD_ROWS[0]), W, rh * ROAD_ROWS.length);
  ctx.fillStyle = "#9aa0a8";
  ctx.fillRect(0, top(ROAD_ROWS[0]), W, 4);
  ctx.fillRect(0, top(START_ROW) - 4, W, 4);
  ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
  for (let i = 1; i < ROAD_ROWS.length; i++) {
    const y = top(ROAD_ROWS[i]) - 2;
    for (let x = 10; x < W; x += 90) ctx.fillRect(x, y, 46, 4);
  }
  // The meadow, with tufts and a few flowers.
  ctx.fillStyle = GRASS;
  ctx.fillRect(0, top(START_ROW), W, h - top(START_ROW));
  for (let i = 0; i < 40; i++) {
    const x = r() * W;
    const y = top(START_ROW) + 8 + r() * (rh - 16);
    ctx.fillStyle = r() < 0.3 ? "#f2e86d" : r() < 0.5 ? "#f5f5f5" : GRASS_DARK;
    ctx.beginPath(); ctx.arc(x, y, r() < 0.4 ? 4 : 3, 0, Math.PI * 2); ctx.fill();
  }
}

function roundRect(ctx, x, y, w, h, rad) {
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawLog(ctx, it, y, rh) {
  const hh = rh * 0.62;
  ctx.fillStyle = LOG;
  roundRect(ctx, it.x, y - hh / 2, it.len, hh, hh / 2);
  ctx.fill();
  ctx.strokeStyle = LOG_DARK;
  ctx.lineWidth = 3;
  for (let x = it.x + 40; x < it.x + it.len - 30; x += 70) { ctx.beginPath(); ctx.moveTo(x, y - hh / 4); ctx.lineTo(x + 26, y - hh / 4); ctx.stroke(); }
  ctx.fillStyle = "#c79a64";
  ctx.beginPath(); ctx.ellipse(it.x + it.len - hh / 2, y, hh / 3.2, hh / 2.4, 0, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = LOG_DARK;
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.ellipse(it.x + it.len - hh / 2, y, hh / 7, hh / 5, 0, 0, Math.PI * 2); ctx.stroke();
}

function drawVehicle(ctx, kind, dir, it, y, rh) {
  const paint = PAINT[it.tint % PAINT.length];
  if (kind === "bike") {
    // A rider on a bike: two wheels, a frame and a head.
    const cx = it.x + it.len / 2;
    ctx.strokeStyle = "#1d1f24";
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(it.x + 12, y + rh * 0.2, 11, 0, Math.PI * 2); ctx.arc(it.x + it.len - 12, y + rh * 0.2, 11, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = paint;
    ctx.beginPath(); ctx.moveTo(it.x + 12, y + rh * 0.2); ctx.lineTo(cx, y - rh * 0.02); ctx.lineTo(it.x + it.len - 12, y + rh * 0.2); ctx.stroke();
    ctx.fillStyle = "#f0c9a0";
    ctx.beginPath(); ctx.arc(cx + dir * 4, y - rh * 0.28, 9, 0, Math.PI * 2); ctx.fill();
    return;
  }
  const hh = rh * (kind === "bus" ? 0.74 : kind === "van" ? 0.7 : 0.6);
  const body = kind === "bus" ? "#e8a33a" : paint;
  ctx.fillStyle = "rgba(0, 0, 0, 0.25)";
  roundRect(ctx, it.x + 4, y - hh / 2 + 6, it.len, hh, 12); ctx.fill();
  ctx.fillStyle = body;
  roundRect(ctx, it.x, y - hh / 2, it.len, hh, 12); ctx.fill();
  // Windows: a row on a bus, a windscreen on the others (at the front, which way it goes).
  ctx.fillStyle = "#cfe6f5";
  if (kind === "bus") {
    for (let x = it.x + 18; x < it.x + it.len - 30; x += 44) ctx.fillRect(x, y - hh / 2 + 8, 30, hh * 0.32);
  } else {
    const front = dir > 0 ? it.x + it.len - 34 : it.x + 10;
    ctx.fillRect(front, y - hh / 2 + 7, 24, hh - 14);
    if (kind === "van") ctx.fillRect(dir > 0 ? it.x + 14 : it.x + it.len - 60, y - hh / 2 + 7, 46, hh * 0.35);
  }
  ctx.fillStyle = "#fff6c8";
  const lamp = dir > 0 ? it.x + it.len - 6 : it.x + 1;
  ctx.fillRect(lamp, y - hh / 2 + 6, 5, 8);
  ctx.fillRect(lamp, y + hh / 2 - 14, 5, 8);
}

/** The duckling: round and yellow, with a beak the way it faces. `s` scales it (1 on the field). */
export function drawDuck(ctx, x, y, face = "up", s = 1, lift = 0) {
  const yy = y - lift * 14 * s;
  ctx.fillStyle = "rgba(0, 0, 0, 0.22)";
  ctx.beginPath(); ctx.ellipse(x, y + 18 * s, 20 * s * (1 - lift * 0.3), 7 * s, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#ffd84a";
  ctx.beginPath(); ctx.ellipse(x, yy + 4 * s, 22 * s, 19 * s, 0, 0, Math.PI * 2); ctx.fill();
  const [fx, fy] = face === "left" ? [-1, 0] : face === "right" ? [1, 0] : face === "down" ? [0, 1] : [0, -1];
  const hx = x + fx * 12 * s;
  const hy = yy - 8 * s + fy * 6 * s;
  ctx.beginPath(); ctx.arc(hx, hy, 13 * s, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#f08a24";
  const bx = hx + fx * 10 * s;
  const by = hy + fy * 10 * s;
  ctx.beginPath();
  ctx.moveTo(bx - fy * 6 * s, by + fx * 6 * s);
  ctx.lineTo(hx + fx * 21 * s, hy + fy * 21 * s);
  ctx.lineTo(bx + fy * 6 * s, by - fx * 6 * s);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = "#1d1f24";
  if (fx) { ctx.beginPath(); ctx.arc(hx + fx * 3 * s, hy - 4 * s, 2.6 * s, 0, Math.PI * 2); ctx.fill(); }
  else { ctx.beginPath(); ctx.arc(hx - 5 * s, hy - 3 * s + fy * 2 * s, 2.4 * s, 0, Math.PI * 2); ctx.arc(hx + 5 * s, hy - 3 * s + fy * 2 * s, 2.4 * s, 0, Math.PI * 2); ctx.fill(); }
}

function drawNest(ctx, g) {
  const rh = rowH(g.h);
  const y = rowY(g.h, NEST_ROW);
  const cx = W / 2;
  ctx.fillStyle = "#8a6239";
  ctx.beginPath(); ctx.ellipse(cx, y + rh * 0.12, 190, rh * 0.36, 0, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "#5e4024";
  ctx.lineWidth = 3;
  for (let i = 0; i < 9; i++) { ctx.beginPath(); ctx.moveTo(cx - 180 + i * 40, y + rh * 0.3); ctx.lineTo(cx - 150 + i * 40, y - rh * 0.05); ctx.stroke(); }
  // The ducklings home this level sit in the nest.
  for (let i = 0; i < g.home; i++) drawDuck(ctx, cx - 120 + i * 60, y, "down", 0.62);
}

/** Paints the whole game. `backdrop` is a canvas from paintBackdrop (or null to paint it here). */
export function drawHop(ctx, g, backdrop = null) {
  if (backdrop) ctx.drawImage(backdrop, 0, 0, W, g.h);
  else paintBackdrop(ctx, g.h);
  const rh = rowH(g.h);
  drawNest(ctx, g);
  for (const lane of g.lanes) {
    const y = rowY(g.h, lane.row);
    for (const it of lane.items) {
      if (it.x > W || it.x + it.len < 0) continue;
      if (lane.kind === "log") drawLog(ctx, it, y, rh);
      else drawVehicle(ctx, lane.kind, lane.dir, it, y, rh);
    }
  }
  for (const p of g.splashes) {
    const k = p.life / 700;
    ctx.strokeStyle = `rgba(220, 240, 255, ${k})`;
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(p.x, p.y, 40 * (1 - k) + 10, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(p.x, p.y, 22 * (1 - k) + 4, 0, Math.PI * 2); ctx.stroke();
  }
  if (g.phase !== "over" && g.phase !== "break" && !(g.phase === "hurt" && (g.hurt === "splash" || g.hurt === "swept"))) {
    const at = duckDrawn(g);
    if (g.phase === "hurt") {
      // Bumped or out of time: a dizzy duckling, flat and grey.
      ctx.globalAlpha = 0.65;
      drawDuck(ctx, at.x, at.y, g.duck.face, 1, 0);
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 30px Mantel, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(g.hurt === "time" ? "Too slow!" : "Bump!", at.x, at.y - rh * 0.75);
    } else drawDuck(ctx, at.x, at.y, g.duck.face, 1, at.lift);
  }
  ctx.font = "700 28px Mantel, sans-serif";
  ctx.textAlign = "center";
  for (const p of g.pops) { ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(1, p.life / 400)})`; ctx.fillText(p.text, p.x, p.y); }
  // The line along the top: score, level, ducklings home, lives, and the trip's time as a bar.
  const ty = rh * 0.66;
  ctx.fillStyle = "rgba(255,255,255,0.95)";
  ctx.font = `700 ${Math.round(rh * 0.5)}px Mantel, sans-serif`;
  ctx.textAlign = "left";
  ctx.fillText(`${g.score.toLocaleString("en-US")}`, 36, ty);
  ctx.textAlign = "center";
  ctx.fillText(`Level ${g.level}  ·  ${g.home} of ${HOME_PER_LEVEL} home`, W / 2, ty);
  for (let i = 0; i < LIVES; i++) {
    const x = W - 40 - (LIVES - 1 - i) * 52;
    if (i < g.lives) drawDuck(ctx, x, rh * 0.5, "down", 0.6);
    else { ctx.strokeStyle = "rgba(255, 216, 74, 0.5)"; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, rh * 0.5, 13, 0, Math.PI * 2); ctx.stroke(); }
  }
  const k = Math.max(0, Math.min(1, g.tripLeft / TRIP_MS));
  ctx.fillStyle = "rgba(255,255,255,0.15)";
  ctx.fillRect(0, rh - 6, W, 6);
  ctx.fillStyle = k < 0.25 ? "#ff8a5c" : "#ffd84a";
  ctx.fillRect(0, rh - 6, W * k, 6);
  if (g.phase === "break") {
    ctx.fillStyle = "rgba(0, 0, 0, 0.35)";
    ctx.fillRect(0, g.h * 0.3, W, g.h * 0.22);
    ctx.fillStyle = "rgba(255,255,255,0.97)";
    ctx.font = "700 64px Mantel, sans-serif";
    ctx.fillText(`Level ${g.level} cleared`, W / 2, g.h * 0.39);
    ctx.font = "700 36px Mantel, sans-serif";
    ctx.fillText(`Bonus ${g.bonus ?? 0}  ·  Next level is quicker`, W / 2, g.h * 0.39 + 58);
  }
}
