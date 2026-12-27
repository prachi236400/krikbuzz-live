# Krikbuzz Live — Architecture

## 1. System Overview

Each Krikbuzz Live Node.js instance (`http.Server`) combines:
- **Express 5** for the REST API and static serving of the compiled Vite React frontend (`client/dist`) with SPA fallback.
- **Native `ws` WebSocketServer** (`noServer: true`) attached to HTTP `upgrade` events on `/ws`.
- **MongoDB / Mongoose** as the single source of truth for users, matches, deliveries, predictions, leaderboard entries, and approved chat messages.
- **Optional Redis Pub/Sub** relays live WebSocket events between instances. Redis is not used for persistence or historical replay.
- **Gemini API** (with documented deterministic fallbacks) for non-blocking ball commentary, innings summaries, and chat moderation. Ask the Match formats verified MongoDB facts server-side so model-generated prose cannot invent missing statistics.
- **Optional Web Push** uses server-only VAPID credentials and authenticated, per-user browser subscriptions. Persisted wicket balls queue notifications asynchronously; MongoDB event and recipient records deduplicate delivery and recover transient failures.
- **PWA service worker** caches the built application shell and static assets only. The client separately stores only the public `demo` scorecard and a bounded ball feed in local storage; `/api/*` and `/ws` remain network-only in the service worker.

```mermaid
flowchart LR
    Browser["React + Vite Client\n(Mobile-First UI)"]
    HTTP["Node.js http.Server\n(Express + ws)"]
    Sim["Ball Simulator\n(3s Interval / Admin Trigger)"]
    Queue["Detached Async\nCommentary Queue"]
    Summary["Detached Async\nInnings Summary Queue"]
    Push["Detached Async\nWicket Push Queue"]
    DB[("MongoDB\n(Mongoose + Indexes)")]
    Redis[("Optional Redis\n(Pub/Sub only)")]
    Gemini["Gemini API\n(Commentary / Summary / Moderation)"]
    PushService["Web Push Services\n(VAPID)"]

    Browser <-->|"REST /api/*"| HTTP
    Browser <-->|"WS /ws?matchId=demo&since=seq"| HTTP
    Sim -->|"withMatchLock()"| DB
    Sim -->|"broadcastBall()"| HTTP
    HTTP <-->|"origin-tagged live events"| Redis
    HTTP -->|"MongoDB replay / gap recovery"| DB
    Sim -->|"enqueue"| Queue
    Sim -->|"innings ended: enqueue"| Summary
    Sim -->|"persisted isWicket ball: enqueue"| Push
    Queue --> Gemini
    Queue -->|"update commentary"| DB
    Queue -->|"broadcast commentary"| HTTP
    Summary -->|"verified highlights"| Gemini
    Summary -->|"persist"| DB
    Summary -->|"innings_summary WS event"| HTTP
    Push -->|"query persisted ball + recipient ledger"| DB
    Push -->|"VAPID-signed push"| PushService
    Browser -->|"authenticated Push API subscription"| HTTP
    HTTP <--> DB
    HTTP <-->|"Moderation & Ask"| Gemini
```

---

## 2. Data Model & MongoDB Indexes

