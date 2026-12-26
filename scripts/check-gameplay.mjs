import { readFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/i)?.[1];
assert.ok(script, "Inline game script must exist");

function boot(saved = null, rolls = []) {
  const store = new Map();
  if (saved) store.set("chausar-match", JSON.stringify(saved));
  const localStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  };
  const noop = () => {};
  const ctx = new Proxy({
    createLinearGradient: () => ({ addColorStop: noop }),
    measureText: () => ({ width: 10 }),
  }, { get: (target, key) => key in target ? target[key] : noop, set: (target, key, value) => (target[key] = value, true) });
  const elements = new Map();
  const makeElement = (id) => ({
    id, style: {}, children: [], disabled: false, value: id === "count" ? "2" : id === "mode" ? "local" : "",
    append(child) { this.children.push(child); },
    set innerHTML(value) { this._innerHTML = value; this.children = []; },
    get innerHTML() { return this._innerHTML ?? ""; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 750, height: 750 }),
    getContext: () => ctx,
  });
  const document = {
    querySelector(selector) {
      const id = selector.replace(/^#/, "");
      if (!elements.has(id)) elements.set(id, makeElement(id));
      return elements.get(id);
    },
    createElement: (tag) => makeElement(tag),
  };
  const queue = [...rolls];
  const math = Object.create(Math);
  math.random = () => (queue.length ? queue.shift() : 0);
  vm.runInNewContext(script, { document, localStorage, Math: math, JSON, Number, Array, Set, setTimeout: () => 1, clearTimeout: () => {} });
  return { elements, localStorage };
}
function saved(pawns, turn = 0, mode = "local") {
  return { turn, mode, players: pawns.map((positions, i) => ({
    name: ["Ruby", "Emerald"][i], color: ["#d94b4b", "#279b73"][i], pawns: positions,
  })) };
}
function clickPawn(elements, x, y) {
  elements.get("board").onclick({ clientX: x * 50 + 25, clientY: y * 50 + 25 });
}
function state(localStorage) { return JSON.parse(localStorage.getItem("chausar-match")); }

// Six enters a pawn; six grants another roll; a subsequent non-six passes the turn.
{
  const { elements, localStorage } = boot(null, [0.999, 0.0]);
  elements.get("roll").onclick();
  clickPawn(elements, 2, 2);
  assert.equal(state(localStorage).players[0].pawns[0], 0, "A six must bring a pawn onto its entry square");
  assert.equal(state(localStorage).turn, 0, "A six must retain the turn");
  elements.get("roll").onclick();
  clickPawn(elements, 6, 1);
  assert.equal(state(localStorage).players[0].pawns[0], 1, "A regular roll must advance the pawn");
  assert.equal(state(localStorage).turn, 1, "A non-six must pass the turn");
}

// A pawn landing on a non-safe occupied square captures the opponent.
{
  const { elements, localStorage } = boot(saved([[4, -1, -1, -1], [41, -1, -1, -1]]), [0.0]);
  elements.get("roll").onclick();
  clickPawn(elements, 6, 5);
  const match = state(localStorage);
  assert.equal(match.players[0].pawns[0], 5, "Moving pawn should advance to the contested square");
  assert.equal(match.players[1].pawns[0], -1, "Captured pawn should return to its yard");
}

// Safe squares must not capture an opponent.
{
  const { elements, localStorage } = boot(saved([[5, -1, -1, -1], [42, -1, -1, -1]]), [0.0]);
  elements.get("roll").onclick();
  clickPawn(elements, 5, 6);
  const match = state(localStorage);
  assert.equal(match.players[0].pawns[0], 6);
  assert.equal(match.players[1].pawns[0], 42, "Opponent on a safe square must remain in play");
}

// Exact finish is accepted; a player with four finished pawns cannot roll again.
{
  const { elements, localStorage } = boot(saved([[52, 53, 53, 53], [-1, -1, -1, -1]]), [0.0]);
  elements.get("roll").onclick();
  clickPawn(elements, 7, 6);
  assert.equal(state(localStorage).players[0].pawns[0], 53, "Exact roll must finish the pawn");
  assert.equal(elements.get("roll").disabled, true, "Winning player must not be able to roll again");
}

// If no pawn can move, the turn advances.
{
  const { elements, localStorage } = boot(saved([[-1, -1, -1, -1], [-1, -1, -1, -1]]), [0.0]);
  elements.get("roll").onclick();
  assert.equal(state(localStorage).turn, 1, "No-legal-move roll must pass the turn");
}


// A six grants the extra turn even when every pawn is blocked by exact-finish rules.
{
  const { elements, localStorage } = boot(saved([[52, 52, 52, 52], [-1, -1, -1, -1]]), [0.999]);
  elements.get("roll").onclick();
  assert.equal(state(localStorage).turn, 0, "A blocked six must retain the player's bonus turn");
}

// A saved computer match restores its mode before player-count validation.
{
  const snapshot = saved([[0, -1, -1, -1], [-1, -1, -1, -1]], 1, "computer");
  const { elements, localStorage } = boot(snapshot);
  assert.equal(elements.get("mode").value, "computer", "Saved computer mode must be restored");
  assert.equal(elements.get("count").disabled, true, "Computer mode must lock the player count");
  assert.equal(state(localStorage).players.length, 2, "Computer match must restore with two seats");
  assert.equal(state(localStorage).turn, 1, "Saved active player must be restored");
}

assert.match(html, /id="mode"/, "Game mode selector must be available");
assert.match(html, /value="computer">Play vs computer/, "Solo computer mode must be selectable");
assert.match(html, /function scheduleComputerTurn\(\)/, "Computer opponent turn handler must exist");
assert.match(html, /score\+=500/, "Computer opponent should prioritize a capture when available");
assert.match(html, /mode:modeEl\.value/, "Selected game mode must persist with the saved match");

console.log("Gameplay regression checks passed: entry, movement, six bonus, turn change, capture, safe squares, exact finish and blocked turn.");
