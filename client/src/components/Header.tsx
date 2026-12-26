import { LogIn, LogOut, Radio, Shield, User as UserIcon } from 'lucide-react';
import type { AuthUser, WsConnectionStatus } from '../types';

interface HeaderProps {
  wsStatus: WsConnectionStatus;
  user: AuthUser | null;
  onOpenAuth: () => void;
  onLogout: () => void;
}

const STATUS_STYLES: Record<WsConnectionStatus, { label: string; dot: string; text: string }> = {
  live: { label: 'Live', dot: 'bg-emerald-400 animate-live-dot', text: 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10' },
  replaying: { label: 'Syncing', dot: 'bg-sky-400 animate-pulse', text: 'text-sky-300 border-sky-500/30 bg-sky-500/10' },
  connecting: { label: 'Connecting', dot: 'bg-amber-400 animate-pulse', text: 'text-amber-300 border-amber-500/30 bg-amber-500/10' },
  reconnecting: { label: 'Reconnecting', dot: 'bg-amber-400 animate-pulse', text: 'text-amber-300 border-amber-500/30 bg-amber-500/10' },
  offline: { label: 'Offline', dot: 'bg-rose-400', text: 'text-rose-300 border-rose-500/30 bg-rose-500/10' },
};

export function Header({ wsStatus, user, onOpenAuth, onLogout }: HeaderProps) {
  const status = STATUS_STYLES[wsStatus];

  return (
    <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <div
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-400 to-teal-600 text-slate-950 shadow-lg shadow-emerald-950/50"
            aria-hidden="true"
          >
            <Radio className="h-5 w-5" />
          </div>
          <div>
            <h1 className="font-display text-lg font-bold tracking-tight text-white sm:text-xl">
              Krikbuzz <span className="text-emerald-400">Live</span>
            </h1>
            <p className="hidden text-xs text-slate-400 sm:block">Real-Time Match Centre</p>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-3">
          <span
            role="status"
            aria-live="polite"
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${status.text}`}
          >
            <span className={`h-2 w-2 rounded-full ${status.dot}`} aria-hidden="true" />
            {status.label}
          </span>

          {user ? (
            <div className="flex items-center gap-2">
              <div className="hidden items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900 px-3 py-1 text-xs sm:flex">
                {user.role === 'admin' ? (
                  <Shield className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                ) : (
                  <UserIcon className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                )}
                <span className="max-w-[120px] truncate font-medium text-slate-100">{user.name}</span>
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-300">
                  {user.role}
                </span>
              </div>
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:text-white focus:outline-none focus:ring-2 focus:ring-emerald-400"
                aria-label="Sign out"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Sign out</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-300"
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign in
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