| Collection | Key Fields | Indexes | Purpose |
| --- | --- | --- | --- |
| `users` | `name`, `email`, `passwordHash` (`select: false`), `role` (`fan\|admin`) | `{ email: 1 }` **unique** | Prevent duplicate accounts; fast login lookup |
| `matches` | `matchId`, `status`, `cycle`, `currentInnings`, `target`, `nextSeq`, `inningsState`, `firstInningsSummary`, `result` | `{ matchId: 1 }` **unique** | Fast match resolution (`demo`) |
| `balls` | `matchId`, `seq`, `cycle`, `innings`, `over`, `ballInOver`, `ballLabel`, `batter`, `bowler`, `runsOffBat`, `extras`, `extraType`, `totalRuns`, `isLegal`, `isWicket`, `dismissal`, `eventType`, `inningsScore`, `commentary`, `commentaryStatus` | `{ matchId: 1, seq: 1 }` **unique**<br>`{ matchId: 1, cycle: 1, innings: 1, over: 1 }` | Strict monotonic per-match `seq`, fast `since` replay, fast over run totals |
| `matchinningsummaries` | `matchId`, `cycle`, `innings`, `status`, verified score/batter/bowler/turning-point facts, `highlights` | `{ matchId: 1, cycle: 1, innings: 1 }` **unique** | Idempotent asynchronous innings summary, restart recovery, and no duplicate highlights |
| `pushsubscriptions` | `userId`, private `endpoint`, private `keys`, `expirationTime` | `{ endpoint: 1 }` **unique**<br>`{ userId: 1 }` | Authenticated browser subscriptions; endpoint and encryption keys are excluded from normal query selection and never returned by API responses |
| `wicketpushnotifications` | `matchId`, `seq`, `status`, target/completed subscription IDs, attempts, retry/lease timestamps | `{ matchId: 1, seq: 1 }` **unique**<br>`{ status: 1, nextAttemptAt: 1, leaseUntil: 1 }` | Idempotent wicket notification event and per-subscription retry tracking |
| `predictions` | `matchId`, `cycle`, `userId`, `userName`, `innings`, `over`, `bucket`, `status`, `actualRuns`, `actualBucket`, `points` | `{ matchId: 1, cycle: 1, userId: 1, innings: 1, over: 1 }` **unique**<br>`{ matchId: 1, cycle: 1, innings: 1, over: 1, status: 1 }` | Enforce strictly 1 prediction per fan per over; fast over settlement |
| `leaderboardentries` | `matchId`, `userId`, `userName`, `points`, `exactHits`, `adjacentHits`, `totalPredictions` | `{ matchId: 1, userId: 1 }` **unique**<br>`{ matchId: 1, points: -1, exactHits: -1, updatedAt: 1 }` | Atomic `$inc` updates; fast ranked reads |
| `chatmessages` | `matchId`, `userId`, `userName`, `role`, `text`, `moderationStatus` | `{ matchId: 1, createdAt: -1 }` | Fast loading of recent approved messages |

---

## 3. Core Flows

### 3.1 Gapless, Duplicate-Free WebSocket Replay (`/ws?matchId=demo&since=seq`)

To eliminate the race condition where a live ball arrives while historical balls are being queried from MongoDB:

1. **Pre-register before awaiting:** Immediately upon `upgrade`, the socket is inserted into `clientsByMatch[matchId]` with `replaying = true`, `lastSentSeq = since`, and an empty `queue`.
2. **Paginated MongoDB replay:** Fetch stored deliveries with `{ matchId, seq: { $gt: cursor } }` sorted `{ seq: 1 }` in batches of 500, sending each only if `seq > lastSentSeq`.
3. **Buffer live deliveries:** Any live broadcast arriving while `replaying === true` is appended to `client.queue` instead of being sent directly.
4. **Gap check & sorted drain:** Queued ball messages are sorted ascending by `seq`. If an unexpected gap exists (`firstQueued.seq > lastSentSeq + 1`), the hub runs an extra DB catch-up query. Then it drains all queued balls synchronously with `seq > lastSentSeq`, sends queued non-ball messages, flips `replaying = false`, and emits `{ type: "replay_complete", lastSeq, replayedCount }`.
5. **Non-blocking local broadcast and cross-instance fan-out:** `broadcastBall` delivers locally and publishes an origin-tagged event to Redis. Each instance ignores its own origin, deduplicates event IDs, and sends remote events to local clients. Per-match delivery queues and MongoDB catch-up preserve increasing sequence order if a remote event arrives with a gap.
6. **Reconnect recovery:** Redis clients retry connections automatically. Published events are buffered while the publisher reconnects; when a subscriber becomes ready it catches connected sockets up from their last sent sequence in MongoDB. Client reconnects continue to use the same `since` replay contract.

