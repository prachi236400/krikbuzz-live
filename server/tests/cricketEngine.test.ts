import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyBallOutcome,
  calculateRunRate,
  createInitialInningsState,
  DEMO_TEAMS,
  formatOvers,
  getBucketForRuns,
  getOverNumber,
  isOverLocked,
  scorePredictionBucket,
  type MatchSnapshotLike,
} from '../src/services/cricketEngine.js';

function createTestMatch(maxOvers = 2): MatchSnapshotLike {
  return {
    maxOvers,
    teams: DEMO_TEAMS,
    cycle: 1,
    currentInnings: 1,
    target: null,
    firstInningsSummary: null,
    inningsState: createInitialInningsState(DEMO_TEAMS.a, DEMO_TEAMS.b),
  };
}

describe('cricketEngine pure calculations', () => {
  it('formats overs and run rate accurately', () => {
    assert.equal(formatOvers(0), '0.0');
    assert.equal(formatOvers(1), '0.1');
    assert.equal(formatOvers(6), '1.0');
    assert.equal(formatOvers(11), '1.5');
    assert.equal(formatOvers(12), '2.0');

    assert.equal(calculateRunRate(0, 0), 0);
    assert.equal(calculateRunRate(12, 6), 12);
    assert.equal(calculateRunRate(10, 8), 7.5);
    assert.equal(calculateRunRate(25, 19), 7.89);

    assert.equal(getOverNumber(0), 1);
    assert.equal(getOverNumber(5), 1);
    assert.equal(getOverNumber(6), 2);
    assert.equal(getOverNumber(11), 2);
    assert.equal(getOverNumber(12), 3);
  });

  it('does not count wides and no-balls as legal balls', () => {
    let match = createTestMatch(2);

    const wd = applyBallOutcome(match, { extraType: 'wd', extras: 1 });
    assert.equal(wd.ball.isLegal, false);
    assert.equal(wd.ball.totalRuns, 1);
    assert.equal(wd.ball.inningsScore.legalBalls, 0);
    assert.equal(wd.ball.inningsScore.overs, '0.0');
    assert.equal(wd.ball.inningsScore.runs, 1);
    assert.equal(wd.ball.inningsScore.runRate, 0);
    match = { ...match, inningsState: wd.nextInningsState };

    const nb = applyBallOutcome(match, { extraType: 'nb', extras: 1, runsOffBat: 4 });
    assert.equal(nb.ball.isLegal, false);
    assert.equal(nb.ball.totalRuns, 5);
    assert.equal(nb.ball.runsOffBat, 4);
    assert.equal(nb.ball.extras, 1);
    assert.equal(nb.ball.inningsScore.legalBalls, 0);
    assert.equal(nb.ball.inningsScore.runs, 6);
    assert.equal(nb.ball.inningsScore.overs, '0.0');
    match = { ...match, inningsState: nb.nextInningsState };

    const bye = applyBallOutcome(match, { extraType: 'b', extras: 1 });
    assert.equal(bye.ball.isLegal, true);
    assert.equal(bye.ball.inningsScore.legalBalls, 1);
    assert.equal(bye.ball.inningsScore.runs, 7);
    assert.equal(bye.ball.inningsScore.overs, '0.1');
    assert.equal(bye.ball.inningsScore.runRate, 42);
    // Byes must NOT be charged to bowler runsConceded
    const bowler = bye.nextInningsState.bowlerStats[0];
    assert.equal(bowler.runsConceded, 6);
    assert.equal(bowler.legalBalls, 1);
  });

  it('tracks wickets, new batters, over completion, and innings transitions', () => {
    let match = createTestMatch(1);

    const w1 = applyBallOutcome(match, { isWicket: true, dismissal: 'bowled' });
    assert.equal(w1.ball.isWicket, true);
    assert.equal(w1.ball.inningsScore.wickets, 1);
    assert.equal(w1.ball.inningsScore.legalBalls, 1);
    assert.equal(w1.nextInningsState.striker, DEMO_TEAMS.a.players[2]);
    match = { ...match, inningsState: w1.nextInningsState };

    for (let i = 0; i < 4; i++) {
      const r = applyBallOutcome(match, { runsOffBat: 2 });
      match = { ...match, inningsState: r.nextInningsState };
    }

    // 6th legal ball finishes innings 1 (maxOvers = 1)
    const lastBall = applyBallOutcome(match, { runsOffBat: 4 });
    assert.equal(lastBall.ball.inningsScore.runs, 12);
    assert.equal(lastBall.ball.inningsScore.overs, '1.0');
    assert.equal(lastBall.inningsEnded, true);
    assert.deepEqual(lastBall.completedOver, { cycle: 1, innings: 1, over: 1 });
    assert.equal(lastBall.nextInnings, 2);
    assert.equal(lastBall.nextTarget, 13);
    assert.equal(lastBall.nextInningsState.battingTeam, DEMO_TEAMS.b.code);
    assert.equal(lastBall.nextInningsState.runs, 0);

    // Now chase target of 13 in innings 2
    match = {
      ...match,
      currentInnings: lastBall.nextInnings,
      target: lastBall.nextTarget,
      firstInningsSummary: lastBall.nextFirstInningsSummary,
      inningsState: lastBall.nextInningsState,
    };

    const s1 = applyBallOutcome(match, { runsOffBat: 6 });
    match = { ...match, inningsState: s1.nextInningsState };
    const s2 = applyBallOutcome(match, { runsOffBat: 6 });
    match = { ...match, inningsState: s2.nextInningsState };
    const winBall = applyBallOutcome(match, { runsOffBat: 1 });

    assert.equal(winBall.matchEnded, true);
    assert.equal(winBall.nextStatus, 'completed');
    assert.ok(winBall.nextResult?.includes('Bengaluru Blazers won by 10 wickets'));
    assert.deepEqual(winBall.completedOver, { cycle: 1, innings: 2, over: 1 });
  });

  it('maps buckets (0-5, 6-10, 11+), scores predictions (10 exact / 3 adjacent / 0 miss), and locks overs', () => {
    assert.equal(getBucketForRuns(0), '0-5');
    assert.equal(getBucketForRuns(5), '0-5');
    assert.equal(getBucketForRuns(6), '6-10');
    assert.equal(getBucketForRuns(10), '6-10');
    assert.equal(getBucketForRuns(11), '11+');
    assert.equal(getBucketForRuns(24), '11+');

    assert.deepEqual(scorePredictionBucket('0-5', '0-5'), { points: 10, outcome: 'exact' });
    assert.deepEqual(scorePredictionBucket('6-10', '6-10'), { points: 10, outcome: 'exact' });
    assert.deepEqual(scorePredictionBucket('11+', '11+'), { points: 10, outcome: 'exact' });

    assert.deepEqual(scorePredictionBucket('0-5', '6-10'), { points: 3, outcome: 'adjacent' });
    assert.deepEqual(scorePredictionBucket('6-10', '0-5'), { points: 3, outcome: 'adjacent' });
    assert.deepEqual(scorePredictionBucket('6-10', '11+'), { points: 3, outcome: 'adjacent' });
    assert.deepEqual(scorePredictionBucket('11+', '6-10'), { points: 3, outcome: 'adjacent' });

    assert.deepEqual(scorePredictionBucket('0-5', '11+'), { points: 0, outcome: 'miss' });
    assert.deepEqual(scorePredictionBucket('11+', '0-5'), { points: 0, outcome: 'miss' });

    // Over locking: over N locks as soon as its first delivery is bowled (including extras)
    assert.equal(isOverLocked(1, 0, 1, 1, false), false); // Before ball 0.1
    assert.equal(isOverLocked(1, 0, 1, 1, true), true);   // After wide/noball at 0.0
    assert.equal(isOverLocked(1, 1, 1, 1, true), true);   // After legal ball 0.1
    assert.equal(isOverLocked(1, 6, 1, 1, false), true);  // Over 1 complete
    assert.equal(isOverLocked(1, 6, 1, 2, false), false); // Between over 1 and over 2
    assert.equal(isOverLocked(1, 6, 1, 2, true), true);   // Wide bowled at start of over 2
    assert.equal(isOverLocked(1, 7, 1, 2, false), true);  // Legal ball 1.1 bowled
    assert.equal(isOverLocked(1, 6, 2, 1, false), false); // Upcoming innings 2 over 1
    assert.equal(isOverLocked(2, 0, 1, 20, false), true); // Previous innings locked
  });
});
