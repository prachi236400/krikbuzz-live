import { useCallback, useEffect, useRef, useState } from 'react';
import { MessageSquare, Radio, Sparkles, Target, Trophy } from 'lucide-react';
import { AdminPanel } from './components/AdminPanel';
import { AskMatchPanel } from './components/AskMatchPanel';
import { AuthModal } from './components/AuthModal';
import { BallFeed } from './components/BallFeed';
import { ChatPanel } from './components/ChatPanel';
import { Header } from './components/Header';
import { LeaderboardPanel } from './components/LeaderboardPanel';
import { PredictionPanel } from './components/PredictionPanel';
import { Scoreboard } from './components/Scoreboard';
import { useAuth } from './context/AuthContext';
import { api } from './lib/api';
import { MatchWebSocketClient } from './lib/ws';
import type {
  BallEvent,
  ChatMessageItem,
  LeaderboardEntry,
  MatchState,
  PredictionRecord,
  WsConnectionStatus,
} from './types';

const DEMO_MATCH_ID = 'demo';

type SideTab = 'predict' | 'leaderboard' | 'chat';
type MobileTab = 'feed' | 'predict' | 'leaderboard' | 'chat' | 'ask';

function MatchCentre() {
  const { user, login, signup, logout } = useAuth();
  const [match, setMatch] = useState<MatchState | null>(null);
  const [balls, setBalls] = useState<BallEvent[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [lastScoredOver, setLastScoredOver] = useState<{
    innings: number;
    over: number;
    actualRuns: number;
    actualBucket: string;
  } | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessageItem[]>([]);
  const [predictions, setPredictions] = useState<PredictionRecord[]>([]);
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('connecting');
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [initialError, setInitialError] = useState<string | null>(null);
  const [wsError, setWsError] = useState<string | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [sideTab, setSideTab] = useState<SideTab>('predict');
  const [mobileTab, setMobileTab] = useState<MobileTab>('feed');

  const wsRef = useRef<MatchWebSocketClient | null>(null);

  const upsertBall = useCallback((incoming: BallEvent) => {
    setBalls((prev) => {
      if (prev.some((b) => b.seq === incoming.seq)) {
        return prev;
      }
      const next = [incoming, ...prev];
      next.sort((a, b) => b.seq - a.seq);
      return next.slice(0, 150);
    });
    if (incoming.matchState) {
      setMatch(incoming.matchState);
    }
  }, []);

  const appendChatMessage = useCallback((incoming: ChatMessageItem) => {
    setChatMessages((prev) => {
      if (prev.some((m) => m.id === incoming.id)) return prev;
      return [...prev, incoming].slice(-120);
    });
  }, []);

  const refreshPredictions = useCallback(async () => {
    if (!user) {
      setPredictions([]);
      return;
    }
    try {
      const res = await api.getPredictions(DEMO_MATCH_ID);
      setPredictions(res.predictions);
    } catch {
      // ignore transient errors; panel keeps existing list
    }
  }, [user]);

  useEffect(() => {
    void refreshPredictions();
  }, [refreshPredictions]);

  useEffect(() => {
    let cancelled = false;

    async function bootstrap() {
      setLoadingInitial(true);
      setInitialError(null);
      try {
        const [matchesRes, ballsRes, lbRes, chatRes] = await Promise.all([
          api.getMatches(),
          api.getBalls(DEMO_MATCH_ID, 0),
          api.getLeaderboard(DEMO_MATCH_ID),
          api.getChat(DEMO_MATCH_ID),
        ]);

        if (cancelled) return;

        const demoMatch =
          matchesRes.matches.find((m) => m.matchId === DEMO_MATCH_ID) ??
          matchesRes.matches[0] ??
          null;
        setMatch(demoMatch);

        const initialBalls = [...ballsRes.balls].sort((a, b) => b.seq - a.seq);
        setBalls(initialBalls.slice(0, 150));
        const maxSeq = initialBalls.length > 0 ? initialBalls[0].seq : 0;

        setLeaderboard(lbRes.leaderboard);
        setChatMessages(chatRes.messages);
        setLoadingInitial(false);

        const client = new MatchWebSocketClient(DEMO_MATCH_ID, maxSeq, {
          onStatusChange: (status) => {
            if (!cancelled) setWsStatus(status);
          },
          onSnapshot: (snapshot) => {
            if (!cancelled) setMatch(snapshot);
          },
          onBall: (ball) => {
            if (!cancelled) upsertBall(ball);
          },
          onCommentary: ({ seq, commentary, status }) => {
            if (cancelled) return;
            setBalls((prev) =>
              prev.map((b) =>
                b.seq === seq
                  ? {
                      ...b,
                      commentary: commentary || b.commentary,
                      commentaryStatus: status === 'ready' ? 'ready' : 'failed',
                    }
                  : b
              )
            );
          },
          onChat: (msg) => {
            if (!cancelled) appendChatMessage(msg);
          },
          onLeaderboard: (entries, scoredOver) => {
            if (cancelled) return;
            setLeaderboard(entries);
            if (scoredOver) setLastScoredOver(scoredOver);
            void refreshPredictions();
          },
          onError: (msg) => {
            if (!cancelled) setWsError(msg);
          },
        });
        wsRef.current = client;
        client.start();
      } catch (err) {
        if (!cancelled) {
          setInitialError(err instanceof Error ? err.message : 'Failed to load match centre.');
          setLoadingInitial(false);
          setWsStatus('offline');
        }
      }
    }

    void bootstrap();

    return () => {
      cancelled = true;
      wsRef.current?.stop();
      wsRef.current = null;
    };
  }, [appendChatMessage, refreshPredictions, upsertBall]);

  const handlePredictionCreated = (prediction: PredictionRecord) => {
    setPredictions((prev) => [prediction, ...prev]);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <Header
        wsStatus={wsStatus}
        user={user}
        onOpenAuth={() => setAuthOpen(true)}
        onLogout={logout}
      />

      <main className="mx-auto max-w-7xl space-y-5 px-4 py-5 sm:px-6">
        {initialError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200"
          >
            {initialError}
          </div>
        )}

        {wsError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs text-amber-200"
          >
            <span>Stream notice: {wsError}</span>
            <button
              type="button"
              onClick={() => setWsError(null)}
              className="underline hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        <Scoreboard match={match} recentBalls={balls} />

        {user?.role === 'admin' && <AdminPanel matchId={DEMO_MATCH_ID} />}

        {/* Mobile tab navigation */}
        <nav
          aria-label="Match centre sections"
          className="grid grid-cols-5 gap-1 rounded-xl border border-slate-800 bg-slate-900/90 p-1 lg:hidden"
        >
          {(
            [
              { id: 'feed', label: 'Feed', icon: Radio },
              { id: 'predict', label: 'Predict', icon: Target },
              { id: 'leaderboard', label: 'Ranks', icon: Trophy },
              { id: 'chat', label: 'Chat', icon: MessageSquare },
              { id: 'ask', label: 'Ask AI', icon: Sparkles },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = mobileTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setMobileTab(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`flex flex-col items-center gap-0.5 rounded-lg py-2 text-[11px] font-semibold transition ${
                  active
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Mobile single-panel view */}
        <div className="lg:hidden">
          {mobileTab === 'feed' && <BallFeed balls={balls} loading={loadingInitial} />}
          {mobileTab === 'predict' && (
            <PredictionPanel
              match={match}
              recentBalls={balls}
              user={user}
              predictions={predictions}
              onPredictionCreated={handlePredictionCreated}
              onOpenAuth={() => setAuthOpen(true)}
            />
          )}
          {mobileTab === 'leaderboard' && (
            <LeaderboardPanel
              entries={leaderboard}
              loading={loadingInitial}
              currentUserId={user?.id}
              lastScoredOver={lastScoredOver}
            />
          )}
          {mobileTab === 'chat' && (
            <ChatPanel
              matchId={DEMO_MATCH_ID}
              messages={chatMessages}
              loading={loadingInitial}
              user={user}
              onMessageSent={appendChatMessage}
              onOpenAuth={() => setAuthOpen(true)}
            />
          )}
          {mobileTab === 'ask' && <AskMatchPanel matchId={DEMO_MATCH_ID} />}
        </div>

        {/* Desktop 2-column layout */}
        <div className="hidden gap-5 lg:grid lg:grid-cols-12">
          <div className="space-y-5 lg:col-span-7">
            <BallFeed balls={balls} loading={loadingInitial} />
            <AskMatchPanel matchId={DEMO_MATCH_ID} />
          </div>

          <div className="space-y-4 lg:col-span-5">
            <div
              role="tablist"
              aria-label="Interactive match panels"
              className="grid grid-cols-3 gap-1 rounded-xl border border-slate-800 bg-slate-900/90 p-1"
            >
              {(
                [
                  { id: 'predict', label: 'Predict', icon: Target },
                  { id: 'leaderboard', label: 'Leaderboard', icon: Trophy },
                  { id: 'chat', label: 'Fan Chat', icon: MessageSquare },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = sideTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    role="tab"
                    type="button"
                    aria-selected={active}
                    onClick={() => setSideTab(tab.id)}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                      active
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {sideTab === 'predict' && (
              <PredictionPanel
                match={match}
                recentBalls={balls}
                user={user}
                predictions={predictions}
                onPredictionCreated={handlePredictionCreated}
                onOpenAuth={() => setAuthOpen(true)}
              />
            )}
            {sideTab === 'leaderboard' && (
              <LeaderboardPanel
                entries={leaderboard}
                loading={loadingInitial}
                currentUserId={user?.id}
                lastScoredOver={lastScoredOver}
              />
            )}
            {sideTab === 'chat' && (
              <ChatPanel
                matchId={DEMO_MATCH_ID}
                messages={chatMessages}
                loading={loadingInitial}
                user={user}
                onMessageSent={appendChatMessage}
                onOpenAuth={() => setAuthOpen(true)}
              />
            )}
          </div>
        </div>
      </main>

      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onLogin={login}
        onSignup={signup}
      />
    </div>
  );
}

export default MatchCentre;
