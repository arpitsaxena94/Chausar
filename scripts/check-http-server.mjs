import assert from "node:assert/strict";
import { once } from "node:events";
import { WebSocket } from "ws";
import { createGameServer } from "../server/http-server.mjs";

const { server, wss } = createGameServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
const base = "http://127.0.0.1:" + address.port;

try {
  const health = await fetch(base + "/health");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });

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

  const socket = new WebSocket("ws://127.0.0.1:" + address.port + "/ws/rooms/" + created.room.code +
    "?seatId=" + encodeURIComponent(created.seat.id) + "&token=" + encodeURIComponent(created.seat.token));
  const initial = new Promise((resolve, reject) => {
    socket.once("message", data => resolve(JSON.parse(data.toString())));
    socket.once("error", reject);
  });
  await once(socket, "open");
  const firstEvent = await initial;
  assert.equal(firstEvent.type, "ROOM_STATE");
  assert.equal(firstEvent.room.seats.length, 2);

  const broadcastPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("room broadcast timeout")), 3000);
    socket.once("message", data => { clearTimeout(timeout); resolve(JSON.parse(data.toString())); });
  });
  const started = await fetch(base + "/api/rooms/" + created.room.code + "/start", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ seatId: created.seat.id, token: created.seat.token })
  });
  assert.equal(started.status, 200);
  assert.equal((await started.json()).room.status, "active");

  const broadcast = await broadcastPromise;
  assert.equal(broadcast.type, "ROOM_STATE");
  assert.equal(broadcast.room.status, "active");
  const socketClosed = once(socket, "close");
  socket.close();
  await socketClosed;
  assert.equal(joined.room.seats.length, 2);
} finally {
  for (const client of wss.clients) client.terminate();
  await new Promise(resolve => wss.close(resolve));
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
console.log("HTTP and WebSocket room API checks passed.");
