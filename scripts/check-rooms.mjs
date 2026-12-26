import assert from "node:assert/strict";
import { RoomManager } from "../server/room-manager.mjs";

let now = 1_000;
const manager = new RoomManager({ now: () => now, waitingTtlMs: 500, activeTtlMs: 2_000 });

const created = manager.createRoom({ displayName: "Host", capacity: 2 });
assert.match(created.room.code, /^[A-F0-9]{8}$/);
assert.equal(created.room.status, "waiting");
assert.equal(created.room.seats.length, 1);
assert.equal(manager.authenticateSeat(created.room.code, created.seat.id, created.seat.token).seat.displayName, "Host");

assert.throws(() => manager.startRoom(created.room.code, created.seat.id, created.seat.token), /at least 2 players/);
const joined = manager.joinRoom(created.room.code, { displayName: "Guest" });
assert.equal(joined.room.seats.length, 2);
assert.equal(joined.room.revision, 1);
assert.throws(() => manager.joinRoom(created.room.code), /room is full/);
assert.throws(() => manager.startRoom(created.room.code, joined.seat.id, joined.seat.token), /only the host/);

const active = manager.startRoom(created.room.code, created.seat.id, created.seat.token);
assert.equal(active.status, "active");
assert.equal(active.revision, 2);
assert.throws(() => manager.joinRoom(created.room.code), /not accepting/);
assert.throws(() => manager.authenticateSeat(created.room.code, joined.seat.id, "x".repeat(40)), /invalid seat credentials/);

const expiring = manager.createRoom();
now += 501;
assert.throws(() => manager.authenticateSeat(expiring.room.code, expiring.seat.id, expiring.seat.token), /expired/);
assert.throws(() => manager.createRoom({ capacity: 5 }), /capacity/);

console.log("Online room foundation checks passed.");
