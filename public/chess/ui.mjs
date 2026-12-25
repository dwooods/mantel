// What the chess page shows round the board, as HTML strings (no DOM, so Node can test it). Every name and every
// piece of family-typed text goes through esc(); nothing typed is ever markup.
import { LEVEL_NAMES } from "./engine.mjs";
import { outcomeWords } from "./game.mjs";

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const HEX = /^#[0-9a-f]{6}$/i;
/** Guests get one of these, chosen from their name, so a guest keeps a colour. */
const GUEST_COLORS = ["#7a4f9a", "#2f7a6b", "#9a5a2f", "#3f5f9a", "#8a3f5a", "#5f7a2f"];
export const COMPUTER_COLOR = "#2f5d8a";
export const GUEST = "Guest";

/** Dark or light ink for text on `hex`, whichever reads better. */
export function inkOn(hex) {
  if (!HEX.test(hex)) return "#fff";
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return l > 0.36 ? "#1d1f24" : "#fff";
}

export function guestColor(name) {
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return GUEST_COLORS[h % GUEST_COLORS.length];
}

export function playerKey(p) {
  return p ? `${p.kind}:${p.name}` : "";
}
export function samePlayer(a, b) {
  return !!a && !!b && a.kind === b.kind && a.name === b.name;
}

const CHIP_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/></svg>`;

/** The round mark beside a name: initial on the person's colour, a chip for the computer. */
export function avatar(p, roster = [], big = false) {
  const cls = big ? "avatar avatar-big" : "avatar";
  if (!p) return `<b class="${cls}" aria-hidden="true">?</b>`;
  if (p.kind === "computer") return `<b class="${cls}" style="--c:${COMPUTER_COLOR};--t:#fff" aria-hidden="true">${CHIP_ICON}</b>`;
  const known = roster.find((r) => samePlayer(r, p));
  const c = known && HEX.test(known.color || "") ? known.color : p.kind === "guest" ? guestColor(p.name) : "#6b7280";
  const initial = (Array.from(String(p.name).trim())[0] || "?").toUpperCase();
  return `<b class="${cls}" style="--c:${c};--t:${inkOn(c)}" aria-hidden="true">${esc(initial)}</b>`;
}

export function playerLabel(p, level = null) {
  if (!p) return "";
  return p.kind === "computer" ? `Computer${level ? `, ${LEVEL_NAMES[level] || ""}` : ""}` : p.name;
}

function seg(name, options, chosen) {
  return `<div class="seg" role="group">${options
    .map(([value, label]) => `<button type="button" class="seg-btn" data-${name}="${esc(value)}" aria-pressed="${String(value) === String(chosen)}">${esc(label)}</button>`)
    .join("")}</div>`;
}

function chips(name, roster, chosen, disabledKey = null) {
  return `<div class="chips" role="group">${roster
    .map((p) => {
      const key = playerKey(p);
      const off = disabledKey && disabledKey === key ? " disabled" : "";
      return `<button type="button" class="chip" data-${name}="${esc(key)}" aria-pressed="${samePlayer(p, chosen)}"${off}>${avatar(p, roster)}<span>${esc(p.name)}</span></button>`;
    })
    .join("")}</div>`;
}

const ICONS = {
  new: `<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>`,
  continue: `<svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7z"/></svg>`,
  saved: `<svg viewBox="0 0 24 24"><path d="M5 4h11l3 3v13H5zM8 4v5h7V4M8 14h8M8 17h5"/></svg>`,
  players: `<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.5-4 3-6 6.5-6s6 2 6.5 6M16 4.5a3.5 3.5 0 0 1 0 7M18 14c2 .7 3.3 2.700 3.500 6"/></svg>`,
  settings: `<svg viewBox="0 0 24 24"><path d="M3.5 6h9M16.5 6h4M3.5 12h3M10.5 12h10M3.5 18h11M18.5 18h2M12.5 6a2 2 0 1 0 4 0a2 2 0 1 0-4 0M6.5 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0M14.5 18a2 2 0 1 0 4 0a2 2 0 1 0-4 0"/></svg>`,
  undo: `<svg viewBox="0 0 24 24"><path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"/></svg>`,
  redo: `<svg viewBox="0 0 24 24"><path d="M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3"/></svg>`,
  flip: `<svg viewBox="0 0 24 24"><path d="M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3"/></svg>`,
  view: `<svg viewBox="0 0 24 24"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.5"/></svg>`,
  save: `<svg viewBox="0 0 24 24"><path d="M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6"/></svg>`,
  draw: `<svg viewBox="0 0 24 24"><path d="M5 9h14M5 15h14"/></svg>`,
  resign: `<svg viewBox="0 0 24 24"><path d="M6 21V4M6 4h11l-2 4 2 4H6"/></svg>`,
  export: `<svg viewBox="0 0 24 24"><path d="M12 15V3M7 8l5-5 5 5M5 14v6h14v-6"/></svg>`,
  home: `<svg viewBox="0 0 24 24"><path d="M3.5 11 12 4l8.5 7M5.5 9.5V20h13V9.5"/></svg>`,
};

