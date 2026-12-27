import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import type { BallEvent, MatchState, WsConnectionStatus } from '../../client/src/types.js';
import {
  mergeScorecardData,
  resolveScorecardConnectionState,
} from '../../client/src/lib/scorecardState.js';

const clientRequire = createRequire(path.resolve(process.cwd(), '../client/package.json'));
const React = clientRequire('react') as {
  createElement: (component: unknown, props: Record<string, unknown>) => unknown;
};
const { renderToStaticMarkup } = clientRequire('react-dom/server') as {
  renderToStaticMarkup: (element: unknown) => string;
};
Object.assign(globalThis, { React: clientRequire('react') });
const { ScorecardConnectionBanner } = await import(
  pathToFileURL(
    path.resolve(process.cwd(), '../client/src/components/ScorecardConnectionBanner.tsx')
  ).href
);

function makeMatch(lastSeq: number): MatchState {
  return {
    matchId: 'demo',
    title: 'Mumbai Mavericks vs Bengaluru Blazers',
    venue: 'Wankhede Demo Arena',
    format: 'T20',
    maxOvers: 20,
    teams: {
      a: { code: 'MU', name: 'Mumbai Mavericks', players: [] },
      b: { code: 'BB', name: 'Bengaluru Blazers', players: [] },
    },
    status: 'live',
    cycle: 1,
    currentInnings: 1,
    currentOver: 1,
    target: null,
    lastSeq,
    result: null,
    firstInningsSummary: null,
    inningsState: {
      battingTeam: 'Mumbai Mavericks',
      bowlingTeam: 'Bengaluru Blazers',
      runs: lastSeq,
      wickets: 0,
      legalBalls: lastSeq,
      overs: '1.0',
      runRate: lastSeq,
      extras: 0,
      striker: 'A. Batter',
      nonStriker: 'B. Batter',
      bowler: 'C. Bowler',
      batterStats: [],
      bowlerStats: [],
    },
    lastBallAt: null,
    updatedAt: null,
  };
}

function makeBall(seq: number): BallEvent {
  return {
    type: 'ball',
    seq,
    matchId: 'demo',
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: seq,
    ballLabel: `1.${seq}`,
    battingTeam: 'Mumbai Mavericks',
    bowlingTeam: 'Bengaluru Blazers',
    batter: 'A. Batter',
    bowler: 'C. Bowler',
    runsOffBat: 1,
    extras: 0,
    extraType: null,
    totalRuns: 1,
    isLegal: true,
    isWicket: false,
    dismissal: null,
    eventType: 'run',
    inningsScore: { runs: seq, wickets: 0, legalBalls: seq, overs: '1.0', runRate: seq },
    commentary: null,
    commentaryStatus: 'pending',
    createdAt: new Date(seq * 1000).toISOString(),
  };
}

function renderBanner(props: {
  online: boolean;
  apiHealthy: boolean;
  showingCachedData: boolean;
  stale: boolean;
  loading: boolean;
  hasScorecard: boolean;
  updatedAt: string | null;
  error: string | null;
  cacheError: string | null;
  wsStatus: WsConnectionStatus;
}): string {
  return renderToStaticMarkup(React.createElement(ScorecardConnectionBanner, props));
}

describe('scorecard connection and stale-data recovery', () => {
  it('requires both a successful API response and a live WebSocket for LIVE', () => {
    assert.equal(resolveScorecardConnectionState(true, false, 'live'), 'reconnecting');
    assert.equal(resolveScorecardConnectionState(true, true, 'connecting'), 'reconnecting');
    assert.equal(resolveScorecardConnectionState(true, true, 'replaying'), 'reconnecting');
    assert.equal(resolveScorecardConnectionState(true, true, 'live'), 'live');
    assert.equal(resolveScorecardConnectionState(false, true, 'live'), 'offline');
  });

  it('shows the saved-scorecard wording only offline while cached data is displayed', () => {
    const updatedAt = '2026-12-27T00:00:00.000Z';
    const offlineCache = renderBanner({
      online: false,
      apiHealthy: false,
      showingCachedData: true,
      stale: true,
      loading: false,
      hasScorecard: true,
      updatedAt,
      error: null,
      cacheError: null,
      wsStatus: 'offline',
    });
    assert.match(offlineCache, /OFFLINE/);
    assert.match(offlineCache, /last saved public scorecard/i);
    assert.match(offlineCache, /Last saved update:/);

    const offlineWithoutCache = renderBanner({
      online: false,
      apiHealthy: false,
      showingCachedData: false,
      stale: true,
      loading: false,
      hasScorecard: false,
      updatedAt: null,
      error: null,
      cacheError: null,
      wsStatus: 'offline',
    });
    assert.match(offlineWithoutCache, /OFFLINE/);
    assert.match(offlineWithoutCache, /no saved scorecard/i);
    assert.doesNotMatch(offlineWithoutCache, /last saved public scorecard/i);

    const onlineButUnavailable = renderBanner({
      online: true,
      apiHealthy: false,
      showingCachedData: true,
      stale: true,
      loading: false,
      hasScorecard: true,
      updatedAt,
      error: 'API unavailable',
      cacheError: null,
      wsStatus: 'live',
    });
    assert.match(onlineButUnavailable, /RECONNECTING/);
    assert.doesNotMatch(onlineButUnavailable, /OFFLINE|last saved public scorecard/i);
  });

  it('keeps newer live state and balls when a stale API response completes later', () => {
    const merged = mergeScorecardData(
      { match: makeMatch(12), balls: [makeBall(12), makeBall(11)] },
      { match: makeMatch(10), balls: [makeBall(10), makeBall(9)] }
    );

    assert.equal(merged.match.lastSeq, 12);
    assert.deepEqual(
      merged.balls.map((ball) => ball.seq),
      [12, 11, 10, 9]
    );
  });
});
