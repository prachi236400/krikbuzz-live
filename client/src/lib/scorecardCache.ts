import type { BallEvent, MatchState } from '../types';

const SCORECARD_CACHE_KEY = 'krikbuzz:public-demo-scorecard:v1';

export interface CachedDemoScorecard {
  match: MatchState;
  balls: BallEvent[];
  savedAt: string;
}

interface StoredDemoScorecard extends CachedDemoScorecard {
  version: 1;
}

function isMatchState(value: unknown): value is MatchState {
  if (!value || typeof value !== 'object') return false;
  const match = value as Partial<MatchState>;
  return (
    match.matchId === 'demo' &&
    typeof match.cycle === 'number' &&
    (match.currentInnings === 1 || match.currentInnings === 2) &&
    Boolean(match.inningsState && typeof match.inningsState.runs === 'number') &&
    Boolean(match.teams?.a?.name && match.teams?.b?.name)
  );
}

function isBallEvent(value: unknown): value is BallEvent {
  if (!value || typeof value !== 'object') return false;
  const ball = value as Partial<BallEvent>;
  return (
    ball.type === 'ball' &&
    typeof ball.seq === 'number' &&
    typeof ball.matchId === 'string' &&
    typeof ball.ballLabel === 'string' &&
    typeof ball.batter === 'string' &&
    typeof ball.bowler === 'string' &&
    typeof ball.totalRuns === 'number'
  );
}

export function readDemoScorecardCache(): CachedDemoScorecard | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(SCORECARD_CACHE_KEY);
    if (!raw) return null;
    const stored = JSON.parse(raw) as Partial<StoredDemoScorecard>;
    if (
      stored.version !== 1 ||
      !isMatchState(stored.match) ||
      typeof stored.savedAt !== 'string' ||
      !Number.isFinite(Date.parse(stored.savedAt)) ||
      !Array.isArray(stored.balls) ||
      !stored.balls.every(isBallEvent)
    ) {
      window.localStorage.removeItem(SCORECARD_CACHE_KEY);
      return null;
    }
    return {
      match: stored.match,
      balls: stored.balls.slice(0, 150),
      savedAt: stored.savedAt,
    };
  } catch {
    return null;
  }
}

export function writeDemoScorecardCache(
  match: MatchState,
  balls: BallEvent[],
  savedAt = new Date().toISOString()
): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const stored: StoredDemoScorecard = {
      version: 1,
      match,
      balls: balls.slice(0, 150),
      savedAt,
    };
    window.localStorage.setItem(SCORECARD_CACHE_KEY, JSON.stringify(stored));
    return true;
  } catch {
    return false;
  }
}
