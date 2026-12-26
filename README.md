# Chausar

A mobile-friendly, local pass-and-play Chausar prototype built with vanilla HTML, CSS and JavaScript.

## Run locally
Open `index.html` in a browser. No build step or API keys are required.

## Deploy on Render
Create a **Static Site** from this repository:
- Build command: leave blank
- Publish directory: `.`

A Render Blueprint is included in `render.yaml`.

## Current MVP
- 2–4 local players
- Dice roll and pawn selection
- Responsive board and turn indicator
- New game / player-count reset
- Pawn captures on non-safe squares
- Local match save and restore using browser storage
- GitHub Actions JavaScript smoke checks (`npm test`)

## Important
This is an early playable prototype, not yet a complete tournament-grade implementation of every regional Chausar rule. Match state is saved in the current browser only; online multiplayer and accounts are not enabled. Payments and analytics remain disabled pending separate configuration and approval. Keep payment and analytics secrets in environment settings; never commit tokens.


## Multiplayer persistence

The multiplayer API uses Neon Postgres when `DATABASE_URL` is configured. Apply `db/migrations/001_multiplayer.sql` before starting the API. Room seats store only SHA-256 token digests; raw seat tokens are returned only once to the joining client. Active match state, including a pending server-generated die roll, is saved after each accepted action and restored when a player reconnects. Set `CORS_ORIGIN` to the exact game website origin. Without `DATABASE_URL`, the API falls back to in-memory rooms for local development only.