// ---- Home ----

/** `cont` is the game Continue opens ({ name } or null). */
export function renderHome(cont) {
  const tile = (act, icon, label, extra = "", main = false, disabled = false) =>
    `<button type="button" class="tile${main ? " tile-main" : ""}" data-go="${act}"${disabled ? " disabled" : ""}>${ICONS[icon]}<span>${label}</span>${extra}</button>`;
  return `<div class="veil"><div class="home"><h2>Chess</h2><div class="home-tiles">` +
    tile("new", "new", "New game", "", true) +
    tile("continue", "continue", "Continue", cont ? `<small>${esc(cont.name)}</small>` : `<small>No game to continue</small>`, false, !cont) +
    tile("saved", "saved", "Saved games") +
    tile("players", "players", "Players") +
    tile("settings", "settings", "Settings") +
    `</div></div></div>`;
}

// ---- New game ----

export const LEVEL_NOTES = {
  easy: "For beginners: it thinks briefly and sometimes misses the best move.",
  medium: "A fair game for a casual player: it looks further ahead.",
  hard: "Full strength with time to think: a real challenge.",
};

/**
 * `s` is the setup: { type, white, black, human, humanColor, level, start: { label } | null }. `roster` is
 * everyone who can play: the wall's people, the guests, then Guest.
 */
export function startable(s) {
  return s.type === "two" ? !!(s.white && s.black) : !!s.human;
}

export function renderNewGame(s, roster) {
  const body = s.type === "two"
    ? `<p class="row-label">White</p>${chips("white", roster, s.white)}<p class="row-label">Black</p>${chips("black", roster, s.black)}`
    : `<p class="row-label">Who's playing</p>${chips("human", roster, s.human)}` +
      `<p class="row-label">Plays</p>${seg("human-color", [["w", "White"], ["b", "Black"]], s.humanColor)}` +
      `<p class="row-label">Level</p><div>${seg("level", [["easy", "Easy"], ["medium", "Medium"], ["hard", "Hard"]], s.level)}<p class="level-note">${esc(LEVEL_NOTES[s.level] || "")}</p></div>`;
  const start = s.start ? `<p class="pos-note">Starting from ${esc(s.start.label)}. <button type="button" class="btn" data-new="clear-start">Normal start</button></p>` : "";
  return `<div class="veil"><div class="sheet"><div class="sheet-head"><h2>New game</h2><button type="button" class="btn" data-go="home">Back</button></div>` +
    `<div class="setup-grid"><p class="row-label">Game</p>${seg("type", [["two", "Two players"], ["computer", "Against the computer"]], s.type)}${body}</div>${start}` +
    `<div class="sheet-actions"><button type="button" class="btn left" data-go="import">Load a position</button>` +
    `<button type="button" class="btn btn-primary" data-new="start"${startable(s) ? "" : " disabled"}>Start game</button></div></div></div>`;
}

// ---- Saved games ----

const STATUS_WORDS = {
  checkmate: "Checkmate", stalemate: "Stalemate", insufficient: "Draw", threefold: "Draw", fifty: "Draw", resigned: "Resigned", agreed: "Draw agreed",
};

export function whenText(iso, now = new Date()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const sameDay = d.toDateString() === now.toDateString();
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (sameDay) return `Today, ${time}`;
  if (d.toDateString() === y.toDateString()) return `Yesterday, ${time}`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) }) + `, ${time}`;
}

