import { Sparkles } from 'lucide-react';
import type { BallEvent } from '../types';
import { getBallChip } from './Scoreboard';

interface BallFeedProps {
  balls: BallEvent[];
  loading: boolean;
}

export function BallFeed({ balls, loading }: BallFeedProps) {
  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/70">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <h2 className="font-display text-base font-bold text-white">Ball-by-Ball Commentary</h2>
        <span className="tabular-nums text-xs text-slate-400">{balls.length} deliveries</span>
      </div>

      {loading ? (
        <div className="space-y-3 p-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-16 animate-pulse rounded-xl bg-slate-800/70" />
          ))}
        </div>
      ) : balls.length === 0 ? (
        <div className="px-4 py-12 text-center text-sm text-slate-400">
          No deliveries yet. The live simulator will post the next ball shortly.
        </div>
      ) : (
        <ul
          className="max-h-[540px] divide-y divide-slate-800/70 overflow-y-auto"
          aria-label="Live ball-by-ball commentary feed"
        >
          {balls.map((ball) => {
            const chip = getBallChip(ball);
            return (
              <li
                key={ball.seq}
                className="animate-ball-in flex gap-3 px-4 py-3.5 transition hover:bg-slate-800/30"
              >
                <div className="flex shrink-0 flex-col items-center gap-1 pt-0.5">
                  <span
                    className={`inline-flex h-8 min-w-8 items-center justify-center rounded-full border px-2 text-xs font-bold tabular-nums ${chip.className}`}
                  >
                    {chip.label}
                  </span>
                  <span className="tabular-nums text-[10px] font-medium text-slate-500">
                    {ball.ballLabel}
                  </span>
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                    <span className="font-semibold text-slate-100">
                      {ball.bowler} to {ball.batter}
                    </span>
                    <span className="tabular-nums text-slate-500">
                      Inn {ball.innings} • {ball.inningsScore.runs}/{ball.inningsScore.wickets} • #{ball.seq}
                    </span>
                  </div>

                  {ball.commentary ? (
                    <p className="mt-1 text-sm leading-relaxed text-slate-300">{ball.commentary}</p>
                  ) : ball.commentaryStatus === 'pending' ? (
                    <p className="mt-1 inline-flex items-center gap-1.5 text-xs italic text-slate-500">
                      <Sparkles className="h-3 w-3 animate-pulse text-emerald-400" aria-hidden="true" />
                      Generating AI commentary...
                    </p>
                  ) : (
                    <p className="mt-1 text-sm text-slate-400">
                      {ball.totalRuns} run{ball.totalRuns === 1 ? '' : 's'}
                      {ball.isWicket ? ` • Wicket (${ball.dismissal ?? 'out'})` : ''}
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
