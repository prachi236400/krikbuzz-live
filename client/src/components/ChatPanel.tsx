import { useEffect, useRef, useState } from 'react';
import { MessageSquare, Send, ShieldAlert } from 'lucide-react';
import { ApiError, api } from '../lib/api';
import type { AuthUser, ChatMessageItem } from '../types';

interface ChatPanelProps {
  matchId: string;
  messages: ChatMessageItem[];
  loading: boolean;
  user: AuthUser | null;
  onMessageSent: (message: ChatMessageItem) => void;
  onOpenAuth: () => void;
}

export function ChatPanel({
  matchId,
  messages,
  loading,
  user,
  onMessageSent,
  onOpenAuth,
}: ChatPanelProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ kind: 'rate' | 'moderation' | 'general'; text: string } | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages.length]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || !user) return;

    setSending(true);
    setError(null);
    try {
      const res = await api.sendChat(matchId, trimmed);
      onMessageSent(res.message);
      setText('');
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 429) {
          setError({ kind: 'rate', text: err.message });
        } else if (err.status === 422) {
          setError({ kind: 'moderation', text: `Blocked by moderation: ${err.message}` });
        } else {
          setError({ kind: 'general', text: err.message });
        }
      } else {
        setError({ kind: 'general', text: 'Failed to send message.' });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex h-[520px] flex-col rounded-2xl border border-slate-800 bg-slate-900/70">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <h2 className="flex items-center gap-2 font-display text-base font-bold text-white">
          <MessageSquare className="h-4 w-4 text-sky-400" aria-hidden="true" />
          Fan Chat
        </h2>
        <span className="text-[11px] text-slate-400">Moderated • 5 / 10s</span>
      </div>

      <ul
        ref={listRef}
        aria-label="Live fan chat messages"
        className="flex-1 space-y-2.5 overflow-y-auto px-4 py-3"
      >
        {loading ? (
          <li className="space-y-2">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-10 animate-pulse rounded-lg bg-slate-800/70" />
            ))}
          </li>
        ) : messages.length === 0 ? (
          <li className="py-10 text-center text-xs text-slate-400">
            Be the first fan to cheer in the chat!
          </li>
        ) : (
          messages.map((msg) => (
            <li key={msg.id} className="rounded-xl border border-slate-800/70 bg-slate-950/60 px-3 py-2">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold text-emerald-300">
                  {msg.userName}
                  {msg.role === 'admin' && (
                    <span className="ml-1.5 rounded bg-amber-500/20 px-1 py-0.5 text-[9px] uppercase text-amber-300">
                      Admin
                    </span>
                  )}
                </span>
                <time className="tabular-nums text-slate-500">
                  {new Date(msg.createdAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </time>
              </div>
              <p className="mt-0.5 break-words text-sm text-slate-200">{msg.text}</p>
            </li>
          ))
        )}
      </ul>

      <div className="border-t border-slate-800 p-3">
        {error && (
          <div
            role="alert"
            className={`mb-2 flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs ${
              error.kind === 'moderation'
                ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                : error.kind === 'rate'
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                  : 'border-slate-700 bg-slate-800 text-slate-200'
            }`}
          >
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{error.text}</span>
          </div>
        )}

        {user ? (
          <form onSubmit={handleSubmit} className="flex gap-2">
            <label htmlFor="chat-message-input" className="sr-only">
              Chat message
            </label>
            <input
              id="chat-message-input"
              type="text"
              maxLength={280}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="React to the delivery..."
              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none focus:ring-1 focus:ring-sky-400"
            />
            <button
              type="submit"
              disabled={sending || text.trim().length === 0}
              className="inline-flex shrink-0 items-center justify-center rounded-lg bg-sky-500 px-3 py-2 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
              aria-label="Send chat message"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={onOpenAuth}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:border-emerald-400 hover:text-emerald-300"
          >
            Sign in to join fan chat
          </button>
        )}
      </div>
    </div>
  );
}
