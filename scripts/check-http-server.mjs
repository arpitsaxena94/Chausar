import assert from "node:assert/strict";
import { once } from "node:events";
import { WebSocket } from "ws";
import { createGameServer } from "../server/http-server.mjs";

const diceSequence = [2, 6];
const { server, wss } = createGameServer({ rollDieFn: () => diceSequence.shift() ?? 6 });
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
const base = "http://127.0.0.1:" + address.port;
const wsBase = "ws://127.0.0.1:" + address.port;

function nextMessage(socket, expectedType = null) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("WebSocket message timeout" + (expectedType ? ": " + expectedType : ""))), 3000);
    const onMessage = data => {
      const event = JSON.parse(data.toString());
      if (expectedType && event.type !== expectedType) {
        socket.once("message", onMessage);
        return;
      }
      clearTimeout(timeout);
      resolve(event);
    };
    socket.once("message", onMessage);
    socket.once("error", error => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

async function connectSeat(seat, roomCode) {
  const socket = new WebSocket(wsBase + "/ws/rooms/" + roomCode);
  await once(socket, "open");
  const initial = nextMessage(socket, "ROOM_STATE");
  socket.send(JSON.stringify({ type: "AUTH", seatId: seat.id, token: seat.token }));
  const event = await initial;
  assert.equal(event.type, "ROOM_STATE");
  return socket;
}

try {
  const health = await fetch(base + "/health");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok", database: "memory" });

  const createdResponse = await fetch(base + "/api/rooms", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName: "Host", capacity: 2 })
  });
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json();

  const joinedResponse = await fetch(base + "/api/rooms/" + created.room.code + "/join", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName: "Guest" })
  });
  assert.equal(joinedResponse.status, 200);
  const joined = await joinedResponse.json();
  assert.equal(joined.room.seats.length, 2);

  const hostSocket = await connectSeat(created.seat, created.room.code);
  const guestSocket = await connectSeat(joined.seat, created.room.code);

  const hostRoomEvent = nextMessage(hostSocket, "ROOM_STATE");
  const hostGameEvent = nextMessage(hostSocket, "GAME_STATE");
  const guestRoomEvent = nextMessage(guestSocket, "ROOM_STATE");
  const guestGameEvent = nextMessage(guestSocket, "GAME_STATE");
  const started = await fetch(base + "/api/rooms/" + created.room.code + "/start", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ seatId: created.seat.id, token: created.seat.token })
  });
  assert.equal(started.status, 200);
  assert.equal((await started.json()).room.status, "active");

  const [hostRoom, hostGame, guestRoom, guestGame] = await Promise.all([
    hostRoomEvent, hostGameEvent, guestRoomEvent, guestGameEvent
  ]);
  assert.equal(hostRoom.type, "ROOM_STATE");
  assert.equal(guestRoom.type, "ROOM_STATE");
  assert.equal(hostGame.type, "GAME_STATE");
  assert.equal(guestGame.type, "GAME_STATE");
  assert.equal(hostGame.game.players[0].id, created.seat.id);
  assert.equal(hostGame.game.players[1].id, joined.seat.id);

  const hostRollEvent = nextMessage(hostSocket);
  const guestRollEvent = nextMessage(guestSocket);
  hostSocket.send(JSON.stringify({ type: "ROLL", dice: 6 }));
  const [hostNoMove, guestNoMove] = await Promise.all([hostRollEvent, guestRollEvent]);
  assert.equal(hostNoMove.game.lastRoll, 2, "server must ignore client-supplied dice");
  assert.equal(hostNoMove.turnAdvanced, true);
  assert.equal(hostNoMove.game.turn, 1);
  assert.deepEqual(guestNoMove.game, hostNoMove.game);

  const wrongTurn = nextMessage(hostSocket);
  hostSocket.send(JSON.stringify({ type: "ROLL" }));
  assert.match((await wrongTurn).error, /not your turn/);

  const guestRoll = nextMessage(guestSocket);
  const hostRoll = nextMessage(hostSocket);
  guestSocket.send(JSON.stringify({ type: "ROLL" }));
  const [guestRolled, hostSawRoll] = await Promise.all([guestRoll, hostRoll]);
  assert.equal(guestRolled.pendingRoll, 6);
  assert.deepEqual(guestRolled.legalPawns, [0, 1, 2, 3]);
  assert.deepEqual(hostSawRoll.game, guestRolled.game);

  const invalidMove = nextMessage(guestSocket);
  guestSocket.send(JSON.stringify({ type: "MOVE", pawnIndex: 99, dice: 1 }));
  assert.match((await invalidMove).error, /illegal pawn move/);

  const guestMoved = nextMessage(guestSocket);
  const hostSawMove = nextMessage(hostSocket);
  guestSocket.send(JSON.stringify({ type: "MOVE", pawnIndex: 0, dice: 1 }));
  const [moved, hostMoved] = await Promise.all([guestMoved, hostSawMove]);
  assert.equal(moved.game.players[1].pawns[0], 0, "server-applied six, not spoofed client dice");
  assert.equal(moved.game.turn, 1, "server applies the six-roll bonus turn");
  assert.deepEqual(hostMoved.game, moved.game);

  const hostClosed = once(hostSocket, "close");
  const guestClosed = once(guestSocket, "close");
  hostSocket.close();
  guestSocket.close();
  await Promise.all([hostClosed, guestClosed]);
} finally {
  for (const client of wss.clients) client.terminate();
  await new Promise(resolve => wss.close(resolve));
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
console.log("HTTP, WebSocket, server dice and authoritative move checks passed.");
