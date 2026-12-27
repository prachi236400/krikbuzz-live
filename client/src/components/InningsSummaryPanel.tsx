import { AlertCircle, Clock3, Sparkles } from 'lucide-react';
import type { MatchInningsSummary } from '../types';

interface InningsSummaryPanelProps {
  summaries: MatchInningsSummary[];
  loading: boolean;
  error: string | null;
}

function SummaryStatus({ summary }: { summary: MatchInningsSummary }) {
  if (summary.status === 'pending' || summary.status === 'generating') {
    return (
      <p className="mt-4 flex items-center gap-2 text-sm text-sky-200" role="status">
        <Clock3 className="h-4 w-4 animate-pulse" aria-hidden="true" />
        Generating the innings summary from verified match data…
      </p>
    );
  }
  if (summary.status === 'unavailable') {
    return (
      <p className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">
        AI highlights are unavailable. Verified scorecard facts are shown above; no AI content
        was generated.
      </p>
    );
  }
  if (summary.status === 'failed') {
    return (
      <p
        className="mt-4 flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200"
        role="alert"
      >
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        {summary.errorMessage ?? 'The summary could not be verified and was not published.'}
      </p>
    );
  }

  return (
    <ol className="mt-4 grid gap-2 sm:grid-cols-3">
      {summary.highlights.map((highlight, index) => (
        <li
          key={`${summary.id}-${index}`}
          className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-sm leading-relaxed text-slate-200"
        >
          <span className="mb-1 block text-[10px] font-bold uppercase tracking-widest text-emerald-400">
            Highlight {index + 1}
          </span>
          {highlight}
        </li>
      ))}
    </ol>
  );
}

export function InningsSummaryPanel({ summaries, loading, error }: InningsSummaryPanelProps) {
  return (
    <section
      aria-label="Innings summaries"
      className="rounded-2xl border border-slate-800 bg-gradient-to-br from-slate-900 to-slate-950 p-4 shadow-lg sm:p-5"
    >
      <div className="mb-4 flex items-center gap-2">
        <span className="rounded-lg bg-emerald-500/10 p-2 text-emerald-300">
          <Sparkles className="h-4 w-4" aria-hidden="true" />
        </span>
        <div>
          <h2 className="text-sm font-bold text-white">AI innings summary</h2>
          <p className="text-xs text-slate-500">Highlights grounded in stored ball-by-ball data</p>
        </div>
      </div>

      {loading && (
        <div className="space-y-2" role="status" aria-label="Loading innings summaries">
          <div className="h-4 w-48 animate-pulse rounded bg-slate-800" />
          <div className="h-16 animate-pulse rounded-xl bg-slate-900" />
        </div>
      )}
      {!loading && error && (
        <p
          className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200"
          role="alert"
        >
          {error}
        </p>
      )}
      {!loading && !error && summaries.length === 0 && (
        <p className="text-sm text-slate-400" role="status">
          Completed-innings summaries will appear here.
        </p>
      )}

      {!loading && !error && summaries.length > 0 && (
        <div className="space-y-4">
          {summaries.slice(0, 4).map((summary) => (
            <article
              key={`${summary.matchId}-${summary.cycle}-${summary.innings}`}
              className="border-t border-slate-800 pt-4 first:border-0 first:pt-0"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-100">
                  Cycle {summary.cycle} · Innings {summary.innings}
                </h3>
                <span className="font-display text-lg font-bold tabular-nums text-white">
                  {summary.runs}/{summary.wickets}
                  <span className="ml-2 text-xs font-medium text-slate-400">
                    ({summary.overs} overs)
                  </span>
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-400">
                {summary.battingTeam} batting · {summary.bowlingTeam} bowling
              </p>

              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                <div className="rounded-lg bg-slate-950/60 px-3 py-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Top batter
                  </p>
                  <p className="mt-0.5 text-sm font-medium text-slate-200">
                    {summary.topBatter
                      ? `${summary.topBatter.name} · ${summary.topBatter.runs} (${summary.topBatter.balls})`
                      : 'No batter data'}
                  </p>
                </div>
                <div className="rounded-lg bg-slate-950/60 px-3 py-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Top bowler
                  </p>
                  <p className="mt-0.5 text-sm font-medium text-slate-200">
                    {summary.topBowler
                      ? `${summary.topBowler.name} · ${summary.topBowler.wickets}/${summary.topBowler.runsConceded}`
                      : 'No bowler data'}
                  </p>
                </div>
              </div>

              {summary.turningPoint && (
                <p className="mt-3 text-xs leading-relaxed text-slate-400">
                  <span className="font-semibold text-slate-300">Key ball {summary.turningPoint.ballLabel}:</span>{' '}
                  {summary.turningPoint.isWicket
                    ? `${summary.turningPoint.batter} — ${summary.turningPoint.dismissal ?? 'wicket'}`
                    : `${summary.turningPoint.batter} scored ${summary.turningPoint.totalRuns} off ${summary.turningPoint.bowler}`}
                  {' · '}
                  {summary.turningPoint.inningsRuns}/{summary.turningPoint.inningsWickets}
                </p>
              )}

              <SummaryStatus summary={summary} />
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
