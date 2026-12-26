import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import pg from "pg";

const { Pool } = pg;
const WAITING_TTL_MS = 15 * 60 * 1000;
const ACTIVE_TTL_MS = 2 * 60 * 60 * 1000;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 4;

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}
function tokenMatches(token, storedHash) {
  if (typeof token !== "string" || token.length < 32) return false;
  const candidate = Buffer.from(hashToken(token), "hex");
  const stored = Buffer.from(storedHash, "hex");
  return candidate.length === stored.length && timingSafeEqual(candidate, stored);
}
function cleanName(value, fallback) {
  return String(value ?? fallback).trim().slice(0, 24) || fallback;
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
    expiresAt: new Date(room.expiresAt).getTime()
  };
}

export class PostgresRoomManager {
  constructor({ connectionString = process.env.DATABASE_URL, pool = null, now = Date.now } = {}) {
    if (!pool && !connectionString) throw new Error("DATABASE_URL is required for persistent multiplayer");
    this.pool = pool || new Pool({
      connectionString,
      ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: false },
      max: 5,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000
    });
    this.now = now;
  }

  async close() { await this.pool.end(); }

  async #room(client, code, lock = false) {
    const normalized = String(code || "").trim().toUpperCase();
    const result = await client.query(
      "SELECT id, code, status, host_seat_id, capacity, revision, created_at, expires_at FROM game_rooms WHERE code = $1" + (lock ? " FOR UPDATE" : ""),
      [normalized]
    );
    if (!result.rowCount) throw new Error("room not found");
    const row = result.rows[0];
    if (new Date(row.expires_at).getTime() <= this.now()) {
      await client.query("DELETE FROM game_rooms WHERE id = $1", [row.id]);
      throw new Error("room has expired");
    }
    const seats = await client.query(
      "SELECT id, display_name, connected, token_hash, seat_order FROM game_room_seats WHERE room_id = $1 ORDER BY seat_order",
      [row.id]
    );
    return {
      id: row.id, code: row.code.trim(), status: row.status, hostSeatId: row.host_seat_id,
      capacity: row.capacity, revision: row.revision,
      createdAt: new Date(row.created_at).getTime(), expiresAt: new Date(row.expires_at).getTime(),
      seats: seats.rows.map(seat => ({
        id: seat.id, displayName: seat.display_name, connected: seat.connected,
        tokenHash: seat.token_hash, seatOrder: seat.seat_order
      }))
    };
  }

  async createRoom({ displayName = "Host", capacity = MAX_PLAYERS } = {}) {
    if (!Number.isInteger(capacity) || capacity < MIN_PLAYERS || capacity > MAX_PLAYERS) {
      throw new Error("capacity must be between 2 and 4");
    }
    const client = await this.pool.connect();
    const id = randomUUID();
    const seatId = randomUUID();
    const token = randomBytes(32).toString("base64url");
    const code = randomBytes(4).toString("hex").toUpperCase();
    const now = this.now();
    try {
      await client.query("BEGIN");
      await client.query(
        "INSERT INTO game_rooms (id, code, status, host_seat_id, capacity, revision, created_at, expires_at) VALUES ($1,$2,'waiting',$3,$4,0,to_timestamp($5 / 1000.0),to_timestamp($6 / 1000.0))",
        [id, code, seatId, capacity, now, now + WAITING_TTL_MS]
      );
      await client.query(
        "INSERT INTO game_room_seats (id, room_id, display_name, token_hash, seat_order) VALUES ($1,$2,$3,$4,0)",
        [seatId, id, cleanName(displayName, "Host"), hashToken(token)]
      );
      await client.query("COMMIT");
      const room = await this.#room(client, code);
      return { room: publicRoom(room), seat: { id: seatId, token } };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      if (error.code === "23505") return this.createRoom({ displayName, capacity });
      throw error;
    } finally { client.release(); }
  }

  async joinRoom(code, { displayName = "Guest" } = {}) {
    const client = await this.pool.connect();
    const token = randomBytes(32).toString("base64url");
    const seatId = randomUUID();
    try {
      await client.query("BEGIN");
      const room = await this.#room(client, code, true);
      if (room.status !== "waiting") throw new Error("room is not accepting players");
      if (room.seats.length >= room.capacity) throw new Error("room is full");
      const seatOrder = room.seats.length;
      await client.query(
        "INSERT INTO game_room_seats (id, room_id, display_name, token_hash, seat_order) VALUES ($1,$2,$3,$4,$5)",
        [seatId, room.id, cleanName(displayName, "Guest"), hashToken(token), seatOrder]
      );
      await client.query("UPDATE game_rooms SET revision = revision + 1 WHERE id = $1", [room.id]);
      await client.query("COMMIT");
      const updated = await this.#room(client, code);
      return { room: publicRoom(updated), seat: { id: seatId, token } };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  async startRoom(code, seatId, token) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const room = await this.#room(client, code, true);
      const seat = room.seats.find(item => item.id === seatId);
      if (!seat || !tokenMatches(token, seat.tokenHash)) throw new Error("invalid seat credentials");
      if (seatId !== room.hostSeatId) throw new Error("only the host can start the match");
      if (room.status !== "waiting") throw new Error("room has already started");
      if (room.seats.length < MIN_PLAYERS) throw new Error("at least 2 players are required");
      const expiresAt = this.now() + ACTIVE_TTL_MS;
      await client.query(
        "UPDATE game_rooms SET status='active', revision=revision+1, expires_at=to_timestamp($2 / 1000.0) WHERE id=$1",
        [room.id, expiresAt]
      );
      await client.query("COMMIT");
      return publicRoom(await this.#room(client, code));
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  async authenticateSeat(code, seatId, token) {
    const client = await this.pool.connect();
    try {
      const room = await this.#room(client, code);
      const seat = room.seats.find(item => item.id === seatId);
      if (!seat || !tokenMatches(token, seat.tokenHash)) throw new Error("invalid seat credentials");
      return { room: publicRoom(room), seat: { id: seat.id, displayName: seat.displayName } };
    } finally { client.release(); }
  }

  async saveGame(roomCode, state) {
    await this.pool.query(
      "INSERT INTO game_match_states (room_id, game_state, pending_roll, legal_pawns, updated_at) " +
      "SELECT id, $2::jsonb, $3, $4::jsonb, now() FROM game_rooms WHERE code=$1 " +
      "ON CONFLICT (room_id) DO UPDATE SET game_state=EXCLUDED.game_state, " +
      "pending_roll=EXCLUDED.pending_roll, legal_pawns=EXCLUDED.legal_pawns, updated_at=now()",
      [String(roomCode).toUpperCase(), JSON.stringify(state.game), state.pendingRoll, JSON.stringify(state.legalPawns)]
    );
  }

  async loadGame(roomCode) {
    const result = await this.pool.query(
      "SELECT s.game_state, s.pending_roll, s.legal_pawns FROM game_match_states s " +
      "JOIN game_rooms r ON r.id=s.room_id WHERE r.code=$1 AND r.expires_at > now()",
      [String(roomCode).toUpperCase()]
    );
    if (!result.rowCount) return null;
    const row = result.rows[0];
    return { game: row.game_state, pendingRoll: row.pending_roll, legalPawns: row.legal_pawns };
  }
}
