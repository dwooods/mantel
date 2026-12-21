// Chess on the wall (David, 2026-12-20): the page's wiring. Screens (Home, New game, Saved games, Players,
// Settings), the game itself (touch, moves, the computer, undo and redo, looking back), and saving to the Pi after
// every move. The rules are game.mjs, the board scene.mjs, the computer engine.mjs, the HTML ui.mjs.
//
// It runs in a frame over the wall's main area. The wall sends it the family (names and colours), the text size
// and the volume; it tells the wall when it is touched (so the wall is not "left alone") and when Close is tapped.
import { ChessGame, parseUci, savedFields } from "./game.mjs";
import { BoardScene } from "./scene.mjs";
import { workerEngine, LEVELS, computerTakesDraw } from "./engine.mjs";
import * as UI from "./ui.mjs";
import * as Sound from "./sound.mjs";

const $ = (id) => document.getElementById(id);
const SPEED = { off: 0, fast: 150, normal: 220, slow: 340 };
const ENGINE_URL = "/chess/vendor/stockfish-19-lite-single.js";

const S = {
  screen: "loading",
  dialog: null, // over the game: { kind: "confirm" | "promotion" | "typing" | "export", ... }
  people: [],
  guests: [],
  prefs: {},
  settings: { sound: true, board: "walnut", finish: "boxwood", orientation: "player", camera: "standard", speed: "normal", quality: "best", defaultLevel: "medium", defaultPlayers: "last" },
  last: null,
  games: [],
  setup: null,
  savedPage: 0,
  guestPage: 0,
  settingsFrom: "home",
  // The open game.
  rec: null, // { id, name, type, level, white, black, createdAt }
  game: null,
  viewPly: 0,
  movePage: null,
  selected: null,
  targets: [],
  thinking: false,
  token: 0,
  flipped: false,
  viewTop: false,
  saveNote: "",
  standalone: true,
};

let scene = null;
let engine = null;
let portraits = null;

// ---- The wall ----

function tellWall(act) {
  if (window.parent && window.parent !== window) window.parent.postMessage({ type: "mantel-chess", act }, location.origin);
}
let lastTouchSent = 0;
document.addEventListener("pointerdown", () => {
  if (Date.now() - lastTouchSent > 2000) {
    lastTouchSent = Date.now();
    tellWall("touch");
  }
}, true);

window.addEventListener("message", (e) => {
  if (e.origin !== location.origin || !e.data || e.data.type !== "mantel-chess-init") return;
  S.standalone = false;
  if (Array.isArray(e.data.people)) S.people = cleanPeople(e.data.people);
  if (typeof e.data.ts === "number") document.documentElement.style.setProperty("--ts", String(e.data.ts));
  if (typeof e.data.volume === "number") Sound.setLevel(e.data.volume);
  draw();
});

function cleanPeople(list) {
  const out = [];
  for (const p of list) {
    const name = p && typeof p.label === "string" ? p.label.trim() : "";
    if (!name || name.length > 40 || out.some((o) => o.name === name)) continue;
    out.push({ name, color: typeof p.color === "string" && /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : null });
  }
  return out;
}

/** Opened on its own (not from the wall): read the family from the wall's server. */
async function peopleFromServer() {
  try {
    const r = await fetch("/api/week").then((x) => x.json());
    const items = r && r.data && r.data.profiles && Array.isArray(r.data.profiles.items) ? r.data.profiles.items : [];
    if (S.standalone) {
      S.people = cleanPeople(items);
      draw();
    }
  } catch {
    // No family: guests can still play.
  }
}

// ---- The Pi ----

async function api(op, body) {
  const r = await fetch("/api/chess", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op, ...body }) });
  try {
    return await r.json();
  } catch {
    return { ok: false, reason: "not_saved" };
  }
}

async function loadOverview() {
  try {
    const r = await fetch("/api/chess").then((x) => x.json());
    if (r && r.ok) {
      S.guests = r.guests;
      S.prefs = r.prefs;
      S.settings = { ...S.settings, ...r.settings };
      S.last = r.last;
      S.games = r.games;
      return true;
    }
  } catch {
    // Shown below.
  }
  return false;
}

// ---- Who can play ----

function roster() {
  const fam = S.people.map((p) => ({ kind: "person", name: p.name, color: p.color }));
  const guests = S.guests.map((g) => ({ kind: "guest", name: g.name, color: UI.guestColor(g.name) }));
  return [...fam, ...guests, { kind: "guest", name: UI.GUEST, color: "#6b7280" }];
}
function prefOf(p) {
  if (!p) return null;
  if (p.kind === "person") return S.prefs[p.name] || null;
  const g = S.guests.find((x) => x.name === p.name);
  return g ? g.color : null;
}
function findPlayer(p) {
  return p ? roster().find((r) => UI.samePlayer(r, p)) || null : null;
}
function namesOf(rec) {
  return { w: UI.playerLabel(rec.white, rec.level), b: UI.playerLabel(rec.black, rec.level) };
}
function humanColor() {
  if (!S.rec || S.rec.type !== "computer") return null;
  return S.rec.white.kind === "computer" ? "b" : "w";
}
function isComputerTurn() {
  return !!S.game && S.rec.type === "computer" && S.game.turn() !== humanColor() && !S.game.isOver();
}

