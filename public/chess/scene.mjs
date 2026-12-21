// The 3D board for the wall's chess (David, 2026-12-20): a lit wooden board on a table, Staunton pieces that cast
// shadows, highlights on the squares, pieces sliding with eased movement and captured pieces carried off to the
// table beside the board. It draws only while something moves (a still board costs the Pi's GPU nothing).
//
// The page tells it what should stand where (sync); it works out which pieces move, which go to the captured rows
// and which appear (a promotion), and animates that. It answers "which square is under this point" for touch.
import * as THREE from "three";
import { RoomEnvironment } from "./vendor/RoomEnvironment.js";
import { makePieceGeometries, FOOT, HEIGHT } from "./pieces.mjs";
import { boardTop, frameSide, tableTop, glow, ring, BOARDS } from "./textures.mjs";

export const FRAME = 0.62; // the frame's width round the squares, in squares
const TOP = 8 + 2 * FRAME;
const THICK = 0.34;
const FILES = "abcdefgh";

export const FINISHES = {
  boxwood: {
    w: { color: 0xeedfbf, roughness: 0.34, clearcoat: 0.55, clearcoatRoughness: 0.22 },
    b: { color: 0x1d1917, roughness: 0.3, clearcoat: 0.8, clearcoatRoughness: 0.18 },
  },
  ivory: {
    w: { color: 0xf5efe4, roughness: 0.24, clearcoat: 0.7, clearcoatRoughness: 0.15 },
    b: { color: 0x4b2216, roughness: 0.3, clearcoat: 0.75, clearcoatRoughness: 0.2 },
  },
};

export function squareToXZ(sq) {
  const f = FILES.indexOf(sq[0]);
  const r = Number(sq[1]) - 1;
  return [f - 3.5, 3.5 - r];
}
export function xzToSquare(x, z) {
  const f = Math.floor(x + 4);
  const r = Math.floor(4 - z);
  if (f < 0 || f > 7 || r < 0 || r > 7) return null;
  return FILES[f] + (r + 1);
}

const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t) => 1 - Math.pow(1 - t, 3);

/** Where the n-th piece taken by `side` waits beside the board (side "w": Black's pieces White took). */
/**
 * Where the `n`th piece a side has taken stands: in a row on the table along that player's own edge of the board
 * (White's in front of White, Black's beyond Black), so the panels at the sides never hide them. Fifteen fit.
 */
function trayPlace(side, n) {
  const x = -3.5 + n * 0.5;
  const z = TOP / 2 + TRAY_GAP;
  return side === "w" ? new THREE.Vector3(x, 0, z) : new THREE.Vector3(-x, 0, -z);
}
const TRAY_GAP = 0.5;

export class BoardScene {
  /**
   * `canvas` is drawn into; `opts` are { board, finish, quality } ("walnut" | "rosewood", "boxwood" | "ivory",
   * "best" | "fast").
   */
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.opts = { board: "walnut", finish: "boxwood", quality: "best", ...opts };
    const fast = this.opts.quality === "fast";
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: !fast, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(fast ? 1 : Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1e1712);
    this.scene.fog = new THREE.Fog(0x1e1712, 26, 48);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(34, 1, 0.5, 120);
    this.view = { azimuth: 0, elevation: 54, distance: 16 };
    this.viewTo = null;

    this.addLights(fast);
    this.geos = makePieceGeometries();
    this.feltGeo = new THREE.CylinderGeometry(1, 1, 0.012, 40);
    this.feltMat = new THREE.MeshStandardMaterial({ color: 0x1f3a26, roughness: 1 });
    this.materials = {};
    this.setFinish(this.opts.finish, false);
    this.buildBoard();
    this.buildMarks();

