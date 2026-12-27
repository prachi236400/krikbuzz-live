import { env } from '../config/env.js';
import type { InningsSummaryStats } from '../models/MatchInningsSummary.js';
import type { buildMatchContextForAI, serializeBall } from './matchService.js';

export type BallForCommentary = ReturnType<typeof serializeBall>;
export type MatchAIContext = Awaited<ReturnType<typeof buildMatchContextForAI>>;

export type GeminiFailureReason =
  | 'unconfigured'
  | 'rate_limited'
  | 'timeout'
  | 'api_error'
  | 'invalid_response';

interface GeminiCallResult {
  text: string | null;
  failureReason?: GeminiFailureReason;
  retryAfterMs?: number;
}

export interface ModerationResult {
  allowed: boolean;
  reason: string | null;
  source: 'rule' | 'gemini' | 'fallback';
  degradedReason?: GeminiFailureReason;
}

export interface CommentaryResult {
  text: string;
  source: 'gemini' | 'fallback';
  degradedReason?: GeminiFailureReason;
  retryAfterMs?: number;
}

export interface AskMatchResult {
  answer: string;
  refused: boolean;
  source: 'database';
  degradedReason?: GeminiFailureReason;
}

export interface GeminiCallOptions {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface InningsHighlightsResult {
  status: 'ready' | 'unavailable' | 'failed';
  highlights: string[];
}

export type InningsHighlightsGenerator = (
  stats: InningsSummaryStats
) => Promise<InningsHighlightsResult>;

const DEFAULT_GEMINI_TIMEOUT_MS = 8000;

function parseRetryDelay(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const seconds = value.trim().match(/^(\d+(?:\.\d+)?)s$/i);
  if (seconds) return Math.max(0, Math.ceil(Number(seconds[1]) * 1000));
  const milliseconds = Number(value);
  return Number.isFinite(milliseconds) && milliseconds >= 0
    ? Math.ceil(milliseconds)
    : undefined;
}

function getRetryAfterHeader(response: Response): number | undefined {
  const value = response.headers.get('retry-after');
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

async function getProviderFailureDetails(
  response: Response
): Promise<{ retryAfterMs?: number; quotaExhausted: boolean }> {
  let retryAfterMs = getRetryAfterHeader(response);
  let quotaExhausted = response.status === 429;
  try {
    const body = (await response.clone().json()) as {
      error?: {
        status?: unknown;
        message?: unknown;
        details?: Array<{ retryDelay?: unknown; reason?: unknown }>;
      };
    };
    const errorStatus =
      typeof body.error?.status === 'string' ? body.error.status.toLocaleUpperCase() : '';
    const errorMessage =
      typeof body.error?.message === 'string' ? body.error.message : '';
    const errorReasons =
      body.error?.details?.map((detail) =>
        typeof detail.reason === 'string' ? detail.reason.toLocaleUpperCase() : ''
      ) ?? [];
    quotaExhausted ||= errorStatus === 'RESOURCE_EXHAUSTED' ||
      errorReasons.some((reason) => reason.includes('QUOTA') || reason.includes('RATE_LIMIT')) ||
      /\bquota\b.{0,40}\b(exhausted|exceeded|limit)\b|\brate.?limit\b/i.test(errorMessage);
    const retryInfo = body.error?.details
      ?.map((detail) => parseRetryDelay(detail.retryDelay))
      .find((delay): delay is number => delay !== undefined);
    if (retryInfo !== undefined) retryAfterMs = Math.max(retryAfterMs ?? 0, retryInfo);
  } catch {
    // Error bodies are optional; the status and Retry-After header remain useful.
  }
  return { retryAfterMs, quotaExhausted };
}

function sanitizeSingleLine(text: string, maxLength = 220): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  const limitedWords = collapsed.split(' ').slice(0, 22).join(' ');
  if (limitedWords.length <= maxLength) return limitedWords;
  return `${limitedWords.slice(0, maxLength - 3).trimEnd()}...`;
}

async function callGemini(
  systemInstruction: string,
  userPrompt: string,
  options: GeminiCallOptions = {}
): Promise<GeminiCallResult> {
  const apiKey = options.apiKey ?? env.GEMINI_API_KEY;
  if (!apiKey) {
    return { text: null, failureReason: 'unconfigured' };
  }

  const model = options.model ?? env.GEMINI_MODEL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? fetch;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    // Keep GEMINI_API_KEY strictly in the x-goog-api-key header (never in query URLs or logs)
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      signal: controller.signal,
      body: JSON.stringify({
        system_instruction: {
          parts: [{ text: systemInstruction }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: userPrompt }],
          },
        ],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 220,
        },
      }),
    });

    if (!response.ok) {
      const { retryAfterMs, quotaExhausted } = await getProviderFailureDetails(response);
      if (quotaExhausted) {
        console.warn(`Gemini API quota or rate limit hit (HTTP ${response.status}).`);
        return { text: null, failureReason: 'rate_limited', retryAfterMs };
      }
      console.warn(`Gemini API error (HTTP ${response.status}).`);
      return { text: null, failureReason: 'api_error', retryAfterMs };
    }

    const data = (await response.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{ text?: string }>;
        };
      }>;
    };

    const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!text) {
      return { text: null, failureReason: 'invalid_response' };
    }
    return { text };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      console.warn(`Gemini API request timed out after ${timeoutMs}ms.`);
      return { text: null, failureReason: 'timeout' };
    }
    console.warn('Gemini API request failed.');
    return { text: null, failureReason: 'api_error' };
  } finally {
    clearTimeout(timeout);
  }
}

