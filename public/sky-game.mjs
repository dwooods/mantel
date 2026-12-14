// Lightkeeper (the games thread, David 2026-12-14): Mantel's own arcade game for the wall. Comets fall on a small
// town at night; a tap on the sky opens a shield of light there, and a comet that flies into a shield bursts, and its
// burst catches comets close by. Shields draw on the tower's light, which fills back up on its own. A wave ends when
// every comet of it is gone; the game ends when every house is dark.
//
// Original design: its own name, look and rules (one light store that refills, chain bursts, houses rebuilt every
// third wave), no names, art or sounds from any other game.
//
// The rules live here and draw nothing (newGame, tap, step), so they are tested in Node; drawSky paints a game on a
// 2D canvas. Units are the game's own: the field is W wide and g.h high (from the screen's shape), y grows down.

export const W = 1600;
export const HOUSES = 6;
/** Shields at once the tower's light holds; one refills every REFILL_MS. */
export const LIGHT_MAX = 10;
export const REFILL_MS = 900;
/** A shield: grows to SHIELD_R over GROW_MS, holds HOLD_MS, shrinks over FADE_MS. A chain burst is smaller. */
export const SHIELD_R = 72;
export const BURST_R = 46;
export const GROW_MS = 320;
export const HOLD_MS = 260;
export const FADE_MS = 320;
export const POINTS = 25;
export const CHAIN_POINTS = 50;
export const HOUSE_BONUS = 50;
export const LIGHT_BONUS = 10;
/** The wave banner's time between waves, and the pause before "game over" so the last hit is seen. */
export const BREAK_MS = 2200;
export const END_MS = 1200;
/** A frame longer than this (a stall, a tab coming back) counts as this long, so nothing jumps through a shield. */
export const MAX_STEP_MS = 100;

/** The ground line, and the houses' and the tower's places, for a field `h` high. */
export function ground(h) {
  return h - 70;
}
export function houseXs() {
  // Three houses each side of the tower in the middle.
  return [190, 390, 590, 1010, 1210, 1410];
}
export const TOWER_X = W / 2;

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

/** How wave `n` (from 1) plays: how many comets, how fast they fall (units a second), the time between them. */
export function waveRules(n) {
  return {
    count: Math.min(6 + 2 * n, 40),
    speed: Math.min(60 + 10 * n, 240),
    gapMs: Math.max(380, 1500 - 95 * n),
    // Comets that split in three on the way down, from wave 3; quick small ones from wave 5.
    split: n >= 3 ? Math.min(0.12 + 0.03 * (n - 3), 0.3) : 0,
    quick: n >= 5 ? Math.min(0.12 + 0.02 * (n - 5), 0.25) : 0,
  };
}

/** A new game on a field `h` units high (the screen's shape), waiting for its first frame. */
export function newGame(h = 900, seed = Date.now()) {
  const g = {
    h: Math.max(600, Math.min(1200, Math.round(h))),
    rand: seeded(seed),
    phase: "play", // "play" | "break" (between waves) | "ending" (the last house just went) | "over"
    paused: false,
    wave: 0,
    score: 0,
    light: LIGHT_MAX,
    houses: houseXs().map((x) => ({ x, up: true, hit: 0 })),
    comets: [],
    shields: [],
    sparks: [],
    pops: [], // "+25" floating up, for the eye only
    left: 0, // comets of this wave not yet sent
    nextIn: 0,
    timer: 0, // the break's or the end's time left
    bonus: null, // the last wave's bonus, shown on the banner
    rebuilt: false,
    caught: 0,
    time: 0,
  };
  startWave(g);
  return g;
}

function startWave(g) {
  g.wave += 1;
  g.phase = "play";
  g.left = waveRules(g.wave).count;
  g.nextIn = 900;
  g.light = LIGHT_MAX;
  g.bonus = null;
  g.rebuilt = false;
}

/** Where a comet aims: mostly a house still lit, otherwise somewhere on the ground. */
function aim(g) {
  const up = g.houses.filter((h) => h.up);
  if (up.length && g.rand() < 0.7) return up[Math.floor(g.rand() * up.length)].x + (g.rand() - 0.5) * 30;
  return 80 + g.rand() * (W - 160);
}

