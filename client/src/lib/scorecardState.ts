import type { BallEvent, MatchState, WsConnectionStatus } from '../types';

export type ScorecardConnectionState = 'live' | 'reconnecting' | 'offline';

export interface ScorecardData {
  match: MatchState | null;
  balls: BallEvent[];
}

export interface CompleteScorecardData {
  match: MatchState;
  balls: BallEvent[];
}

export function resolveScorecardConnectionState(
  online: boolean,
  apiHealthy: boolean,
  wsStatus: WsConnectionStatus
): ScorecardConnectionState {
  if (!online) return 'offline';
  return apiHealthy && wsStatus === 'live' ? 'live' : 'reconnecting';
}

export function mergeScorecardData(
  current: ScorecardData,
  incoming: CompleteScorecardData
): CompleteScorecardData {
  const match =
    current.match && incoming.match.lastSeq < current.match.lastSeq
      ? current.match
      : incoming.match;
  const ballsBySeq = new Map<number, BallEvent>();

  for (const ball of incoming.balls) {
    if (ball.seq <= match.lastSeq) ballsBySeq.set(ball.seq, ball);
  }
  for (const ball of current.balls) {
    if (ball.seq <= match.lastSeq) ballsBySeq.set(ball.seq, ball);
  }

  return {
    match,
    balls: [...ballsBySeq.values()]
      .sort((a, b) => b.seq - a.seq)
      .slice(0, 150),
  };
}
