import { Ball } from '../models/Ball.js';
import {
  MatchInningsSummary,
  type InningsSummaryStats,
  type IMatchInningsSummary,
} from '../models/MatchInningsSummary.js';
import { Match } from '../models/Match.js';
import {
  generateInningsHighlights,
  type InningsHighlightsGenerator,
} from './geminiService.js';

export interface InningsSummaryIdentity {
  matchId: string;
  cycle: number;
  innings: 1 | 2;
}

export type SerializedInningsSummary = Omit<
  InningsSummaryStats,
  'innings'
> & {
  id: string;
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  status: IMatchInningsSummary['status'];
  highlights: string[];
  errorMessage: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export function serializeInningsSummary(
  summary: IMatchInningsSummary | (Record<string, unknown> & { _id: unknown })
): SerializedInningsSummary {
  const value = summary as IMatchInningsSummary;
  return {
    id: String(value._id),
    matchId: value.matchId,
    cycle: value.cycle,
    innings: value.innings,
    battingTeam: value.battingTeam,
    bowlingTeam: value.bowlingTeam,
    runs: value.runs,
    wickets: value.wickets,
    legalBalls: value.legalBalls,
    overs: value.overs,
    topBatter: value.topBatter,
    topBowler: value.topBowler,
    turningPoint: value.turningPoint,
    status: value.status,
    highlights: value.highlights,
    errorMessage: value.errorMessage,
    createdAt: value.createdAt instanceof Date ? value.createdAt.toISOString() : null,
    updatedAt: value.updatedAt instanceof Date ? value.updatedAt.toISOString() : null,
  };
}

function isBowlerCreditedDismissal(dismissal: string | null): boolean {
  return !dismissal || !/\b(run out|retired hurt|obstructing the field|timed out)\b/i.test(dismissal);
}

async function buildSummaryStats(
  identity: InningsSummaryIdentity
): Promise<InningsSummaryStats> {
  const [match, balls] = await Promise.all([
    Match.findOne({ matchId: identity.matchId }).lean(),
    Ball.find(identity).sort({ seq: 1 }).lean(),
  ]);
  if (!match) throw new Error(`Match '${identity.matchId}' not found while summarizing innings.`);
  if (balls.length === 0) throw new Error('No persisted ball events were found for the completed innings.');

  const battingTeamInfo = [match.teams.a, match.teams.b].find(
    (team) => team.code === balls[0].battingTeam
  );
  const bowlingTeamInfo = [match.teams.a, match.teams.b].find(
    (team) => team.code === balls[0].bowlingTeam
  );
  if (!battingTeamInfo || !bowlingTeamInfo) {
    throw new Error('Stored innings events do not match the teams configured for the match.');
  }

  const batters = new Map<string, { runs: number; balls: number }>();
  const bowlers = new Map<
    string,
    { wickets: number; runsConceded: number; legalBalls: number }
  >();
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const ball of balls) {
    const batter = batters.get(ball.batter) ?? { runs: 0, balls: 0 };
    batter.runs += ball.runsOffBat;
    if (ball.extraType !== 'wd') batter.balls += 1;
    batters.set(ball.batter, batter);

    const bowler = bowlers.get(ball.bowler) ?? {
      wickets: 0,
      runsConceded: 0,
      legalBalls: 0,
    };
    if (ball.isLegal) bowler.legalBalls += 1;
    if (ball.extraType !== 'b' && ball.extraType !== 'lb') {
      bowler.runsConceded += ball.totalRuns;
    }
    if (ball.isWicket && isBowlerCreditedDismissal(ball.dismissal)) bowler.wickets += 1;
    bowlers.set(ball.bowler, bowler);

    runs += ball.totalRuns;
    if (ball.isWicket) wickets = Math.min(10, wickets + 1);
    if (ball.isLegal) legalBalls += 1;
  }

  const [topBatterEntry] = [...batters.entries()].sort(
    ([nameA, a], [nameB, b]) => b.runs - a.runs || a.balls - b.balls || nameA.localeCompare(nameB)
  );
  const [topBowlerEntry] = [...bowlers.entries()].sort(
    ([nameA, a], [nameB, b]) =>
      b.wickets - a.wickets || a.runsConceded - b.runsConceded || nameA.localeCompare(nameB)
  );

  const turningPointBall = [...balls].sort((a, b) => {
    const impact = (ball: (typeof balls)[number]) =>
      (ball.isWicket ? 100 : 0) +
      (ball.runsOffBat === 6 ? 20 : ball.runsOffBat === 4 ? 10 : 0) +
      ball.totalRuns;
    return impact(b) - impact(a) || b.seq - a.seq;
  })[0];

  return {
    innings: identity.innings,
    battingTeam: battingTeamInfo.name,
    bowlingTeam: bowlingTeamInfo.name,
    runs,
    wickets,
    legalBalls,
    overs: `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`,
    topBatter: topBatterEntry
      ? { name: topBatterEntry[0], ...topBatterEntry[1] }
      : null,
    topBowler: topBowlerEntry
      ? { name: topBowlerEntry[0], ...topBowlerEntry[1] }
      : null,
    turningPoint: turningPointBall
      ? {
          ballLabel: turningPointBall.ballLabel,
          batter: turningPointBall.batter,
          bowler: turningPointBall.bowler,
          totalRuns: turningPointBall.totalRuns,
          isWicket: turningPointBall.isWicket,
          dismissal: turningPointBall.dismissal,
          inningsRuns: turningPointBall.inningsScore.runs,
          inningsWickets: turningPointBall.inningsScore.wickets,
        }
      : null,
  };
}

