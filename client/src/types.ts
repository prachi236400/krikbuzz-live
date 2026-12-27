export type UserRole = 'fan' | 'admin';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

export interface TeamInfo {
  code: string;
  name: string;
  players: string[];
}

export interface BatterStats {
  name: string;
  team: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  isOut: boolean;
  dismissal: string | null;
}

export interface BowlerStats {
  name: string;
  team: string;
  legalBalls: number;
  runsConceded: number;
  wickets: number;
}

export interface InningsSummary {
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: number;
  completed: boolean;
}

export interface MatchInningsSummary {
  id: string;
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  topBatter: { name: string; runs: number; balls: number } | null;
  topBowler: {
    name: string;
    wickets: number;
    runsConceded: number;
    legalBalls: number;
  } | null;
  turningPoint: {
    ballLabel: string;
    batter: string;
    bowler: string;
    totalRuns: number;
    isWicket: boolean;
    dismissal: string | null;
    inningsRuns: number;
    inningsWickets: number;
  } | null;
  status: 'pending' | 'generating' | 'ready' | 'unavailable' | 'failed';
  highlights: string[];
  errorMessage: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface InningsState {
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: number;
  striker: string;
  nonStriker: string;
  bowler: string;
  batterStats: BatterStats[];
  bowlerStats: BowlerStats[];
}

export interface MatchState {
  matchId: string;
  title: string;
  venue: string;
  format: 'T20';
  maxOvers: number;
  teams: { a: TeamInfo; b: TeamInfo };
  status: 'live' | 'innings_break' | 'completed';
  cycle: number;
  currentInnings: 1 | 2;
  currentOver: number;
  target: number | null;
  lastSeq: number;
  result: string | null;
  firstInningsSummary: InningsSummary | null;
  inningsState: InningsState;
  lastBallAt: string | null;
  updatedAt: string | null;
}

export interface BallEvent {
  type: 'ball';
  seq: number;
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  over: number;
  ballInOver: number;
  ballLabel: string;
  battingTeam: string;
  bowlingTeam: string;
  batter: string;
  bowler: string;
  runsOffBat: number;
  extras: number;
  extraType: 'wd' | 'nb' | 'b' | 'lb' | null;
  totalRuns: number;
  isLegal: boolean;
  isWicket: boolean;
  dismissal: string | null;
  eventType:
    | 'dot'
    | 'run'
    | 'four'
    | 'six'
    | 'wicket'
    | 'wide'
    | 'noball'
    | 'bye'
    | 'legbye';
  inningsScore: {
    runs: number;
    wickets: number;
    legalBalls: number;
    overs: string;
    runRate: number;
  };
  commentary: string | null;
  commentaryStatus: 'pending' | 'ready' | 'failed';
  createdAt: string;
  matchState?: MatchState;
}

export type PredictionBucket = '0-5' | '6-10' | '11+';

export const PREDICTION_BUCKETS: readonly PredictionBucket[] = [
  '0-5',
  '6-10',
  '11+',
] as const;

export interface PredictionRecord {
  id: string;
  matchId: string;
  cycle: number;
  userId: string;
  userName: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  status: 'pending' | 'scored' | 'void';
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  points: number;
  createdAt: string | null;
  scoredAt: string | null;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  userName: string;
  points: number;
  exactHits: number;
  adjacentHits: number;
  totalPredictions: number;
  updatedAt: string;
}

export interface ChatMessageItem {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  role: UserRole;
  text: string;
  createdAt: string;
}

export interface AskResponse {
  matchId: string;
  question: string;
  answer: string;
  refused: boolean;
  source: 'database';
  groundedOn: {
    cycle: number;
    innings: 1 | 2;
    score: string;
    overs: string;
    ballsAnalyzed: number;
  };
}

export type WsConnectionStatus = 'connecting' | 'replaying' | 'live' | 'reconnecting' | 'offline';
