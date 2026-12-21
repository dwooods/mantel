// The wall chess set's pieces (David, 2026-12-20: "beautifully sculpted Staunton-style chess pieces", real 3D).
// Mantel's own shapes, drawn here: each piece is turned on a lathe from a side profile (as a real set is), the
// knight's head is a carved profile with rounded edges, the rook has cut battlements, the bishop its mitre slit,
// the king its cross. One square is 1 unit; pieces stand on y = 0. Each piece is one merged geometry, so the board
// is one draw per piece.
import * as THREE from "three";
import { mergeGeometries, mergeVertices } from "./vendor/BufferGeometryUtils.js";

const SEG = 64;

/** Points along a quarter or half circle, for beads and rounded edges: centre (cx, cy), radius r, angles in degrees. */
function arc(cx, cy, r, from, to, steps = 8) {
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const a = ((from + ((to - from) * i) / steps) * Math.PI) / 180;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

/** A smooth curve through (r, y) points (Catmull-Rom), `n` points out. */
function curve(points, n = 16) {
  const c = new THREE.SplineCurve(points.map(([x, y]) => new THREE.Vector2(x, y)));
  return c.getPoints(n).map((p) => [p.x, p.y]);
}

function lathe(profile, segments = SEG) {
  // Drop repeated points (they make broken normals) and keep r >= 0.
  const pts = [];
  for (const [r, y] of profile) {
    const v = new THREE.Vector2(Math.max(0, r), y);
    const last = pts[pts.length - 1];
    if (!last || last.distanceTo(v) > 1e-4) pts.push(v);
  }
  const g = new THREE.LatheGeometry(pts, segments);
  return g;
}

/** The base every piece shares: a wide foot with a bevel, a cove and a bead, `r` wide, ending at height `top`. */
function base(r, top) {
  return [
    [0, 0], [r - 0.02, 0], ...arc(r - 0.02, 0.02, 0.02, -90, 0, 4),
    [r, 0.05], ...arc(r - 0.025, 0.05, 0.025, 0, 90, 5),
    ...curve([[r - 0.03, 0.08], [r * 0.86, 0.1], [r * 0.8, 0.125]], 6),
    ...arc(r * 0.8, 0.14, 0.018, -90, 90, 6),
    [r * 0.74, top],
  ];
}

function pawnProfile() {
  return [
    ...base(0.3, 0.17),
    ...curve([[0.22, 0.17], [0.16, 0.24], [0.115, 0.33], [0.1, 0.4]], 12),
    // The collar under the head.
    [0.1, 0.41], [0.165, 0.425], ...arc(0.165, 0.44, 0.015, -90, 90, 5), [0.1, 0.455],
    // The head.
    ...arc(0, 0.555, 0.125, -55, 90, 16),
  ];
}

function rookProfile() {
  return [
    ...base(0.34, 0.18),
    ...curve([[0.25, 0.18], [0.2, 0.3], [0.19, 0.45], [0.21, 0.56]], 14),
    [0.215, 0.575], [0.27, 0.585], ...arc(0.27, 0.6, 0.015, -90, 90, 5), [0.24, 0.615],
    // The tower's top, hollow inside; the battlements are added on its rim.
    [0.255, 0.63], [0.265, 0.74], [0.18, 0.74], [0.18, 0.68], [0, 0.68],
  ];
}

function bishopProfile() {
  return [
    ...base(0.32, 0.17),
    ...curve([[0.23, 0.17], [0.16, 0.28], [0.11, 0.42], [0.095, 0.52]], 14),
    // Two collars.
    [0.095, 0.53], [0.17, 0.545], ...arc(0.17, 0.56, 0.015, -90, 90, 5), [0.12, 0.575],
    [0.15, 0.585], ...arc(0.15, 0.595, 0.01, -90, 90, 4), [0.09, 0.605],
    // The mitre: a pointed egg.
    ...curve([[0.09, 0.61], [0.135, 0.66], [0.15, 0.72], [0.12, 0.8], [0.06, 0.86], [0.03, 0.88]], 28),
    // The ball on top.
    ...arc(0, 0.91, 0.04, -50, 90, 8),
  ];
}

function queenProfile() {
  return [
    ...base(0.36, 0.18),
    ...curve([[0.26, 0.18], [0.18, 0.32], [0.12, 0.5], [0.105, 0.66]], 16),
    [0.105, 0.67], [0.19, 0.69], ...arc(0.19, 0.705, 0.015, -90, 90, 5), [0.13, 0.72],
    [0.165, 0.73], ...arc(0.165, 0.74, 0.01, -90, 90, 4), [0.11, 0.75],
    // The crown flares out to its rim, then dips to a dome inside.
    ...curve([[0.11, 0.76], [0.15, 0.82], [0.2, 0.9], [0.215, 0.93]], 10),
    [0.2, 0.94], [0.17, 0.935], ...curve([[0.15, 0.95], [0.1, 0.985], [0.04, 1.0]], 6),
    ...arc(0, 1.035, 0.045, -60, 90, 8),
  ];
}

function kingProfile() {
  return [
    ...base(0.37, 0.18),
    ...curve([[0.27, 0.18], [0.19, 0.34], [0.13, 0.54], [0.115, 0.72]], 16),
    [0.115, 0.73], [0.2, 0.75], ...arc(0.2, 0.765, 0.015, -90, 90, 5), [0.14, 0.78],
    [0.175, 0.79], ...arc(0.175, 0.8, 0.01, -90, 90, 4), [0.12, 0.81],
    // The crown: out to a rim, then a low cap.
    ...curve([[0.12, 0.82], [0.16, 0.88], [0.205, 0.95], [0.215, 0.98]], 10),
    [0.2, 0.995], ...curve([[0.17, 1.0], [0.12, 1.03], [0.07, 1.045], [0.05, 1.05]], 6),
    [0.045, 1.06], [0, 1.06],
  ];
}

/** A rounded, extruded flat shape (the knight's head, the king's cross): `depth` thick, centred on z = 0. */
function carved(shape, depth, bevel) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: depth - 2 * bevel, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel * 0.9, bevelSegments: 4, curveSegments: 18,
  });
  g.translate(0, 0, -(depth - 2 * bevel) / 2);
  return g;
}