function launch(g, x, y, tx, speed, kind) {
  const ty = ground(g.h);
  const d = Math.hypot(tx - x, ty - y) || 1;
  g.comets.push({ x, y, tx, ty, vx: ((tx - x) / d) * speed, vy: ((ty - y) / d) * speed, kind, splitAt: kind === "split" ? g.h * (0.35 + g.rand() * 0.2) : Infinity, trail: [] });
}

function send(g) {
  const r = waveRules(g.wave);
  const roll = g.rand();
  const kind = roll < r.split ? "split" : roll < r.split + r.quick ? "quick" : "plain";
  const speed = r.speed * (kind === "quick" ? 1.6 : 1) * (0.85 + g.rand() * 0.3);
  launch(g, 60 + g.rand() * (W - 120), -20, aim(g), speed, kind);
}

/**
 * A tap at (x, y) in game units. A paused game carries on instead. Below the ground, or with no light left, nothing
 * opens (a small fizzle shows where). Returns what happened: "resumed", "shield", "empty" or "none".
 */
export function tap(g, x, y) {
  if (g.phase === "over") return "none";
  if (g.paused) { g.paused = false; return "resumed"; }
  const top = ground(g.h) - 24;
  if (!(Number.isFinite(x) && Number.isFinite(y)) || y > top || x < 0 || x > W) return "none";
  if (g.light < 1) {
    g.sparks.push({ x, y, vx: 0, vy: 0, life: 260, max: 260, kind: "fizzle" });
    return "empty";
  }
  g.light -= 1;
  g.shields.push({ x, y, age: 0, max: SHIELD_R, chain: false });
  return "shield";
}

/** A shield's radius at its age. */
export function shieldRadius(s) {
  if (s.age < GROW_MS) return s.max * (s.age / GROW_MS);
  if (s.age < GROW_MS + HOLD_MS) return s.max;
  const t = (s.age - GROW_MS - HOLD_MS) / FADE_MS;
  return t >= 1 ? 0 : s.max * (1 - t);
}

function burst(g, x, y, n, color) {
  for (let i = 0; i < n; i++) {
    const a = g.rand() * Math.PI * 2;
    const v = 60 + g.rand() * 180;
    g.sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 500 + g.rand() * 300, max: 800, kind: color });
  }
}

