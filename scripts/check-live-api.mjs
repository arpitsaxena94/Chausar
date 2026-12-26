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
    count: () => messages.length,
    waitFor(predicate, timeout = timeoutMs, afterIndex = 0) {
      const existing = messages.slice(afterIndex).find(predicate);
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
    const timer = setTimeout(() => reject(new Error("WebSocket open timed out")), timeoutMs);
    socket.once("open", () => { clearTimeout(timer); resolve(); });
    socket.once("error", error => { clearTimeout(timer); reject(error); });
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

  let latestGame = hostStart.game;
  let successfulDice = null;
  let moveConfirmed = false;
  for (let attempt = 0; attempt < 60 && !moveConfirmed; attempt += 1) {
    const activeSeat = latestGame.turn;
    const activeClient = activeSeat === 0 ? host : guest;
    const hostBefore = host.inbox.count();
    const guestBefore = guest.inbox.count();
    activeClient.socket.send(JSON.stringify({ type: "ROLL" }));
    const [hostRoll, guestRoll] = await Promise.all([
      host.inbox.waitFor(message => message.type === "GAME_STATE" && (Number.isInteger(message.pendingRoll) || Number.isInteger(message.game?.lastRoll)), timeoutMs, hostBefore),
      guest.inbox.waitFor(message => message.type === "GAME_STATE" && (Number.isInteger(message.pendingRoll) || Number.isInteger(message.game?.lastRoll)), timeoutMs, guestBefore)
    ]);
    assert.deepEqual(hostRoll.game, guestRoll.game, "both seats must receive the same authoritative dice state");
    assert.equal(hostRoll.pendingRoll, guestRoll.pendingRoll);
    latestGame = hostRoll.game;

    if (hostRoll.pendingRoll !== null && hostRoll.legalPawns.length > 0) {
      assert.equal(hostRoll.pendingRoll, 6, "a pawn in the yard must only enter on a six");
      successfulDice = hostRoll.pendingRoll;
      const hostMoveBefore = host.inbox.count();
      const guestMoveBefore = guest.inbox.count();
      activeClient.socket.send(JSON.stringify({ type: "MOVE", pawnIndex: hostRoll.legalPawns[0] }));
      const [hostMove, guestMove] = await Promise.all([
        host.inbox.waitFor(message => message.type === "GAME_STATE" && message.pendingRoll === null && message.game?.players?.[activeSeat]?.pawns?.some(position => position >= 0), timeoutMs, hostMoveBefore),
        guest.inbox.waitFor(message => message.type === "GAME_STATE" && message.pendingRoll === null && message.game?.players?.[activeSeat]?.pawns?.some(position => position >= 0), timeoutMs, guestMoveBefore)
      ]);
      assert.deepEqual(hostMove.game, guestMove.game, "both seats must receive the same authoritative move state");
      assert.ok(hostMove.game.players[activeSeat].pawns.some(position => position >= 0), "a pawn must enter the board after the six");
      latestGame = hostMove.game;
      moveConfirmed = true;
    }
  }
  assert.equal(moveConfirmed, true, "the smoke test did not obtain a six and complete a legal pawn move");

  process.stdout.write(JSON.stringify({
    status: "passed",
    database: health.database,
    roomCreated: true,
    twoSeatsJoined: true,
    websocketAuthentication: true,
    matchStarted: true,
    legalEntryRoll: successfulDice,
    pawnMoveConfirmed: moveConfirmed,
    roomCode: created.room.code
  }) + "\n");
} finally {
  for (const socket of sockets) {
    if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close();
  }
}
