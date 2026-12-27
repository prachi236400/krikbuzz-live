import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express, { type Express } from 'express';
import { env } from './config/env.js';
import { isClientOriginAllowed, parseClientOrigins } from './config/origin.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createAuthRouter } from './routes/auth.js';
import { createHealthRouter } from './routes/health.js';
import { createLeaderboardRouter } from './routes/leaderboard.js';
import { createMatchesRouter, type MatchesRouterDeps } from './routes/matches.js';
import { createPushRouter } from './routes/push.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultClientDist = path.resolve(__dirname, '../../client/dist');

export function createApp(deps: MatchesRouterDeps = {}): Express {
  const app = express();
  app.disable('x-powered-by');

  const allowedOrigins = parseClientOrigins(env.CLIENT_ORIGIN);
  app.use(
    cors({
      origin: (origin, callback) => {
        if (isClientOriginAllowed(origin, allowedOrigins, env.NODE_ENV)) {
          callback(null, true);
          return;
        }
        callback(new Error(`Origin ${origin} not allowed by CORS`));
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '64kb' }));

  app.use('/api', createHealthRouter());
  app.use('/api/auth', createAuthRouter());
  app.use('/api/push', createPushRouter());
  app.use('/api/matches', createMatchesRouter(deps));
  app.use('/api/leaderboard', createLeaderboardRouter());

  // 404 for unknown API routes before SPA fallback
  app.use('/api', notFoundHandler);

  // Serve Vite production build when present
  if (fs.existsSync(defaultClientDist)) {
    app.use(express.static(defaultClientDist));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/ws')) {
        next();
        return;
      }
      res.sendFile(path.join(defaultClientDist, 'index.html'));
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
