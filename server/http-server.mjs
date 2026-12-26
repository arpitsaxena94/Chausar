import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import { RoomManager } from "./room-manager.mjs";
import { PostgresRoomManager } from "./postgres-room-manager.mjs";
import { applyMove, createInitialGame, getLegalPawnMoves, rollDie } from "./game-engine.mjs";

const MAX_BODY_BYTES = 8 * 1024;
const allowedOrigin = process.env.CORS_ORIGIN || "";

function sendJson(response, status, data) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(data));
}

async function readJson(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw Object.assign(new Error("request body too large"), { status: 413 });
  }
  if (!body) return {};
  try { return JSON.parse(body); }
  catch { throw Object.assign(new Error("invalid JSON body"), { status: 400 }); }
}

function errorStatus(error) {
  if (/not found/.test(error.message)) return 404;
  if (/credentials|token/.test(error.message)) return 401;
  if (/full|accepting|host|at least|already/.test(error.message)) return 409;
  if (/capacity/.test(error.message)) return 400;
  if (/expired/.test(error.message)) return 410;
  return error.status || 400;
}

export function createGameServer({ roomManager = new RoomManager(), rollDieFn = rollDie } = {}) {
  const clients = new Map();
  const games = new Map();

  function broadcast(code, event) {
    for (const client of clients.get(String(code).toUpperCase()) || []) {
      if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(event));
    }
  }

  function gameEvent(state, extra = {}) {
    return {
      type: "GAME_STATE",
      game: state.game,
      pendingRoll: state.pendingRoll,
      legalPawns: state.legalPawns,
      ...extra
    };
  }

  function broadcastGame(code, state, extra = {}) {
    broadcast(code, gameEvent(state, extra));
  }

  function sendError(ws, error) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ERROR", error }));
  }

  async function handleGameMessage(ws, message) {
    let auth;
    try {
      auth = await roomManager.authenticateSeat(ws.roomCode, ws.seatId, ws.seatToken);
    } catch (error) {
      sendError(ws, error.message);
      return;
    }
    if (message?.type === "PING") {
      ws.send(JSON.stringify({ type: "PONG", at: Date.now() }));
      return;
    }

    const state = games.get(ws.roomCode);
    if (!state || auth.room.status !== "active" || state.game.status !== "active") {
      sendError(ws, "match is not active");
      return;
    }
    const currentPlayer = state.game.players[state.game.turn];
    if (!currentPlayer || currentPlayer.id !== ws.seatId) {
      sendError(ws, "not your turn");
      return;
    }

    if (message?.type === "ROLL") {
      if (state.pendingRoll !== null) {
        sendError(ws, "move the rolled pawn before rolling again");
        return;
      }
      const dice = rollDieFn();
      if (!Number.isInteger(dice) || dice < 1 || dice > 6) {
        sendError(ws, "server dice generator returned an invalid result");
        return;
      }
      const legalPawns = getLegalPawnMoves(state.game, state.game.turn, dice);
      if (legalPawns.length === 0) {
        state.game = {
          ...state.game,
          lastRoll: dice,
          turn: dice === 6 ? state.game.turn : (state.game.turn + 1) % state.game.players.length
        };
        state.pendingRoll = null;
        state.legalPawns = [];
        await roomManager.saveGame?.(ws.roomCode, state);
        broadcastGame(ws.roomCode, state, { turnAdvanced: true });
        return;
      }
      state.pendingRoll = dice;
      state.legalPawns = legalPawns;
      await roomManager.saveGame?.(ws.roomCode, state);
      broadcastGame(ws.roomCode, state);
      return;
    }

    if (message?.type === "MOVE") {
      if (state.pendingRoll === null) {
        sendError(ws, "roll the dice before moving");
        return;
      }
      try {
        const result = applyMove(state.game, {
          playerIndex: state.game.turn,
          pawnIndex: message.pawnIndex,
          dice: state.pendingRoll
        });
        state.game = result.game;
        state.pendingRoll = null;
        state.legalPawns = [];
        await roomManager.saveGame?.(ws.roomCode, state);
        broadcastGame(ws.roomCode, state, { captured: result.captured, won: result.won });
      } catch (error) {
        sendError(ws, error.message);
      }
      return;
    }

    sendError(ws, "unsupported event");
  }

  const server = createServer(async (request, response) => {
    const origin = request.headers.origin;
    if (origin && allowedOrigin && origin !== allowedOrigin) return sendJson(response, 403, { error: "origin not allowed" });
    if (origin) response.setHeader("access-control-allow-origin", allowedOrigin || origin);
    response.setHeader("access-control-allow-methods", "GET,POST,OPTIONS");
    response.setHeader("access-control-allow-headers", "content-type");
    if (request.method === "OPTIONS") { response.writeHead(204); return response.end(); }
    const url = new URL(request.url || "/", "http://localhost");
    try {
      if (request.method === "GET" && url.pathname === "/health") {
        if (roomManager.pool) await roomManager.pool.query("SELECT 1");
        return sendJson(response, 200, { status: "ok", database: roomManager.pool ? "connected" : "memory" });
      }
      if (request.method === "POST" && url.pathname === "/api/rooms") {
        const body = await readJson(request);
        const result = await roomManager.createRoom({ displayName: body.displayName, capacity: body.capacity ?? 4 });
        return sendJson(response, 201, result);
      }
      const join = url.pathname.match(/^\/api\/rooms\/([A-Fa-f0-9]{8})\/join$/);
      if (request.method === "POST" && join) {
        const body = await readJson(request);
        const result = await roomManager.joinRoom(join[1], { displayName: body.displayName });
        broadcast(join[1], { type: "ROOM_STATE", room: result.room });
        return sendJson(response, 200, result);
      }
      const start = url.pathname.match(/^\/api\/rooms\/([A-Fa-f0-9]{8})\/start$/);
      if (request.method === "POST" && start) {
        const body = await readJson(request);
        const room = await roomManager.startRoom(start[1], body.seatId, body.token);
        const code = start[1].toUpperCase();
        games.set(code, {
          game: createInitialGame(room.seats.length, room.seats.map(seat => seat.id)),
          pendingRoll: null,
          legalPawns: []
        });
        await roomManager.saveGame?.(code, games.get(code));
        broadcast(code, { type: "ROOM_STATE", room });
        broadcastGame(code, games.get(code));
        return sendJson(response, 200, { room });
      }
      return sendJson(response, 404, { error: "route not found" });
    } catch (error) {
      return sendJson(response, errorStatus(error), { error: error.message });
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY_BYTES });
  server.on("upgrade", async (request, socket, head) => {
    const url = new URL(request.url || "/", "http://localhost");
    const match = url.pathname.match(/^\/ws\/rooms\/([A-Fa-f0-9]{8})$/);
    const origin = request.headers.origin;
    if (!match || (origin && allowedOrigin && origin !== allowedOrigin)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, async ws => {
      ws.roomCode = match[1].toUpperCase();
      ws.authenticated = false;
      const authTimer = setTimeout(() => ws.close(1008, "authentication timeout"), 5000);

      ws.on("message", async raw => {
        let message;
        try { message = JSON.parse(raw.toString()); }
        catch { ws.close(1007, "invalid JSON"); return; }

        if (!ws.authenticated) {
          if (message?.type !== "AUTH" || typeof message.seatId !== "string" || typeof message.token !== "string") {
            ws.close(1008, "AUTH required");
            return;
          }
          try {
            const auth = await roomManager.authenticateSeat(ws.roomCode, message.seatId, message.token);
            ws.authenticated = true;
            ws.seatId = message.seatId;
            ws.seatToken = message.token;
            clearTimeout(authTimer);
            ws.send(JSON.stringify({ type: "ROOM_STATE", room: auth.room, self: auth.seat }));
            if (!clients.has(ws.roomCode)) clients.set(ws.roomCode, new Set());
            clients.get(ws.roomCode).add(ws);
            let current = games.get(ws.roomCode);
            if (!current && auth.room.status === "active" && roomManager.loadGame) {
              current = await roomManager.loadGame(ws.roomCode);
              if (current) games.set(ws.roomCode, current);
            }
            if (current) ws.send(JSON.stringify(gameEvent(current)));
          } catch {
            ws.close(1008, "invalid seat credentials");
          }
          return;
        }

        handleGameMessage(ws, message).catch(error => sendError(ws, "server error: " + error.message));
      });

      ws.on("close", () => {
        clearTimeout(authTimer);
        const group = clients.get(ws.roomCode);
        group?.delete(ws);
        if (group?.size === 0) clients.delete(ws.roomCode);
      });
    });
  });

  return { server, wss, roomManager, games };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const roomManager = process.env.DATABASE_URL ? new PostgresRoomManager() : new RoomManager();
  const { server } = createGameServer({ roomManager });
  const port = Number(process.env.PORT || 10000);
  server.listen(port, "0.0.0.0", () => process.stdout.write("Chausar game API listening on " + port + "\n"));
}
