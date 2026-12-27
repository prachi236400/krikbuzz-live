import { useEffect, useState } from 'react';
import { CheckCircle2, Lock, Target } from 'lucide-react';
import { ApiError, api } from '../lib/api';
import {
  PREDICTION_BUCKETS,
  type AuthUser,
  type BallEvent,
  type MatchState,
  type PredictionBucket,
  type PredictionRecord,
} from '../types';

interface PredictionPanelProps {
  match: MatchState | null;
  recentBalls: BallEvent[];
  user: AuthUser | null;
  predictions: PredictionRecord[];
  onPredictionCreated: (prediction: PredictionRecord) => void;
  onOpenAuth: () => void;
  predictionRefreshError: string | null;
  predictionsRefreshing: boolean;
  onRefreshPredictions: () => void;
}

export function PredictionPanel({
  match,
  recentBalls,
  user,
  predictions,
  onPredictionCreated,
  onOpenAuth,
  predictionRefreshError,
  predictionsRefreshing,
  onRefreshPredictions,
}: PredictionPanelProps) {
  const [innings, setInnings] = useState<1 | 2>(1);
  const [over, setOver] = useState<number>(2);
  const [bucket, setBucket] = useState<PredictionBucket>('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const nextOpenOverForCurrentInnings = match
    ? Math.min(
        match.maxOvers,
        match.inningsState.legalBalls % 6 === 0 && match.inningsState.legalBalls === 0
          ? 1
          : Math.floor(match.inningsState.legalBalls / 6) + 2
      )
    : 2;

  useEffect(() => {
    if (!match) return;
    setInnings(match.currentInnings);
    setOver((prev) => {
      const minOpen =
        match.inningsState.legalBalls === 0
          ? 1
          : match.inningsState.legalBalls % 6 === 0
            ? match.inningsState.legalBalls / 6 + 1
            : Math.floor(match.inningsState.legalBalls / 6) + 2;
      const clampedMin = Math.min(match.maxOvers, minOpen);
      return prev < clampedMin ? clampedMin : prev;
    });
  }, [match?.cycle, match?.currentInnings, match?.inningsState.legalBalls, match?.maxOvers]);

  const isTargetLocked = (targetInnings: 1 | 2, targetOver: number): boolean => {
    if (!match) return true;
    if (match.status === 'completed') return true;
    if (match.currentInnings > targetInnings) return true;
    if (match.currentInnings < targetInnings) return false;
    const hasBallInOver = recentBalls.some(
      (b) => b.cycle === match.cycle && b.innings === targetInnings && b.over === targetOver
    );
    return hasBallInOver || match.inningsState.legalBalls > (targetOver - 1) * 6;
  };

  const existingForSelection = match
    ? predictions.find(
        (p) => p.cycle === match.cycle && p.innings === innings && p.over === over
      )
    : undefined;

  const locked = isTargetLocked(innings, over);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!match || !user) return;
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      const res = await api.submitPrediction(match.matchId, { innings, over, bucket });
      onPredictionCreated(res.prediction);
      setSuccess(`Locked in ${bucket} runs for Inn ${innings}, Over ${over}.`);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Could not submit prediction. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 font-display text-base font-bold text-white">
              <Target className="h-4 w-4 text-emerald-400" aria-hidden="true" />
              Over Run Predictor
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              <strong className="text-emerald-300">10 pts</strong> exact bucket •{' '}
              <strong className="text-amber-300">3 pts</strong> adjacent • Locks when over begins.
            </p>
          </div>
        </div>

        {!user ? (
          <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-center">
            <p className="text-sm text-slate-300">Sign in as a fan to predict upcoming overs.</p>
            <button
              type="button"
              onClick={onOpenAuth}
              className="mt-3 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
            >
              Sign in / Create fan account
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-4 space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs font-medium text-slate-300">
                Innings
                <select
                  value={innings}
                  onChange={(e) => setInnings(Number(e.target.value) as 1 | 2)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
                >
                  <option value={1}>Innings 1</option>
                  <option value={2}>Innings 2</option>
                </select>
              </label>

              <label className="block text-xs font-medium text-slate-300">
                Over (1–{match?.maxOvers ?? 20})
                <input
                  type="number"
                  min={1}
                  max={match?.maxOvers ?? 20}
                  value={over}
                  onChange={(e) => setOver(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm tabular-nums text-white focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
                />
              </label>
            </div>

            {match && locked && (
              <p className="flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Inn {innings}, Over {over} is locked. Try Over {nextOpenOverForCurrentInnings} or Innings 2.
              </p>
            )}

            {existingForSelection && (
              <p className="flex items-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                You already predicted <strong>{existingForSelection.bucket}</strong> for Inn {innings}, Over {over}.
              </p>
            )}

            <fieldset>
              <legend className="text-xs font-medium text-slate-300">Total runs in over</legend>
              <div className="mt-2 grid grid-cols-3 gap-2">
                {PREDICTION_BUCKETS.map((b) => {
                  const active = bucket === b;
                  return (
                    <button
                      key={b}
                      type="button"
                      onClick={() => setBucket(b)}
                      aria-pressed={active}
                      className={`rounded-lg border px-2 py-2.5 text-sm font-semibold tabular-nums transition focus:outline-none focus:ring-2 focus:ring-emerald-400 ${
                        active
                          ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                          : 'border-slate-700 bg-slate-950/70 text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      {b}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            {error && (
              <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {error}
              </p>
            )}
            {success && (
              <p role="status" className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                {success}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting || locked || Boolean(existingForSelection)}
              className="w-full rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? 'Submitting...' : `Lock prediction: ${bucket} runs`}
            </button>
          </form>
        )}
      </div>

      {user && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70">
          <div className="border-b border-slate-800 px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-sm font-bold text-white">Your Predictions</h3>
              <button
                type="button"
                onClick={onRefreshPredictions}
                disabled={predictionsRefreshing}
                className="text-xs font-medium text-emerald-300 hover:text-emerald-200 disabled:cursor-wait disabled:opacity-60"
              >
                {predictionsRefreshing ? 'Refreshing...' : 'Refresh'}
              </button>
            </div>
          </div>
          {predictionRefreshError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 border-b border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200"
            >
              <span>{predictionRefreshError}</span>
              <button
                type="button"
                onClick={onRefreshPredictions}
                disabled={predictionsRefreshing}
                className="shrink-0 font-semibold underline disabled:opacity-60"
              >
                Retry
              </button>
            </div>
          )}
          {predictions.length === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-slate-400">
              No predictions yet.
            </p>
          ) : (
            <ul className="max-h-60 divide-y divide-slate-800/70 overflow-y-auto text-xs">
              {predictions.map((pred) => (
                <li key={pred.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                  <div>
                    <span className="font-semibold text-slate-100">
                      Inn {pred.innings} • Ov {pred.over}
                    </span>
                    {match && pred.cycle !== match.cycle && (
                      <span className="ml-1.5 text-slate-500">Cycle {pred.cycle}</span>
                    )}
                    <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 tabular-nums text-slate-300">
                      Pick: {pred.bucket}
                    </span>
                  </div>
                  {pred.status === 'scored' ? (
                    <span
                      className={`rounded-full px-2 py-0.5 font-semibold tabular-nums ${
                        pred.points === 10
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : pred.points === 3
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      Scored • +{pred.points} pts ({pred.actualRuns} runs)
                    </span>
                  ) : pred.status === 'void' ? (
                    <span className="rounded-full bg-slate-700/70 px-2 py-0.5 font-semibold text-slate-300">
                      Void • 0 pts
                    </span>
                  ) : (
                    <span className="rounded-full bg-sky-500/15 px-2 py-0.5 font-medium text-sky-300">
                      Pending
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
