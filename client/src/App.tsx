import { useCallback, useEffect, useRef, useState } from 'react';
import { MessageSquare, Radio, Sparkles, Target, Trophy } from 'lucide-react';
import { AdminPanel } from './components/AdminPanel';
import { AskMatchPanel } from './components/AskMatchPanel';
import { AuthModal } from './components/AuthModal';
import { BallFeed } from './components/BallFeed';
import { ChatPanel } from './components/ChatPanel';
import { Header } from './components/Header';
import { InningsSummaryPanel } from './components/InningsSummaryPanel';
import { LeaderboardPanel } from './components/LeaderboardPanel';
import { PredictionPanel } from './components/PredictionPanel';
import { PushNotificationControl } from './components/PushNotificationControl';
import { ScorecardConnectionBanner } from './components/ScorecardConnectionBanner';
import { Scoreboard } from './components/Scoreboard';
import { useAuth } from './context/AuthContext';
import { api } from './lib/api';
import { readDemoScorecardCache, writeDemoScorecardCache } from './lib/scorecardCache';
import {
  mergeScorecardData,
  resolveScorecardConnectionState,
} from './lib/scorecardState';
import { MatchWebSocketClient } from './lib/ws';
import type {
  BallEvent,
  ChatMessageItem,
  LeaderboardEntry,
  MatchInningsSummary,
  MatchState,
  PredictionRecord,
  WsConnectionStatus,
} from './types';

const DEMO_MATCH_ID = 'demo';

type SideTab = 'predict' | 'leaderboard' | 'chat';
type MobileTab = 'feed' | 'predict' | 'leaderboard' | 'chat' | 'ask';

