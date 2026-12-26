import { Award, Trophy } from 'lucide-react';
import type { LeaderboardEntry } from '../types';

interface LeaderboardPanelProps {
  entries: LeaderboardEntry[];
  loading: boolean;
  currentUserId?: string;
  lastScoredOver?: { innings: number; over: number; actualRuns: number; actualBucket: string } | null;
}

export function LeaderboardPanel({
  entries,
  loading,
  currentUserId,
  lastScoredOver,
}: LeaderboardPanelProps) {
  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/70">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <h2 className="flex items-center gap-2 font-display text-base font-bold text-white">
          <Trophy className="h-4 w-4 text-amber-400" aria-hidden="true" />
          Leaderboard
        </h2>
        <span className="text-xs text-slate-400">Exact 10 • Adjacent 3</span>
      </div>

      {lastScoredOver && (
        <div
          role="status"
          className="border-b border-emerald-500/20 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-200"
        >
          Scored Inn {lastScoredOver.innings}, Ov {lastScoredOver.over}:{' '}
          <strong className="tabular-nums">{lastScoredOver.actualRuns} runs</strong> ({lastScoredOver.actualBucket})
        </div>
      )}

      {loading ? (
        <div className="space-y-2 p-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-10 animate-pulse rounded-lg bg-slate-800/70" />
          ))}
        </div>
      ) : entries.length === 0 ? (
        <div className="px-4 py-10 text-center text-sm text-slate-400">
          <Award className="mx-auto mb-2 h-6 w-6 text-slate-600" aria-hidden="true" />
          No scored predictions yet. Place a prediction before the next over begins!
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800/80 text-[11px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-2.5">#</th>
                <th className="px-2 py-2.5">Fan</th>
                <th className="px-2 py-2.5 text-right">10s</th>
                <th className="px-2 py-2.5 text-right">3s</th>
                <th className="px-4 py-2.5 text-right">Pts</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {entries.map((entry) => {
                const isSelf = currentUserId && entry.userId === currentUserId;
                return (
                  <tr
                    key={entry.userId}
                    className={isSelf ? 'bg-emerald-500/10' : 'hover:bg-slate-800/30'}
                  >
                    <td className="px-4 py-2.5 tabular-nums font-semibold text-slate-400">
                      {entry.rank === 1 ? '🥇' : entry.rank === 2 ? '🥈' : entry.rank === 3 ? '🥉' : entry.rank}
                    </td>
                    <td className="px-2 py-2.5 font-medium text-slate-100">
                      {entry.userName}
                      {isSelf && (
                        <span className="ml-1.5 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                          You
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-2.5 text-right tabular-nums text-emerald-300">
                      {entry.exactHits}
                    </td>
                    <td className="px-2 py-2.5 text-right tabular-nums text-amber-300">
                      {entry.adjacentHits}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums font-bold text-white">
                      {entry.points}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
