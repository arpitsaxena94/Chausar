import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

const DEFAULT_WAITING_TTL_MS = 15 * 60 * 1000;
const DEFAULT_ACTIVE_TTL_MS = 2 * 60 * 60 * 1000;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 4;

function digest(token) {
  return createHash("sha256").update(token).digest();
}

function safeTokenEqual(token, storedHash) {
  const candidate = digest(token);
  return timingSafeEqual(candidate, storedHash);
}

function publicRoom(room) {
  return {
    id: room.id,
    code: room.code,
    status: room.status,
    hostSeatId: room.hostSeatId,
    seats: room.seats.map(({ id, displayName, connected }) => ({ id, displayName, connected })),
    capacity: room.capacity,
    revision: room.revision,
    expiresAt: room.expiresAt
  };
}

export class RoomManager {
  constructor({ now = Date.now, waitingTtlMs = DEFAULT_WAITING_TTL_MS, activeTtlMs = DEFAULT_ACTIVE_TTL_MS } = {}) {
    this.now = now;
    this.waitingTtlMs = waitingTtlMs;
    this.activeTtlMs = activeTtlMs;
    this.rooms = new Map();
  }

  createRoom({ displayName = "Host", capacity = MAX_PLAYERS } = {}) {
    if (!Number.isInteger(capacity) || capacity < MIN_PLAYERS || capacity > MAX_PLAYERS) {
      throw new Error("capacity must be between 2 and 4");
    }
    const now = this.now();
    let code;
    do {
      code = randomBytes(4).toString("hex").toUpperCase();
    } while (this.rooms.has(code));

    const seatToken = randomBytes(32).toString("base64url");
    const seat = this.#newSeat(displayName, seatToken);
    const room = {
      id: randomUUID(),
      code,
      status: "waiting",
      hostSeatId: seat.id,
      seats: [seat],
      capacity,
      revision: 0,
      createdAt: now,
      expiresAt: now + this.waitingTtlMs
    };
    this.rooms.set(code, room);
    return { room: publicRoom(room), seat: { id: seat.id, token: seat.token } };
  }

  joinRoom(code, { displayName = "Guest" } = {}) {
    const room = this.#getRoom(code);
    if (room.status !== "waiting") throw new Error("room is not accepting players");
    if (room.seats.length >= room.capacity) throw new Error("room is full");
    const seatToken = randomBytes(32).toString("base64url");
    const seat = this.#newSeat(displayName, seatToken);
    room.seats.push(seat);
    room.revision += 1;
    return { room: publicRoom(room), seat: { id: seat.id, token: seat.token } };
  }

  startRoom(code, seatId, token) {
    const room = this.#getRoom(code);
    this.#authenticate(room, seatId, token);
    if (seatId !== room.hostSeatId) throw new Error("only the host can start the match");
    if (room.status !== "waiting") throw new Error("room has already started");
    if (room.seats.length < MIN_PLAYERS) throw new Error("at least 2 players are required");
    room.status = "active";
    room.revision += 1;
    room.expiresAt = this.now() + this.activeTtlMs;
    return publicRoom(room);
  }

  authenticateSeat(code, seatId, token) {
    const room = this.#getRoom(code);
    const seat = this.#authenticate(room, seatId, token);
    return { room: publicRoom(room), seat: { id: seat.id, displayName: seat.displayName } };
  }

  #newSeat(displayName, token) {
    const cleanName = String(displayName).trim().slice(0, 24) || "Guest";
    return { id: randomUUID(), displayName: cleanName, connected: false, tokenHash: digest(token) };
  }

  #getRoom(code) {
    const normalized = String(code || "").trim().toUpperCase();
    const room = this.rooms.get(normalized);
    if (!room) throw new Error("room not found");
    if (room.expiresAt <= this.now()) {
      this.rooms.delete(normalized);
      throw new Error("room has expired");
    }
    return room;
  }

  #authenticate(room, seatId, token) {
    if (typeof token !== "string" || token.length < 32) throw new Error("invalid seat token");
    const seat = room.seats.find(item => item.id === seatId);
    if (!seat || !safeTokenEqual(token, seat.tokenHash)) throw new Error("invalid seat credentials");
    return seat;
  }
}

export { MIN_PLAYERS, MAX_PLAYERS };