    this.objects = []; // { mesh, type, color, key }
    this.tweens = [];
    this.lifted = null;
    this.raycaster = new THREE.Raycaster();
    this.plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.frame = 0;
    this.gap = { x: 0.6, y: 0.94 };
    this.resize();
  }

  addLights(fast) {
    const hemi = new THREE.HemisphereLight(0xfff3df, 0x3b2a1e, 0.55);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight(0xfff1dc, 2.3);
    key.position.set(-6.5, 15, 8);
    key.castShadow = true;
    const size = fast ? 1024 : 2048;
    key.shadow.mapSize.set(size, size);
    const s = key.shadow.camera;
    s.left = -9; s.right = 9; s.top = 9; s.bottom = -9; s.near = 4; s.far = 40;
    key.shadow.bias = -0.0005;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = 3;
    this.scene.add(key);
    // A soft fill from the other side so the shadow side of a piece is not black.
    const fill = new THREE.DirectionalLight(0xdfe8ff, 0.45);
    fill.position.set(8, 9, -6);
    this.scene.add(fill);
  }

  setFinish(name, redraw = true) {
    const f = FINISHES[name] || FINISHES.boxwood;
    for (const c of ["w", "b"]) {
      if (this.materials[c]) this.materials[c].setValues(f[c]);
      else this.materials[c] = new THREE.MeshPhysicalMaterial({ ...f[c] });
    }
    this.opts.finish = name;
    if (redraw) this.invalidate();
  }

  buildBoard() {
    const look = this.opts.board;
    this.boardGroup?.removeFromParent();
    const g = new THREE.Group();
    const topTex = boardTop(look, 2048, 8 / TOP);
    const top = new THREE.Mesh(
      new THREE.PlaneGeometry(TOP, TOP),
      new THREE.MeshPhysicalMaterial({ map: topTex, roughness: 0.42, clearcoat: 0.45, clearcoatRoughness: 0.28 }),
    );
    top.rotation.x = -Math.PI / 2;
    top.receiveShadow = true;
    g.add(top);
    const side = new THREE.MeshPhysicalMaterial({ map: frameSide(look), roughness: 0.38, clearcoat: 0.5 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(TOP, THICK, TOP), side);
    body.position.y = -THICK / 2 - 0.002;
    body.castShadow = true;
    body.receiveShadow = true;
    g.add(body);
    const table = new THREE.Mesh(
      new THREE.PlaneGeometry(80, 80),
      new THREE.MeshStandardMaterial({ map: tableTop(look), roughness: 0.62, color: 0xb0a090 }),
    );
    table.rotation.x = -Math.PI / 2;
    table.position.y = -THICK;
    table.receiveShadow = true;
    g.add(table);
    this.scene.add(g);
    this.boardGroup = g;
    this.boardTopMesh = top;
    this.scene.background.set(BOARDS[look] ? 0x1e1712 : 0x1e1712);
  }

  setBoardLook(look) {
    if (look === this.opts.board) return;
    this.opts.board = look;
    this.buildBoard();
    this.invalidate();
  }

  buildMarks() {
    const flat = (color, opacity, map = null) =>
      new THREE.MeshBasicMaterial({ color, opacity, transparent: true, depthWrite: false, toneMapped: false, map, polygonOffset: true, polygonOffsetFactor: -2 });
    const sqGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const make = (mat, geo = sqGeo) => {
      const m = new THREE.Mesh(geo, mat);
      m.visible = false;
      m.renderOrder = 2;
      this.scene.add(m);
      return m;
    };
    this.marks = {
      lastFrom: make(flat(0x8fc1ec, 0.42)),
      lastTo: make(flat(0x8fc1ec, 0.55)),
      selected: make(flat(0x4f9be3, 0.6)),
      touch: make(flat(0xffffff, 0.25)),
      hover: make(flat(0x4f9be3, 0.35)),
      check: make(flat(0xe0322a, 0.85, glow()), new THREE.PlaneGeometry(1.5, 1.5).rotateX(-Math.PI / 2)),
    };
    this.dotGeo = new THREE.CircleGeometry(0.15, 28).rotateX(-Math.PI / 2);
    this.ringGeo = new THREE.PlaneGeometry(0.98, 0.98).rotateX(-Math.PI / 2);
    this.dotMat = flat(0x18324d, 0.42);
    this.ringMat = flat(0x18324d, 0.5, ring());
    this.targets = [];
  }

  placeMark(mark, sq, y = 0.004) {
    if (!sq) {
      mark.visible = false;
      return;
    }
    const [x, z] = squareToXZ(sq);
    mark.position.set(x, y, z);
    mark.visible = true;
  }

  /**
   * The squares' marks: { lastMove: {from, to} | null, selected: sq | null, targets: [{to, capture}], check: sq |
   * null }.
   */
  setMarks({ lastMove = null, selected = null, targets = [], check = null, hover = null } = {}) {
    this.placeMark(this.marks.lastFrom, lastMove && lastMove.from, 0.003);
    this.placeMark(this.marks.lastTo, lastMove && lastMove.to, 0.003);
    this.placeMark(this.marks.selected, selected, 0.005);
    this.placeMark(this.marks.check, check, 0.006);
    this.placeMark(this.marks.hover, hover, 0.006);
    for (const t of this.targets) t.removeFromParent();
    this.targets = targets.map((t) => {
      const m = new THREE.Mesh(t.capture ? this.ringGeo : this.dotGeo, t.capture ? this.ringMat : this.dotMat);
      const [x, z] = squareToXZ(t.to);
      m.position.set(x, 0.007, z);
      m.renderOrder = 3;
      this.scene.add(m);
      return m;
    });
    this.invalidate();
  }

  /** A brief light flash on the square a finger touched. */
  flash(sq) {
    if (!sq) return;
    this.placeMark(this.marks.touch, sq, 0.006);
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => {
      this.marks.touch.visible = false;
      this.invalidate();
    }, 160);
    this.invalidate();
  }

  newPiece(type, color) {
    const mesh = new THREE.Mesh(this.geos[type], this.materials[color]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const felt = new THREE.Mesh(this.feltGeo, this.feltMat);
    felt.scale.set(FOOT[type] * 0.96, 1, FOOT[type] * 0.96);
    felt.position.y = 0.002;
    mesh.add(felt);
    // Knights look across the board at the other side.
    // Knights stand three-quarters on, looking across the board, so both players see the carved profile.
    mesh.rotation.y = type === "n" ? (color === "w" ? Math.PI * 0.82 : -Math.PI * 0.18) : (color === "w" ? 0 : Math.PI);
    mesh.userData.piece = true;
    this.scene.add(mesh);
    return mesh;
  }

  /**
   * Make the scene show `target`: { board: [{ sq, type, color }], trays: { w: [types], b: [types] } }. With
   * `animate`, pieces slide (`ms` each), taken pieces are carried to the rows beside the board and a promoted
   * piece rises where the pawn went. Returns a promise for the end of the animation.
   */
  sync(target, { animate = true, ms = 220 } = {}) {
    this.finishTweens();
    this.lifted = null;
    const want = [];
    for (const p of target.board) {
      const [x, z] = squareToXZ(p.sq);
      want.push({ key: "sq:" + p.sq, type: p.type, color: p.color, pos: new THREE.Vector3(x, 0, z), scale: 1, tray: false });
    }
    for (const side of ["w", "b"]) {
      (target.trays?.[side] || []).forEach((type, i) => {
        want.push({ key: `tray:${side}:${i}`, type, color: side === "w" ? "b" : "w", pos: trayPlace(side, i), scale: 0.72, tray: true });
      });
    }
    const free = new Set(this.objects);
    const placed = [];
    const open = [];
    for (const w of want) {
      const same = this.objects.find((o) => free.has(o) && o.key === w.key && o.type === w.type && o.color === w.color);
      if (same) {
        free.delete(same);
        placed.push([same, w]);
      } else open.push(w);
    }
    // The rest: the nearest piece of the same kind and colour. Board squares first, so a move is matched before a
    // capture is sent to the rows.
    open.sort((a, b) => Number(a.tray) - Number(b.tray));
    const fresh = [];
    for (const w of open) {
      let best = null;
      let bestD = Infinity;
      for (const o of free) {
        if (o.type !== w.type || o.color !== w.color) continue;
        const d = o.mesh.position.distanceToSquared(w.pos) + (o.key.startsWith("tray") !== w.tray ? 0.5 : 0);
        if (d < bestD) {
          bestD = d;
          best = o;
        }
      }
      if (best) {
        free.delete(best);
        placed.push([best, w]);
      } else fresh.push(w);
    }
    const now = performance.now();
    let longest = 0;
    const movers = placed.filter(([o, w]) => o.mesh.position.distanceToSquared(w.pos) > 1e-6 || Math.abs(o.mesh.scale.x - w.scale) > 1e-3);
    for (const [o, w] of placed) o.key = w.key;
    // Castling: the rook follows the king a moment later.
    const kingMoves = new Set(movers.filter(([o, w]) => o.type === "k" && !w.tray).map(([o]) => o.color));
    for (const [o, w] of movers) {
      if (!animate) {
        o.mesh.position.copy(w.pos);
        o.mesh.scale.setScalar(w.scale);
        continue;
      }
      const toTray = w.tray && !o.wasTray;
      const dist = o.mesh.position.distanceTo(w.pos);
      const dur = toTray ? ms * 2.2 : Math.max(ms, Math.min(ms * 1.6, ms * (0.7 + dist * 0.12)));
      const delay = toTray ? ms * 0.55 : o.type === "r" && kingMoves.has(o.color) ? ms * 0.3 : 0;
      const lift = toTray ? 1.1 : o.type === "n" ? 0.55 : 0.06;
      this.tween(o.mesh, { to: w.pos, scale: w.scale, dur, delay, lift, at: now });
      longest = Math.max(longest, delay + dur);
    }
    for (const o of this.objects) o.wasTray = o.key.startsWith("tray");
    // Pieces with no place left (a pawn that promoted): shrink away where they stand.
    for (const o of free) {
      this.objects.splice(this.objects.indexOf(o), 1);
      const mesh = o.mesh;
      if (!animate) {
        mesh.removeFromParent();
        continue;
      }
      this.tween(mesh, { to: mesh.position.clone(), scale: 0.001, dur: ms * 0.8, delay: ms * 0.6, lift: 0, at: now, done: () => mesh.removeFromParent() });
      longest = Math.max(longest, ms * 1.4);
    }
    // New pieces (a promotion, or a fresh board): rise into place.
    for (const w of fresh) {
      const mesh = this.newPiece(w.type, w.color);
      const o = { mesh, type: w.type, color: w.color, key: w.key, wasTray: w.tray };
      this.objects.push(o);
      mesh.position.copy(w.pos);
      if (!animate) {
        mesh.scale.setScalar(w.scale);
        continue;
      }
      mesh.scale.setScalar(0.001);
      const delay = this.objects.length > fresh.length ? ms * 0.9 : 0;
      this.tween(mesh, { to: w.pos, scale: w.scale, dur: ms * 1.3, delay, lift: 0, at: now, grow: true });
      longest = Math.max(longest, delay + ms * 1.3);
    }
    this.invalidate();
    return new Promise((resolve) => setTimeout(resolve, animate ? longest + 20 : 0));
  }

  tween(mesh, { to, scale, dur, delay = 0, lift = 0, at, done = null, grow = false }) {
    this.tweens = this.tweens.filter((t) => t.mesh !== mesh);
    this.tweens.push({ mesh, from: mesh.position.clone(), to: to.clone(), s0: mesh.scale.x, s1: scale, t0: at + delay, dur: Math.max(1, dur), lift, done, grow });
  }

  finishTweens() {
    for (const t of this.tweens) {
      t.mesh.position.copy(t.to);
      t.mesh.scale.setScalar(t.s1);
      if (t.done) t.done();
    }
    this.tweens = [];
  }

  /** The piece on `sq`, lifted a little to show it is picked up (or put down with null). */
  lift(sq) {
    if (this.lifted && this.lifted.key !== "sq:" + sq) {
      const o = this.lifted;
      const [x, z] = squareToXZ(o.key.slice(3));
      this.tween(o.mesh, { to: new THREE.Vector3(x, 0, z), scale: 1, dur: 120, at: performance.now() });
      this.lifted = null;
    }
    if (!sq) {
      this.invalidate();
      return;
    }
    const o = this.objects.find((p) => p.key === "sq:" + sq);
    if (!o) return;
    const [x, z] = squareToXZ(sq);
    this.tween(o.mesh, { to: new THREE.Vector3(x, 0.16, z), scale: 1, dur: 120, at: performance.now() });
    this.lifted = o;
    this.invalidate();
  }

  /** While a finger drags the piece from `sq`, it follows the point (x, z) on the board, held above it. */
  drag(sq, point) {
    const o = this.objects.find((p) => p.key === "sq:" + sq);
    if (!o || !point) return;
    this.tweens = this.tweens.filter((t) => t.mesh !== o.mesh);
    o.mesh.position.set(point.x, 0.45, point.z);
    this.lifted = o;
    this.invalidate();
  }

  /** Put a dragged or lifted piece back on its square. */
  drop(sq) {
    const o = this.objects.find((p) => p.key === "sq:" + sq);
    if (!o) return;
    const [x, z] = squareToXZ(sq);
    this.tween(o.mesh, { to: new THREE.Vector3(x, 0, z), scale: 1, dur: 140, at: performance.now() });
    if (this.lifted === o) this.lifted = null;
    this.invalidate();
  }

  // ---- The camera ----

  /** Where the board may sit on the canvas: the share of the width and height left by the side panels. */
  setGap(x, y = 0.94) {
    this.gap = { x, y };
    this.fit();
  }

  /** Standard (from a seat at the table) or top (looking down). Animated. */
  setView({ azimuth = this.view.azimuth, elevation = this.view.elevation } = {}, animate = true) {
    const to = { azimuth, elevation };
    if (!animate) {
      Object.assign(this.view, to);
      this.fit();
      return;
    }
    this.viewTo = { from: { azimuth: this.view.azimuth, elevation: this.view.elevation }, to, t0: performance.now(), dur: 650 };
    this.invalidate();
  }

  /** Turn the camera by a finger's drag on the table: dx, dy in pixels. */
  orbit(dx, dy) {
    this.viewTo = null;
    this.view.azimuth -= dx * 0.006;
    this.view.elevation = Math.max(28, Math.min(88, this.view.elevation + dy * 0.18));
    this.fit();
  }

  placeCamera(distance = this.view.distance) {
    const el = (this.view.elevation * Math.PI) / 180;
    const az = this.view.azimuth;
    this.camera.position.set(Math.sin(az) * Math.cos(el) * distance, Math.sin(el) * distance, Math.cos(az) * Math.cos(el) * distance);
    this.camera.lookAt(0, 0.2, 0);
    this.camera.updateMatrixWorld();
  }

  /** Move the camera in or out until the board and its pieces just fit the gap between the panels. */
  fit() {
    const h = TOP / 2;
    const pts = [];
    for (const [x, z] of [[-h, -h], [h, -h], [-h, h], [h, h]]) {
      pts.push(new THREE.Vector3(x, -THICK, z), new THREE.Vector3(x * 0.9, 1.25, z * 0.9));
    }
    // The rows of taken pieces along the near and far edges, and the tops of their tallest pieces.
    for (const z of [-(h + TRAY_GAP), h + TRAY_GAP]) for (const x of [-3.7, 3.7]) pts.push(new THREE.Vector3(x, 0.75, z + Math.sign(z) * 0.25));
    let lo = 6, hi = 80;
    for (let i = 0; i < 26; i++) {
      const d = (lo + hi) / 2;
      this.placeCamera(d);
      const ok = pts.every((p) => {
        const v = p.clone().project(this.camera);
        return Math.abs(v.x) <= this.gap.x && Math.abs(v.y) <= this.gap.y && v.z < 1;
      });
      if (ok) hi = d;
      else lo = d;
    }
    this.view.distance = hi;
    this.placeCamera(hi);
    this.invalidate();
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width));
    const h = Math.max(1, Math.round(r.height));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.fit();
  }

  // ---- Touch: what is under a point ----

  ray(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster;
  }

  /** The point on the board's surface under (clientX, clientY), or null. */
  boardPoint(clientX, clientY) {
    const p = new THREE.Vector3();
    return this.ray(clientX, clientY).ray.intersectPlane(this.plane, p) ? p : null;
  }

  /**
   * The square under a touch: a piece hit by the ray counts for its square (a tall piece covers the square behind
   * it), else the square under the point. Null off the board.
   */
  squareAt(clientX, clientY, { pieces = true } = {}) {
    const ray = this.ray(clientX, clientY);
    if (pieces) {
      const meshes = this.objects.filter((o) => o.key.startsWith("sq:")).map((o) => o.mesh);
      const hit = ray.intersectObjects(meshes, false)[0];
      if (hit) {
        const o = this.objects.find((p) => p.mesh === hit.object);
        if (o) return o.key.slice(3);
      }
    }
    const p = new THREE.Vector3();
    if (!ray.ray.intersectPlane(this.plane, p)) return null;
    return xzToSquare(p.x, p.z);
  }

  /** Where a square shows on the screen (for tests and for placing things over the board). */
  screenOf(sq, y = 0) {
    const [x, z] = squareToXZ(sq);
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    const r = this.canvas.getBoundingClientRect();
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  }

  // ---- Drawing ----

  invalidate() {
    if (this.frame) return;
    this.frame = requestAnimationFrame((t) => this.draw(t));
  }

  draw(now = performance.now()) {
    this.frame = 0;
    let busy = false;
    if (this.viewTo) {
      const v = this.viewTo;
      const k = Math.min(1, (now - v.t0) / v.dur);
      const e = easeInOut(k);
      // The short way round.
      let da = v.to.azimuth - v.from.azimuth;
      da = Math.atan2(Math.sin(da), Math.cos(da));
      this.view.azimuth = v.from.azimuth + da * e;
      this.view.elevation = v.from.elevation + (v.to.elevation - v.from.elevation) * e;
      this.fit();
      if (k >= 1) this.viewTo = null;
      else busy = true;
    }
    const keep = [];
    for (const t of this.tweens) {
      const k = Math.max(0, Math.min(1, (now - t.t0) / t.dur));
      if (now < t.t0) {
        keep.push(t);
        busy = true;
        continue;
      }
      const e = t.grow ? easeOut(k) : easeInOut(k);
      t.mesh.position.lerpVectors(t.from, t.to, e);
      t.mesh.position.y += 4 * t.lift * e * (1 - e);
      t.mesh.scale.setScalar(t.s0 + (t.s1 - t.s0) * e);
      if (k < 1) {
        keep.push(t);
        busy = true;
      } else if (t.done) t.done();
    }
    this.tweens = keep;
    this.renderer.render(this.scene, this.camera);
    if (busy) this.invalidate();
  }

  /**
   * Small pictures of each piece, drawn by the same renderer (for the captured lists, the promotion choice and the
   * colour pickers): { w: { p: dataURL, ... }, b: {...} }.
   */
  portraits(size = 160) {
    const scene = new THREE.Scene();
    scene.environment = this.scene.environment;
    scene.environmentIntensity = 0.8;
    scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(-3, 6, 5);
    scene.add(key);
    const cam = new THREE.PerspectiveCamera(26, 1, 0.1, 50);
    const target = new THREE.WebGLRenderTarget(size, size, { samples: 4 });
    target.texture.colorSpace = THREE.SRGBColorSpace;
    const pixels = new Uint8Array(size * size * 4);
    const cv = document.createElement("canvas");
    cv.width = cv.height = size;
    const ctx = cv.getContext("2d");
    const out = { w: {}, b: {} };
    for (const color of ["w", "b"]) {
      for (const type of ["k", "q", "r", "b", "n", "p"]) {
        const mesh = new THREE.Mesh(this.geos[type], this.materials[color]);
        mesh.rotation.y = type === "n" ? Math.PI / 2 : 0.4;
        scene.add(mesh);
        const hgt = HEIGHT[type];
        cam.position.set(0, hgt * 0.62, 4.2);
        cam.lookAt(0, hgt * 0.5 - 0.02, 0);
        cam.zoom = 1.05 / Math.max(0.68, hgt);
        cam.updateProjectionMatrix();
        this.renderer.setRenderTarget(target);
        this.renderer.setClearColor(0x000000, 0);
        this.renderer.clear();
        this.renderer.render(scene, cam);
        this.renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
        const img = ctx.createImageData(size, size);
        for (let y = 0; y < size; y++) img.data.set(pixels.subarray((size - 1 - y) * size * 4, (size - y) * size * 4), y * size * 4);
        ctx.clearRect(0, 0, size, size);
        ctx.putImageData(img, 0, 0);
        out[color][type] = cv.toDataURL("image/png");
        mesh.removeFromParent();
      }
    }
    this.renderer.setRenderTarget(null);
    this.renderer.setClearColor(0x000000, 1);
    target.dispose();
    this.invalidate();
    return out;
  }

  dispose() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.renderer.dispose();
  }
}
