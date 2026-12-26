# Chausar online multiplayer architecture

## Goal

Add online 2–4 player rooms without removing the current local pass-and-play or solo-vs-computer modes. The browser remains usable offline for local games.

## Proposed deployment

- **Frontend:** keep the existing static client on Render.
- **Game API:** a small Node.js WebSocket service on Render, deployed separately from the static site.
- **Persistence:** Neon Postgres for room metadata, match snapshots, and completed-match history. Do not store payment credentials or analytics secrets in the client.
- **Identity:** start with guest room codes; add account-linked profiles only when the product needs them.
- **Observability:** PostHog events for room-created, room-joined, match-started, turn-completed, reconnect, and match-finished. Do not send names, email addresses, or room chat content.

## Server-authoritative match flow

1. Host requests a room; API creates a cryptographically random room code and a waiting room.
2. Other players join with the code; server enforces 2–4 seats and a short join expiry.
3. Host starts the match after the room is ready. Server assigns player order and creates the initial state.
4. Client sends an intent (ROLL_REQUEST, MOVE_REQUEST, REMATCH_REQUEST), never a claimed board snapshot.
5. Server validates turn ownership, dice result, legal pawn movement, capture/safe-square rules, and win state before broadcasting the new state.
6. Server persists a snapshot after each accepted turn and broadcasts a monotonically increasing revision number.
7. On disconnect, retain the seat for a reconnect grace period; a rejoining client receives the latest snapshot and revision.
8. If the host leaves permanently, transfer host controls or close the room according to a documented timeout policy.

## API/event outline

- POST /api/rooms — create a room.
- POST /api/rooms/:code/join — join a room.
- WebSocket /ws/rooms/:code — authenticated room events.
- Client intents: ROLL_REQUEST, MOVE_REQUEST, REMATCH_REQUEST.
- Server events: ROOM_STATE, DICE_RESULT, MOVE_ACCEPTED, MOVE_REJECTED, PLAYER_RECONNECTED, MATCH_FINISHED.

Every message includes roomId, playerId, clientActionId, and (where relevant) expectedRevision. Server responses include the authoritative revision.

## Security and reliability

- Generate room codes with a cryptographically secure random source; rate-limit create/join attempts.
- Use short-lived signed guest tokens scoped to one room and seat.
- Validate every message schema and cap message size.
- Enforce one active socket per seat (or explicitly replace the old socket).
- Never trust client dice values, pawn coordinates, player identity, or winner declarations.
- Use database transactions or optimistic revision checks to prevent duplicate/out-of-order moves.
- Expire abandoned rooms and purge old guest tokens.
- Keep secrets in Render environment variables; never commit them or expose them to browser code.

## Rules prerequisite

Before competitive online play, define one canonical ruleset and add deterministic tests for:
- track length and entry points;
- safe squares and capture behaviour;
- six-to-enter and bonus turns;
- home-lane entry and exact finish;
- blockades/stacking, if supported;
- three/six consecutive rolls, if applicable to the chosen regional rules.

The current browser prototype has simplified rules. Online clients and server must share the same tested rules engine; do not copy separate rule implementations into the server.

## Delivery milestones

1. Extract a pure, deterministic rules engine and expand rule tests.
2. Build room lifecycle and guest-seat tokens.
3. Add authoritative WebSocket turn handling and revisioned snapshots.
4. Add reconnect, host transfer, room expiry, and load tests.
5. Connect the browser UI and test 2–4 devices.
6. Add privacy-safe analytics and production monitoring.

## Explicitly out of scope for the first online release

- Real-money wagers, cash prizes, or paid entry.
- Public matchmaking and chat.
- Ranked ladders or anti-cheat scoring beyond server-authoritative move validation.
- Stripe checkout. Payments should be designed only after the game mode, refund policy, and monetization model are decided.