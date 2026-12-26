# Krikbuzz Live

A full-stack real-time cricket match centre built with **React, Vite, TypeScript, Tailwind CSS, Node.js, Express, MongoDB, Mongoose, native `ws` WebSockets**, and the **Gemini API**.

A single HTTP server hosts the REST API, the `/ws` WebSocket endpoint, and the compiled Vite production frontend (`client/dist`).

---

## Features

- **JWT Auth & Roles:** Signup/login with `bcrypt` password hashing. Public signups always receive the `fan` role; `admin` is seeded server-side and enforced on `POST /api/matches/:id/simulate`.
- **Persistent Demo Match & Forever Simulator:** Match ID `demo` generates deliveries every 3 seconds forever with monotonically increasing `seq` numbers, accurate legal/extra ball accounting (`wd`, `nb`, `b`, `lb`), overs, run rate, wickets, strike rotation, and innings transitions. When innings 2 finishes, the match records its result and rolls into the next `cycle` while `seq` keeps incrementing and every delivery stays stored in MongoDB.
- **Native WebSocket Replay (`/ws?matchId=demo&since=seq`):** Guarantees ordered, gapless, duplicate-free delivery of missed balls from MongoDB before transitioning to live broadcasts (`{ type: "ball", seq, ... }`).
- **Over Predictions & Leaderboard:** Predict total runs for an upcoming over in buckets (`0-3`, `4-6`, `7-9`, `10-12`, `13-15`, `16+`). One prediction per fan per over, locked as soon as the over begins (even on a wide/no-ball). Exact bucket = **10 pts**, adjacent = **3 pts**, otherwise **0 pts**.
- **Moderated Fan Chat:** Real-time messages via WebSocket with an in-memory sliding-window rate limit (**5 messages / 10 seconds / user** → HTTP `429`) and AI + rule-based abuse moderation (HTTP `422` when blocked).
- **Async AI Commentary:** Detached background queue calls Gemini using *only* that delivery's JSON data and updates the ball feed without ever blocking delivery broadcasts.
- **Ask the Match:** Grounded Q&A derived strictly from MongoDB match statistics. Never invents stats and explicitly refuses unanswerable questions (e.g., weather, player history, predictions).
- **Mobile-First UI:** Responsive live scoreboard, ball feed with async commentary, predictions panel, leaderboard, fan chat, Ask the Match, auth modal, and admin simulate controls with loading, error, empty, and reconnect states.

---

## Prerequisites

- Node.js `>= 20` (tested on `v24.14.0`)
- MongoDB running locally or on Atlas (tested on MongoDB `8.3`)
- Optional: Gemini API key (`GEMINI_API_KEY`) — without a key, clearly labeled deterministic fallbacks run so the app remains fully functional.

---

## Quick Start

1. **Install dependencies:**
   ```bash
   npm run install:all
   ```

2. **Configure environment:**
   Copy `.env.example` to `.env` and fill in `JWT_SECRET`, `ADMIN_PASSWORD`, `MONGODB_URI`, and (optionally) `GEMINI_API_KEY`.
   ```bash
   cp .env.example .env
   ```

3. **Seed demo match & admin account:**
   ```bash
   npm run seed
   ```
   Default admin credentials come from `.env`:
   - Email: `admin@krikbuzz.local` (`ADMIN_EMAIL`)
   - Password: `ChangeMe123!` (`ADMIN_PASSWORD`)

   > The server also runs idempotent seeding automatically on boot, so a fresh deployment starts ready with `demo` and the admin user.

4. **Development mode (two terminals):**
   ```bash
   # Terminal 1 — API + WebSocket + simulator on PORT (default 4000)
   npm run dev:server

   # Terminal 2 — Vite dev server on http://localhost:5173 (proxies /api and /ws)
   npm run dev:client
   ```

5. **Production build & single-server start:**
   ```bash
   npm run build
   npm start
   ```
   Open `http://localhost:4000` (or your configured `PORT`).

> **Note:** If port `4000` is already in use on your machine, set `PORT=4010` in `.env`.