/** Moves the game on by `ms`. A paused or finished game stands still (an "over" game only lets its sparks fade). */
export function step(g, ms) {
  const dt = Math.max(0, Math.min(ms, MAX_STEP_MS));
  if (g.paused || dt === 0) return g;
  g.time += dt;
  const s = dt / 1000;
  // Sparks and pops fade whatever the phase.
  for (const p of g.sparks) { p.x += p.vx * s; p.y += p.vy * s; p.vy += 120 * s; p.life -= dt; }
  g.sparks = g.sparks.filter((p) => p.life > 0);
  for (const p of g.pops) { p.y -= 40 * s; p.life -= dt; }
  g.pops = g.pops.filter((p) => p.life > 0);
  for (const h of g.houses) if (h.hit > 0) h.hit = Math.max(0, h.hit - dt);
  if (g.phase === "over") return g;

  g.light = Math.min(LIGHT_MAX, g.light + dt / REFILL_MS);

  if (g.phase === "play" && g.left > 0) {
    g.nextIn -= dt;
    while (g.nextIn <= 0 && g.left > 0) {
      send(g);
      g.left -= 1;
      g.nextIn += waveRules(g.wave).gapMs * (0.7 + g.rand() * 0.6);
    }
  }

  // Shields grow, hold and shrink.
  for (const sh of g.shields) sh.age += dt;
  g.shields = g.shields.filter((sh) => sh.age < GROW_MS + HOLD_MS + FADE_MS);

  // Comets move; a splitter splits; one that reaches the ground puts out the house it lands on.
  for (const c of g.comets) {
    c.trail.push(c.x, c.y);
    if (c.trail.length > 28) c.trail.splice(0, 2);
    c.x += c.vx * s;
    c.y += c.vy * s;
    if (c.y >= c.splitAt) {
      c.splitAt = Infinity;
      c.kind = "plain";
      const speed = Math.hypot(c.vx, c.vy);
      for (let i = 0; i < 2; i++) launch(g, c.x, c.y, aim(g), speed, "plain");
      burst(g, c.x, c.y, 6, "split");
    }
    if (c.y >= c.ty) {
      c.dead = true;
      const house = g.houses.find((h) => h.up && Math.abs(h.x - c.x) < 52);
      if (house) { house.up = false; house.hit = 900; burst(g, c.x, c.ty - 20, 22, "fire"); }
      else burst(g, c.x, c.ty, 8, "dust");
    }
  }
  g.comets = g.comets.filter((c) => !c.dead);

  // A comet inside a shield bursts, and its burst is a small shield of its own (a chain).
  let caughtNow = true;
  while (caughtNow) {
    caughtNow = false;
    for (const c of g.comets) {
      if (c.dead) continue;
      const hit = g.shields.find((sh) => Math.hypot(sh.x - c.x, sh.y - c.y) <= shieldRadius(sh));
      if (!hit) continue;
      c.dead = true;
      caughtNow = true;
      const pts = hit.chain ? CHAIN_POINTS : POINTS;
      g.score += pts;
      g.caught += 1;
      g.pops.push({ x: c.x, y: c.y, text: `+${pts}`, life: 700 });
      g.shields.push({ x: c.x, y: c.y, age: GROW_MS * 0.25, max: BURST_R, chain: true });
      burst(g, c.x, c.y, 10, hit.chain ? "gold" : "blue");
    }
    g.comets = g.comets.filter((c) => !c.dead);
  }

  if (!g.houses.some((h) => h.up)) {
    if (g.phase !== "ending") { g.phase = "ending"; g.timer = END_MS; }
  }
  if (g.phase === "ending") {
    g.timer -= dt;
    if (g.timer <= 0) { g.phase = "over"; g.comets = []; g.shields = []; }
    return g;
  }
  if (g.phase === "play" && g.left === 0 && g.comets.length === 0) {
    const standing = g.houses.filter((h) => h.up).length;
    const bonus = HOUSE_BONUS * standing + LIGHT_BONUS * Math.floor(g.light);
    g.score += bonus;
    g.bonus = bonus;
    // Every third wave cleared puts one dark house back.
    if (g.wave % 3 === 0) {
      const down = g.houses.find((h) => !h.up);
      if (down) { down.up = true; g.rebuilt = true; }
    }
    g.phase = "break";
    g.timer = BREAK_MS;
    g.shields = [];
  } else if (g.phase === "break") {
    g.timer -= dt;
    if (g.timer <= 0) startWave(g);
  }
  return g;
}

/** Houses still lit. */
export function housesUp(g) {
  return g.houses.filter((h) => h.up).length;
}

// ---- Drawing ----

const SKY_TOP = "#0b1330";
const SKY_LOW = "#24305c";
const SHIELD = "126, 196, 255";
const CHAIN = "255, 205, 110";
const SPARK = { blue: "#9fd4ff", gold: "#ffd27a", fire: "#ff9b5a", dust: "#8b8fa3", split: "#e6e9ff", fizzle: "#6f7896" };