// ---- Drawing the page ----

function draw() {
  const screen = $("screen");
  const title = $("title");
  $("loading").hidden = S.screen !== "loading";
  let html = "";
  if (S.screen === "home") {
    const cont = S.games.find((g) => g.status === "playing");
    html = UI.renderHome(cont ? { name: cont.name } : null);
    title.innerHTML = "";
  } else if (S.screen === "new") {
    html = UI.renderNewGame(S.setup, roster());
    title.textContent = "";
  } else if (S.screen === "saved") {
    html = UI.renderSaved(S.games, S.savedPage, new Date(), S.saveNote);
    title.textContent = "";
  } else if (S.screen === "players") {
    html = UI.renderPlayers(S.people, S.guests, S.prefs, S.guestPage);
  } else if (S.screen === "settings") {
    html = UI.renderSettings(S.settings);
  } else if (S.screen === "game" && S.game) {
    html = UI.renderGame(gameModel());
    title.innerHTML = `${UI.esc(S.rec.name)}<small>${S.rec.type === "computer" ? "Against the computer" : "Two players"}</small>`;
  }
  if (S.dialog) html += dialogHtml();
  screen.innerHTML = html;
  drawBanner();
  layoutBoard();
}

function dialogHtml() {
  const d = S.dialog;
  if (d.kind === "confirm") return UI.renderConfirm(d);
  if (d.kind === "promotion") return UI.renderPromotion(S.game.turn(), portraits);
  if (d.kind === "typing") return UI.renderTyping(d);
  if (d.kind === "export") return UI.renderExport(d.pgn, d.fen);
  return "";
}

function gameModel() {
  const g = S.game;
  const plies = g.plies();
  const o = g.outcome();
  const pos = S.viewPly === plies ? g.chess : g.positionAt(S.viewPly);
  return {
    white: S.rec.white, black: S.rec.black, level: S.rec.level, roster: roster(), turn: pos.turn(), thinking: S.thinking,
    check: pos.inCheck(), over: !!o && S.viewPly === plies, outcome: o, names: namesOf(S.rec), captured: g.captured(S.viewPly),
    material: g.material(S.viewPly), top: bottomColor() === "w" ? "b" : "w", sans: g.sans(), viewPly: S.viewPly, plies,
    canUndo: g.canUndo() && S.viewPly === plies, canRedo: g.canRedo() && S.viewPly === plies && !S.thinking, viewTop: S.viewTop,
    portraits, movePage: S.movePage, rowsPer: movesRows(),
  };
}

/** How many move pairs fit in the moves card (it never scrolls). */
function movesRows() {
  const h = window.innerHeight;
  const em = parseFloat(getComputedStyle(document.body).fontSize) || 20;
  if (h > window.innerWidth) return 4; // portrait: the moves card is one band high
  return Math.max(4, Math.floor((h - 5 * em - 1.2 * em - 16 * em) / (2.35 * em)));
}

function drawBanner() {
  const b = $("banner");
  if (S.screen !== "game" || !S.game || S.dialog) {
    b.hidden = true;
    return;
  }
  const o = S.game.outcome();
  const live = S.viewPly === S.game.plies();
  if (o && live && !S.bannerClosed) {
    b.className = "over";
    b.innerHTML = `<span>${UI.esc(gameOverWords(o))}</span><button type="button" class="btn" data-act="new">New game</button><button type="button" class="btn" data-act="banner-close">Look at the board</button>`;
    b.hidden = false;
  } else if (!live) {
    b.className = "";
    b.innerHTML = `<span>Looking back. Moves are made from the latest position.</span><button type="button" class="btn btn-primary" data-review="end">Back to now</button>`;
    b.hidden = false;
  } else if (S.game.inCheck() && !o) {
    b.className = "check";
    b.innerHTML = `<span>Check</span>`;
    b.hidden = false;
  } else if (S.engineFailed) {
    b.className = "check";
    b.innerHTML = `<span>The computer couldn't start. Undo or start a two-player game.</span>`;
    b.hidden = false;
  } else b.hidden = true;
}

function gameOverWords(o) {
  const names = namesOf(S.rec);
  const words = { checkmate: "Checkmate", resigned: "Resigned" }[o.reason];
  if (o.winner) return `${words ? words + ". " : ""}${names[o.winner]} wins.`;
  return { agreed: "Draw agreed.", stalemate: "Stalemate. It's a draw.", insufficient: "Draw: neither side can checkmate.", threefold: "Draw by threefold repetition.", fifty: "Draw by the fifty-move rule." }[o.reason] || "Draw.";
}

// ---- The board ----