---

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `4000` | HTTP + WebSocket listen port |
| `NODE_ENV` | `development` | `development` / `test` / `production` |
| `CLIENT_ORIGIN` | `http://localhost:5173` | Allowed CORS origin(s), comma-separated |
| `MONGODB_URI` | `mongodb://127.0.0.1:27017/krikbuzz` | Primary MongoDB connection URI |
| `MONGODB_TEST_URI` | `mongodb://127.0.0.1:27017/krikbuzz_test` | Isolated MongoDB URI for automated tests |
| `JWT_SECRET` | dev default | Secret for signing JWTs (**change in production!**) |
| `JWT_EXPIRES_IN` | `7d` | JWT expiration window |
| `DEMO_MATCH_ID` | `demo` | Persistent simulated match ID |
| `SIMULATOR_ENABLED` | `true` | Enable/disable automatic ball generation |
| `SIMULATOR_INTERVAL_MS` | `3000` | Simulator tick interval (minimum `1000ms`) |
| `ADMIN_NAME` | `Match Admin` | Seeded admin display name |
| `ADMIN_EMAIL` | `admin@krikbuzz.local` | Seeded admin login email |
| `ADMIN_PASSWORD` | `ChangeMe123!` | Seeded admin login password |
| `GEMINI_API_KEY` | *(empty)* | Google Gemini API key (optional fallback if blank) |
| `GEMINI_MODEL` | `gemini-2.5-flash` | Gemini model ID |
| `CHAT_RATE_LIMIT_MAX` | `5` | Max chat messages per user per window |
| `CHAT_RATE_LIMIT_WINDOW_MS` | `10000` | Rate limit sliding window in ms |

---

## API Reference

| Method & Path | Auth | Description |
| --- | --- | --- |
| `GET /api/health` | Public | Server & DB readiness check |
| `POST /api/auth/signup` | Public | Register a new `fan` user, returns `{ token, user }` |
| `POST /api/auth/login` | Public | Login with email/password, returns `{ token, user }` |
| `GET /api/auth/me` | JWT | Current authenticated user |
| `GET /api/matches` | Public | List matches with live scoreboard state |
| `GET /api/matches/:id` | Public | Single match state |
| `GET /api/matches/:id/balls?since=seq` | Public | Historical balls with `seq > since` ascending |
| `POST /api/matches/:id/predictions` | JWT | Submit `{ innings, over, bucket }` |
| `GET /api/matches/:id/predictions` | JWT | Authenticated user's predictions |
| `GET /api/leaderboard?matchId=demo` | Public | Ranked leaderboard |
| `GET /api/matches/:id/leaderboard` | Public | Ranked leaderboard for a match |
| `GET /api/matches/:id/chat` | Public | Recent approved fan chat messages |
| `POST /api/matches/:id/chat` | JWT | Send message (`429` rate limit, `422` moderation) |
| `POST /api/matches/:id/ask` | Public | Grounded Q&A over stored match stats |
| `POST /api/matches/:id/simulate` | Admin JWT | Trigger next ball manually (optional outcome override) |
| `WS /ws?matchId=demo&since=seq` | Public | Replay missed balls then stream live events |

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for full data models, MongoDB indexes, sequence diagrams, deployment instructions, and trade-offs.

---

## Running Tests

Make sure MongoDB is running, then run:

```bash
npm test
```

Tests run against `MONGODB_TEST_URI` (`krikbuzz_test`) and clean up after themselves. They cover:
- Cricket engine pure calculations (overs, run rate, extras, wickets, innings transitions, buckets, scoring, over locking)
- WebSocket gapless replay & live race-window verification (multi-client, disconnect/reconnect, abrupt drop, unexpected gap catch-up, strict `{ type: 'ball', seq }` contract)
- REST integration tests (auth & role enforcement, admin-only simulate, predictions locking/uniqueness/scoring, leaderboard ranking, chat rate limiting `429`, moderation `422`, async commentary, and grounded Ask the Match / refusal)

---

## Repository Structure

```text
KrickkBuzz/
├── .env.example
├── package.json              # Root scripts (install:all, dev:*, build, start, seed, test)
├── docs/ARCHITECTURE.md
├── server/
│   ├── src/
│   │   ├── app.ts            # Express app + static Vite dist + SPA fallback
│   │   ├── index.ts          # Single HTTP server + WS hub + simulator + graceful shutdown
│   │   ├── config/           # env validation (zod), MongoDB connection
│   │   ├── models/           # User, Match, Ball, Prediction, LeaderboardEntry, ChatMessage
│   │   ├── middleware/       # auth (JWT/roles), rateLimit (5/10s), validate, errorHandler
│   │   ├── services/         # cricketEngine, matchService, simulator, predictionService,
│   │   │                     # geminiService, commentaryQueue, seed
│   │   ├── ws/wsServer.ts    # Native ws hub with replay-then-live queue
│   │   ├── routes/           # health, auth, matches, leaderboard
│   │   └── scripts/seed.ts   # Standalone seed CLI
│   └── tests/                # cricketEngine, wsReplay, integration
└── client/
    └── src/
        ├── App.tsx, types.ts, index.css
        ├── context/AuthContext.tsx
        ├── lib/{api.ts,ws.ts}
        └── components/       # Header, Scoreboard, BallFeed, PredictionPanel,
                              # LeaderboardPanel, ChatPanel, AskMatchPanel,
                              # AuthModal, AdminPanel
```
