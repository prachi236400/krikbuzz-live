import http from 'node:http';
import { createApp } from './app.js';
import { connectDatabase, disconnectDatabase } from './config/db.js';
import { env } from './config/env.js';
import { seedDatabase } from './services/seed.js';
import { startSimulator, stopSimulator } from './services/simulator.js';

async function bootstrap(): Promise<void> {
  await connectDatabase(env.MONGODB_URI);
  console.log(`MongoDB connected: ${env.MONGODB_URI}`);

  const seedResult = await seedDatabase();
  console.log(`Seed ready (match=${seedResult.matchId}, admin=${seedResult.adminEmail})`);

  const app = createApp();
  const server = http.createServer(app);

  if (env.SIMULATOR_ENABLED) {
    startSimulator(env.DEMO_MATCH_ID, env.SIMULATOR_INTERVAL_MS);
  }

  server.listen(env.PORT, () => {
    console.log(`Krikbuzz Live server listening on http://localhost:${env.PORT}`);
  });

  const shutdown = async (signal: string) => {
    console.log(`Received ${signal}, shutting down gracefully...`);
    stopSimulator();
    server.close(async () => {
      await disconnectDatabase();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