function bottomColor() {
  let c = "w";
  const o = S.settings.orientation;
  const comp = S.rec && S.rec.type === "computer";
  if (S.screen === "game" && S.game) {
    if (o === "player" && comp) c = humanColor();
    else if (o === "turn") c = comp ? humanColor() : S.game.turn();
  }
  return S.flipped ? (c === "w" ? "b" : "w") : c;
}

function aimCamera(animate = true) {
  if (!scene) return;
  scene.setView({ azimuth: bottomColor() === "w" ? 0 : Math.PI, elevation: S.viewTop ? 86 : 54 }, animate);
}

function layoutBoard() {
  if (!scene) return;
  const w = window.innerWidth;
  const em = parseFloat(getComputedStyle(document.body).fontSize) || 20;
  const h = window.innerHeight;
  if (S.screen === "game" && h > w) {
    // Portrait: a band of panels above and below (chess.css, --band 17.6em), the board centred between them.
    const band = 5 * em + 17.6 * em + 0.8 * em;
    scene.setGap(0.96, Math.max(0.3, (h / 2 - band) / (h / 2)));
  } else if (S.screen === "game") {
    const side = 20 * em + 1.2 * em + 1.2 * em;
    scene.setGap(Math.max(0.3, (w - 2 * side) / w - 0.02), 1 - (5.2 * em) / h);
  } else scene.setGap(0.7, 0.8);
}

function boardTarget(ply) {
  const pos = ply === S.game.plies() ? S.game.chess : S.game.positionAt(ply);
  const board = [];
  for (const row of pos.board()) for (const sq of row) if (sq) board.push({ sq: sq.square, type: sq.type, color: sq.color });
  return { board, trays: S.game.captured(ply) };
}

function lastMoveAt(ply) {
  if (ply <= 0) return null;
  const m = S.game.history()[ply - 1];
  return m ? { from: m.from, to: m.to } : null;
}

function kingInCheck(ply) {
  const pos = ply === S.game.plies() ? S.game.chess : S.game.positionAt(ply);
  if (!pos.inCheck()) return null;
  for (const row of pos.board()) for (const sq of row) if (sq && sq.type === "k" && sq.color === pos.turn()) return sq.square;
  return null;
}

function showMarks() {
  if (!scene || !S.game) return;
  scene.setMarks({ lastMove: lastMoveAt(S.viewPly), selected: S.selected, targets: S.targets, check: kingInCheck(S.viewPly) });
}

async function showPly(animate = true) {
  const ms = SPEED[S.settings.speed] ?? 220;
  S.selected = null;
  S.targets = [];
  showMarks();
  await scene.sync(boardTarget(S.viewPly), { animate: animate && ms > 0, ms: ms || 1 });
}

// ---- Touch on the board ----

let touch = null;

function canTouchPieces() {
  return S.screen === "game" && S.game && !S.dialog && !S.thinking && !S.busy && S.viewPly === S.game.plies() && !S.game.isOver() && !isComputerTurn();
}

function pieceAt(sq) {
  return sq ? S.game.chess.get(sq) : null;
}

function select(sq) {
  S.selected = sq;
  S.targets = sq ? S.game.movesFrom(sq).filter((m, i, all) => all.findIndex((x) => x.to === m.to) === i).map((m) => ({ to: m.to, capture: !!m.captured })) : [];
  scene.lift(sq);
  showMarks();
  if (sq) Sound.play("select");
}

function onDown(e) {
  if (S.screen !== "game" || S.dialog) return;
  $("board").setPointerCapture(e.pointerId);
  const sq = scene.squareAt(e.clientX, e.clientY);
  touch = { id: e.pointerId, x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, sq, mode: "tap" };
  if (sq === null) {
    touch.mode = "orbit";
    return;
  }
  scene.flash(sq);
  const p = pieceAt(sq);
  if (canTouchPieces() && p && p.color === S.game.turn()) touch.piece = sq;
}

function onMove(e) {
  if (!touch || e.pointerId !== touch.id) return;
  const dx = e.clientX - touch.lx, dy = e.clientY - touch.ly;
  touch.lx = e.clientX;
  touch.ly = e.clientY;
  if (touch.mode === "orbit") {
    scene.orbit(dx, dy);
    return;
  }
  const far = Math.hypot(e.clientX - touch.x, e.clientY - touch.y) > 12;
  if (touch.mode === "tap" && far && touch.piece) {
    touch.mode = "drag";
    if (S.selected !== touch.piece) select(touch.piece);
  }
  if (touch.mode === "drag") {
    scene.drag(touch.piece, scene.boardPoint(e.clientX, e.clientY));
    const over = scene.squareAt(e.clientX, e.clientY, { pieces: false });
    scene.setMarks({ lastMove: lastMoveAt(S.viewPly), selected: S.selected, targets: S.targets, check: kingInCheck(S.viewPly), hover: S.targets.some((t) => t.to === over) ? over : null });
  }
}

