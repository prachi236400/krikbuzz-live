import { AlertCircle, Clock3, Wifi, WifiOff } from 'lucide-react';
import { resolveScorecardConnectionState } from '../lib/scorecardState';
import type { WsConnectionStatus } from '../types';

interface ScorecardConnectionBannerProps {
  online: boolean;
  apiHealthy: boolean;
  showingCachedData: boolean;
  stale: boolean;
  loading: boolean;
  hasScorecard: boolean;
  updatedAt: string | null;
  error: string | null;
  cacheError: string | null;
  wsStatus: WsConnectionStatus;
}

function formatUpdatedAt(value: string | null): string {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Not available';
  return new Date(value).toLocaleString();
}

export function ScorecardConnectionBanner({
  online,
  apiHealthy,
  showingCachedData,
  stale,
  loading,
  hasScorecard,
  updatedAt,
  error,
  cacheError,
  wsStatus,
}: ScorecardConnectionBannerProps) {
  const connectionState = resolveScorecardConnectionState(online, apiHealthy, wsStatus);
  const cachedScorecardShown =
    connectionState === 'offline' && showingCachedData && hasScorecard;
  const Icon =
    connectionState === 'offline'
      ? WifiOff
      : connectionState === 'reconnecting' && loading
        ? Clock3
        : Wifi;
  const stateText = connectionState.toUpperCase();
  const detail =
    connectionState === 'offline'
      ? cachedScorecardShown
        ? 'No network connection. Showing the last saved public scorecard.'
        : 'No network connection and no saved scorecard is available.'
      : connectionState === 'live'
        ? 'The scorecard API and live WebSocket stream are connected.'
        : loading
          ? 'Internet is available. Checking the scorecard API and reconnecting to the live stream.'
          : stale || showingCachedData
            ? 'Internet is available, but fresh server data is not confirmed yet.'
            : 'Waiting for both the scorecard API and live WebSocket stream.';
  const stateClass =
    connectionState === 'live'
      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-100'
      : error || cacheError
        ? 'border-rose-500/40 bg-rose-500/10 text-rose-100'
        : 'border-amber-500/40 bg-amber-500/10 text-amber-100';

  return (
    <section
      aria-label="Scorecard connection status"
      role={connectionState !== 'live' || error || cacheError ? 'status' : undefined}
      aria-live="polite"
      className={`flex flex-col gap-2 rounded-xl border px-3 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between ${stateClass}`}
    >
      <div className="flex items-start gap-2">
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${loading ? 'animate-pulse' : ''}`} aria-hidden="true" />
        <div>
          <p className="font-bold tracking-wide">{stateText}</p>
          <p className="mt-0.5 text-current/80">{detail}</p>
          {(error || cacheError) && (
            <p className="mt-1 flex items-start gap-1.5 text-rose-200">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {error ?? cacheError}
            </p>
          )}
        </div>
      </div>
      <p className="shrink-0 tabular-nums text-current/80">
        {cachedScorecardShown ? 'Last saved update: ' : 'Last updated: '}
        <time dateTime={updatedAt ?? undefined}>{formatUpdatedAt(updatedAt)}</time>
      </p>
    </section>
  );
}
