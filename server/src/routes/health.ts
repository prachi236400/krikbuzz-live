import { Router } from 'express';
import { isDatabaseConnected } from '../config/db.js';
import { env } from '../config/env.js';

export function createHealthRouter(): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    const dbConnected = isDatabaseConnected();
    res.setHeader('Cache-Control', 'no-store');
    res.status(dbConnected ? 200 : 503).json({
      status: dbConnected ? 'ok' : 'degraded',
      service: 'krikbuzz-live',
      database: dbConnected ? 'connected' : 'disconnected',
      geminiConfigured: Boolean(env.GEMINI_API_KEY),
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