Redis is optional. With `REDIS_URL` unset, local WebSocket delivery and MongoDB replay remain unchanged. If Redis is unavailable, the instance continues serving local clients; cross-instance delivery resumes after Redis reconnect and MongoDB catch-up. Only one instance should run the demo simulator (`SIMULATOR_ENABLED=true`) to keep it a single writer.

Every ball frame conforms to:
```json
{
  "type": "ball",
  "seq": 12,
  "matchId": "demo",
  "cycle": 1,
  "innings": 1,
  "over": 2,
  "ballInOver": 6,
  "ballLabel": "1.6",
  "batter": "A. Sharma",
  "bowler": "Y. Chahal",
  "runsOffBat": 4,
  "extras": 0,
  "extraType": null,
  "totalRuns": 4,
  "isLegal": true,
  "isWicket": false,
  "eventType": "four",
  "inningsScore": { "runs": 18, "wickets": 1, "legalBalls": 12, "overs": "2.0", "runRate": 9 },
  "commentary": null,
  "commentaryStatus": "pending"
}
```

### 3.2 Ball Simulation & Cricket Math
- **Crash consistency:** Before inserting a ball, `generateNextBall()` stores its sequence, prior match cursor and outcome in `Match.pendingBallTransition` with a compare-and-set update. It then idempotently inserts/validates the uniquely keyed ball and conditionally applies the match-state update while clearing the journal. Startup and the next generation attempt recover an unfinished journal before generating another ball. This makes a standalone MongoDB deployment recover the ball/state write boundary without multi-document transactions.
- **Concurrency safety:** `withMatchLock(matchId, ...)` serializes simulator ticks and admin manual `POST /simulate` calls within an instance; the MongoDB compare-and-set journal also prevents competing instances from reserving the same sequence.
- **Extras & legal balls:** Wides (`wd`) and no-balls (`nb`) set `isLegal = false` and do not advance `legalBalls` or `overs`. Byes (`b`) and leg-byes (`lb`) are legal deliveries and do not count against bowler `runsConceded`.
- **Forever cycling:** When innings 2 finishes (20 overs, 10 wickets, or target reached), the match records its `result`. On the next tick, `cycle` increments and a new match begins at `0/0 (0.0 ov)`, while `nextSeq` **never resets** and every delivery remains stored forever.

### 3.3 Prediction Locking & Scoring
- **1-indexed overs:** Over `1` corresponds to legal balls `0.1–0.6`, Over `2` to `1.1–1.6`, etc.
- **Locking:** Over `N` locks immediately when its first delivery is bowled (checked via both `legalBalls > (N - 1) * 6` and `Ball.exists({ cycle, innings, over })` so even a wide at `0.0` locks over `1`).
- **Scoring:** Triggered automatically when an over ends (6th legal ball or innings ends mid-over). Atomic `findOneAndUpdate({ _id, status: 'pending' })` prevents double-scoring.
  - Ordered buckets: `['0-5', '6-10', '11+']`
  - `|predIdx - actualIdx| === 0` → **10 pts**
  - `|predIdx - actualIdx| === 1` → **3 pts**
  - Otherwise → **0 pts**

### 3.4 Chat Rate Limiting & Moderation Order
Order on `POST /api/matches/:id/chat`:
1. `requireAuth` (`401`)
2. `validateBody(chatSchema)` (`400`)
3. `chatRateLimiter` — sliding window per `userId`, **5 messages / 10s** (`429` + `Retry-After`)
4. `moderateChatMessage` — deterministic baseline rules + Gemini classification (`422` when blocked; nothing saved or broadcast)
5. Persist `ChatMessage` + broadcast `{ type: "chat" }` (`201`)

Rate limiting runs *before* AI moderation so abusive bursts cannot exhaust Gemini API quota.

