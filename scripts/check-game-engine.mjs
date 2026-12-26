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
    { id: "0", pawns: [10, -1, -1, -1] },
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

console.log("Authoritative game engine checks passed.");