function MatchCentre() {
  const { user, login, signup, logout } = useAuth();
  const [initialScorecardCache] = useState(readDemoScorecardCache);
  const [match, setMatch] = useState<MatchState | null>(
    initialScorecardCache?.match ?? null
  );
  const [balls, setBalls] = useState<BallEvent[]>(initialScorecardCache?.balls ?? []);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [lastScoredOver, setLastScoredOver] = useState<{
    innings: number;
    over: number;
    actualRuns: number;
    actualBucket: string;
  } | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessageItem[]>([]);
  const [predictions, setPredictions] = useState<PredictionRecord[]>([]);
  const [inningsSummaries, setInningsSummaries] = useState<MatchInningsSummary[]>([]);
  const [inningsSummariesLoading, setInningsSummariesLoading] = useState(true);
  const [inningsSummariesError, setInningsSummariesError] = useState<string | null>(null);
  const [predictionRefreshError, setPredictionRefreshError] = useState<string | null>(null);
  const [predictionsRefreshing, setPredictionsRefreshing] = useState(false);
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('connecting');
  const [apiHealthy, setApiHealthy] = useState(false);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [wsError, setWsError] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [showingCachedScorecard, setShowingCachedScorecard] = useState(
    initialScorecardCache !== null
  );
  const [scorecardStale, setScorecardStale] = useState(true);
  const [scorecardLoading, setScorecardLoading] = useState(() => navigator.onLine);
  const [scorecardUpdatedAt, setScorecardUpdatedAt] = useState<string | null>(
    initialScorecardCache?.savedAt ?? null
  );
  const [scorecardError, setScorecardError] = useState<string | null>(null);
  const [scorecardCacheError, setScorecardCacheError] = useState<string | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [sideTab, setSideTab] = useState<SideTab>('predict');
  const [mobileTab, setMobileTab] = useState<MobileTab>('feed');

  const wsRef = useRef<MatchWebSocketClient | null>(null);
  const matchRef = useRef<MatchState | null>(initialScorecardCache?.match ?? null);
  const ballsRef = useRef<BallEvent[]>(initialScorecardCache?.balls ?? []);
  const apiHealthyRef = useRef(false);
  const scorecardRequestRef = useRef(0);
  const predictionRequestRef = useRef(0);

  const updateApiHealth = useCallback((healthy: boolean) => {
    apiHealthyRef.current = healthy;
    setApiHealthy(healthy);
  }, []);

  const setScorecardData = useCallback(
    (nextMatch: MatchState, nextBalls: BallEvent[], savedAt: string) => {
      matchRef.current = nextMatch;
      ballsRef.current = nextBalls;
      setMatch(nextMatch);
      setBalls(nextBalls);
      setScorecardUpdatedAt(savedAt);
      setScorecardStale(false);
      setShowingCachedScorecard(false);
    },
    []
  );

  const refreshScorecard = useCallback(async () => {
    const requestId = ++scorecardRequestRef.current;
    setScorecardLoading(true);
    setScorecardError(null);
    try {
      const matchesRes = await api.getMatches();
      if (requestId !== scorecardRequestRef.current) return;

      const freshMatch = matchesRes.matches.find((item) => item.matchId === DEMO_MATCH_ID);
      if (!freshMatch) throw new Error('The demo match is not available from the server.');
      const ballsRes = await api.getBalls(
        DEMO_MATCH_ID,
        Math.max(0, freshMatch.lastSeq - 150)
      );
      if (requestId !== scorecardRequestRef.current) return;
      const freshBalls = [...ballsRes.balls]
        .filter((ball) => ball.seq <= freshMatch.lastSeq)
        .sort((a, b) => b.seq - a.seq)
        .slice(0, 150);
      const currentAndFresh = mergeScorecardData(
        { match: matchRef.current, balls: ballsRef.current },
        { match: freshMatch, balls: freshBalls }
      );
      const savedAt = new Date().toISOString();
      setScorecardData(currentAndFresh.match, currentAndFresh.balls, savedAt);
      updateApiHealth(true);
      setScorecardCacheError(
        writeDemoScorecardCache(currentAndFresh.match, currentAndFresh.balls, savedAt)
          ? null
          : 'This browser could not save the scorecard for offline use.'
      );
    } catch (err) {
      if (requestId === scorecardRequestRef.current) {
        updateApiHealth(false);
        setScorecardStale(true);
        setScorecardError(
          err instanceof Error
            ? `Could not refresh the scorecard: ${err.message}`
            : 'Could not refresh the scorecard. Check your connection and try again.'
        );
      }
    } finally {
      if (requestId === scorecardRequestRef.current) setScorecardLoading(false);
    }
  }, [setScorecardData, updateApiHealth]);

  const upsertBall = useCallback((incoming: BallEvent) => {
    setBalls((prev) => {
      if (prev.some((b) => b.seq === incoming.seq)) {
        return prev;
      }
      const next = [incoming, ...prev];
      next.sort((a, b) => b.seq - a.seq);
      const limited = next.slice(0, 150);
      ballsRef.current = limited;
      const currentMatch = matchRef.current;
      const nextMatch =
        incoming.matchState &&
        (!currentMatch || incoming.matchState.lastSeq >= currentMatch.lastSeq)
          ? incoming.matchState
          : currentMatch;
      if (incoming.matchState && nextMatch === incoming.matchState) {
        matchRef.current = incoming.matchState;
        setMatch(incoming.matchState);
      }
      if (nextMatch && navigator.onLine) {
        const savedAt = new Date().toISOString();
        setScorecardUpdatedAt(savedAt);
        setScorecardStale(false);
        setShowingCachedScorecard(false);
        setScorecardError(null);
        setScorecardCacheError(
          writeDemoScorecardCache(nextMatch, limited, savedAt)
            ? null
            : 'This browser could not save the scorecard for offline use.'
        );
      }
      return limited;
    });
  }, []);

  const appendChatMessage = useCallback((incoming: ChatMessageItem) => {
    setChatMessages((prev) => {
      if (prev.some((m) => m.id === incoming.id)) return prev;
      return [...prev, incoming].slice(-120);
    });
  }, []);

  const upsertInningsSummary = useCallback((incoming: MatchInningsSummary) => {
    const statusRank = {
      pending: 0,
      generating: 1,
      ready: 2,
      unavailable: 2,
      failed: 2,
    } as const;
    setInningsSummaries((previous) => {
      const existingIndex = previous.findIndex(
        (summary) =>
          summary.matchId === incoming.matchId &&
          summary.cycle === incoming.cycle &&
          summary.innings === incoming.innings
      );
      if (existingIndex < 0) {
        return [incoming, ...previous]
          .sort((a, b) => b.cycle - a.cycle || b.innings - a.innings)
          .slice(0, 8);
      }
      if (statusRank[previous[existingIndex].status] > statusRank[incoming.status]) {
        return previous;
      }
      const updated = [...previous];
      updated[existingIndex] = incoming;
      return updated
        .sort((a, b) => b.cycle - a.cycle || b.innings - a.innings)
        .slice(0, 8);
    });
    setInningsSummariesError(null);
  }, []);

  const refreshPredictions = useCallback(async () => {
    const requestId = ++predictionRequestRef.current;
    if (!user) {
      setPredictions([]);
      setPredictionRefreshError(null);
      setPredictionsRefreshing(false);
      return;
    }
    setPredictionsRefreshing(true);
    setPredictionRefreshError(null);
    try {
      const res = await api.getPredictions(DEMO_MATCH_ID);
      if (requestId === predictionRequestRef.current) {
        setPredictions(res.predictions);
      }
    } catch (err) {
      if (requestId === predictionRequestRef.current) {
        setPredictionRefreshError(
          err instanceof Error
            ? `Could not refresh predictions: ${err.message}`
            : 'Could not refresh predictions. Check your connection and try again.'
        );
      }
    } finally {
      if (requestId === predictionRequestRef.current) {
        setPredictionsRefreshing(false);
      }
    }
  }, [user]);

  useEffect(() => {
    void refreshPredictions();
  }, [refreshPredictions]);

  useEffect(() => {
    let cancelled = false;

    async function bootstrap() {
      setLoadingInitial(true);
      setInningsSummariesLoading(true);
      void api
        .getInningsSummaries(DEMO_MATCH_ID)
        .then(({ summaries }) => {
          if (!cancelled) {
            summaries.forEach(upsertInningsSummary);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setInningsSummariesError(
              err instanceof Error
                ? `Could not load innings summaries: ${err.message}`
                : 'Could not load innings summaries. Check your connection and try again.'
            );
          }
        })
        .finally(() => {
          if (!cancelled) setInningsSummariesLoading(false);
        });

      if (navigator.onLine) {
        void refreshScorecard();
      } else {
        setScorecardLoading(false);
        if (!initialScorecardCache) {
          setScorecardError('You are offline and no saved scorecard is available on this device.');
        }
      }
      if (cancelled) return;

      const maxSeq = matchRef.current?.lastSeq ?? ballsRef.current[0]?.seq ?? 0;
      const client = new MatchWebSocketClient(DEMO_MATCH_ID, maxSeq, {
        onStatusChange: (status) => {
          if (cancelled) return;
          setWsStatus(status);
          if (status === 'offline' || status === 'connecting' || status === 'reconnecting' || status === 'replaying') {
            setScorecardStale(true);
          }
          if (status === 'live') {
            setWsError(null);
          }
          if (
            status === 'live' &&
            navigator.onLine &&
            apiHealthyRef.current &&
            matchRef.current
          ) {
            setScorecardStale(false);
            setScorecardError(null);
          }
        },
        onSnapshot: (snapshot) => {
          if (cancelled) return;
          if (matchRef.current && snapshot.lastSeq < matchRef.current.lastSeq) return;
          const currentAndSnapshot = mergeScorecardData(
            { match: matchRef.current, balls: ballsRef.current },
            { match: snapshot, balls: [] }
          );
          matchRef.current = currentAndSnapshot.match;
          ballsRef.current = currentAndSnapshot.balls;
          setMatch(currentAndSnapshot.match);
          setBalls(currentAndSnapshot.balls);
          setShowingCachedScorecard(false);
          setScorecardStale(false);
          if (navigator.onLine) {
            const savedAt = new Date().toISOString();
            setScorecardUpdatedAt(savedAt);
            setScorecardCacheError(
              writeDemoScorecardCache(
                currentAndSnapshot.match,
                currentAndSnapshot.balls,
                savedAt
              )
                ? null
                : 'This browser could not save the scorecard for offline use.'
            );
          }
        },
        onBall: (ball) => {
          if (!cancelled) upsertBall(ball);
        },
        onCommentary: ({ seq, commentary, status }) => {
          if (cancelled) return;
          setBalls((prev) => {
            const updated = prev.map((b): BallEvent =>
              b.seq === seq
                ? {
                    ...b,
                    commentary: commentary || b.commentary,
                    commentaryStatus: status === 'ready' ? 'ready' : 'failed',
                  }
                : b
            );
            ballsRef.current = updated;
            return updated;
          });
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
        onInningsSummary: upsertInningsSummary,
        onError: (msg) => {
          if (!cancelled) setWsError(msg);
        },
      });
      wsRef.current = client;
      if (navigator.onLine) client.start();
      else setWsStatus('offline');

      if (!navigator.onLine) {
        setLoadingInitial(false);
        return;
      }

      const [leaderboardResult, chatResult] = await Promise.allSettled([
        api.getLeaderboard(DEMO_MATCH_ID),
        api.getChat(DEMO_MATCH_ID),
      ]);
      if (cancelled) return;
      if (leaderboardResult.status === 'fulfilled') {
        setLeaderboard(leaderboardResult.value.leaderboard);
      }
      if (chatResult.status === 'fulfilled') {
        setChatMessages(chatResult.value.messages);
      }
      setLoadingInitial(false);
    }

    void bootstrap();

    return () => {
      cancelled = true;
      scorecardRequestRef.current += 1;
      wsRef.current?.stop();
      wsRef.current = null;
    };
  }, [
    appendChatMessage,
    initialScorecardCache,
    refreshPredictions,
    refreshScorecard,
    updateApiHealth,
    upsertBall,
    upsertInningsSummary,
  ]);

  useEffect(() => {
    const handleOffline = () => {
      setIsOnline(false);
      updateApiHealth(false);
      setScorecardStale(true);
      setScorecardLoading(false);
      scorecardRequestRef.current += 1;
      const cachedScorecard = readDemoScorecardCache();
      setShowingCachedScorecard(Boolean(cachedScorecard && matchRef.current));
      if (!cachedScorecard) {
        setScorecardError('You are offline and no saved scorecard is available on this device.');
      }
      wsRef.current?.stop();
    };
    const handleOnline = () => {
      if (!navigator.onLine) {
        handleOffline();
        return;
      }
      setIsOnline(true);
      updateApiHealth(false);
      setScorecardStale(true);
      setScorecardError(null);
      void refreshScorecard();
      if (wsRef.current) {
        wsRef.current.stop();
        wsRef.current.start();
      }
      void refreshPredictions();
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    if (!navigator.onLine) handleOffline();
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [refreshPredictions, refreshScorecard, updateApiHealth]);

  const handlePredictionCreated = (prediction: PredictionRecord) => {
    setPredictions((prev) => [prediction, ...prev]);
    setPredictionRefreshError(null);
  };

  const connectionState = resolveScorecardConnectionState(isOnline, apiHealthy, wsStatus);
  const headerStatus: WsConnectionStatus =
    connectionState === 'live'
      ? 'live'
      : connectionState === 'offline'
        ? 'offline'
        : 'reconnecting';

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <Header
        wsStatus={headerStatus}
        user={user}
        onOpenAuth={() => setAuthOpen(true)}
        onLogout={logout}
      />

      <main className="mx-auto max-w-7xl space-y-5 px-4 py-5 sm:px-6">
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

        <ScorecardConnectionBanner
          online={isOnline}
          apiHealthy={apiHealthy}
          showingCachedData={showingCachedScorecard}
          stale={scorecardStale}
          loading={scorecardLoading}
          hasScorecard={match !== null}
          updatedAt={scorecardUpdatedAt}
          error={scorecardError}
          cacheError={scorecardCacheError}
          wsStatus={wsStatus}
        />
        <PushNotificationControl userId={user?.id ?? null} />
        <Scoreboard match={match} recentBalls={balls} />
        <InningsSummaryPanel
          summaries={inningsSummaries}
          loading={inningsSummariesLoading}
          error={inningsSummariesError}
        />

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
              predictionRefreshError={predictionRefreshError}
              predictionsRefreshing={predictionsRefreshing}
              onRefreshPredictions={() => void refreshPredictions()}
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
                predictionRefreshError={predictionRefreshError}
                predictionsRefreshing={predictionsRefreshing}
                onRefreshPredictions={() => void refreshPredictions()}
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
