import { env } from '../config/env.js';
import { generateNextBall } from './matchService.js';

let timer: NodeJS.Timeout | null = null;
let running = false;

export function isSimulatorRunning(): boolean {
  return timer !== null;
}

export function startSimulator(
  matchId: string = env.DEMO_MATCH_ID,
  intervalMs: number = env.SIMULATOR_INTERVAL_MS
): void {
  if (timer) return;

  const safeInterval = Math.max(1000, intervalMs);
  console.log(`Starting ball simulator for '${matchId}' every ${safeInterval}ms`);

  timer = setInterval(() => {
    if (running) return;
    running = true;
    generateNextBall(matchId)
      .catch((err) => {
        console.error(`Simulator error for match '${matchId}':`, err);
      })
      .finally(() => {
        running = false;
      });
  }, safeInterval);
}

export function stopSimulator(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