export function gameLine(g) {
  const who = `${playerLabel(g.white, g.level)} (White) vs ${playerLabel(g.black, g.level)} (Black)`;
  const state = g.status === "playing"
    ? `${g.turn === "w" ? "White" : "Black"} to move${g.plies ? `, move ${g.fullMoves}` : ""}`
    : `${STATUS_WORDS[g.status] || "Over"}${g.result && g.result !== "*" ? ` ${g.result}` : ""}`;
  return { who, state };
}

export const SAVED_PER_PAGE = 5;

export function renderSaved(games, page, now = new Date(), note = "") {
  const pages = Math.max(1, Math.ceil(games.length / SAVED_PER_PAGE));
  const at = Math.min(Math.max(page, 0), pages - 1);
  const rows = games.slice(at * SAVED_PER_PAGE, at * SAVED_PER_PAGE + SAVED_PER_PAGE).map((g) => {
    const { who, state } = gameLine(g);
    const type = g.type === "computer" ? "Against the computer" : "Two players";
    return `<div class="item"><div class="item-text"><b>${esc(g.name)}</b><span>${esc(who)}</span><span>${esc(type)} · ${esc(state)} · ${esc(whenText(g.updatedAt, now))}</span></div>` +
      `<div class="acts"><button type="button" class="btn btn-primary" data-open="${esc(g.id)}">${g.status === "playing" ? "Continue" : "Open"}</button>` +
      `<button type="button" class="btn" data-rename="${esc(g.id)}">Rename</button><button type="button" class="btn" data-delete="${esc(g.id)}">Delete</button></div></div>`;
  }).join("");
  const pager = pages > 1
    ? `<div class="pager"><button type="button" class="btn" data-saved-page="${at - 1}"${at === 0 ? " disabled" : ""} aria-label="Earlier page">‹</button><span>Page ${at + 1} of ${pages}</span><button type="button" class="btn" data-saved-page="${at + 1}"${at >= pages - 1 ? " disabled" : ""} aria-label="Next page">›</button></div>`
    : "";
  return `<div class="veil"><div class="sheet"><div class="sheet-head"><h2>Saved games</h2><button type="button" class="btn" data-go="home">Back</button></div>` +
    (note ? `<p class="sheet-note">${esc(note)}</p>` : "") +
    (games.length ? `<div class="list">${rows}</div>` : `<div class="empty">No saved games yet. A game is saved after every move.</div>`) +
    `<div class="sheet-actions">${pager}<button type="button" class="btn btn-primary" data-go="new">New game</button></div></div></div>`;
}

// ---- Players ----

/** `family` are the wall's people (name, color); `guests` the chess guests; `prefs` name -> "w" | "b". */
export function renderPlayers(family, guests, prefs, page = 0) {
  const pick = (attr, value) => seg(attr, [["", "Either"], ["w", "White"], ["b", "Black"]], value || "");
  const fam = family.length
    ? family.map((p) => `<div class="item">${avatar({ kind: "person", name: p.name }, family.map((f) => ({ kind: "person", ...f })), true)}<div class="item-text"><b>${esc(p.name)}</b><span>From the family</span></div>` +
        `<div class="acts"><span class="row-label">Prefers</span>${pick(`pref="${esc(p.name)}" data-pref-color`, prefs[p.name])}</div></div>`).join("")
    : `<div class="empty">The family list isn't available right now.</div>`;
  const perPage = 4;
  const pages = Math.max(1, Math.ceil(guests.length / perPage));
  const at = Math.min(Math.max(page, 0), pages - 1);
  const gs = guests.slice(at * perPage, at * perPage + perPage).map((g) =>
    `<div class="item">${avatar({ kind: "guest", name: g.name }, [], true)}<div class="item-text"><b>${esc(g.name)}</b><span>Guest</span></div>` +
    `<div class="acts">${pick(`guest-color="${esc(g.id)}" data-gc`, g.color)}<button type="button" class="btn" data-guest-rename="${esc(g.id)}">Rename</button><button type="button" class="btn" data-guest-delete="${esc(g.id)}">Delete</button></div></div>`).join("");
  const pager = pages > 1
    ? `<div class="pager"><button type="button" class="btn" data-guest-page="${at - 1}"${at === 0 ? " disabled" : ""} aria-label="Earlier page">‹</button><span>Page ${at + 1} of ${pages}</span><button type="button" class="btn" data-guest-page="${at + 1}"${at >= pages - 1 ? " disabled" : ""} aria-label="Next page">›</button></div>`
    : "";
  return `<div class="veil"><div class="sheet"><div class="sheet-head"><h2>Players</h2><button type="button" class="btn" data-go="home">Back</button></div>` +
    `<h3 class="section-title">Family</h3><div class="list">${fam}</div>` +
    `<h3 class="section-title">Guests</h3>${guests.length ? `<div class="list">${gs}</div>` : `<p class="sheet-note">No guests yet. "Guest" is always there for a quick game.</p>`}` +
    `<div class="sheet-actions">${pager}<button type="button" class="btn btn-primary" data-guest-add="1">Add a guest</button></div></div></div>`;
}

