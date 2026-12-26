import { randomInt } from "node:crypto";

export const TRACK_LENGTH = 48;
export const HOME_LENGTH = 5;
export const FINISHED = 53;
export const SAFE_SQUARES = Object.freeze([0, 6, 12, 18, 24, 30, 36, 42]);
export const PLAYER_STARTS = Object.freeze([0, 12, 24, 36]);

function assertPlayerCount(count) {
  if (!Number.isInteger(count) || count < 2 || count > 4) {
    throw new Error("player count must be between 2 and 4");
  }
}

export function createInitialGame(playerCount = 4, playerIds = []) {
  assertPlayerCount(playerCount);
  if (!Array.isArray(playerIds) || (playerIds.length && (playerIds.length !== playerCount || new Set(playerIds).size !== playerCount))) {
    throw new Error("player IDs must be unique and match the player count");
  }
  return {
    status: "active",
    turn: 0,
    lastRoll: null,
    players: Array.from({ length: playerCount }, (_, index) => ({
      id: playerIds[index] ?? String(index),
      pawns: [-1, -1, -1, -1]
    }))
  };
}

export function rollDie() {
  return randomInt(1, 7);
}

export function getLegalPawnMoves(game, playerIndex, dice) {
  if (!game || game.status !== "active") return [];
  if (!Number.isInteger(playerIndex) || playerIndex !== game.turn) return [];
  if (!Number.isInteger(dice) || dice < 1 || dice > 6) return [];
  const player = game.players[playerIndex];
  if (!player) return [];
  return player.pawns.flatMap((position, pawnIndex) => {
    if (position === FINISHED) return [];
    if (position === -1) return dice === 6 ? [pawnIndex] : [];
    return position >= 0 && position + dice <= FINISHED ? [pawnIndex] : [];
  });
}

export function applyMove(game, { playerIndex = game?.turn, pawnIndex, dice }) {
  if (!game || game.status !== "active") throw new Error("game is not active");
  if (playerIndex !== game.turn) throw new Error("not this player's turn");
  const legal = getLegalPawnMoves(game, playerIndex, dice);
  if (!legal.includes(pawnIndex)) throw new Error("illegal pawn move");

  const players = game.players.map(player => ({ ...player, pawns: [...player.pawns] }));
  const player = players[playerIndex];
  const previous = player.pawns[pawnIndex];
  const next = previous === -1 ? 0 : previous + dice;
  player.pawns[pawnIndex] = next;

  const captured = [];
  if (next >= 0 && next < TRACK_LENGTH) {
    const square = (PLAYER_STARTS[playerIndex] + next) % TRACK_LENGTH;
    if (!SAFE_SQUARES.includes(square)) {
      players.forEach((opponent, opponentIndex) => {
        if (opponentIndex === playerIndex) return;
        opponent.pawns = opponent.pawns.map((position, index) => {
          if (position >= 0 && position < TRACK_LENGTH &&
              (PLAYER_STARTS[opponentIndex] + position) % TRACK_LENGTH === square) {
            captured.push({ playerIndex: opponentIndex, pawnIndex: index });
            return -1;
          }
          return position;
        });
      });
    }
  }

  const won = player.pawns.every(position => position === FINISHED);
  const nextTurn = dice === 6 || won ? playerIndex : (playerIndex + 1) % players.length;
  return {
    game: {
      ...game,
      players,
      turn: nextTurn,
      lastRoll: dice,
      status: won ? "finished" : "active"
    },
    captured,
    won
  };
}