function knightHead() {
  // The head in profile, facing +x, from the neck (y 0.2) to the ears (y ~0.86). Units are squares.
  const s = new THREE.Shape();
  s.moveTo(-0.2, 0.2);
  s.bezierCurveTo(-0.22, 0.34, -0.2, 0.52, -0.13, 0.66); // the back of the neck
  s.bezierCurveTo(-0.1, 0.74, -0.07, 0.79, -0.04, 0.84); // the mane up to the ear
  s.lineTo(-0.02, 0.9); // the ear's tip
  s.lineTo(0.025, 0.81);
  s.bezierCurveTo(0.08, 0.79, 0.13, 0.75, 0.17, 0.68); // the forehead
  s.bezierCurveTo(0.21, 0.62, 0.25, 0.55, 0.27, 0.49); // down the face
  s.bezierCurveTo(0.285, 0.45, 0.27, 0.41, 0.235, 0.4); // the muzzle
  s.bezierCurveTo(0.2, 0.395, 0.17, 0.42, 0.13, 0.44); // under the jaw
  s.bezierCurveTo(0.09, 0.45, 0.06, 0.43, 0.06, 0.39); // the throat
  s.bezierCurveTo(0.07, 0.32, 0.15, 0.27, 0.17, 0.2); // the chest
  s.lineTo(-0.2, 0.2);
  const g = carved(s, 0.3, 0.05);
  // The mane: a narrower ridge down the back of the neck, standing a little proud.
  const m = new THREE.Shape();
  m.moveTo(-0.215, 0.24);
  m.bezierCurveTo(-0.235, 0.4, -0.2, 0.58, -0.12, 0.72);
  m.lineTo(-0.06, 0.82);
  m.lineTo(-0.09, 0.66);
  m.bezierCurveTo(-0.14, 0.52, -0.16, 0.38, -0.15, 0.24);
  m.lineTo(-0.215, 0.24);
  const mane = carved(m, 0.16, 0.03);
  // Eyes: small hollows read as bumps under the light; two tiny spheres set into the head.
  const eye = new THREE.SphereGeometry(0.022, 10, 8);
  const eyeL = eye.clone().translate(0.11, 0.68, 0.13);
  const eyeR = eye.clone().translate(0.11, 0.68, -0.13);
  const head = mergeGeometries([g, mane, eyeL, eyeR].map(flat));
  return head;
}

function knightBase() {
  return lathe([
    ...base(0.34, 0.17),
    ...curve([[0.25, 0.17], [0.22, 0.2], [0.2, 0.23]], 4), [0, 0.23],
  ]);
}

