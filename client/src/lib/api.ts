import type {
  AskResponse,
  AuthUser,
  BallEvent,
  ChatMessageItem,
  LeaderboardEntry,
  MatchInningsSummary,
  MatchState,
  PredictionBucket,
  PredictionRecord,
} from '../types';
import { buildApiUrl, getConfiguredApiBaseUrl } from './backendUrls';

const TOKEN_KEY = 'krikbuzz_token';

export interface PushSubscriptionPayload {
  endpoint: string;
  expirationTime: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export function getStoredToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryAfterSeconds?: number;

  constructor(status: number, message: string, code = 'API_ERROR', retryAfterSeconds?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(buildApiUrl(path, getConfiguredApiBaseUrl()), {
    ...options,
    headers,
  });

  const contentType = response.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await response.json() : null;

  if (!response.ok) {
    const message =
      (data && typeof data.error === 'string' && data.error) ||
      `Request failed (${response.status})`;
    const code = (data && typeof data.code === 'string' && data.code) || 'API_ERROR';
    const retryAfter =
      typeof data?.retryAfterSeconds === 'number' ? data.retryAfterSeconds : undefined;
    throw new ApiError(response.status, message, code, retryAfter);
  }

  return data as T;
}

export const api = {
  signup: (payload: { name: string; email: string; password: string }) =>
    request<{ token: string; user: AuthUser }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { email: string; password: string }) =>
    request<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  me: () => request<{ user: AuthUser }>('/api/auth/me'),

  getMatches: () => request<{ matches: MatchState[] }>('/api/matches'),

  getBalls: (matchId: string, since = 0) =>
    request<{ matchId: string; since: number; count: number; balls: BallEvent[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/balls?since=${encodeURIComponent(String(since))}`
    ),

  getInningsSummaries: (matchId: string) =>
    request<{ matchId: string; summaries: MatchInningsSummary[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/innings-summaries`
    ),

  getPredictions: (matchId: string) =>
    request<{ matchId: string; currentCycle: number; predictions: PredictionRecord[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`
    ),

  submitPrediction: (
    matchId: string,
    payload: { innings: 1 | 2; over: number; bucket: PredictionBucket }
  ) =>
    request<{ prediction: PredictionRecord }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  getLeaderboard: (matchId: string) =>
    request<{ matchId: string; leaderboard: LeaderboardEntry[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/leaderboard`
    ),

  getChat: (matchId: string) =>
    request<{ matchId: string; messages: ChatMessageItem[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`
    ),

  sendChat: (matchId: string, text: string) =>
    request<{ message: ChatMessageItem }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      {
        method: 'POST',
        body: JSON.stringify({ text }),
      }
    ),

  askMatch: (matchId: string, question: string) =>
    request<AskResponse>(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question }),
    }),

  getPushVapidPublicKey: () =>
    request<{ publicKey: string }>('/api/push/vapid-public-key'),

  getPushSubscriptionStatus: (endpoint: string) =>
    request<{ enabled: boolean }>('/api/push/subscriptions/status', {
      method: 'POST',
      body: JSON.stringify({ endpoint }),
    }),

  savePushSubscription: (subscription: PushSubscriptionPayload) =>
    request<{ enabled: boolean }>('/api/push/subscriptions', {
      method: 'POST',
      body: JSON.stringify(subscription),
    }),

  deletePushSubscription: (endpoint: string) =>
    request<{ enabled: boolean }>('/api/push/subscriptions', {
      method: 'DELETE',
      body: JSON.stringify({ endpoint }),
    }),

  simulateBall: (
    matchId: string,
    override?: {
      runsOffBat?: number;
      extras?: number;
      extraType?: 'wd' | 'nb' | 'b' | 'lb' | null;
      isWicket?: boolean;
      dismissal?: string | null;
    }
  ) =>
    request<{ ball: BallEvent; match: MatchState }>(
      `/api/matches/${encodeURIComponent(matchId)}/simulate`,
      {
        method: 'POST',
        body: JSON.stringify(override ?? {}),
      }
    ),
};