### 3.5 AI Features & Grounding Guarantees
- **Async Commentary:** `enqueueBallCommentary` schedules generation via `setImmediate` after persistence and WS broadcast. Prompt receives *only* that ball's fields (no match totals or history).
- **Innings summaries:** An innings-end event queues a detached worker after the ball and match are persisted. It derives totals, player leaders, overs, and the turning point from that innings' stored deliveries, claims the unique match/cycle/innings record atomically, and publishes status/highlights as `{ type: "innings_summary" }`. A startup recovery pass requeues interrupted `pending`/`generating` records. Gemini output is accepted only when it contains exactly three concise highlights with the required stored names and values; invalid output is marked failed and never displayed. Without Gemini, the summary retains verified scorecard facts and shows no AI highlights.
- **Ask the Match:** `buildMatchContextForAI` aggregates exact totals, top batters/bowlers, over-by-over breakdown, wickets, and recent balls from MongoDB. Answers are composed from those stored values by server-side templates; unsupported questions and empty match cycles are explicitly refused. Gemini does not author factual answers, so it cannot manufacture missing database values.
- **Chat moderation:** deterministic rules block clear abuse before Gemini. If configured Gemini moderation times out, errors, or returns invalid data, the API rejects the message with `503` rather than persisting or broadcasting an unmoderated message. Without a configured key, deterministic baseline moderation remains available.

### 3.6 PWA Offline Scorecard
- The install manifest uses standalone display mode, a dark navy launch background, green browser theme color, and 192px/512px PNG icons. Production hosting must use HTTPS (localhost is supported for development).
- The service worker precaches the app shell and build assets, uses network-first navigation with cached-shell fallback, and caches same-origin static resources. It explicitly bypasses `/api/*`, `/ws`, and requests carrying authorization/cookie headers.
- `scorecardCache.ts` saves only the public demo `MatchState`, up to 150 public ball events, and the save timestamp. Offline scorecard UI labels these values as offline/stale rather than live. When connectivity returns, the client refreshes public scorecard endpoints and restarts the match WebSocket; predictions, chat, and authenticated data are not included in the offline cache.

### 3.7 Wicket Push Notifications

1. A user explicitly enables alerts from the authenticated UI. Only that click may call `Notification.requestPermission()`; the client then uses the registered service worker's `PushManager` and the public VAPID key returned by `/api/push/vapid-public-key`.
2. Authenticated `POST /api/push/subscriptions` stores the endpoint and Web Push encryption keys with `select: false`. Status checks return only a boolean; delete is scoped to the authenticated user. HTTPS endpoints are restricted to common browser push providers to prevent arbitrary server-side outbound requests. The VAPID private key is never sent to the client.
3. `generateNextBall()` creates and persists the `Ball` record before the normal WebSocket broadcast. A synchronous `onWicketPersisted(matchId, seq)` hook schedules a detached push task; it does not await push services and cannot delay simulator progress or ball broadcast.
4. The worker re-reads `Ball` from MongoDB and sends only when `isWicket === true`; commentary is never inspected. Match title, batting team, dismissed batter, score, and overs come from persisted match/ball fields.
5. `{ matchId, seq }` has a unique notification ledger. The ledger freezes recipient subscription IDs and records each completed recipient, so duplicate hooks do not resend to completed endpoints. HTTP 404/410 endpoints are removed; transient failures are retried with a delay and recovered by the startup/periodic worker. An expired processing lease allows recovery after a server restart.
6. The existing service worker handles `push` with `showNotification()` and routes notification clicks back to the app. Push handlers do not change navigation fetch caching or offline scorecard behavior.

---

## 4. Deployment Guide

1. **Local single-server build:**
   ```bash
   npm run install:all && npm run build
   ```