/** The still part of the picture (sky, stars, hills, ground), drawn once into its own canvas. */
export function paintBackdrop(ctx, h, seed = 7) {
  const r = seeded(seed);
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, SKY_TOP);
  sky.addColorStop(1, SKY_LOW);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, h);
  for (let i = 0; i < 110; i++) {
    const x = r() * W;
    const y = r() * (h * 0.7);
    const big = r() < 0.12;
    ctx.fillStyle = `rgba(255,255,255,${0.25 + r() * 0.55})`;
    ctx.fillRect(x, y, big ? 3 : 2, big ? 3 : 2);
  }
  // A full moon, off to one side, with a soft glow.
  const my = h * 0.16;
  const halo = ctx.createRadialGradient(1330, my, 30, 1330, my, 90);
  halo.addColorStop(0, "rgba(246, 240, 214, 0.25)");
  halo.addColorStop(1, "rgba(246, 240, 214, 0)");
  ctx.fillStyle = halo;
  ctx.beginPath(); ctx.arc(1330, my, 90, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "rgb(246, 240, 214)";
  ctx.beginPath(); ctx.arc(1330, my, 32, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "rgba(200, 192, 160, 0.6)";
  ctx.beginPath(); ctx.arc(1320, my - 8, 7, 0, Math.PI * 2); ctx.arc(1342, my + 9, 5, 0, Math.PI * 2); ctx.fill();
  const gy = ground(h);
  ctx.fillStyle = "#1a2244";
  ctx.beginPath();
  ctx.moveTo(0, gy);
  for (let x = 0; x <= W; x += 80) ctx.lineTo(x, gy - 26 - 22 * Math.sin(x / 210) - 10 * Math.sin(x / 67));
  ctx.lineTo(W, gy); ctx.closePath(); ctx.fill();
  ctx.fillStyle = "#17351f";
  ctx.fillRect(0, gy, W, h - gy);
  ctx.fillStyle = "#215030";
  ctx.fillRect(0, gy, W, 6);
}

function drawHouse(ctx, h, gy) {
  const x = h.x;
  if (!h.up) {
    ctx.fillStyle = "#2b2a33";
    ctx.beginPath();
    ctx.moveTo(x - 44, gy); ctx.lineTo(x - 30, gy - 18); ctx.lineTo(x - 8, gy - 26); ctx.lineTo(x + 14, gy - 14); ctx.lineTo(x + 40, gy - 20); ctx.lineTo(x + 46, gy);
    ctx.closePath(); ctx.fill();
    if (h.hit > 0) { ctx.fillStyle = `rgba(255,140,70,${h.hit / 900})`; ctx.beginPath(); ctx.arc(x, gy - 20, 40 * (h.hit / 900) + 10, 0, Math.PI * 2); ctx.fill(); }
    return;
  }
  ctx.fillStyle = "#3a4370";
  ctx.fillRect(x - 40, gy - 56, 80, 56);
  ctx.fillStyle = "#59365a";
  ctx.beginPath(); ctx.moveTo(x - 50, gy - 54); ctx.lineTo(x, gy - 92); ctx.lineTo(x + 50, gy - 54); ctx.closePath(); ctx.fill();
  ctx.fillStyle = "#ffd77a";
  ctx.fillRect(x - 28, gy - 44, 18, 16);
  ctx.fillRect(x + 10, gy - 44, 18, 16);
  ctx.fillStyle = "#7a5a3c";
  ctx.fillRect(x - 8, gy - 24, 16, 24);
}

function drawTower(ctx, g, gy) {
  const x = TOWER_X;
  ctx.fillStyle = "#c9ced9";
  ctx.beginPath(); ctx.moveTo(x - 22, gy); ctx.lineTo(x - 12, gy - 120); ctx.lineTo(x + 12, gy - 120); ctx.lineTo(x + 22, gy); ctx.closePath(); ctx.fill();
  ctx.fillStyle = "#8d2f3a";
  ctx.fillRect(x - 15, gy - 86, 30, 12);
  ctx.fillRect(x - 18, gy - 40, 36, 12);
  // The lamp glows with the light left.
  const k = Math.max(0, Math.min(1, g.light / LIGHT_MAX));
  const glow = ctx.createRadialGradient(x, gy - 132, 2, x, gy - 132, 20 + 50 * k);
  glow.addColorStop(0, `rgba(${SHIELD}, ${0.35 + 0.6 * k})`);
  glow.addColorStop(1, `rgba(${SHIELD}, 0)`);
  ctx.fillStyle = glow;
  ctx.beginPath(); ctx.arc(x, gy - 132, 20 + 50 * k, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#e9f5ff";
  ctx.fillRect(x - 10, gy - 140, 20, 18);
  ctx.fillStyle = "#4a5068";
  ctx.beginPath(); ctx.moveTo(x - 15, gy - 140); ctx.lineTo(x, gy - 156); ctx.lineTo(x + 15, gy - 140); ctx.closePath(); ctx.fill();
}

/** Paints the whole game. `backdrop` is a canvas from paintBackdrop (or null to paint it here). */
export function drawSky(ctx, g, backdrop = null) {
  if (backdrop) ctx.drawImage(backdrop, 0, 0, W, g.h);
  else paintBackdrop(ctx, g.h);
  const gy = ground(g.h);
  drawTower(ctx, g, gy);
  for (const h of g.houses) drawHouse(ctx, h, gy);
  for (const sh of g.shields) {
    const r = shieldRadius(sh);
    if (r <= 0) continue;
    const c = sh.chain ? CHAIN : SHIELD;
    const fill = ctx.createRadialGradient(sh.x, sh.y, r * 0.2, sh.x, sh.y, r);
    fill.addColorStop(0, `rgba(${c}, 0.10)`);
    fill.addColorStop(1, `rgba(${c}, 0.45)`);
    ctx.fillStyle = fill;
    ctx.beginPath(); ctx.arc(sh.x, sh.y, r, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = `rgba(${c}, 0.95)`;
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  for (const c of g.comets) {
    const t = c.trail;
    if (t.length >= 4) {
      ctx.lineCap = "round";
      for (let i = 2; i < t.length; i += 2) {
        const a = i / t.length;
        ctx.strokeStyle = c.kind === "quick" ? `rgba(255, 170, 120, ${a * 0.7})` : `rgba(190, 220, 255, ${a * 0.6})`;
        ctx.lineWidth = (c.kind === "quick" ? 4 : 7) * a;
        ctx.beginPath(); ctx.moveTo(t[i - 2], t[i - 1]); ctx.lineTo(t[i], t[i + 1] ?? c.y); ctx.stroke();
      }
    }
    ctx.fillStyle = c.kind === "quick" ? "#ffd2b0" : c.kind === "split" ? "#f3e6ff" : "#ffffff";
    ctx.beginPath(); ctx.arc(c.x, c.y, c.kind === "quick" ? 6 : c.kind === "split" ? 10 : 8, 0, Math.PI * 2); ctx.fill();
  }
  for (const p of g.sparks) {
    ctx.globalAlpha = Math.max(0, p.life / p.max);
    ctx.fillStyle = SPARK[p.kind] || "#fff";
    if (p.kind === "fizzle") { ctx.strokeStyle = SPARK.fizzle; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(p.x, p.y, 26 * (1 - p.life / p.max) + 8, 0, Math.PI * 2); ctx.stroke(); }
    else ctx.fillRect(p.x - 2, p.y - 2, 4, 4);
  }
  ctx.globalAlpha = 1;
  ctx.font = "700 28px Mantel, sans-serif";
  ctx.textAlign = "center";
  for (const p of g.pops) { ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(1, p.life / 400)})`; ctx.fillText(p.text, p.x, p.y); }
  // The line along the top: score, wave, light.
  ctx.fillStyle = "rgba(255,255,255,0.95)";
  ctx.font = "700 40px Mantel, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(`${g.score.toLocaleString("en-US")}`, 36, 58);
  ctx.textAlign = "center";
  ctx.font = "700 34px Mantel, sans-serif";
  ctx.fillText(`Wave ${g.wave}`, W / 2, 56);
  const full = Math.floor(g.light);
  for (let i = 0; i < LIGHT_MAX; i++) {
    const x = W - 36 - (LIGHT_MAX - 1 - i) * 30;
    ctx.beginPath(); ctx.arc(x, 44, 10, 0, Math.PI * 2);
    if (i < full) { ctx.fillStyle = `rgb(${SHIELD})`; ctx.fill(); }
    else { ctx.strokeStyle = `rgba(${SHIELD}, 0.6)`; ctx.lineWidth = 2; ctx.stroke(); }
  }
  if (g.phase === "break") {
    ctx.fillStyle = "rgba(255,255,255,0.97)";
    ctx.font = "700 64px Mantel, sans-serif";
    ctx.fillText(`Wave ${g.wave} cleared`, W / 2, g.h * 0.36);
    ctx.font = "700 36px Mantel, sans-serif";
    ctx.fillText(`Bonus ${g.bonus ?? 0}${g.rebuilt ? "  ·  A house is back" : ""}`, W / 2, g.h * 0.36 + 58);
  }
}