// Fast deterministic safety net for clear abuse, slurs, harassment, and violent threats
const SUMMARY_KEYS = ['scoreHighlight', 'batterHighlight', 'turningPointHighlight'] as const;
const NON_NAME_CAPITALIZED_WORDS = new Set([
  'A',
  'After',
  'An',
  'At',
  'From',
  'In',
  'The',
  'Their',
  'This',
  'Turning',
  'With',
]);

function containsText(haystack: string, value: string): boolean {
  return haystack.toLocaleLowerCase().includes(value.toLocaleLowerCase());
}

function hasOnlyNumbersFrom(line: string, allowedValues: Array<number | string>): boolean {
  const allowed = new Set(allowedValues.map(String));
  return [...line.matchAll(/\d+(?:\.\d+)?/g)].every((match) => allowed.has(match[0]));
}

function hasOnlyKnownNames(line: string, stats: InningsSummaryStats): boolean {
  const knownNames = [
    stats.battingTeam,
    stats.bowlingTeam,
    stats.topBatter?.name,
    stats.topBowler?.name,
    stats.turningPoint?.batter,
    stats.turningPoint?.bowler,
  ]
    .filter((name): name is string => Boolean(name))
    .flatMap((name) => name.split(/\s+/))
    .map((name) => name.toLocaleLowerCase());
  const capitalizedWords = line.match(/\b[A-Z][a-z]+\b/g) ?? [];
  return capitalizedWords.every(
    (word) =>
      NON_NAME_CAPITALIZED_WORDS.has(word) || knownNames.includes(word.toLocaleLowerCase())
  );
}

function validateInningsHighlights(parsed: unknown, stats: InningsSummaryStats): string[] | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const output = parsed as Record<string, unknown>;
  if (
    Object.keys(output).length !== SUMMARY_KEYS.length ||
    !SUMMARY_KEYS.every((key) => typeof output[key] === 'string') ||
    !stats.topBatter ||
    !stats.topBowler ||
    !stats.turningPoint
  ) {
    return null;
  }

  const highlights = SUMMARY_KEYS.map((key) => (output[key] as string).replace(/\s+/g, ' ').trim());
  if (
    highlights.some(
      (line) => line.length === 0 || line.length > 240 || line.split(' ').length > 32
    )
  ) {
    return null;
  }

  const [score, batter, turningPoint] = highlights;
  const topBatter = stats.topBatter;
  const topBowler = stats.topBowler;
  const event = stats.turningPoint;
  const valid =
    containsText(score, stats.battingTeam) &&
    containsText(score, `${stats.runs}/${stats.wickets}`) &&
    containsText(score, stats.overs) &&
    hasOnlyNumbersFrom(score, [stats.runs, stats.wickets, stats.overs]) &&
    containsText(batter, topBatter.name) &&
    containsText(batter, String(topBatter.runs)) &&
    containsText(batter, String(topBatter.balls)) &&
    hasOnlyNumbersFrom(batter, [topBatter.runs, topBatter.balls]) &&
    containsText(turningPoint, topBowler.name) &&
    containsText(turningPoint, String(topBowler.wickets)) &&
    containsText(turningPoint, String(topBowler.runsConceded)) &&
    containsText(turningPoint, event.batter) &&
    containsText(turningPoint, event.bowler) &&
    containsText(turningPoint, event.ballLabel) &&
    containsText(turningPoint, `${event.inningsRuns}/${event.inningsWickets}`) &&
    hasOnlyNumbersFrom(turningPoint, [
      topBowler.wickets,
      topBowler.runsConceded,
      event.totalRuns,
      event.inningsRuns,
      event.inningsWickets,
      event.ballLabel,
    ]) &&
    highlights.every((line) => hasOnlyKnownNames(line, stats));

  return valid ? highlights : null;
}