function notify(
  callback: ((summary: SerializedInningsSummary) => void) | undefined,
  summary: IMatchInningsSummary | null
): void {
  if (!callback || !summary) return;
  try {
    callback(serializeInningsSummary(summary));
  } catch (error) {
    console.error('Could not publish innings summary update:', error);
  }
}

async function processInningsSummary(
  identity: InningsSummaryIdentity,
  onUpdated?: (summary: SerializedInningsSummary) => void,
  generator: InningsHighlightsGenerator = generateInningsHighlights
): Promise<void> {
  const stats = await buildSummaryStats(identity);
  const key = { matchId: identity.matchId, cycle: identity.cycle, innings: identity.innings };
  let record: IMatchInningsSummary | null;
  try {
    record = await MatchInningsSummary.findOneAndUpdate(
      key,
      { $setOnInsert: { ...key, ...stats, status: 'pending', highlights: [], errorMessage: null } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    record = await MatchInningsSummary.findOne(key);
  }
  if (!record || record.status !== 'pending') return;

  const claimed = await MatchInningsSummary.findOneAndUpdate(
    { ...key, status: 'pending' },
    { $set: { status: 'generating' } },
    { returnDocument: 'after' }
  );
  if (!claimed) return;
  notify(onUpdated, claimed);

  try {
    const result = await generator(stats);
    const hasThreeHighlights =
      result.highlights.length === 3 &&
      result.highlights.every(
        (highlight) => typeof highlight === 'string' && highlight.trim().length > 0
      );
    const update =
      result.status === 'ready' && hasThreeHighlights
        ? { status: 'ready' as const, highlights: result.highlights, errorMessage: null }
        : result.status === 'unavailable' && result.highlights.length === 0
          ? {
              status: 'unavailable' as const,
              highlights: [],
              errorMessage: null,
            }
          : {
              status: 'failed' as const,
              highlights: [],
              errorMessage: 'The AI response could not be verified. No generated highlights were published.',
            };
    const saved = await MatchInningsSummary.findOneAndUpdate(
      { ...key, status: 'generating' },
      { $set: update },
      { returnDocument: 'after' }
    );
    notify(onUpdated, saved);
  } catch (error) {
    console.error('Innings summary generation failed:', error);
    const failed = await MatchInningsSummary.findOneAndUpdate(
      { ...key, status: 'generating' },
      {
        $set: {
          status: 'failed',
          highlights: [],
          errorMessage: 'The innings summary could not be generated. Please try again later.',
        },
      },
      { returnDocument: 'after' }
    );
    notify(onUpdated, failed);
  }
}

export function enqueueInningsSummary(
  identity: InningsSummaryIdentity,
  onUpdated?: (summary: SerializedInningsSummary) => void,
  generator?: InningsHighlightsGenerator
): void {
  setImmediate(() => {
    void processInningsSummary(identity, onUpdated, generator).catch((error) => {
      console.error('Could not prepare innings summary:', error);
    });
  });
}

export async function recoverPendingInningsSummaries(
  onUpdated?: (summary: SerializedInningsSummary) => void
): Promise<void> {
  await MatchInningsSummary.updateMany(
    { status: 'generating' },
    { $set: { status: 'pending' } }
  );
  const pending = await MatchInningsSummary.find({ status: 'pending' })
    .select('matchId cycle innings')
    .lean();
  for (const identity of pending) {
    enqueueInningsSummary(
      {
        matchId: identity.matchId,
        cycle: identity.cycle,
        innings: identity.innings as 1 | 2,
      },
      onUpdated
    );
  }
}

export async function listInningsSummaries(
  matchId: string
): Promise<SerializedInningsSummary[]> {
  const summaries = await MatchInningsSummary.find({ matchId })
    .sort({ cycle: -1, innings: -1 })
    .limit(8)
    .lean();
  return summaries.map((summary) =>
    serializeInningsSummary(summary as unknown as Record<string, unknown> & { _id: unknown })
  );
}
