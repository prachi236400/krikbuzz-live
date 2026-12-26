import { MapPin, Trophy } from 'lucide-react';
import type { BallEvent, MatchState } from '../types';

interface ScoreboardProps {
  match: MatchState | null;
  recentBalls: BallEvent[];
}

export function getBallChip(ball: BallEvent): { label: string; className: string } {
  if (ball.isWicket) return { label: 'W', className: 'bg-rose-500 text-white border-rose-400' };
  if (ball.extraType === 'wd') return { label: `${ball.extras}wd`, className: 'bg-purple-500/20 text-purple-200 border-purple-400/50' };
  if (ball.extraType === 'nb') return { label: `${ball.totalRuns}nb`, className: 'bg-purple-500/20 text-purple-200 border-purple-400/50' };
  if (ball.extraType === 'b') return { label: `${ball.extras}b`, className: 'bg-slate-700 text-slate-200 border-slate-600' };
  if (ball.extraType === 'lb') return { label: `${ball.extras}lb`, className: 'bg-slate-700 text-slate-200 border-slate-600' };
  if (ball.runsOffBat === 6) return { label: '6', className: 'bg-amber-400 text-slate-950 border-amber-300' };
  if (ball.runsOffBat === 4) return { label: '4', className: 'bg-sky-400 text-slate-950 border-sky-300' };
  if (ball.runsOffBat === 0) return { label: '•', className: 'bg-slate-800 text-slate-300 border-slate-700' };
  return { label: String(ball.runsOffBat), className: 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40' };
}

export function Scoreboard({ match, recentBalls }: ScoreboardProps) {
  if (!match) {
    return (
      <section
        aria-label="Live scoreboard loading"
        className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6"
      >
        <div className="h-5 w-48 animate-pulse rounded bg-slate-800" />
        <div className="mt-4 h-12 w-64 animate-pulse rounded bg-slate-800" />
        <div className="mt-3 h-4 w-72 animate-pulse rounded bg-slate-800" />
      </section>
    );
  }

  const state = match.inningsState;
  const battingTeam = match.teams.a.code === state.battingTeam ? match.teams.a : match.teams.b;
  const bowlingTeam = match.teams.a.code === state.bowlingTeam ? match.teams.a : match.teams.b;
  const strikerStats = state.batterStats.find((b) => b.name === state.striker);
  const nonStrikerStats = state.batterStats.find((b) => b.name === state.nonStriker);
  const bowlerStats = state.bowlerStats.find((b) => b.name === state.bowler);

  const needed =
    match.target !== null ? Math.max(0, match.target - state.runs) : null;
  const ballsLeft = Math.max(0, match.maxOvers * 6 - state.legalBalls);
  const currentCycleBalls = recentBalls
    .filter((b) => b.cycle === match.cycle)
    .slice(0, 8)
    .reverse();

  return (
    <section
      aria-label="Live match scoreboard"
      className="overflow-hidden rounded-2xl border border-slate-800 bg-gradient-to-br from-slate-900 via-slate-900 to-emerald-950/40 shadow-xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-2.5 text-xs text-slate-400 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-semibold text-emerald-300">
            {match.format} • Cycle {match.cycle}
          </span>
          <span className="inline-flex items-center gap-1">
            <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
            {match.venue}
          </span>
        </div>
        <span className="tabular-nums text-slate-400">
          Innings {match.currentInnings}/2 • Seq #{match.lastSeq}
        </span>
      </div>

      <div className="p-4 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
              {battingTeam.name} ({battingTeam.code}) batting
            </p>
            <div className="mt-1 flex items-baseline gap-3">
              <span className="font-display tabular-nums text-4xl font-bold tracking-tight text-white sm:text-5xl">
                {state.runs}/{state.wickets}
              </span>
              <span className="tabular-nums text-lg font-medium text-slate-300">
                ({state.overs} / {match.maxOvers} ov)
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-400">
              vs {bowlingTeam.name} • CRR{' '}
              <span className="tabular-nums font-semibold text-slate-200">
                {state.runRate.toFixed(2)}
              </span>{' '}
              • Extras{' '}
              <span className="tabular-nums font-semibold text-slate-200">{state.extras}</span>
            </p>
          </div>

          <div className="flex flex-col gap-1.5 sm:items-end">
            {match.firstInningsSummary && (
              <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-1.5 text-xs text-slate-300">
                1st Inn: <strong className="text-white">{match.firstInningsSummary.battingTeam}</strong>{' '}
                <span className="tabular-nums">
                  {match.firstInningsSummary.runs}/{match.firstInningsSummary.wickets} ({match.firstInningsSummary.overs})
                </span>
              </div>
            )}
            {match.status === 'completed' && match.result ? (
              <div className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200">
                <Trophy className="h-3.5 w-3.5" aria-hidden="true" />
                {match.result} — next cycle starts shortly
              </div>
            ) : needed !== null ? (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-200">
                Target <span className="tabular-nums font-bold">{match.target}</span> • Need{' '}
                <span className="tabular-nums font-bold">{needed}</span> off{' '}
                <span className="tabular-nums font-bold">{ballsLeft}</span> balls
              </div>
            ) : null}
          </div>
        </div>

        <div className="mt-5 grid gap-3 border-t border-slate-800/80 pt-4 sm:grid-cols-3">
          <div className="rounded-xl bg-slate-950/50 px-3 py-2.5">
            <p className="text-[11px] uppercase tracking-wider text-slate-500">On strike</p>
            <p className="mt-0.5 flex items-center justify-between text-sm font-semibold text-white">
              <span className="truncate">{state.striker} *</span>
              <span className="tabular-nums text-emerald-300">
                {strikerStats?.runs ?? 0}({strikerStats?.balls ?? 0})
              </span>
            </p>
          </div>
          <div className="rounded-xl bg-slate-950/50 px-3 py-2.5">
            <p className="text-[11px] uppercase tracking-wider text-slate-500">Non-striker</p>
            <p className="mt-0.5 flex items-center justify-between text-sm font-medium text-slate-200">
              <span className="truncate">{state.nonStriker}</span>
              <span className="tabular-nums text-slate-300">
                {nonStrikerStats?.runs ?? 0}({nonStrikerStats?.balls ?? 0})
              </span>
            </p>
          </div>
          <div className="rounded-xl bg-slate-950/50 px-3 py-2.5">
            <p className="text-[11px] uppercase tracking-wider text-slate-500">Bowling</p>
            <p className="mt-0.5 flex items-center justify-between text-sm font-medium text-slate-200">
              <span className="truncate">{state.bowler}</span>
              <span className="tabular-nums text-sky-300">
                {bowlerStats?.wickets ?? 0}-{bowlerStats?.runsConceded ?? 0}
              </span>
            </p>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Recent
          </span>
          {currentCycleBalls.length === 0 ? (
            <span className="text-xs text-slate-500">Waiting for first delivery...</span>
          ) : (
            currentCycleBalls.map((ball) => {
              const chip = getBallChip(ball);
              return (
                <span
                  key={ball.seq}
                  title={`Seq #${ball.seq} — ${ball.ballLabel}: ${ball.bowler} to ${ball.batter}`}
                  className={`inline-flex h-7 min-w-7 items-center justify-center rounded-full border px-2 text-xs font-bold tabular-nums ${chip.className}`}
                >
                  {chip.label}
                </span>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}