// ---- Settings ----

export function renderSettings(s) {
  const row = (label, attr, options, value) => `<div class="set-row"><b>${esc(label)}</b>${seg(`set="${attr}" data-v`, options, value)}</div>`;
  return `<div class="veil"><div class="sheet"><div class="sheet-head"><h2>Chess settings</h2><button type="button" class="btn" data-go="back">Back</button></div><div class="set-rows">` +
    // On or off is a switch, as in Mantel's own Settings (2026-12-24); a tap anywhere on the row flips it.
    `<button type="button" class="set-row switch" role="switch" aria-checked="${s.sound === true}" aria-label="Sound" data-set="sound" data-v="${s.sound !== true}"><b>Sound</b><span class="knob" aria-hidden="true"></span></button>` +
    row("Moves", "speed", [["off", "Instant"], ["fast", "Fast"], ["normal", "Normal"], ["slow", "Slow"]], s.speed) +
    row("Board", "board", [["walnut", "Maple and walnut"], ["rosewood", "Rosewood"]], s.board) +
    row("Pieces", "finish", [["boxwood", "Boxwood and ebony"], ["ivory", "Ivory and rosewood"]], s.finish) +
    row("Board faces", "orientation", [["white", "White"], ["player", "The player"], ["turn", "Each turn"]], s.orientation) +
    row("View", "camera", [["standard", "Standard"], ["top", "From above"]], s.camera) +
    row("Computer level", "defaultLevel", [["easy", "Easy"], ["medium", "Medium"], ["hard", "Hard"]], s.defaultLevel) +
    row("New games start with", "defaultPlayers", [["last", "The last players"], ["none", "No one picked"]], s.defaultPlayers) +
    row("Graphics", "quality", [["best", "Best"], ["fast", "Faster"]], s.quality) +
    `</div><p class="sheet-note">"Board faces": White keeps White at the bottom; The player turns it to the person playing the computer; Each turn turns it to whoever moves next. Graphics applies the next time Chess opens.</p></div></div>`;
}

// ---- Typing ----

const ROWS = ["1234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm"];
const SYMBOLS = ["1234567890", "/-+#=.:'\"", "KQRBNxO()", "[]*!?,"];

/** `t`: { title, text, shift, symbols, placeholder, action, note, allowSymbols } */
export function renderTyping(t) {
  const rows = t.symbols ? SYMBOLS : ROWS;
  const key = (k) => `<button type="button" class="key" data-key="${esc(k)}">${esc(t.shift && !t.symbols ? k.toUpperCase() : k)}</button>`;
  const kb = rows.map((r) => `<div class="kb-row">${Array.from(r).map(key).join("")}</div>`).join("") +
    `<div class="kb-row"><button type="button" class="key key-wide" data-key-act="shift" aria-pressed="${!!t.shift}">Shift</button>` +
    (t.allowSymbols ? `<button type="button" class="key key-wide" data-key-act="symbols" aria-pressed="${!!t.symbols}">${t.symbols ? "abc" : "#+="}</button>` : "") +
    `<button type="button" class="key key-space" data-key-act="space">Space</button><button type="button" class="key key-wide" data-key-act="back">Delete</button>` +
    (t.allowSymbols ? `<button type="button" class="key key-wide" data-key-act="clear">Clear</button>` : "") + `</div>`;
  const field = t.text ? `${esc(t.text)}<span class="caret"></span>` : `<span class="caret"></span><span class="placeholder">${esc(t.placeholder || "")}</span>`;
  return `<div class="veil"><div class="sheet sheet-small" style="width:min(56em,100%)"><div class="sheet-head"><h2>${esc(t.title)}</h2><button type="button" class="btn" data-type="cancel">Back</button></div>` +
    (t.extra || "") +
    `<div class="field" aria-live="polite">${field}</div>` + (t.note ? `<p class="sheet-note">${esc(t.note)}</p>` : "") +
    `<div class="kb">${kb}</div><div class="sheet-actions"><button type="button" class="btn btn-primary" data-type="ok"${t.text.trim() ? "" : " disabled"}>${esc(t.action)}</button></div></div></div>`;
}

