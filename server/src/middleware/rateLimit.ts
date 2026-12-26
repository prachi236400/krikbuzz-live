import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';

// In-memory sliding-window log per userId (no Redis per architecture requirements)
const userMessageTimestamps = new Map<string, number[]>();

export function resetChatRateLimits(): void {
  userMessageTimestamps.clear();
}

export function createChatRateLimiter(
  maxMessages: number = env.CHAT_RATE_LIMIT_MAX,
  windowMs: number = env.CHAT_RATE_LIMIT_WINDOW_MS
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const userId = req.user?.id;
    if (!userId) {
      res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
      return;
    }

    const now = Date.now();
    const cutoff = now - windowMs;

    // Periodic pruning keeps in-memory map bounded over long uptime
    if (userMessageTimestamps.size > 1000) {
      for (const [id, timestamps] of userMessageTimestamps.entries()) {
        const active = timestamps.filter((ts) => ts > cutoff);
        if (active.length === 0) {
          userMessageTimestamps.delete(id);
        } else {
          userMessageTimestamps.set(id, active);
        }
      }
    }

    const recent = (userMessageTimestamps.get(userId) ?? []).filter((ts) => ts > cutoff);

    if (recent.length >= maxMessages) {
      const oldestInWindow = recent[0];
      const retryAfterMs = Math.max(100, oldestInWindow + windowMs - now);
      const retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error: `Rate limit exceeded: max ${maxMessages} messages per ${Math.round(windowMs / 1000)} seconds`,
        code: 'RATE_LIMITED',
        retryAfterSeconds,
      });
      return;
    }

    recent.push(now);
    userMessageTimestamps.set(userId, recent);
    next();
  };
}