function onUp(e) {
  if (!touch || e.pointerId !== touch.id) return;
  const t = touch;
  touch = null;
  if (t.mode === "orbit") return;
  if (t.mode === "drag") {
    const over = scene.squareAt(e.clientX, e.clientY, { pieces: false });
    if (over && S.targets.some((x) => x.to === over)) void tryMove(t.piece, over);
    else {
      scene.drop(t.piece);
      select(null);
    }
    return;
  }
  // A tap: a destination of the picked piece moves it; one's own piece picks it; anything else puts it down.
  if (!canTouchPieces()) return;
  const sq = t.sq;
  if (S.selected && S.targets.some((x) => x.to === sq)) {
    void tryMove(S.selected, sq);
    return;
  }
  const p = pieceAt(sq);
  if (p && p.color === S.game.turn() && sq !== S.selected) select(sq);
  else select(null);
}

async function tryMove(from, to) {
  if (S.game.needsPromotion(from, to)) {
    S.dialog = { kind: "promotion", from, to };
    draw();
    return;
  }
  await commit({ from, to });
}

/** Play a move (the person's or the computer's), animate it, sound it, save, and hand over to the computer. */
async function commit(m) {
  const mv = S.game.play(m);
  if (!mv) {
    select(null);
    return;
  }
  saveSoon(); // on its way before the move is drawn, so closing mid-animation loses nothing
  S.busy = true;
  S.viewPly = S.game.plies();
  S.movePage = null;
  S.selected = null;
  S.targets = [];
  S.bannerClosed = false;
  draw();
  await showPly(true);
  showMarks();
  const o = S.game.outcome();
  Sound.play(o && o.reason === "checkmate" ? "mate" : o ? "end" : S.game.inCheck() ? "check" : mv.captured ? "capture" : mv.isKingsideCastle() || mv.isQueensideCastle() ? "castle" : "move");
  S.busy = false;
  if (S.settings.orientation === "turn" && S.rec.type === "two" && !o) aimCamera(true);
  draw();
  if (isComputerTurn()) void computerMove();
}

// ---- The computer ----

async function ensureEngine() {
  if (engine && !engine.dead) return engine;
  engine = workerEngine(ENGINE_URL);
  return engine;
}

async function computerMove() {
  const token = ++S.token;
  S.thinking = true;
  draw();
  const started = performance.now();
  let uci = null;
  try {
    const e = await ensureEngine();
    uci = await Promise.race([e.bestMove(S.game.fen(), S.rec.level), new Promise((_, no) => setTimeout(() => no(new Error("slow")), 30_000))]);
  } catch {
    if (token === S.token) {
      S.thinking = false;
      S.engineFailed = true;
      draw();
    }
    return;
  }
  if (token !== S.token) return;
  const wait = (LEVELS[S.rec.level]?.minMs ?? 800) - (performance.now() - started);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  if (token !== S.token) return;
  S.thinking = false;
  S.engineFailed = false;
  const m = parseUci(uci);
  if (!m) {
    draw();
    return;
  }
  await commit(m);
}

function stopThinking() {
  S.token++;
  if (engine) engine.cancel();
  S.thinking = false;
}

// ---- Saving ----

let saving = false;
let dirty = false;

function recordOf() {
  return { ...S.rec, ...savedFields(S.game) };
}

function saveSoon() {
  if (!S.game) return;
  dirty = true;
  if (!saving) void flush();
}

async function flush() {
  saving = true;
  while (dirty) {
    dirty = false;
    const rec = recordOf();
    let r;
    try {
      r = await api("save", { game: rec });
    } catch {
      r = { ok: false };
    }
    if (r && r.ok) {
      const i = S.games.findIndex((g) => g.id === rec.id);
      if (i >= 0) S.games.splice(i, 1);
      S.games.unshift(r.game);
    } else if (!dirty) {
      toast(r && r.reason === "full" ? "The wall keeps 100 games. Delete an old one to save this game." : "The game couldn't be saved just now. It will try again after the next move.");
    }
  }
  saving = false;
}

// ---- Starting and opening games ----