export function typeKey(text, key, shift, max = 60) {
  if (key === "back") return text.slice(0, -1);
  if (key === "clear") return "";
  const ch = key === "space" ? " " : shift ? key.toUpperCase() : key;
  return (text + ch).slice(0, max);
}

// ---- Dialogs ----

/** `d`: { title, body, yes, yesKind ("primary" | "danger"), no, alt } — alt is a second answer ({label, value}). */
export function renderConfirm(d) {
  const alt = d.alt ? `<button type="button" class="btn" data-confirm="${esc(d.alt.value)}">${esc(d.alt.label)}</button>` : "";
  return `<div class="veil"><div class="sheet sheet-small"><div class="sheet-head"><h2>${esc(d.title)}</h2></div>` +
    (d.body ? `<p class="sheet-note">${esc(d.body)}</p>` : "") +
    `<div class="sheet-actions"><button type="button" class="btn left" data-confirm="no">${esc(d.no || "Cancel")}</button>${alt}` +
    `<button type="button" class="btn ${d.yesKind === "danger" ? "btn-danger" : "btn-primary"}" data-confirm="yes">${esc(d.yes)}</button></div></div></div>`;
}

export function renderPromotion(color, portraits) {
  const names = { q: "Queen", r: "Rook", b: "Bishop", n: "Knight" };
  const pics = (portraits && portraits[color]) || {};
  return `<div class="veil"><div class="sheet sheet-small" style="width:min(46em,100%)"><div class="sheet-head"><h2>Promote the pawn to</h2><button type="button" class="btn" data-promote="cancel">Cancel</button></div>` +
    `<div class="promo">${["q", "r", "b", "n"].map((p) => `<button type="button" data-promote="${p}">${pics[p] ? `<img src="${pics[p]}" alt="">` : ""}<span>${names[p]}</span></button>`).join("")}</div></div></div>`;
}

export function renderExport(pgn, fen) {
  return `<div class="veil"><div class="sheet"><div class="sheet-head"><h2>This game as text</h2><button type="button" class="btn" data-go="game">Back</button></div>` +
    `<p class="row-label">PGN (the moves)</p><div class="export">${esc(pgn)}</div>` +
    `<p class="row-label">FEN (this position)</p><div class="export">${esc(fen)}</div>` +
    `<div class="sheet-actions"><button type="button" class="btn" data-copy="fen">Copy position</button><button type="button" class="btn btn-primary" data-copy="pgn">Copy game</button></div></div></div>`;
}

// ---- The game ----

function taken(list, color, portraits, plus) {
  const pics = (portraits && portraits[color]) || {};
  const imgs = list.map((t) => (pics[t] ? `<img src="${pics[t]}" alt="">` : "")).join("");
  return `<div class="taken" aria-label="${list.length} taken">${imgs}${plus > 0 ? `<span class="plus">+${plus}</span>` : ""}</div>`;
}

/**
 * The two panels. `m`: { white, black, level, roster, turn, thinking, check, over, outcome, names, captured,
 * material, top ("w" | "b": the colour at the far side), sans, viewPly, plies, canUndo, canRedo, viewTop,
 * portraits, movePage }.
 */
