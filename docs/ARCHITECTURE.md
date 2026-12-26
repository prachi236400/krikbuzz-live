# Krikbuzz Live — Architecture

## 1. System Overview

Krikbuzz Live runs as a single Node.js HTTP server (`http.Server`) combining:
- **Express 5** for the REST API and static serving of the compiled Vite React frontend (`client/dist`) with SPA fallback.
- **Native `ws` WebSocketServer** (`noServer: true`) attached to HTTP `upgrade` events on `/ws`.
- **MongoDB / Mongoose** as the single source of truth for users, matches, deliveries, predictions, leaderboard entries, and approved chat messages.
- **Gemini API** (with documented deterministic fallbacks) for non-blocking ball commentary, chat moderation, and grounded match Q&A.

```mermaid
flowchart LR
    Browser["React + Vite Client\n(Mobile-First UI)"]
    HTTP["Single Node.js http.Server\n(Express + ws)"]
    Sim["Ball Simulator\n(3s Interval / Admin Trigger)"]
    Queue["Detached Async\nCommentary Queue"]
    DB[("MongoDB\n(Mongoose + Indexes)")]
    Gemini["Gemini API\n(Commentary / Moderation / Ask)"]

    Browser <-->|"REST /api/*"| HTTP
    Browser <-->|"WS /ws?matchId=demo&since=seq"| HTTP
    Sim -->|"withMatchLock()"| DB
    Sim -->|"broadcastBall()"| HTTP
    Sim -->|"enqueue"| Queue
    Queue --> Gemini
    Queue -->|"update commentary"| DB
    Queue -->|"broadcast commentary"| HTTP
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
5. **Non-blocking broadcast:** `broadcastBall` iterates over a snapshot (`Array.from(clients)`) and wraps every `socket.send()` in `try/catch`, removing dead sockets immediately without disrupting any other client.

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
- **Concurrency safety:** `withMatchLock(matchId, ...)` serializes simulator ticks and admin manual `POST /simulate` calls so `seq` and `inningsState` never race.
- **Extras & legal balls:** Wides (`wd`) and no-balls (`nb`) set `isLegal = false` and do not advance `legalBalls` or `overs`. Byes (`b`) and leg-byes (`lb`) are legal deliveries and do not count against bowler `runsConceded`.
- **Forever cycling:** When innings 2 finishes (20 overs, 10 wickets, or target reached), the match records its `result`. On the next tick, `cycle` increments and a new match begins at `0/0 (0.0 ov)`, while `nextSeq` **never resets** and every delivery remains stored forever.

### 3.3 Prediction Locking & Scoring
- **1-indexed overs:** Over `1` corresponds to legal balls `0.1–0.6`, Over `2` to `1.1–1.6`, etc.
- **Locking:** Over `N` locks immediately when its first delivery is bowled (checked via both `legalBalls > (N - 1) * 6` and `Ball.exists({ cycle, innings, over })` so even a wide at `0.0` locks over `1`).
- **Scoring:** Triggered automatically when an over ends (6th legal ball or innings ends mid-over). Atomic `findOneAndUpdate({ _id, status: 'pending' })` prevents double-scoring.
  - Ordered buckets: `['0-3', '4-6', '7-9', '10-12', '13-15', '16+']`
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
- **Ask the Match:** `buildMatchContextForAI` aggregates exact totals, top batters/bowlers, over-by-over breakdown, wickets, and recent balls from MongoDB. System prompt forbids inventing statistics and uses an explicit `REFUSAL:` marker when stored data cannot answer.

---

## 4. Deployment Guide

1. **Build:**
   ```bash
   npm run install:all && npm run build
   ```
2. **Environment:** Set `NODE_ENV=production`, `PORT`, `MONGODB_URI`, a strong random `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `CLIENT_ORIGIN`, and `GEMINI_API_KEY`.
3. **Start:**
   ```bash
   npm start
   ```
   Express automatically serves `client/dist`, handles `/api/*`, upgrades `/ws`, seeds `demo` + admin idempotently, and starts the 3s simulator.
4. **Reverse Proxy (Nginx / Render / Railway / Fly.io):** Ensure HTTP/1.1 WebSocket upgrade headers (`Upgrade`, `Connection: upgrade`) are forwarded on `/ws`.

---

## 5. Key Trade-offs

| Decision | Trade-off | Rationale |
| --- | --- | --- |
| In-memory sliding-window rate limiter & per-match mutex | Single-instance state only (resets on restart) | Prompt explicitly excludes Redis/microservices; simplest accurate implementation for a single-server deployment. |
| Native `fetch` to Gemini REST API | No SDK helpers | Zero extra dependency weight, explicit 8s timeout via `AbortController`, transparent for code walkthroughs. |
| Deterministic fallbacks when `GEMINI_API_KEY` is absent | Less expressive commentary/Q&A without key | App boots cleanly and still blocks clear abuse (`422`), never fabricates statistics, and passes tests offline. |
| Forever `cycle` rollover with monotonic `seq` | Older cycles stay in DB while scoreboard shows active cycle | Satisfies both "runs forever with increasing `seq`" and realistic T20 innings/overs/wickets/run-rate math. |
