/**
 * The wall's chess, what shows round the board (David, 2026-12-20): public/chess/ui.mjs. Properties: every name and
 * every typed text is escaped wherever it shows (players, game names, the export, the typing field, dialogs); a game
 * can start only with its players picked; the saved list pages five at a time; the typing keys add, shift, delete and
 * clear within the limit; dark or light ink is picked to read on any colour; the game panels show whose move it is,
 * check, the material lead and the moves as numbered pairs; the one filled action is last.
 */
import { describe, expect, it } from "vitest";
import * as UI from "../public/chess/ui.mjs";
import { ChessGame, parseUci } from "../public/chess/game.mjs";

const evil = `<img src=x onerror="alert(1)">`;
const person = { kind: "person", name: evil };
const guest = { kind: "guest", name: "Sam" };
const roster = [{ ...person, color: "#2f7d4f" }, { ...guest }, { kind: "guest", name: "Guest" }];
const noRaw = (html: string) => {
  expect(html).not.toContain("<img src=x");
  expect(html).not.toContain('onerror="');
};

describe("escaping", () => {
  it("escapes a family name on New game, Saved games, Players, the game panels and dialogs", () => {
    noRaw(UI.renderNewGame({ type: "two", white: person, black: guest, human: null, humanColor: "w", level: "medium", start: null }, roster));
    noRaw(UI.renderNewGame({ type: "computer", white: null, black: null, human: person, humanColor: "w", level: "easy", start: { label: evil } }, roster));
    const g = { id: "g_000000000001", name: evil, type: "two", level: null, white: person, black: guest, status: "playing", turn: "w", plies: 0, fullMoves: 1, result: "*", updatedAt: "2026-12-20T10:00:00Z" };
    noRaw(UI.renderSaved([g], 0, new Date("2026-12-20T12:00:00Z"), evil));
    noRaw(UI.renderPlayers([{ name: evil, color: "#123456" }], [{ id: "u_00000001", name: evil, color: null }], { [evil]: "w" }));
    noRaw(UI.renderConfirm({ title: evil, body: evil, yes: evil, alt: { label: evil, value: "b" } }));
    noRaw(UI.renderTyping({ title: evil, text: evil, placeholder: evil, action: evil, note: evil }));
    noRaw(UI.renderExport(`[White "${evil}"]`, evil));
    noRaw(UI.renderHome({ name: evil }));
    noRaw(UI.avatar({ kind: "guest", name: "<" }));
    const game = new ChessGame();
    noRaw(UI.renderGame({
      white: person, black: guest, level: null, roster, turn: "w", thinking: false, check: false, over: false, outcome: null,
      names: { w: evil, b: "Sam" }, captured: { w: [], b: [] }, material: 0, top: "b", sans: game.sans(), viewPly: 0, plies: 0,
      canUndo: false, canRedo: false, viewTop: false, portraits: null,
    }));
  });
});

describe("New game", () => {
  it("starts only with the players picked", () => {
    expect(UI.startable({ type: "two", white: guest, black: null })).toBe(false);
    expect(UI.startable({ type: "two", white: guest, black: guest })).toBe(true);
    expect(UI.startable({ type: "computer", human: null })).toBe(false);
    expect(UI.startable({ type: "computer", human: guest })).toBe(true);
    const html = UI.renderNewGame({ type: "two", white: guest, black: null, human: null, humanColor: "w", level: "medium", start: null }, roster);
    expect(html).toMatch(/data-new="start" disabled/);
    expect(html).toContain('data-white="guest:Sam" aria-pressed="true"');
  });

  it("names each level and what it is like", () => {
    const html = UI.renderNewGame({ type: "computer", white: null, black: null, human: guest, humanColor: "b", level: "hard", start: null }, roster);
    expect(html).toContain('data-level="hard" aria-pressed="true"');
    expect(html).toContain(UI.LEVEL_NOTES.hard);
    expect(UI.playerLabel({ kind: "computer", name: "Computer" }, "easy")).toBe("Computer, Easy");
  });
});