function battlements() {
  // Five merlons round the rook's rim, with cuts between.
  const parts = [];
  const n = 5;
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2 + 0.16;
    const a1 = ((i + 1) / n) * Math.PI * 2 - 0.16;
    const s = new THREE.Shape();
    s.absarc(0, 0, 0.265, a0, a1, false);
    s.absarc(0, 0, 0.18, a1, a0, true);
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.07, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.008, bevelSegments: 2, curveSegments: 10 });
    g.rotateX(-Math.PI / 2);
    g.translate(0, 0.74, 0);
    parts.push(flat(g));
  }
  return parts;
}

function crownPoints(radius, y, n, r) {
  const parts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    parts.push(new THREE.SphereGeometry(r, 12, 8).translate(Math.cos(a) * radius, y, Math.sin(a) * radius));
  }
  return parts;
}

function kingCross() {
  const s = new THREE.Shape();
  const w = 0.03, arm = 0.085, h0 = 1.04, h1 = 1.27, mid = 1.17;
  s.moveTo(-w, h0);
  s.lineTo(w, h0);
  s.lineTo(w, mid - w);
  s.lineTo(arm, mid - w);
  s.lineTo(arm, mid + w);
  s.lineTo(w, mid + w);
  s.lineTo(w, h1);
  s.lineTo(-w, h1);
  s.lineTo(-w, mid + w);
  s.lineTo(-arm, mid + w);
  s.lineTo(-arm, mid - w);
  s.lineTo(-w, mid - w);
  s.lineTo(-w, h0);
  return carved(s, 0.07, 0.012);
}

/** Cut the bishop's slit: vertices of the mitre near a slanted plane, on its front, are pressed in. */
function cutMitre(g) {
  const pos = g.attributes.position;
  const n = new THREE.Vector3(0.5, 0.86, 0).normalize(); // the slit's plane, leaning across the mitre
  const c = new THREE.Vector3(0, 0.75, 0);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    if (v.y < 0.64 || v.y > 0.87 || v.x <= 0.01) continue;
    const d = Math.abs(v.clone().sub(c).dot(n));
    if (d > 0.022) continue;
    const k = (1 - d / 0.022) * 0.06;
    const rr = Math.hypot(v.x, v.z);
    if (rr < 1e-4) continue;
    const s = Math.max(0, (rr - k) / rr);
    pos.setXYZ(i, v.x * s, v.y, v.z * s);
  }
  pos.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

function flat(g) {
  return g.index ? g.toNonIndexed() : g;
}

function finish(parts) {
  const merged = mergeGeometries(parts.map(flat).map((p) => {
    // Keep only what every part has, so they merge.
    for (const k of Object.keys(p.attributes)) if (k !== "position" && k !== "normal") p.deleteAttribute(k);
    return p;
  }));
  const g = mergeVertices(merged, 1e-5);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/** The six shapes, by chess.js's letters. Made once; every piece of a kind shares its geometry. */
export function makePieceGeometries() {
  const pawn = lathe(pawnProfile());
  const rook = [lathe(rookProfile()), ...battlements()];
  const knight = [knightBase(), knightHead()];
  const bishopBody = flat(lathe(bishopProfile(), 96));
  const bishop = cutMitre(mergeVertices(bishopBody, 1e-5));
  const queen = [lathe(queenProfile()), ...crownPoints(0.205, 0.95, 8, 0.028)];
  const king = [lathe(kingProfile()), kingCross()];
  // Lathe normals are smooth; merged parts keep their own. The felt under each piece is the page's job.
  const geos = {
    p: finish([pawn]),
    r: finish(rook),
    n: finish(knight),
    b: finish([bishop]),
    q: finish(queen),
    k: finish(king),
  };
  for (const g of Object.values(geos)) {
    g.scale(SCALE, SCALE, SCALE);
    g.computeBoundingBox();
    g.computeBoundingSphere();
  }
  return geos;
}

/** Every shape is drawn at this size over its profile numbers, so the king's foot fills about 78% of a square. */
const SCALE = 1.08;
const sized = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +(v * SCALE).toFixed(3)]));
/** The felt pad under every piece (one geometry), radius by kind. */
export const FOOT = sized({ p: 0.29, r: 0.33, n: 0.33, b: 0.31, q: 0.35, k: 0.36 });
/** Height of each kind, for lifting and for the camera. */
export const HEIGHT = sized({ p: 0.68, r: 0.83, n: 0.9, b: 0.95, q: 1.08, k: 1.27 });
