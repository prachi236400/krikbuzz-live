import { useState } from 'react';
import { AlertCircle, Database, Sparkles } from 'lucide-react';
import { ApiError, api } from '../lib/api';
import type { AskResponse } from '../types';

interface AskMatchPanelProps {
  matchId: string;
}

const SAMPLE_QUESTIONS = [
  'What is the current score and run rate?',
  'Who is the top batter so far?',
  'How many wickets have fallen?',
  'What is the weather forecast today?',
];

export function AskMatchPanel({ matchId }: AskMatchPanelProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<AskResponse[]>([]);

  const submitQuestion = async (rawQuestion: string) => {
    const trimmed = rawQuestion.trim();
    if (trimmed.length < 3) return;
    setLoading(true);
    setError(null);
    try {
      const response = await api.askMatch(matchId, trimmed);
      setHistory((prev) => [response, ...prev.slice(0, 9)]);
      setQuestion('');
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Could not query match stats. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 font-display text-base font-bold text-white">
            <Sparkles className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            Ask the Match
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Strictly grounded in stored MongoDB match stats. Refuses unanswerable questions.
          </p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {SAMPLE_QUESTIONS.map((sample) => (
          <button
            key={sample}
            type="button"
            disabled={loading}
            onClick={() => void submitQuestion(sample)}
            className="rounded-full border border-slate-700 bg-slate-950/70 px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-emerald-400/60 hover:text-emerald-200 disabled:opacity-50"
          >
            {sample}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitQuestion(question);
        }}
        className="mt-3 flex gap-2"
      >
        <label htmlFor="ask-match-input" className="sr-only">
          Ask a question about the match
        </label>
        <input
          id="ask-match-input"
          type="text"
          maxLength={300}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask about score, batters, bowlers, wickets..."
          className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
        />
        <button
          type="submit"
          disabled={loading || question.trim().length < 3}
          className="shrink-0 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading ? 'Checking...' : 'Ask'}
        </button>
      </form>

      {error && (
        <p role="alert" className="mt-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </p>
      )}

      <div className="mt-4 space-y-3">
        {history.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-800 px-4 py-6 text-center text-xs text-slate-500">
            Ask a question above to query live match data.
          </p>
        ) : (
          history.map((item, idx) => (
            <article
              key={`${item.question}-${idx}`}
              className={`rounded-xl border p-3 ${
                item.refused
                  ? 'border-amber-500/30 bg-amber-500/10'
                  : 'border-slate-800 bg-slate-950/60'
              }`}
            >
              <p className="text-xs font-semibold text-slate-300">Q: {item.question}</p>
              <p className="mt-1.5 flex items-start gap-1.5 text-sm leading-relaxed text-slate-100">
                {item.refused && (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
                )}
                <span>{item.answer}</span>
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                <span className="inline-flex items-center gap-1 rounded bg-slate-900 px-1.5 py-0.5">
                  <Database className="h-3 w-3" aria-hidden="true" />
                  Inn {item.groundedOn.innings} • {item.groundedOn.score} ({item.groundedOn.overs} ov) •{' '}
                  {item.groundedOn.ballsAnalyzed} balls
                </span>
                <span className="rounded bg-slate-900 px-1.5 py-0.5 uppercase">
                  {item.refused ? 'Refused' : 'Grounded'} • {item.source}
                </span>
              </div>
            </article>
          ))
        )}
      </div>
    </div>
  );
}
