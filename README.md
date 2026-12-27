# Krikbuzz Live

## Problem statement

Krikbuzz Live provides a persistent, real-time cricket experience where match data, over predictions, fan chat, and AI-assisted insights stay synchronized across the web app and reconnecting clients.

## Screenshots

Screenshots will be added after a real deployment; no production screenshots are available yet.

**Live application:** Not deployed yet.

A full-stack real-time cricket match centre built with **React, Vite, TypeScript, Tailwind CSS, Node.js, Express, MongoDB, Mongoose, native `ws` WebSockets**, and optional **Gemini API** integration.

Each Node.js instance hosts the REST API, the `/ws` WebSocket endpoint, and the compiled Vite production frontend (`client/dist`). Optional Redis Pub/Sub fans out live WebSocket events between instances; MongoDB remains authoritative for match state and replay.

---

## Features

- **JWT Auth & Roles:** Signup/login with `bcrypt` password hashing. Public signups always receive the `fan` role; `admin` is seeded server-side and enforced on `POST /api/matches/:id/simulate`.
- **Persistent Demo Match & Forever Simulator:** Match ID `demo` generates deliveries every 3 seconds forever with monotonically increasing `seq` numbers, accurate legal/extra ball accounting (`wd`, `nb`, `b`, `lb`), overs, run rate, wickets, strike rotation, and innings transitions. When innings 2 finishes, the match records its result and rolls into the next `cycle` while `seq` keeps incrementing and every delivery stays stored in MongoDB.
- **Native WebSocket Replay (`/ws?matchId=demo&since=seq`):** Guarantees ordered, gapless, duplicate-free delivery of missed balls from MongoDB before transitioning to live broadcasts (`{ type: "ball", seq, ... }`).
- **Optional Redis Pub/Sub:** When `REDIS_URL` is configured, live WebSocket events are relayed across server instances. Event origin IDs prevent self-echo, and MongoDB replay fills gaps after Redis reconnects. Without Redis, the existing single-instance WebSocket behavior is unchanged.
- **Over Predictions & Leaderboard:** Predict total runs for an upcoming over in buckets (`0-5`, `6-10`, `11+`). One prediction per fan per over, locked as soon as the over begins (even on a wide/no-ball). Exact bucket = **10 pts**, adjacent = **3 pts**, otherwise **0 pts**.
- **Moderated Fan Chat:** Real-time messages via WebSocket with an in-memory sliding-window rate limit (**5 messages / 10 seconds / user** → HTTP `429`) and AI + rule-based abuse moderation (HTTP `422` when blocked).
- **Async AI Commentary:** Detached background queue calls Gemini using *only* that delivery's JSON data and updates the ball feed without ever blocking delivery broadcasts.
- **AI Innings Summaries:** Each completed innings is summarized asynchronously from persisted ball events. Three verified Gemini highlights, scorecard facts, and a key event are stored once per match cycle/innings and streamed to the UI; if Gemini is unavailable, verified facts remain visible without fabricated AI text.
- **Ask the Match:** Answers supported questions from MongoDB match statistics using server-constructed facts, and explicitly refuses unsupported questions. Model-generated prose cannot supply missing statistics.
- **Mobile-First UI:** Responsive live scoreboard, ball feed with async commentary, predictions panel, leaderboard, fan chat, Ask the Match, auth modal, and admin simulate controls with loading, error, empty, and reconnect states.
- **Installable PWA:** Standalone install manifest, service-worker cached application shell, and an explicitly public-only offline scorecard cache with an OFFLINE/stale timestamp banner. API authentication, predictions, chat, and other private responses are never service-worker cached.
- **Wicket Push Notifications:** Signed-in users can enable or disable browser push alerts. Notifications are generated only from persisted wicket balls, delivered asynchronously through VAPID/Web Push, and deduplicated by match ID and ball sequence.

---

## Prerequisites

