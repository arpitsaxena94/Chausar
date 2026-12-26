import assert from "node:assert/strict";
import { applyMove, createInitialGame, getLegalPawnMoves, FINISHED } from "../server/game-engine.mjs";

let game = createInitialGame(2);
assert.deepEqual(getLegalPawnMoves(game, 0, 5), []);
assert.deepEqual(getLegalPawnMoves(game, 0, 6), [0, 1, 2, 3]);

let result = applyMove(game, { playerIndex: 0, pawnIndex: 0, dice: 6 });
game = result.game;
assert.equal(game.players[0].pawns[0], 0);
assert.equal(game.turn, 0, "six grants an extra turn");

game = {
  ...game,
  players: [
    { id: "0", pawns: [8, -1, -1, -1] },
    { id: "1", pawns: [46, -1, -1, -1] }
  ],
  turn: 0
};
result = applyMove(game, { playerIndex: 0, pawnIndex: 0, dice: 2 });
assert.deepEqual(result.captured, [{ playerIndex: 1, pawnIndex: 0 }]);
assert.equal(result.game.players[1].pawns[0], -1);
assert.equal(result.game.turn, 1);

game = {
  ...game,
  players: [
    { id: "0", pawns: [5, -1, -1, -1] },
    { id: "1", pawns: [42, -1, -1, -1] }
  ],
  turn: 0
};
result = applyMove(game, { playerIndex: 0, pawnIndex: 0, dice: 1 });
assert.equal(result.captured.length, 0, "safe squares cannot be captured");

game = {
  ...game,
  players: [
    { id: "0", pawns: [52, -1, -1, -1] },
    { id: "1", pawns: [-1, -1, -1, -1] }
  ],
  turn: 0
};
result = applyMove(game, { playerIndex: 0, pawnIndex: 0, dice: 1 });
assert.equal(result.game.players[0].pawns[0], FINISHED);
assert.equal(result.won, false);

game = {
  ...game,
  players: [
    { id: "0", pawns: [52, 53, 53, 53] },
    { id: "1", pawns: [-1, -1, -1, -1] }
  ],
  turn: 0
};
result = applyMove(game, { playerIndex: 0, pawnIndex: 0, dice: 1 });
assert.equal(result.won, true);
assert.equal(result.game.status, "finished");
assert.throws(() => applyMove(result.game, { playerIndex: 0, pawnIndex: 0, dice: 1 }), /not active/);
assert.throws(() => applyMove(createInitialGame(2), { playerIndex: 1, pawnIndex: 0, dice: 6 }), /not this player's turn/);
assert.throws(() => applyMove(createInitialGame(2), { playerIndex: 0, pawnIndex: 0, dice: 3 }), /illegal pawn move/);

// Reject malformed game sizes and ambiguous seat identities.
for (const count of [0, 1, 5, -1, 2.5]) {
  assert.throws(() => createInitialGame(count), /player count/);
}
assert.equal(createInitialGame(3).players.length, 3);
assert.equal(createInitialGame(4).players.length, 4);
assert.throws(() => createInitialGame(2, ["same", "same"]), /unique/);
assert.throws(() => createInitialGame(2, ["only-one"]), /match the player count/);
assert.deepEqual(
  createInitialGame(2, ["host-seat", "guest-seat"]).players.map(player => player.id),
  ["host-seat", "guest-seat"]
);

// Dice validation and turn ownership must not expose moves for an invalid request.
const initial = createInitialGame(2);
for (const dice of [0, 7, -1, 1.5, NaN]) {
  assert.deepEqual(getLegalPawnMoves(initial, 0, dice), [], "invalid dice must produce no legal moves");
}
assert.deepEqual(getLegalPawnMoves(initial, 1, 6), [], "only the active seat can move");
assert.deepEqual(getLegalPawnMoves({ ...initial, status: "finished" }, 0, 6), [], "finished games have no legal moves");

// A finished pawn cannot move again, and a pawn cannot overshoot the finish.
const edgeGame = {
  status: "active",
  turn: 0,
  lastRoll: null,
  players: [
    { id: "0", pawns: [52, FINISHED, -1, -1] },
    { id: "1", pawns: [-1, -1, -1, -1] }
  ]
};
assert.deepEqual(getLegalPawnMoves(edgeGame, 0, 2), [], "overshooting and finished pawns are not movable");
assert.deepEqual(getLegalPawnMoves(edgeGame, 0, 1), [0], "exact finish remains legal");
assert.throws(() => applyMove(edgeGame, { playerIndex: 0, pawnIndex: 1, dice: 1 }), /illegal pawn move/);

// A six retains the turn; a non-six advances it, including in a three-seat match.
const threeSeat = createInitialGame(3, ["a", "b", "c"]);
const entered = applyMove(threeSeat, { playerIndex: 0, pawnIndex: 2, dice: 6 });
assert.equal(entered.game.turn, 0);
const advanced = applyMove({
  ...entered.game,
  players: entered.game.players.map((player, index) =>
    index === 0 ? { ...player, pawns: [1, -1, -1, 0] } : player
  )
}, { playerIndex: 0, pawnIndex: 0, dice: 2 });
assert.equal(advanced.game.turn, 1, "non-six advances to the next seat");

console.log("Authoritative game engine checks passed, including validation and movement edge cases.");