export async function generateInningsHighlights(
  stats: InningsSummaryStats,
  options?: GeminiCallOptions
): Promise<InningsHighlightsResult> {
  const ai = await callGemini(
    [
      'Write exactly three concise natural-language highlights for a completed cricket innings.',
      'Use only facts in the supplied verified database data. Do not infer or add names, statistics, causes, or events.',
      'Return raw JSON with exactly these string keys: scoreHighlight, batterHighlight, turningPointHighlight.',
      'The first line must state the batting team, score as runs/wickets, and overs.',
      'The second line must state the top batter and their runs and balls.',
      'The third line must state the top bowler with wickets and runs conceded, and describe the supplied turning-point ball and score.',
      'Do not use numbers or player/team names other than those supplied. Each line must be under 32 words.',
    ].join(' '),
    `Verified innings data: ${JSON.stringify(stats)}`,
    options
  );

  if (!ai.text) return { status: 'unavailable', highlights: [] };
  try {
    const cleaned = ai.text.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
    const highlights = validateInningsHighlights(JSON.parse(cleaned), stats);
    return highlights ? { status: 'ready', highlights } : { status: 'failed', highlights: [] };
  } catch {
    return { status: 'failed', highlights: [] };
  }
}

const BLOCKED_PATTERNS: Array<{ regex: RegExp; reason: string }> = [
  { regex: /\b(kill yourself|kys|i will kill you|die\s+you|go die)\b/i, reason: 'Threatening or self-harm language is not allowed.' },
  { regex: /\b(fuck(ing|er)?|motherfucker|shithead|asshole|bastard|bitch|cunt|slut|whore|dickhead)\b/i, reason: 'Profane or abusive language is not allowed.' },
  { regex: /\b(nigger|faggot|retard(ed)?|chinki|paki)\b/i, reason: 'Hate speech or slurs are not allowed.' },
  { regex: /\b(idiot|moron|stupid)\s+(fan|fans|umpire|player|loser|you)\b/i, reason: 'Targeted personal abuse is not allowed.' },
  { regex: /\byou\s+(are|r)\s+(trash|garbage|pathetic|worthless|scum)\b/i, reason: 'Targeted harassment is not allowed.' },
];

export async function moderateChatMessage(
  text: string,
  options?: GeminiCallOptions
): Promise<ModerationResult> {
  // Guardrail layer 1: deterministic fast-block before any external API call
  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.regex.test(text)) {
      return {
        allowed: false,
        reason: pattern.reason,
        source: 'rule',
      };
    }
  }

  // Guardrail layer 2: Gemini structured JSON moderation
  const ai = await callGemini(
    [
      'You are a strict chat moderator for a live cricket fan chat.',
      'Allow normal cricket banter, excitement, and mild sports criticism of shots or tactics.',
      'Block hate speech, slurs, profanity, harassment, personal insults, threats, sexual abuse, or spam.',
      'Respond ONLY with raw JSON: {"allowed": true, "reason": null} or {"allowed": false, "reason": "short explanation"}.',
    ].join(' '),
    `Message: ${JSON.stringify(text)}`,
    options
  );

  if (ai.text) {
    try {
      const cleaned = ai.text.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      const parsed = JSON.parse(cleaned) as { allowed?: unknown; reason?: unknown };
      if (typeof parsed.allowed === 'boolean') {
        return {
          allowed: parsed.allowed,
          reason:
            parsed.allowed
              ? null
              : typeof parsed.reason === 'string' && parsed.reason.trim().length > 0
                ? parsed.reason.trim()
                : 'Message blocked by chat moderation.',
          source: 'gemini',
        };
      }
      return {
        allowed: false,
        reason: 'Chat moderation could not validate the message.',
        source: 'fallback',
        degradedReason: 'invalid_response',
      };
    } catch {
      return {
        allowed: false,
        reason: 'Chat moderation could not validate the message.',
        source: 'fallback',
        degradedReason: 'invalid_response',
      };
    }
  }

  if (ai.failureReason === 'unconfigured') {
    return {
      allowed: true,
      reason: null,
      source: 'fallback',
      degradedReason: 'unconfigured',
    };
  }
  return {
    allowed: false,
    reason: 'Chat moderation is temporarily unavailable.',
    source: 'fallback',
    degradedReason: ai.failureReason,
  };
}

