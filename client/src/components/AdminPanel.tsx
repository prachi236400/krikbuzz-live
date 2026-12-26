import { useState } from 'react';
import { Shield, Zap } from 'lucide-react';
import { ApiError, api } from '../lib/api';

interface AdminPanelProps {
  matchId: string;
}

const PRESETS: Array<{
  label: string;
  override?: {
    runsOffBat?: number;
    extras?: number;
    extraType?: 'wd' | 'nb';
    isWicket?: boolean;
    dismissal?: string;
  };
  style: string;
}> = [
  { label: 'Random Ball', style: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25' },
  { label: 'Dot (0)', override: { runsOffBat: 0 }, style: 'border-slate-700 bg-slate-950 text-slate-200 hover:border-slate-500' },
  { label: '1 Run', override: { runsOffBat: 1 }, style: 'border-slate-700 bg-slate-950 text-slate-200 hover:border-slate-500' },
  { label: 'Four (4)', override: { runsOffBat: 4 }, style: 'border-sky-500/40 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25' },
  { label: 'Six (6)', override: { runsOffBat: 6 }, style: 'border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25' },
  { label: 'Wicket', override: { isWicket: true, dismissal: 'bowled' }, style: 'border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25' },
  { label: 'Wide', override: { extraType: 'wd', extras: 1 }, style: 'border-purple-500/40 bg-purple-500/15 text-purple-200 hover:bg-purple-500/25' },
  { label: 'No Ball', override: { extraType: 'nb', extras: 1, runsOffBat: 0 }, style: 'border-purple-500/40 bg-purple-500/15 text-purple-200 hover:bg-purple-500/25' },
];

export function AdminPanel({ matchId }: AdminPanelProps) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const trigger = async (label: string, override?: (typeof PRESETS)[number]['override']) => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const res = await api.simulateBall(matchId, override);
      setStatus(`Simulated ${label} (seq #${res.ball.seq}, ${res.ball.ballLabel})`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Simulation request failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label="Admin simulator controls"
      className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-display text-sm font-bold text-amber-200">
          <Shield className="h-4 w-4" aria-hidden="true" />
          Admin Controls — Manual Simulate
        </h2>
        <span className="inline-flex items-center gap-1 text-[11px] text-amber-300/80">
          <Zap className="h-3 w-3" aria-hidden="true" />
          POST /api/matches/{matchId}/simulate
        </span>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            disabled={busy}
            onClick={() => void trigger(preset.label, preset.override)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${preset.style}`}
          >
            {preset.label}
          </button>
        ))}
      </div>

      {status && <p className="mt-2 text-xs text-emerald-300">{status}</p>}
      {error && <p role="alert" className="mt-2 text-xs text-rose-300">{error}</p>}
    </section>
  );
}