describe("lists and typing", () => {
  it("pages saved games five at a time", () => {
    const games = Array.from({ length: 12 }, (_, i) => ({ id: "g_" + String(i).padStart(12, "0"), name: "Game " + i, type: "two", level: null, white: guest, black: guest, status: "checkmate", result: "1-0", turn: "b", plies: 20, fullMoves: 11, updatedAt: "2026-12-19T10:00:00Z" }));
    const p0 = UI.renderSaved(games, 0);
    expect((p0.match(/data-open=/g) || []).length).toBe(5);
    expect(p0).toContain("Page 1 of 3");
    const p2 = UI.renderSaved(games, 9);
    expect((p2.match(/data-open=/g) || []).length).toBe(2);
    expect(p2).toContain("Page 3 of 3");
    expect(UI.gameLine(games[0]).state).toBe("Checkmate 1-0");
  });

  it("types, shifts, deletes and clears within the limit", () => {
    expect(UI.typeKey("Sa", "m", false)).toBe("Sam");
    expect(UI.typeKey("", "s", true)).toBe("S");
    expect(UI.typeKey("Sam", "space", false)).toBe("Sam ");
    expect(UI.typeKey("Sam", "back", false)).toBe("Sa");
    expect(UI.typeKey("Sam", "clear", false)).toBe("");
    expect(UI.typeKey("x".repeat(30), "y", false, 30)).toBe("x".repeat(30));
  });

  it("picks ink that reads on the colour", () => {
    expect(UI.inkOn("#ffffff")).toBe("#1d1f24");
    expect(UI.inkOn("#1d1f24")).toBe("#fff");
    expect(UI.inkOn("not a colour")).toBe("#fff");
    expect(UI.guestColor("Sam")).toBe(UI.guestColor("Sam"));
  });
});

describe("the game panels", () => {
  const base = (g: ChessGame, extra: Record<string, unknown> = {}) => ({
    white: guest, black: { kind: "computer", name: "Computer" }, level: "medium", roster, turn: g.turn(), thinking: false, check: g.inCheck(),
    over: g.isOver(), outcome: g.outcome(), names: { w: "Sam", b: "Computer" }, captured: g.captured(), material: g.material(), top: "b",
    sans: g.sans(), viewPly: g.plies(), plies: g.plies(), canUndo: g.canUndo(), canRedo: g.canRedo(), viewTop: false, portraits: null, ...extra,
  });
  const play = (line: string) => { const g = new ChessGame(); for (const u of line.split(" ")) g.play(parseUci(u)!); return g; };

  it("shows the moves as numbered pairs with the last one marked, and the material lead", () => {
    const g = play("e2e4 d7d5 e4d5");
    const html = UI.renderGame(base(g));
    expect(html).toMatch(/<span class="n">1\.<\/span><button[^>]*data-ply="1">e4<\/button><button[^>]*data-ply="2">d5<\/button><span class="n">2\.<\/span><button type="button" class="mv now" data-ply="3">exd5<\/button>/);
    expect(html).toContain('<span class="plus">+1</span>');
  });

  it("says check, thinking and the ending, and locks moves while looking back", () => {
    const check = play("e2e4 d7d6 f1b5"); // Bb5+
    expect(UI.renderGame(base(check))).toContain("Check! To move");
    expect(UI.renderGame(base(play("e2e4"), { thinking: true }))).toContain('<span class="dots">Thinking</span>');
    const mate = play("f2f3 e7e5 g2g4 d8h4");
    const over = UI.renderGame(base(mate, { names: { w: "Sam", b: "Computer" } }));
    expect(over).toContain("Checkmate. Computer wins.");
    expect(over).toMatch(/data-act="resign" disabled/);
    const back = UI.renderGame(base(play("e2e4 e7e5"), { viewPly: 1 }));
    expect(back).toContain("Looking back at move 1");
  });

  it("puts the one filled action, New game, last", () => {
    const html = UI.renderGame(base(new ChessGame()));
    const acts = [...html.matchAll(/data-act="([a-z]+)"/g)].map((m) => m[1]);
    expect(acts.at(-1)).toBe("new");
    expect((html.match(/btn-primary/g) || []).length).toBe(1);
    expect(html).toMatch(/data-act="undo" disabled/);
  });
});

describe("Chess settings", () => {
  const settings = { sound: true, speed: "normal", board: "walnut", finish: "boxwood", orientation: "white", camera: "standard", defaultLevel: "easy", defaultPlayers: "last" };

  it("Sound is one switch that asks for the opposite of what shows (David, 2026-12-24; fails if a tap saved what already shows)", () => {
    for (const sound of [true, false]) {
      expect(UI.renderSettings({ ...settings, sound })).toContain(`role="switch" aria-checked="${sound}" aria-label="Sound" data-set="sound" data-v="${!sound}"`);
    }
    expect(UI.renderSettings(settings)).not.toMatch(/>(Off|On)<\/button>/);
  });
});