- Node.js `>= 20.19.0` (tested on `v24.14.0`)
- MongoDB running locally or on Atlas (tested on MongoDB `8.3`)
- Optional: Redis (`REDIS_URL`) for cross-instance WebSocket fan-out
- Optional: Gemini API key (`GEMINI_API_KEY`) — without a key, clearly labeled deterministic fallbacks run so the app remains fully functional.
- Optional: VAPID key pair and contact (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`) for browser push notifications

---

## Quick Start

1. **Install dependencies:**
   ```bash
   npm run install:all
   ```

2. **Configure environment:**
   Copy `.env.example` to `.env` and provide `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `MONGODB_URI`; set optional provider keys only when enabled.
   ```bash
   cp .env.example .env
   ```
   To enable browser push, generate a VAPID key pair with `cd server && npx web-push generate-vapid-keys`. Put the public key, private key, and a contact URI such as `mailto:ops@example.com` in `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT`. Keep the private key only in the server environment; the API exposes only the public key. Leave all three blank to disable push.

3. **Seed demo match & admin account:**
   ```bash
   npm run seed
   ```
   The seeded admin uses only the credentials you supplied in `.env`; there is no committed default password or signing secret.

   > The server also runs idempotent seeding automatically on boot, so a fresh deployment starts ready with `demo` and the admin user.

4. **Development mode (two terminals):**
   ```bash
   # Terminal 1 — API + WebSocket + simulator on PORT (default 4000)
   npm run dev:server

   # Terminal 2 — Vite dev server on http://localhost:5173 (proxies /api and /ws to PORT)
   npm run dev:client
   ```

5. **Production build & single-server start:**
   ```bash
   npm run build
   npm start
   ```
   Open `http://localhost:4000` (or your configured `PORT`).

> **Note:** Vite reads `PORT` from the repository `.env` and uses it for both the REST and WebSocket proxies. If you change `PORT`, restart both servers. Open the production app on `http://localhost:<PORT>`; port `5173` is the development frontend.

## Production deployment: Vercel, Render, and MongoDB Atlas

The production layout serves the React/Vite PWA from Vercel and runs the Express API, WebSocket server, and single demo simulator on Render. MongoDB Atlas is the system of record. The frontend connects directly to Render over HTTPS/WSS; Vercel does not proxy the API or WebSocket.

### Deployment commands and configuration

- **Render:** Import the repository as a Blueprint using [`render.yaml`](./render.yaml). It runs `npm run render:build` and `npm run render:start`; the service health check is `GET /api/health`.
- **Vercel:** Import the repository with **Root Directory** set to `client`. [`client/vercel.json`](./client/vercel.json) configures `npm ci`, `npm run build:vercel`, `dist`, and SPA navigation fallback. The Vercel build script fails early unless both secure backend URLs below are configured in Vercel's Production environment.
- **Local production-script check:**
  ```bash
  npm run render:build
  npm run render:start
  ```
  `render:start` expects a reachable MongoDB and valid production environment; it is not a deploy command. The existing `npm run build` still builds both the standalone frontend and backend.

### Required environment variables

Set these in the Render service's Environment page; `render.yaml` marks values requiring manual entry as unsynchronized, so no secrets are stored in the repository:

| Render variable | Requirement |
| --- | --- |
| `MONGODB_URI` | Atlas connection string from **Connect → Drivers**. Production validation rejects missing/local MongoDB URIs. |
| `CLIENT_ORIGIN` | Exact HTTPS Vercel origin(s), comma-separated with no trailing slash, e.g. the project's stable `https://<project>.vercel.app` domain. HTTP and path-scoped origins are rejected in production. |
| `JWT_SECRET` | Private random secret of at least 32 characters. Generate/store it in the provider; never commit it. |
| `ADMIN_EMAIL` | Explicit production admin account email. |
| `ADMIN_PASSWORD` | Private password of at least 8 characters. |
| `NODE_ENV` | Set to `production` by the Render Blueprint. |
| `SIMULATOR_ENABLED` | `true` for the one Render instance running the demo simulator. |
| `SIMULATOR_INTERVAL_MS` | `3000`; preserve the simulator's current cadence. |

Render supplies `PORT`; do not hardcode it. `DEMO_MATCH_ID` defaults to `demo`.

Set these in Vercel's **Production** build environment. They are public URLs, not secrets:

| Vercel variable | Example shape |
| --- | --- |
| `VITE_API_BASE_URL` | `https://<render-service>.onrender.com` |
| `VITE_WS_URL` | `wss://<render-service>.onrender.com/ws` |

Vite embeds these `VITE_` values in the built client. The client uses the Render API origin for `/api/...` calls and the WSS endpoint for `/ws?matchId=demo&since=...`. Production URL validation rejects non-HTTPS API URLs and non-WSS socket URLs.

Optional Render settings:

- `GEMINI_API_KEY` and `GEMINI_MODEL` for provider-backed commentary, moderation, and innings highlights. The key stays server-side.
- `REDIS_URL` for cross-instance WebSocket fan-out. It may be blank for this single-instance setup.
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` for push. Set all three or leave all three blank; only the public key is exposed to clients.
- `COMMENTARY_QUEUE_MAX_SIZE`, `COMMENTARY_REQUEST_INTERVAL_MS`, `COMMENTARY_CIRCUIT_FAILURE_THRESHOLD`, `COMMENTARY_CIRCUIT_COOLDOWN_MS`, `CHAT_RATE_LIMIT_MAX`, and `CHAT_RATE_LIMIT_WINDOW_MS` have validated defaults documented above.

### Manual rollout sequence

1. Create a production Atlas cluster and a least-privilege database user. In Atlas **Network Access**, allow the Render service's outbound IP addresses if the selected Render plan provides stable outbound addresses. If it does not, choose a plan/networking option that provides a supportable allowlist; do not broaden access casually. Keep the Atlas URI only in Render's secret environment.
2. Create/import the Vercel project with root directory `client` and choose its stable production domain. Create the Render service from the repository Blueprint; enter the Atlas URI, exact Vercel origin, JWT secret, admin email, and admin password in Render. Deploy Render and wait for `/api/health` to report `status: "ok"` and `database: "connected"`.
3. Copy the Render service's HTTPS origin into Vercel's `VITE_API_BASE_URL`; set `VITE_WS_URL` to the same host with `wss://` and `/ws`. Deploy the Vercel frontend.
4. Verify the Vercel site loads, then test signup/login, scorecard API traffic, browser console/network errors, and a WSS connection receiving increasing `ball` sequence numbers. Check `https://<render-service>.onrender.com/api/health` directly.
5. If Vercel assigns a different stable production origin, update Render `CLIENT_ORIGIN` to that exact origin and redeploy. Vercel preview URLs are not automatically allowed; add exact HTTPS preview origins to `CLIENT_ORIGIN` only when intentionally testing them.
6. Confirm the Render service has exactly one simulator writer. Keep the service at one instance while `SIMULATOR_ENABLED=true`; do not scale this service horizontally until simulator ownership is separated. Redis fan-out does not elect a simulator leader.

No deployment was run by this change. Atlas account/cluster/network access, provider secrets, Vercel and Render project creation, domain selection, and post-deploy browser/WebSocket verification remain manual.

---

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `4000` | HTTP + WebSocket listen port |
| `NODE_ENV` | `development` | `development` / `test` / `production` |
| `CLIENT_ORIGIN` | `http://localhost:5173` | Allowed CORS origin(s), comma-separated |
| `VITE_API_BASE_URL` | *(empty)* | Public backend HTTPS origin for separate-origin deployments; blank uses the local Vite proxy |
| `VITE_WS_URL` | *(empty)* | Public backend WSS endpoint ending in `/ws`; blank uses the current origin |
| `MONGODB_URI` | `mongodb://127.0.0.1:27017/krikbuzz` | Primary MongoDB connection URI |
| `MONGODB_TEST_URI` | `mongodb://127.0.0.1:27017/krikbuzz_test` | Isolated MongoDB URI for automated tests |
| `REDIS_URL` | *(empty)* | Optional Redis URL (`redis://` or `rediss://`) for multi-instance WebSocket fan-out |
| `JWT_SECRET` | *(required)* | Secret for signing JWTs; at least 32 characters in production |
| `JWT_EXPIRES_IN` | `7d` | JWT expiration window |
| `DEMO_MATCH_ID` | `demo` | Persistent simulated match ID |
| `SIMULATOR_ENABLED` | `true` | Enable/disable automatic ball generation |
| `SIMULATOR_INTERVAL_MS` | `3000` | Simulator tick interval (minimum `1000ms`) |
| `ADMIN_NAME` | `Match Admin` | Seeded admin display name |
| `ADMIN_EMAIL` | *(required)* | Seeded admin login email |
| `ADMIN_PASSWORD` | *(required)* | Seeded admin login password; minimum 8 characters |
| `GEMINI_API_KEY` | *(empty)* | Google Gemini API key (optional fallback if blank) |
| `GEMINI_MODEL` | `gemini-2.5-flash` | Gemini model ID |
| `COMMENTARY_QUEUE_MAX_SIZE` | `100` | Maximum waiting commentary jobs before persisting deterministic fallback |
| `COMMENTARY_REQUEST_INTERVAL_MS` | `1000` | Minimum delay between Gemini commentary request starts |
| `COMMENTARY_CIRCUIT_FAILURE_THRESHOLD` | `3` | Consecutive provider failures before opening the commentary circuit |
| `COMMENTARY_CIRCUIT_COOLDOWN_MS` | `60000` | Minimum circuit cooldown before a recovery request |
| `VAPID_PUBLIC_KEY` | *(empty)* | Public VAPID key, returned to browsers for Push API subscription |
| `VAPID_PRIVATE_KEY` | *(empty)* | Private VAPID signing key; server-only secret |
| `VAPID_SUBJECT` | *(empty)* | VAPID contact URI (`mailto:` or `https:`); configure all VAPID fields together |
| `CHAT_RATE_LIMIT_MAX` | `5` | Max chat messages per user per window |
| `CHAT_RATE_LIMIT_WINDOW_MS` | `10000` | Rate limit sliding window in ms |

### Multi-instance deployment

Set the same `REDIS_URL`, `MONGODB_URI`, and (when push is enabled) VAPID key pair on every Node.js instance. Enable `SIMULATOR_ENABLED=true` on only one instance; set it to `false` on the others so the demo ball generator remains a single writer. Redis is for live event fan-out, not storage: reconnecting clients and servers recover ball gaps from MongoDB.

The Redis-backed two-process integration test runs when `REDIS_TEST_URL` points to a disposable Redis service. It deliberately issues `CLIENT KILL` commands to exercise publisher and subscriber reconnection, so do not point it at a shared or production Redis:

```bash
REDIS_TEST_URL=redis://127.0.0.1:6379 npm test
```

In PowerShell:

```powershell
$env:REDIS_TEST_URL = "redis://127.0.0.1:6379"
npm test
```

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
| `GET /api/matches/:id/innings-summaries` | Public | Persisted innings facts and AI summary state |
| `POST /api/matches/:id/predictions` | JWT | Submit `{ innings, over, bucket }` |
| `GET /api/matches/:id/predictions` | JWT | Authenticated user's predictions |
| `GET /api/leaderboard?matchId=demo` | Public | Ranked leaderboard |
| `GET /api/matches/:id/leaderboard` | Public | Ranked leaderboard for a match |
| `GET /api/matches/:id/chat` | Public | Recent approved fan chat messages |
| `POST /api/matches/:id/chat` | JWT | Send message (`429` rate limit, `422` moderation) |
| `POST /api/matches/:id/ask` | Public | Grounded Q&A over stored match stats |
| `POST /api/matches/:id/simulate` | Admin JWT | Trigger next ball manually (optional outcome override) |
| `GET /api/push/vapid-public-key` | Public | Return the configured VAPID public key |
| `POST /api/push/subscriptions` | JWT | Save or update the signed-in user's browser subscription |
| `POST /api/push/subscriptions/status` | JWT | Check whether this browser endpoint belongs to the signed-in user |
| `DELETE /api/push/subscriptions` | JWT | Remove this browser endpoint for the signed-in user |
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
- REST integration tests (auth & role enforcement, admin-only simulate, predictions locking/uniqueness/scoring, leaderboard ranking, chat rate limiting `429`, moderation `422`, async commentary and innings summaries, and grounded Ask the Match / refusal)
- Summary UI rendering tests cover three highlights plus loading, error, and Gemini-unavailable states.
- PWA tests validate manifest metadata/icons, service-worker registration, push notification display handlers, and network-only API cache boundaries.
- Wicket push tests validate authenticated subscription management, persisted-ball-only wicket detection, per-wicket deduplication, expired endpoints, retry after provider failures, and non-blocking simulator behavior.

### Latest local release checks

- `npm test` — 72 passed, 0 failed.
- `npm run build` — frontend and backend builds succeeded. Vite reports a non-blocking large-bundle advisory.
- `npm audit --omit=dev --prefix server` and `npm audit --omit=dev --prefix client` — 0 production vulnerabilities reported.
- These are local automated checks only; they do not represent a deployment or production browser verification.

### Post-deployment WebSocket verification

`npm run test:ws-load` exercises 50 clients against a **local** real server and intentionally rejects remote URLs. It does not verify production. For the authorized deployed 50-client procedure—including reconnect replay, replay/live race, latency thresholds, and two-instance Redis checks—see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#41-authorized-50-client-websocket-verification). Run it only in an approved test window, preferably on staging; report deployed results separately from local results.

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
│   │   ├── models/           # User, Match, Ball, Prediction, ChatMessage, push records
│   │   ├── middleware/       # auth (JWT/roles), rateLimit (5/10s), validate, errorHandler
│   │   ├── services/         # cricketEngine, matchService, simulator, predictionService,
│   │   │                     # geminiService, commentaryQueue, pushNotificationService, seed
│   │   ├── ws/wsServer.ts    # Native ws hub with replay-then-live queue
│   │   ├── routes/           # health, auth, matches, push, leaderboard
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

## Known limitations

- The application has not been deployed; Atlas connectivity, hosted API health, and production WebSocket delivery remain unverified.
- Gemini output, browser push delivery, offline behavior, and voice recognition require configured providers and real-browser/device verification; automated tests do not establish that those external services or devices work.
- The production simulator must remain on exactly one Render instance while simulator ownership is tied to that process.