2. **Vercel + Render + Atlas:** The production Vercel/Render split, direct HTTPS/WSS variables, exact-origin CORS policy, Atlas network requirements, health check, and manual rollout sequence are documented in the repository [README](../README.md#production-deployment-vercel-render-and-mongodb-atlas). Render uses `npm run render:build` / `npm run render:start`; Vercel's project root is `client`.
3. **Environment:** Render supplies `PORT`. Production requires an explicit non-local `MONGODB_URI`, HTTPS `CLIENT_ORIGIN` origin(s), `ADMIN_EMAIL`, strong `JWT_SECRET` (at least 32 characters), and non-default `ADMIN_PASSWORD`. The frontend receives only public `VITE_API_BASE_URL` and `VITE_WS_URL` at Vercel build time. Optional provider credentials remain server-only.
4. **Start a local single-server deployment:**
   ```bash
   npm start
   ```
   Express serves `client/dist` when present, handles `/api/*`, upgrades `/ws`, recovers pending ball transitions before starting the simulator, seeds `demo` + admin idempotently, and starts the 3s simulator.
5. **Proxy requirements:** The backend service must support HTTP/1.1 WebSocket upgrades for `/ws`. Production HTTP CORS and WebSocket `Origin` checks allow only configured HTTPS `CLIENT_ORIGIN` entries; requests without a browser `Origin` header remain available for operational checks.

### 4.1 Authorized 50-client WebSocket verification

The repository load-test command intentionally accepts **local URLs only**. A previous local run is not evidence that a deployed endpoint passed. Do not point a load generator at production until the service owner approves a maintenance/test window and confirms capacity and rollback contacts. Prefer an isolated production-like staging deployment first.

For the approved deployed verification:

1. Record the deployment URL, release/version, active instance count, Redis health, simulator writer instance, and the demo match sequence before testing. For a two-instance test, confirm both instances share MongoDB and Redis and only one runs the simulator.
2. Use an authorized test runner with 50 independent WebSocket clients connected to `/ws?matchId=demo&since=<recorded-seq>`. Start the HTTP scorecard poller against `GET /api/matches/demo` to determine the sequence range produced during the run.
3. Keep all clients connected for at least 8 new simulator balls; record each client's received `type`, integer `seq`, and delivery timestamp. Disconnect 10 clients, let at least 4 more balls be produced, and reconnect each using its own last received sequence.
4. Include a replay/live race: reconnect while the simulator is producing a ball, then verify the replay boundary and subsequent live messages form one contiguous stream.
5. Accept only if every client receives every sequence exactly once and in increasing order; replayed messages are ordered without gaps or duplicates; end-to-end live latency has p50/p95/maximum recorded and maximum below 1000 ms; no client errors or unexpected server restarts occur. For two instances, verify clients connected to each instance see the same sequence stream.
6. Stop immediately on elevated API errors, server instability, or user-facing impact. Save sanitized counts and latency aggregates only; do not capture authentication tokens or user data.

After deployment and approval, attach the actual run results separately. The existing `npm run test:ws-load` remains the repeatable local real-server check and rejects non-local targets; it has not been changed to enable arbitrary remote load generation.

---

## 5. Key Trade-offs

| Decision | Trade-off | Rationale |
| --- | --- | --- |
| In-memory sliding-window rate limiter | Per-instance state, resets on restart | Chat rate limits are not shared across instances; use an external shared limiter if cluster-wide enforcement is required. |
| Per-process match mutex and simulator | Simulator state is not distributed | Run the demo simulator on only one instance; Redis distributes its WebSocket events while MongoDB remains authoritative. |
| Native `fetch` to Gemini REST API | No SDK helpers | Zero extra dependency weight, explicit 8s timeout via `AbortController`, transparent for code walkthroughs. |
| Deterministic fallbacks when `GEMINI_API_KEY` is absent | Less expressive commentary/Q&A without key | App boots cleanly and still blocks clear abuse (`422`), never fabricates statistics, and passes tests offline. |
| Forever `cycle` rollover with monotonic `seq` | Older cycles stay in DB while scoreboard shows active cycle | Satisfies both "runs forever with increasing `seq`" and realistic T20 innings/overs/wickets/run-rate math. |