export function buildFallbackCommentary(ball: BallForCommentary): string {
  const prefix = `${ball.ballLabel} (${ball.bowler} to ${ball.batter}):`;
  if (ball.isWicket) {
    return `${prefix} WICKET! ${ball.batter} is ${ball.dismissal ?? 'out'}.`;
  }
  if (ball.extraType === 'wd') {
    return `${prefix} Wide ball, ${ball.extras} extra added.`;
  }
  if (ball.extraType === 'nb') {
    return `${prefix} No ball! ${ball.totalRuns} total run${ball.totalRuns === 1 ? '' : 's'} (${ball.runsOffBat} off the bat).`;
  }
  if (ball.extraType === 'b') {
    return `${prefix} Bye taken, ${ball.extras} run${ball.extras === 1 ? '' : 's'}.`;
  }
  if (ball.extraType === 'lb') {
    return `${prefix} Leg bye taken, ${ball.extras} run${ball.extras === 1 ? '' : 's'}.`;
  }
  if (ball.runsOffBat === 6) {
    return `${prefix} SIX! Clean strike off the bat.`;
  }
  if (ball.runsOffBat === 4) {
    return `${prefix} FOUR! Driven away for a boundary.`;
  }
  if (ball.runsOffBat === 0) {
    return `${prefix} Dot ball, no run.`;
  }
  return `${prefix} ${ball.runsOffBat} run${ball.runsOffBat === 1 ? '' : 's'} taken.`;
}

export async function generateBallCommentary(
  ball: BallForCommentary,
  options?: GeminiCallOptions
): Promise<CommentaryResult> {
  // Guardrail: strictly isolate prompt input to ONLY this single delivery's own fields
  const ballOnlyData = {
    innings: ball.innings,
    over: ball.over,
    ballLabel: ball.ballLabel,
    batter: ball.batter,
    bowler: ball.bowler,
    runsOffBat: ball.runsOffBat,
    extras: ball.extras,
    extraType: ball.extraType,
    totalRuns: ball.totalRuns,
    isLegal: ball.isLegal,
    isWicket: ball.isWicket,
    dismissal: ball.dismissal,
    eventType: ball.eventType,
  };

  const ai = await callGemini(
    [
      'You are a concise cricket ball-by-ball commentator.',
      'Describe ONLY the single delivery provided in JSON.',
      'Do not mention any match totals, previous balls, career stats, venue, or external facts.',
      'Write strictly ONE line (max 22 words), no line breaks.',
    ].join(' '),
    `Ball data: ${JSON.stringify(ballOnlyData)}`,
    options
  );

  if (ai.text) {
    return { text: sanitizeSingleLine(ai.text), source: 'gemini' };
  }

  return {
    text: sanitizeSingleLine(buildFallbackCommentary(ball)),
    source: 'fallback',
    degradedReason: ai.failureReason,
    retryAfterMs: ai.retryAfterMs,
  };
}

const UNANSWERABLE_TOPICS =
  /\b(weather|temperature|rain|humidity|forecast|pitch report|toss|umpire|crowd attendance|attendance|stadium capacity|birthdate|birthday|age|salary|wife|girlfriend|career|world cup|ipl|history|last year|yesterday|who will win|predict who|probability|odds|president|bitcoin|recipe)\b/i;