function newId() {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return "g_" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

function defaultName(white, black, level) {
  const day = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${UI.playerLabel(white, level)} vs ${UI.playerLabel(black, level)}, ${day}`.slice(0, 60);
}

function freshSetup() {
  const last = S.settings.defaultPlayers === "last" ? S.last : null;
  return {
    type: last ? last.type : "two",
    white: last ? findPlayer(last.white) : null,
    black: last ? findPlayer(last.black) : null,
    human: last ? findPlayer(last.human) : null,
    humanColor: last ? last.humanColor : "w",
    level: last ? last.level : S.settings.defaultLevel,
    start: null,
  };
}

async function startGame() {
  const s = S.setup;
  if (!UI.startable(s)) return;
  const computer = { kind: "computer", name: "Computer" };
  const white = s.type === "two" ? s.white : s.humanColor === "w" ? s.human : computer;
  const black = s.type === "two" ? s.black : s.humanColor === "b" ? s.human : computer;
  const strip = (p) => (p ? { kind: p.kind, name: p.name } : null);
  S.last = { type: s.type, white: strip(s.white), black: strip(s.black), human: strip(s.human), humanColor: s.humanColor, level: s.level };
  void api("settings", { last: S.last });
  const game = s.start ? s.start.game : new ChessGame();
  S.rec = { id: newId(), name: defaultName(white, black, s.level), type: s.type, level: s.type === "computer" ? s.level : null, white: strip(white), black: strip(black), createdAt: new Date().toISOString() };
  await openGame(game);
  saveSoon();
}

async function openGame(game) {
  stopThinking();
  S.game = game;
  S.viewPly = game.plies();
  S.movePage = null;
  S.flipped = false;
  S.viewTop = S.settings.camera === "top";
  S.engineFailed = false;
  S.bannerClosed = false;
  S.dialog = null;
  S.screen = "game";
  draw();
  aimCamera(true);
  await showPly(true);
  showMarks();
  if (S.rec.type === "computer") {
    try {
      await (await ensureEngine()).newGame();
    } catch {
      S.engineFailed = true;
    }
    draw();
    if (isComputerTurn()) void computerMove();
  }
}

async function openSaved(id) {
  let r;
  try {
    r = await fetch("/api/chess/game?id=" + encodeURIComponent(id)).then((x) => x.json());
  } catch {
    r = null;
  }
  if (!r || !r.ok) return toast("That game couldn't be read. Try again in a moment.");
  let game;
  try {
    game = ChessGame.fromJSON(r.game);
  } catch {
    return toast("That game's moves don't add up, so it can't be opened.");
  }
  const g = r.game;
  S.rec = { id: g.id, name: g.name, type: g.type, level: g.level, white: g.white, black: g.black, createdAt: g.createdAt };
  await openGame(game);
}

// ---- Game controls ----

async function undo() {
  if (!S.game.canUndo()) return;
  stopThinking();
  S.game.undo();
  if (S.rec.type === "computer") while (S.game.turn() !== humanColor() && S.game.canUndo()) S.game.undo();
  S.viewPly = S.game.plies();
  S.bannerClosed = false;
  S.movePage = null;
  saveSoon();
  draw();
  await showPly(true);
  showMarks();
  if (isComputerTurn()) void computerMove();
}

async function redo() {
  if (!S.game.canRedo() || S.thinking) return;
  S.game.redo();
  if (S.rec.type === "computer") while (S.game.turn() !== humanColor() && S.game.canRedo()) S.game.redo();
  S.viewPly = S.game.plies();
  S.movePage = null;
  saveSoon();
  draw();
  await showPly(true);
  showMarks();
  if (isComputerTurn()) void computerMove();
}

async function review(to) {
  const plies = S.game.plies();
  const next = to === "start" ? 0 : to === "end" ? plies : to === "back" ? S.viewPly - 1 : to === "fwd" ? S.viewPly + 1 : Number(to);
  if (!Number.isInteger(next) || next < 0 || next > plies || next === S.viewPly) return;
  scene.lift(null);
  S.viewPly = next;
  S.movePage = null;
  draw();
  await showPly(true);
  showMarks();
}

function offerDraw() {
  const g = S.game;
  if (g.isOver()) return;
  if (S.rec.type === "two") {
    const names = namesOf(S.rec);
    const by = g.turn();
    const other = by === "w" ? "b" : "w";
    S.dialog = { kind: "confirm", act: "draw", title: "A draw is offered", body: `${names[by]} offers a draw. ${names[other]}, do you accept?`, yes: "Accept the draw", no: "Keep playing" };
    draw();
    return;
  }
  S.dialog = { kind: "confirm", act: "draw-computer", title: "Offer the computer a draw?", body: "It accepts when it isn't clearly ahead.", yes: "Offer a draw", no: "Cancel" };
  draw();
}

async function askComputerDraw() {
  stopThinking();
  S.thinking = true;
  draw();
  let score = null;
  try {
    score = await (await ensureEngine()).evaluate(S.game.fen());
  } catch {
    score = null;
  }
  S.thinking = false;
  // The score is for the side to move; the computer's view is the other way round when it is the person's turn.
  const forComputer = score && S.game.turn() === humanColor() ? { cp: score.cp === null ? null : -score.cp, mate: score.mate === null ? null : -score.mate } : score;
  if (computerTakesDraw(forComputer, S.rec.level)) {
    S.game.agreeDraw();
    Sound.play("end");
    saveSoon();
    draw();
    showMarks();
  } else {
    draw();
    toast(score ? "The computer declines the draw and plays on." : "The computer couldn't answer. Play on.");
    if (isComputerTurn()) void computerMove();
  }
}

function resign() {
  const names = namesOf(S.rec);
  if (S.rec.type === "computer") {
    const h = humanColor();
    S.dialog = { kind: "confirm", act: "resign", side: h, title: "Resign this game?", body: `${names[h === "w" ? "b" : "w"]} wins. The game is kept in Saved games.`, yes: "Resign", yesKind: "danger" };
  } else {
    S.dialog = {
      kind: "confirm", act: "resign2", title: "Who is resigning?", body: "The other player wins. The game is kept in Saved games.",
      yes: `${names.w} resigns`, yesKind: "danger", alt: { label: `${names.b} resigns`, value: "b" },
    };
  }
  draw();
}

function finishResign(side) {
  stopThinking();
  S.game.resign(side);
  S.viewPly = S.game.plies();
  Sound.play("end");
  saveSoon();
  draw();
  showMarks();
}

// ---- Typing ----

function openTyping(t) {
  S.dialog = { kind: "typing", text: "", shift: false, symbols: false, allowSymbols: false, ...t };
  draw();
}

function onTypingKey(key, act) {
  const d = S.dialog;
  const max = d.max || 60;
  if (act === "shift") d.shift = !d.shift;
  else if (act === "symbols") d.symbols = !d.symbols;
  else if (act) d.text = UI.typeKey(d.text, act, false, max);
  else if (key) {
    d.text = UI.typeKey(d.text, key, d.shift && !d.symbols, max);
    if (d.shift && !d.keepShift) d.shift = false;
  }
  draw();
}

async function typingDone() {
  const d = S.dialog;
  const text = d.text.trim();
  if (!text) return;
  if (d.purpose === "rename") {
    const r = await api("rename", { id: d.id, name: text });
    if (!r.ok) return toast("That name couldn't be saved.");
    const g = S.games.find((x) => x.id === d.id);
    if (g) g.name = text;
    if (S.rec && S.rec.id === d.id) S.rec.name = text;
    S.dialog = null;
    toast("Saved.");
  } else if (d.purpose === "save-as") {
    S.rec.name = text;
    S.dialog = null;
    saveSoon();
    toast("Saved.");
  } else if (d.purpose === "guest-add" || d.purpose === "guest-rename") {
    if (text.toLowerCase() === UI.GUEST.toLowerCase() || S.people.some((p) => p.name === text) || S.guests.some((g) => g.name === text && g.id !== d.id)) {
      return toast("That name is already taken. Pick another.");
    }
    const next = d.purpose === "guest-add"
      ? [...S.guests, { id: "u_" + newId().slice(2, 10), name: text, color: null }]
      : S.guests.map((g) => (g.id === d.id ? { ...g, name: text } : g));
    const r = await api("guests", { guests: next });
    if (!r.ok) return toast(r.reason === "invalid" && next.length > 24 ? "The wall keeps 24 guests." : "The guest couldn't be saved.");
    S.guests = next;
    S.dialog = null;
  } else if (d.purpose === "import") {
    const loaded = text.includes("[") || /\d\.\s*\S/.test(text) ? ChessGame.fromPgn(text) : null;
    const game = loaded ? loaded.game : ChessGame.fromFen(text);
    if (!game) return toast("That isn't a position or game the wall can read. Check it and try again.");
    S.dialog = null;
    S.setup = { ...(S.setup || freshSetup()), start: { game, label: game.plies() ? `a loaded game (${game.plies()} moves)` : "a loaded position" } };
    S.screen = "new";
  }
  draw();
}

// ---- Toast ----

let toastTimer = 0;
function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3600);
}

// ---- Taps on the page ----

async function onClick(e) {
  const b = e.target.closest("button");
  if (!b || b.disabled) return;
  const d = b.dataset;
  if (b.id === "close") return closeChess();

  if (S.dialog) {
    const dl = S.dialog;
    if (dl.kind === "typing") {
      if (d.key) return onTypingKey(d.key);
      if (d.keyAct) return onTypingKey(null, d.keyAct);
      if (d.type === "cancel") {
        S.dialog = null;
        return draw();
      }
      if (d.type === "ok") return typingDone();
      return;
    }
    if (dl.kind === "promotion") {
      S.dialog = null;
      if (d.promote === "cancel") {
        scene.drop(dl.from);
        select(null);
        return draw();
      }
      draw();
      return commit({ from: dl.from, to: dl.to, promotion: d.promote });
    }
    if (dl.kind === "export") {
      if (d.copy) {
        try {
          await navigator.clipboard.writeText(d.copy === "pgn" ? dl.pgn : dl.fen);
          toast("Copied.");
        } catch {
          toast("Copying isn't available on the wall.");
        }
        return;
      }
      if (d.go) {
        S.dialog = null;
        return draw();
      }
      return;
    }
    if (dl.kind === "confirm" && d.confirm) {
      S.dialog = null;
      const yes = d.confirm === "yes";
      if (dl.act === "delete" && yes) {
        const r = await api("delete", { id: dl.id });
        if (!r.ok && r.reason !== "not_found") return toast("That game couldn't be deleted. Try again.");
        S.games = S.games.filter((g) => g.id !== dl.id);
        if (S.rec && S.rec.id === dl.id) {
          S.rec = null;
          S.game = null;
        }
        toast("Deleted.");
      } else if (dl.act === "guest-delete" && yes) {
        const next = S.guests.filter((g) => g.id !== dl.id);
        const r = await api("guests", { guests: next });
        if (!r.ok) return toast("That guest couldn't be deleted. Try again.");
        S.guests = next;
      } else if (dl.act === "draw" && yes) {
        S.game.agreeDraw();
        Sound.play("end");
        saveSoon();
        showMarks();
      } else if (dl.act === "draw-computer" && yes) {
        return askComputerDraw();
      } else if (dl.act === "resign" && yes) {
        return finishResign(dl.side);
      } else if (dl.act === "resign2" && (yes || d.confirm === "b")) {
        return finishResign(yes ? "w" : "b");
      }
      return draw();
    }
    return;
  }

  if (d.go) return go(d.go);
  if (d.act) return gameAct(d.act);
  if (d.review) return review(d.review);
  if (d.ply) return review(d.ply);
  if (d.movePage !== undefined) {
    S.movePage = Number(d.movePage);
    return draw();
  }

  if (S.screen === "new") {
    const s = S.setup;
    const find = (key) => roster().find((p) => UI.playerKey(p) === key) || null;
    if (d.type) s.type = d.type;
    // A second tap on the chosen player keeps them chosen (a double tap must not undo the pick).
    else if (d.white) s.white = find(d.white);
    else if (d.black) s.black = find(d.black);
    else if (d.human) {
      s.human = find(d.human);
      const pref = prefOf(s.human);
      if (pref) s.humanColor = pref;
    } else if (d.humanColor) s.humanColor = d.humanColor;
    else if (d.level) s.level = d.level;
    else if (d.new === "clear-start") s.start = null;
    else if (d.new === "start") return startGame();
    return draw();
  }
  if (S.screen === "saved") {
    if (d.savedPage !== undefined) S.savedPage = Number(d.savedPage);
    else if (d.open) return openSaved(d.open);
    else if (d.rename) {
      const g = S.games.find((x) => x.id === d.rename);
      return openTyping({ purpose: "rename", id: d.rename, title: "Rename this game", text: g ? g.name : "", action: "Save" });
    } else if (d.delete) {
      const g = S.games.find((x) => x.id === d.delete);
      S.dialog = { kind: "confirm", act: "delete", id: d.delete, title: "Delete this game?", body: `"${g ? g.name : "This game"}" and all its moves are removed from the wall.`, yes: "Delete", yesKind: "danger" };
    }
    return draw();
  }
  if (S.screen === "players") {
    if (d.pref !== undefined && d.prefColor !== undefined) {
      const next = { ...S.prefs };
      if (d.prefColor) next[d.pref] = d.prefColor;
      else delete next[d.pref];
      const r = await api("prefs", { prefs: next });
      if (!r.ok) return toast("That couldn't be saved.");
      S.prefs = next;
    } else if (d.guestColor !== undefined && d.gc !== undefined) {
      const next = S.guests.map((g) => (g.id === d.guestColor ? { ...g, color: d.gc || null } : g));
      const r = await api("guests", { guests: next });
      if (!r.ok) return toast("That couldn't be saved.");
      S.guests = next;
    } else if (d.guestAdd) {
      if (S.guests.length >= 24) return toast("The wall keeps 24 guests. Delete one first.");
      return openTyping({ purpose: "guest-add", title: "Add a guest", placeholder: "Their name", action: "Add guest", max: 30 });
    } else if (d.guestRename) {
      const g = S.guests.find((x) => x.id === d.guestRename);
      return openTyping({ purpose: "guest-rename", id: d.guestRename, title: "Rename this guest", text: g ? g.name : "", action: "Save", max: 30 });
    } else if (d.guestDelete) {
      const g = S.guests.find((x) => x.id === d.guestDelete);
      S.dialog = { kind: "confirm", act: "guest-delete", id: d.guestDelete, title: "Delete this guest?", body: `${g ? g.name : "This guest"} is taken off the list. Their saved games stay.`, yes: "Delete", yesKind: "danger" };
    } else if (d.guestPage !== undefined) S.guestPage = Number(d.guestPage);
    return draw();
  }
  if (S.screen === "settings" && d.set) {
    const raw = d.v;
    const value = raw === "true" ? true : raw === "false" ? false : raw;
    const next = { ...S.settings, [d.set]: value };
    const r = await api("settings", { settings: next });
    if (!r.ok) return toast("That setting couldn't be saved.");
    S.settings = next;
    applySettings(d.set);
    return draw();
  }
}

function applySettings(changed) {
  Sound.setSound(S.settings.sound);
  if (!scene) return;
  if (changed === "board") scene.setBoardLook(S.settings.board);
  if (changed === "finish") {
    scene.setFinish(S.settings.finish);
    portraits = scene.portraits();
  }
  if (changed === "camera") {
    S.viewTop = S.settings.camera === "top";
    aimCamera(true);
  }
  if (changed === "orientation") aimCamera(true);
}

function go(where) {
  S.dialog = null;
  if (where === "home") {
    S.screen = "home";
    if (scene && !S.game) aimCamera(true);
  } else if (where === "new") {
    stopThinking();
    S.setup = freshSetup();
    S.screen = "new";
  } else if (where === "continue") {
    const cont = S.games.find((g) => g.status === "playing");
    if (cont) return openSaved(cont.id);
  } else if (where === "saved") {
    S.saveNote = "";
    S.savedPage = 0;
    S.screen = "saved";
  } else if (where === "players") {
    S.guestPage = 0;
    S.screen = "players";
  } else if (where === "settings") {
    S.settingsFrom = S.screen === "game" ? "game" : "home";
    S.screen = "settings";
  } else if (where === "back") {
    S.screen = S.settingsFrom === "game" && S.game ? "game" : "home";
  } else if (where === "import") {
    return openTyping({ purpose: "import", title: "Load a position", placeholder: "A FEN position or a PGN game", action: "Load", allowSymbols: true, keepShift: false, max: 4000, note: "Type or paste a FEN (one line) or a PGN game. A real keyboard works too." });
  } else if (where === "game") {
    S.screen = S.game ? "game" : "home";
  }
  draw();
}

function gameAct(act) {
  if (act === "undo") return undo();
  if (act === "redo") return redo();
  if (act === "flip") {
    S.flipped = !S.flipped;
    aimCamera(true);
    return draw();
  }
  if (act === "view") {
    S.viewTop = !S.viewTop;
    aimCamera(true);
    return draw();
  }
  if (act === "save") return openTyping({ purpose: "save-as", title: "Save this game as", text: S.rec.name, action: "Save" });
  if (act === "export") {
    const names = namesOf(S.rec);
    const pgn = S.game.pgn({ Event: "Mantel chess", Site: "The wall", Date: new Date(S.rec.createdAt).toISOString().slice(0, 10).replace(/-/g, "."), White: names.w, Black: names.b });
    S.dialog = { kind: "export", pgn, fen: S.game.fen() };
    return draw();
  }
  if (act === "draw") return offerDraw();
  if (act === "resign") return resign();
  if (act === "new") return go("new");
  if (act === "settings") return go("settings");
  if (act === "banner-close") {
    S.bannerClosed = true;
    return draw();
  }
}

async function closeChess() {
  stopThinking();
  // A save on its way finishes first (at most 3 s), so the frame is never taken away mid-save.
  const done = dirty || saving ? (saving ? waitSaved() : flush()) : null;
  if (done) await Promise.race([done, new Promise((r) => setTimeout(r, 3000))]);
  tellWall("close");
}

function waitSaved() {
  return new Promise((resolve) => {
    const check = () => (saving || dirty ? setTimeout(check, 50) : resolve());
    check();
  });
}

// ---- A real keyboard (a USB one, or remote control) ----

document.addEventListener("keydown", (e) => {
  const d = S.dialog;
  if (d && d.kind === "typing") {
    if (e.key === "Enter") return void typingDone();
    if (e.key === "Escape") {
      S.dialog = null;
      return draw();
    }
    if (e.key === "Backspace") return onTypingKey(null, "back");
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      d.text = (d.text + e.key).slice(0, d.max || 60);
      return draw();
    }
    return;
  }
  if (e.key === "Escape") {
    if (d) {
      S.dialog = null;
      return draw();
    }
    if (S.screen !== "home" && S.screen !== "game") return go(S.screen === "settings" ? "back" : "home");
  }
  if (S.screen === "game" && !d) {
    if (e.key === "ArrowLeft") void review("back");
    if (e.key === "ArrowRight") void review("fwd");
  }
});

document.addEventListener("paste", (e) => {
  const d = S.dialog;
  if (!d || d.kind !== "typing") return;
  const text = e.clipboardData ? e.clipboardData.getData("text") : "";
  d.text = (d.text + text).slice(0, d.max || 60);
  draw();
});

// ---- Start ----

async function start() {
  document.addEventListener("click", (e) => void onClick(e));
  const canvas = $("board");
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onUp);
  window.addEventListener("resize", () => {
    if (scene) scene.resize();
    layoutBoard();
    if (S.screen === "game") draw();
  });
  tellWall("ready");
  setTimeout(() => {
    if (S.standalone) void peopleFromServer();
  }, 1200);
  const ok = await loadOverview();
  try {
    await document.fonts.load('600 40px "Mantel"');
  } catch {
    // The board's letters fall back to the system font.
  }
  Sound.setSound(S.settings.sound);
  try {
    scene = new BoardScene(canvas, { board: S.settings.board, finish: S.settings.finish, quality: S.settings.quality });
  } catch {
    $("loading").textContent = "The wall's graphics couldn't start, so chess can't be shown.";
    return;
  }
  portraits = scene.portraits();
  // Home shows the set ready to play.
  const g = new ChessGame();
  const board = [];
  for (const row of g.chess.board()) for (const sq of row) if (sq) board.push({ sq: sq.square, type: sq.type, color: sq.color });
  await scene.sync({ board, trays: { w: [], b: [] } }, { animate: false });
  S.screen = "home";
  aimCamera(false);
  draw();
  if (!ok) toast("The saved games couldn't be read. New games still work, but may not be saved.");
  window.__chess = { S, scene, ui: UI }; // for the Chrome checks (scripts/chess-wiring.mjs)
}

void start();
