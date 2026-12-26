CREATE TABLE IF NOT EXISTS game_rooms (
  id uuid PRIMARY KEY,
  code char(8) UNIQUE NOT NULL,
  status text NOT NULL CHECK (status IN ('waiting','active','finished')),
  host_seat_id uuid NOT NULL,
  capacity integer NOT NULL CHECK (capacity BETWEEN 2 AND 4),
  revision integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS game_room_seats (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES game_rooms(id) ON DELETE CASCADE,
  display_name varchar(24) NOT NULL,
  token_hash char(64) NOT NULL,
  seat_order smallint NOT NULL,
  connected boolean NOT NULL DEFAULT false,
  UNIQUE (room_id, seat_order),
  UNIQUE (room_id, id)
);

ALTER TABLE game_rooms
  DROP CONSTRAINT IF EXISTS game_rooms_host_seat_fk;
ALTER TABLE game_rooms
  ADD CONSTRAINT game_rooms_host_seat_fk
  FOREIGN KEY (id, host_seat_id)
  REFERENCES game_room_seats(room_id, id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE IF NOT EXISTS game_match_states (
  room_id uuid PRIMARY KEY REFERENCES game_rooms(id) ON DELETE CASCADE,
  game_state jsonb NOT NULL,
  pending_roll smallint,
  legal_pawns jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS game_rooms_expiry_idx ON game_rooms(expires_at);
CREATE INDEX IF NOT EXISTS game_room_seats_room_idx ON game_room_seats(room_id, seat_order);