function answerFromStoredFacts(context: MatchAIContext, question: string): AskMatchResult {
  const q = question.toLowerCase();
  const s = context.currentInningsState;

  if (UNANSWERABLE_TOPICS.test(q)) {
    return {
      answer:
        "I can't answer that because the stored match data does not contain that information. Ask about the score, overs, run rate, wickets, extras, top batters, top bowlers, or recent deliveries.",
      refused: true,
      source: 'database',
    };
  }

  if (context.totalBallsCurrentCycle === 0) {
    return {
      answer:
        'No deliveries have been recorded in the current match cycle yet, so there are no match statistics to report yet.',
      refused: true,
      source: 'database',
    };
  }

  if (q.includes('top batter') || q.includes('most runs') || q.includes('highest scorer')) {
    const top = context.topBatters[0];
    if (!top) {
      return { answer: 'No batter statistics are stored yet.', refused: true, source: 'database' };
    }
    return {
      answer: `${top.name} leads the current innings with ${top.runs} run${top.runs === 1 ? '' : 's'} off ${top.balls} ball${top.balls === 1 ? '' : 's'} (${top.fours} fours, ${top.sixes} sixes).`,
      refused: false,
      source: 'database',
    };
  }

  if (q.includes('top bowler') || q.includes('most wickets') || q.includes('best bowler')) {
    const top = context.topBowlers[0];
    if (!top) {
      return { answer: 'No bowler statistics are stored yet.', refused: true, source: 'database' };
    }
    return {
      answer: `${top.name} leads the current innings bowling with ${top.wickets} wicket${top.wickets === 1 ? '' : 's'} for ${top.runsConceded} run${top.runsConceded === 1 ? '' : 's'} across ${top.legalBalls} legal ball${top.legalBalls === 1 ? '' : 's'}.`,
      refused: false,
      source: 'database',
    };
  }

  if (q.includes('wicket')) {
    if (context.wickets.length === 0) {
      return {
        answer: `No wickets have fallen in the current cycle. Score is ${s.battingTeam} ${s.runs}/${s.wickets} in ${s.overs} overs.`,
        refused: false,
        source: 'database',
      };
    }
    const lastW = context.wickets[context.wickets.length - 1];
    return {
      answer: `${context.wickets.length} wicket${context.wickets.length === 1 ? '' : 's'} recorded in this cycle (${s.wickets} in the current innings). Latest: ${lastW.batter} (${lastW.dismissal ?? 'out'}) off ${lastW.bowler} at ${lastW.ballLabel}.`,
      refused: false,
      source: 'database',
    };
  }

  if (q.includes('extra') || q.includes('wide') || q.includes('no ball')) {
    return {
      answer: `There have been ${s.extras} extra${s.extras === 1 ? '' : 's'} in the current innings (${s.battingTeam} ${s.runs}/${s.wickets} in ${s.overs} overs).`,
      refused: false,
      source: 'database',
    };
  }

  if (q.includes('target') || q.includes('need to win') || q.includes('chase')) {
    if (context.target === null) {
      return {
        answer: `No chase target is set yet because the match is in Innings 1 (${s.battingTeam} ${s.runs}/${s.wickets} in ${s.overs} overs).`,
        refused: false,
        source: 'database',
      };
    }
    const needed = Math.max(0, context.target - s.runs);
    return {
      answer: `The target is ${context.target}. ${s.battingTeam} is ${s.runs}/${s.wickets} in ${s.overs} overs and needs ${needed} more run${needed === 1 ? '' : 's'}.`,
      refused: false,
      source: 'database',
    };
  }

  if (
    q.includes('score') ||
    q.includes('run rate') ||
    q.includes('over') ||
    q.includes('batting') ||
    q.includes('bowler') ||
    q.includes('status') ||
    q.includes('summary')
  ) {
    const targetNote = context.target !== null ? ` Target: ${context.target}.` : '';
    return {
      answer: `Innings ${context.currentInnings}: ${s.battingTeam} is ${s.runs}/${s.wickets} in ${s.overs} overs (RR ${s.runRate}). At the crease: ${s.striker} and ${s.nonStriker}; bowling: ${s.bowler}.${targetNote}`,
      refused: false,
      source: 'database',
    };
  }

  return {
    answer:
      "I can't answer that from the stored match data. Try asking about the current score, overs, run rate, wickets, extras, target, top batter, or top bowler.",
    refused: true,
    source: 'database',
  };
}

export async function askTheMatch(
  context: MatchAIContext,
  question: string
): Promise<AskMatchResult> {
  // Refuse unknown topics before answering from the finite, database-backed fact set.
  if (UNANSWERABLE_TOPICS.test(question)) {
    return {
      answer:
        "I can't answer that because the stored match data does not contain that information. Ask about the score, overs, run rate, wickets, extras, top batters, top bowlers, or recent deliveries.",
      refused: true,
      source: 'database',
    };
  }

  if (context.totalBallsCurrentCycle === 0) {
    return {
      answer:
        'No deliveries have been recorded in the current match cycle yet, so there are no match statistics to report yet.',
      refused: true,
      source: 'database',
    };
  }

  return answerFromStoredFacts(context, question);
}