export function renderGame(m) {
  const card = (c) => {
    const p = c === "w" ? m.white : m.black;
    const toMove = !m.over && m.turn === c && m.viewPly === m.plies;
    const state = m.over ? (m.outcome && m.outcome.winner === c ? "Wins" : m.outcome && m.outcome.winner ? "" : "Draw")
      : !toMove ? ""
      : m.thinking ? `<span class="dots">Thinking</span>`
      : m.check ? "Check! To move"
      : p && p.kind === "computer" ? "To move" : "Your move";
    const cls = m.over ? "idle" : toMove && m.check ? "check" : "";
    const mat = c === "w" ? m.material : -m.material;
    return `<div class="card player${toMove ? " to-move" : ""}"><div class="player-head">${avatar(p, m.roster, true)}<div class="player-name"><b>${esc(playerLabel(p, m.level))}</b><span>${c === "w" ? "White" : "Black"}</span></div></div>` +
      `<div class="player-state ${cls}">${state}</div>${taken(m.captured[c], c === "w" ? "b" : "w", m.portraits, mat)}</div>`;
  };
  const top = m.top === "w" ? "w" : "b";
  const status = m.over ? `<div class="card status-card over">${esc(outcomeWords(m.outcome, m.names))}</div>`
    : m.viewPly < m.plies ? `<div class="card status-card">Looking back at move ${Math.ceil(m.viewPly / 2) || 0}</div>` : "";
  const left = `<div class="side side-left">${card(top)}<div class="spacer"></div>${status}${card(top === "w" ? "b" : "w")}</div>`;

  // Moves: numbered pairs, a page at a time; the page with the move being looked at.
  const rowsPer = m.rowsPer || 9;
  const pairs = Math.ceil(m.sans.length / 2);
  const pages = Math.max(1, Math.ceil(pairs / rowsPer));
  const at = Math.min(Math.max(m.movePage ?? pages - 1, 0), pages - 1);
  let rows = "";
  for (let i = at * rowsPer; i < Math.min(pairs, at * rowsPer + rowsPer); i++) {
    const cell = (ply) => {
      if (ply >= m.sans.length) return `<span></span>`;
      const now = ply + 1 === m.viewPly;
      const last = ply + 1 === m.plies && !now;
      return `<button type="button" class="mv${now ? " now" : ""}${last ? " last" : ""}" data-ply="${ply + 1}">${esc(m.sans[ply])}</button>`;
    };
    rows += `<span class="n">${i + 1}.</span>${cell(i * 2)}${cell(i * 2 + 1)}`;
  }
  const pager = pages > 1
    ? `<span class="pager"><button type="button" class="btn" data-move-page="${at - 1}"${at === 0 ? " disabled" : ""} aria-label="Earlier moves">‹</button><button type="button" class="btn" data-move-page="${at + 1}"${at >= pages - 1 ? " disabled" : ""} aria-label="Later moves">›</button></span>`
    : "";
  const back = m.viewPly > 0, fwd = m.viewPly < m.plies;
  const review = `<div class="review"><button type="button" class="btn" data-review="start"${back ? "" : " disabled"} aria-label="Go to the start">|‹</button>` +
    `<button type="button" class="btn" data-review="back"${back ? "" : " disabled"} aria-label="One move back">‹</button>` +
    `<button type="button" class="btn" data-review="fwd"${fwd ? "" : " disabled"} aria-label="One move on">›</button>` +
    `<button type="button" class="btn" data-review="end"${fwd ? "" : " disabled"} aria-label="Back to now">›|</button></div>`;
  const btn = (act, icon, label, on = true, cls = "") => `<button type="button" class="btn ${cls}" data-act="${act}"${on ? "" : " disabled"}>${ICONS[icon]}<span>${label}</span></button>`;
  const playing = !m.over;
  const controls = `<div class="controls">` +
    btn("undo", "undo", "Undo", m.canUndo) + btn("redo", "redo", "Redo", m.canRedo) +
    btn("flip", "flip", "Flip board") + btn("view", "view", m.viewTop ? "Standard view" : "View from above") +
    btn("save", "save", "Save") + btn("export", "export", "Export") +
    btn("draw", "draw", "Offer draw", playing && m.plies > 0) + btn("resign", "resign", "Resign", playing) +
    btn("settings", "settings", "Settings") + btn("new", "new", "New game", true, "btn-primary") + `</div>`;
  const right = `<div class="side side-right"><div class="card moves"><h3>Moves ${pager}</h3><div class="move-rows">${rows || `<span></span><span class="n" style="text-align:left;grid-column:2/4">No moves yet.</span>`}</div>${review}</div>` +
    `<div class="card">${controls}</div></div>`;
  return left + right;
}
