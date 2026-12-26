import assert from "node:assert/strict";
import WebSocket from "ws";

const baseUrl = (process.env.CHAUSAR_API_URL || "https://chausar-online-api.onrender.com").replace(/\/$/, "");
const timeoutMs = 20_000;

async function requestJson(path, body) {
  const response = await fetch(baseUrl + path, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs)
  });
  const data = await response.json().catch(() => ({}));
  assert.equal(response.ok, true, `${path} returned HTTP ${response.status}: ${JSON.stringify(data)}`);
  return data;
}

async function waitForHealth() {
  let lastError;
  for (let attempt = 0; attempt < 18; attempt += 1) {
    try {
      const health = await requestJson("/health");
      assert.equal(health.status, "ok");
      assert.equal(health.database, "connected", "live API must use Neon, not in-memory storage");
      return health;
    } catch (error) {
      lastError = error;
      await new Promise(resolve => setTimeout(resolve, 5_000));
    }
  }
  throw lastError || new Error("API did not become healthy");
}

function createInbox(socket) {
  const messages = [];
  const waiters = [];
  socket.on("message", raw => {
    let message;
    try { message = JSON.parse(raw.toString()); } catch { return; }
    messages.push(message);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      if (waiters[i].predicate(message)) {
        const [waiter] = waiters.splice(i, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(message);
      }
    }
  });
  return {
    waitFor(predicate, timeout = timeoutMs) {
      const existing = messages.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, reject, timer: null };
        waiter.timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          reject(new Error("Timed out waiting for WebSocket message"));
        }, timeout);
        waiters.push(waiter);
      });
    }
  };
}

async function connectSeat(roomCode, seat) {
  const socket = new WebSocket(`${baseUrl.replace(/^http/, "ws")}/ws/rooms/${roomCode}`);
  const inbox = createInbox(socket);
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
    setTimeout(() => reject(new Error("WebSocket open timed out")), timeoutMs);
  });
  socket.send(JSON.stringify({ type: "AUTH", seatId: seat.id, token: seat.token }));
  const room = await inbox.waitFor(message => message.type === "ROOM_STATE" || message.type === "ERROR");
  assert.equal(room.type, "ROOM_STATE", `WebSocket auth failed: ${room.error || "unknown error"}`);
  return { socket, inbox };
}

const sockets = [];
try {
  const health = await waitForHealth();
  const created = await requestJson("/api/rooms", { displayName: "CI Host", capacity: 2 });
  assert.match(created.room.code, /^[A-F0-9]{8}$/);
  const joined = await requestJson(`/api/rooms/${created.room.code}/join`, { displayName: "CI Guest" });
  assert.equal(joined.room.seats.length, 2);

  const host = await connectSeat(created.room.code, created.seat);
  sockets.push(host.socket);
  const guest = await connectSeat(created.room.code, joined.seat);
  sockets.push(guest.socket);

  const started = await requestJson(`/api/rooms/${created.room.code}/start`, {
    seatId: created.seat.id,
    token: created.seat.token
  });
  assert.equal(started.room.status, "active");

  const [hostStart, guestStart] = await Promise.all([
    host.inbox.waitFor(message => message.type === "GAME_STATE"),
    guest.inbox.waitFor(message => message.type === "GAME_STATE")
  ]);
  assert.deepEqual(hostStart.game, guestStart.game, "both seats must receive the same initial game state");

  host.socket.send(JSON.stringify({ type: "ROLL" }));
  const [hostRoll, guestRoll] = await Promise.all([
    host.inbox.waitFor(message => message.type === "GAME_STATE" && Number.isInteger(message.game?.lastRoll)),
    guest.inbox.waitFor(message => message.type === "GAME_STATE" && Number.isInteger(message.game?.lastRoll))
  ]);
  assert.ok(hostRoll.game.lastRoll >= 1 && hostRoll.game.lastRoll <= 6);
  assert.deepEqual(hostRoll.game, guestRoll.game, "both seats must receive the same authoritative dice state");

  if (hostRoll.pendingRoll !== null && hostRoll.legalPawns.length > 0) {
    host.socket.send(JSON.stringify({ type: "MOVE", pawnIndex: hostRoll.legalPawns[0] }));
    const [hostMove, guestMove] = await Promise.all([
      host.inbox.waitFor(message => message.type === "GAME_STATE" && message.pendingRoll === null && message.game?.players?.[0]?.pawns?.some(position => position >= 0)),
      guest.inbox.waitFor(message => message.type === "GAME_STATE" && message.pendingRoll === null && message.game?.players?.[0]?.pawns?.some(position => position >= 0))
    ]);
    assert.deepEqual(hostMove.game, guestMove.game, "both seats must receive the same authoritative move state");
  }

  process.stdout.write(JSON.stringify({
    status: "passed",
    database: health.database,
    roomCreated: true,
    twoSeatsJoined: true,
    websocketAuthentication: true,
    matchStarted: true,
    authoritativeRoll: hostRoll.game.lastRoll,
    roomCode: created.room.code
  }) + "\n");
} finally {
  for (const socket of sockets) {
    if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close();
  }
}
