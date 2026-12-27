import http from 'node:http';
import express from 'express';
import { connectDatabase, disconnectDatabase } from '../src/config/db.js';
import { Ball } from '../src/models/Ball.js';
import { ensureDemoMatch, generateNextBall, setSimulatorHooks } from '../src/services/matchService.js';
import { MatchWebSocketHub } from '../src/ws/wsServer.js';

const matchId = process.env.REDIS_TEST_MATCH_ID;
if (!matchId) throw new Error('REDIS_TEST_MATCH_ID is required.');

await connectDatabase(process.env.MONGODB_URI ?? '');
await ensureDemoMatch(matchId);

const app = express();
app.use(express.json());
const server = http.createServer(app);
const hub = new MatchWebSocketHub(server);
setSimulatorHooks({
  onBallCreated: (payload) => hub.broadcastBall(payload.matchId, payload),
});

app.get('/ready', (_request, response) => {
  response.json({ redisReady: hub.isRedisReady() });
});

app.post('/simulate', async (request, response) => {
  try {
    const result = await generateNextBall(matchId, { runsOffBat: request.body.runsOffBat });
    response.json(result);
  } catch (error) {
    response.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to bind test instance.');
  console.log(`REDIS_TEST_READY:${address.port}`);
});

async function shutdown(): Promise<void> {
  await hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await Ball.deleteMany({ matchId });
  await disconnectDatabase();
  process.exit(0);
}

process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
