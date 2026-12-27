import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Database, Mic, MicOff, Sparkles, VolumeX } from 'lucide-react';
import { ApiError, api } from '../lib/api';
import {
  getMicrophoneAccessFeedback,
  getRecognitionEndFeedback,
  getSpeechRecognitionFeedback,
} from '../lib/speechRecognitionFeedback';
import { clearSpeechRecognitionHandlers } from '../lib/speechRecognitionLifecycle';
import type { AskResponse } from '../types';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike extends ArrayLike<SpeechRecognitionAlternativeLike> {
  isFinal: boolean;
}

interface SpeechRecognitionResultEventLike extends Event {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onaudiostart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onspeechend: (() => void) | null;
  onresult: ((event: SpeechRecognitionResultEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;
type SpeechRecognitionWindow = Window & {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
};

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
  const [isListening, setIsListening] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceStatus, setVoiceStatus] = useState('');
  const [recognitionSupported] = useState(() => {
    if (typeof window === 'undefined') return false;
    const speechWindow = window as SpeechRecognitionWindow;
    return Boolean(speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition);
  });
  const [speechOutputSupported] = useState(
    () =>
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      typeof SpeechSynthesisUtterance !== 'undefined'
  );
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const recognitionTimeoutRef = useRef<number | null>(null);
  const startAttemptRef = useRef(0);
  const startInProgressRef = useRef(false);
  const cancelMicrophoneRequestRef = useRef<(() => void) | null>(null);

  const stopListening = () => {
    startAttemptRef.current += 1;
    startInProgressRef.current = false;
    cancelMicrophoneRequestRef.current?.();
    cancelMicrophoneRequestRef.current = null;
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    setIsListening(false);
    setIsStarting(false);
    if (recognitionTimeoutRef.current !== null) {
      window.clearTimeout(recognitionTimeoutRef.current);
      recognitionTimeoutRef.current = null;
    }
    if (recognition) {
      clearSpeechRecognitionHandlers(recognition);
      recognition.abort();
    }
  };

  const stopSpeaking = () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    utteranceRef.current = null;
    setIsSpeaking(false);
  };

  useEffect(
    () => () => {
      startAttemptRef.current += 1;
      startInProgressRef.current = false;
      cancelMicrophoneRequestRef.current?.();
      cancelMicrophoneRequestRef.current = null;
      if (recognitionTimeoutRef.current !== null) {
        window.clearTimeout(recognitionTimeoutRef.current);
      }
      if (recognitionRef.current) {
        clearSpeechRecognitionHandlers(recognitionRef.current);
        recognitionRef.current.abort();
      }
      recognitionRef.current = null;
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    },
    []
  );

  const speakAnswer = (answer: string) => {
    if (!speechOutputSupported) {
      setVoiceStatus('Speech output is not supported in this browser; the answer is available as text.');
      return;
    }

    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(answer);
      utterance.lang = navigator.language || 'en-US';
      utterance.onstart = () => {
        utteranceRef.current = utterance;
        setIsSpeaking(true);
        setVoiceError(null);
      };
      utterance.onend = () => {
        if (utteranceRef.current === utterance) {
          utteranceRef.current = null;
          setIsSpeaking(false);
        }
      };
      utterance.onerror = () => {
        if (utteranceRef.current === utterance) {
          utteranceRef.current = null;
          setIsSpeaking(false);
          setVoiceError('Could not read the answer aloud. You can still read it on screen.');
        }
      };
      utteranceRef.current = utterance;
      window.speechSynthesis.speak(utterance);
    } catch {
      utteranceRef.current = null;
      setIsSpeaking(false);
      setVoiceError('Could not read the answer aloud. You can still read it on screen.');
    }
  };

  const startOrStopListening = async () => {
    if (recognitionRef.current || startInProgressRef.current) {
      stopListening();
      return;
    }
    setVoiceError(null);
    setVoiceStatus('');

    const speechWindow = window as SpeechRecognitionWindow;
    const Recognition =
      speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!Recognition) {
      setVoiceError('Voice input is not supported in this browser. You can type your question instead.');
      return;
    }

    stopSpeaking();
    if (!navigator.mediaDevices?.getUserMedia) {
      setVoiceError(
        'Microphone access is unavailable in this browser context. Use HTTPS or localhost, or type your question.'
      );
      return;
    }

    const startAttempt = ++startAttemptRef.current;
    startInProgressRef.current = true;
    setIsStarting(true);
    setVoiceStatus('Checking microphone input and requesting access…');
    let microphoneStream: MediaStream | null = null;
    let recognition: SpeechRecognitionLike | null = null;
    try {
      const microphonePermission = navigator.permissions?.query
        ? await navigator.permissions
            .query({ name: 'microphone' as PermissionName })
            .catch(() => null)
        : null;
      if (microphonePermission?.state === 'denied') {
        throw new DOMException('Microphone permission was denied.', 'NotAllowedError');
      }

      let cancelMicrophoneRequest!: () => void;
      const cancelledRequest = new Promise<null>((resolve) => {
        cancelMicrophoneRequest = () => resolve(null);
      });
      cancelMicrophoneRequestRef.current = cancelMicrophoneRequest;
      const microphoneRequest = navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
        if (startAttempt !== startAttemptRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          return null;
        }
        return stream;
      });
      const microphoneTimeout = new Promise<never>((_resolve, reject) => {
        recognitionTimeoutRef.current = window.setTimeout(() => {
          recognitionTimeoutRef.current = null;
          reject(new DOMException('Microphone access timed out.', 'TimeoutError'));
        }, 15000);
      });
      microphoneStream = await Promise.race([
        microphoneRequest,
        cancelledRequest,
        microphoneTimeout,
      ]);
      if (recognitionTimeoutRef.current !== null) {
        window.clearTimeout(recognitionTimeoutRef.current);
        recognitionTimeoutRef.current = null;
      }
      if (cancelMicrophoneRequestRef.current === cancelMicrophoneRequest) {
        cancelMicrophoneRequestRef.current = null;
      }
      if (startAttempt !== startAttemptRef.current || !microphoneStream) return;
      const activeAudioTrack = microphoneStream
        .getAudioTracks()
        .find((track) => track.enabled && track.readyState === 'live');
      if (!activeAudioTrack) {
        throw new Error('No active microphone input was found.');
      }
      microphoneStream.getTracks().forEach((track) => track.stop());
      microphoneStream = null;
      if (startAttempt !== startAttemptRef.current) return;

      recognition = new Recognition();
      const activeRecognition = recognition;
      let receivedResult = false;
      let audioStarted = false;
      let speechStarted = false;
      recognition.lang = navigator.language || 'en-US';
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      recognition.onstart = () => {
        if (recognitionRef.current === activeRecognition) {
          startInProgressRef.current = false;
          setIsStarting(false);
          setIsListening(true);
          setVoiceStatus('Speech recognition started; waiting for microphone audio…');
        }
      };
      recognition.onaudiostart = () => {
        if (recognitionRef.current === activeRecognition) {
          audioStarted = true;
          setVoiceStatus('Microphone audio is active. Listening for speech…');
        }
      };
      recognition.onspeechstart = () => {
        if (recognitionRef.current === activeRecognition) {
          speechStarted = true;
          setVoiceStatus('Speech detected. Processing your question…');
        }
      };
      recognition.onspeechend = () => {
        if (recognitionRef.current === activeRecognition) {
          setVoiceStatus('Speech ended. Waiting for the transcript…');
        }
      };
      recognition.onresult = (event) => {
        if (recognitionRef.current !== activeRecognition) return;
        if (recognitionTimeoutRef.current !== null) {
          window.clearTimeout(recognitionTimeoutRef.current);
          recognitionTimeoutRef.current = null;
        }
        const transcript = event.results[event.results.length - 1]?.[0]?.transcript.trim().slice(0, 300);
        if (transcript) {
          receivedResult = true;
          setQuestion(transcript);
          setVoiceStatus('Question captured. Review it and press Ask to submit.');
        } else {
          setVoiceStatus('The speech service returned an empty transcript. Try again or type your question.');
        }
      };
      const finishRecognition = (): boolean => {
        if (recognitionRef.current !== activeRecognition) return false;
        recognitionRef.current = null;
        startInProgressRef.current = false;
        setIsListening(false);
        setIsStarting(false);
        if (recognitionTimeoutRef.current !== null) {
          window.clearTimeout(recognitionTimeoutRef.current);
          recognitionTimeoutRef.current = null;
        }
        clearSpeechRecognitionHandlers(activeRecognition);
        return true;
      };
      recognition.onerror = (event) => {
        if (!finishRecognition()) return;
        const feedback = getSpeechRecognitionFeedback(event.error);
        if (feedback.type === 'error') setVoiceError(feedback.message);
        else setVoiceStatus(feedback.message);
      };
      recognition.onend = () => {
        if (!finishRecognition() || receivedResult) return;
        const feedback = getRecognitionEndFeedback(audioStarted, speechStarted);
        if (feedback.type === 'error') setVoiceError(feedback.message);
        else setVoiceStatus(feedback.message);
      };
      recognitionRef.current = activeRecognition;
      setVoiceStatus('Starting browser speech recognition…');
      recognitionTimeoutRef.current = window.setTimeout(() => {
        if (!finishRecognition()) return;
        if (!receivedResult) {
          setVoiceError(
            'Speech recognition did not start or return a transcript within 15 seconds. Check microphone access and the speech service connection, then try again.'
          );
        }
        activeRecognition.abort();
      }, 15000);
      activeRecognition.start();
    } catch (err) {
      microphoneStream?.getTracks().forEach((track) => track.stop());
      if (startAttempt !== startAttemptRef.current) return;
      startAttemptRef.current += 1;
      cancelMicrophoneRequestRef.current?.();
      cancelMicrophoneRequestRef.current = null;
      if (recognition) {
        clearSpeechRecognitionHandlers(recognition);
        if (recognitionRef.current === recognition) recognitionRef.current = null;
      }
      if (recognitionTimeoutRef.current !== null) {
        window.clearTimeout(recognitionTimeoutRef.current);
        recognitionTimeoutRef.current = null;
      }
      startInProgressRef.current = false;
      setIsStarting(false);
      setIsListening(false);
      const errorName = err instanceof DOMException ? err.name : '';
      setVoiceError(
        getMicrophoneAccessFeedback(
          errorName,
          err instanceof Error ? err.message : ''
        ).message
      );
    }
  };

  const submitQuestion = async (rawQuestion: string) => {
    const trimmed = rawQuestion.trim();
    if (trimmed.length < 3) return;
    if (recognitionRef.current || isStarting) stopListening();
    setLoading(true);
    setError(null);
    setVoiceError(null);
    setVoiceStatus('');
    try {
      const response = await api.askMatch(matchId, trimmed);
      setHistory((prev) => [response, ...prev.slice(0, 9)]);
      setQuestion('');
      speakAnswer(response.answer);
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
          type="button"
          onClick={startOrStopListening}
          disabled={!recognitionSupported || loading}
          aria-label={isListening || isStarting ? 'Stop listening' : 'Start listening'}
          aria-pressed={isListening}
          title={
            recognitionSupported
              ? 'Start voice question; your browser may ask for microphone permission'
              : 'Voice input is not supported in this browser'
          }
          className="shrink-0 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-emerald-300 transition hover:border-emerald-400/60 hover:text-emerald-200 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isListening || isStarting ? (
            <MicOff className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Mic className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
        <button
          type="submit"
          disabled={loading || question.trim().length < 3}
          className="shrink-0 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading ? 'Checking...' : 'Ask'}
        </button>
      </form>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <p
          role={voiceError ? 'alert' : 'status'}
          aria-live={voiceError ? 'assertive' : 'polite'}
          className={`text-xs ${voiceError ? 'text-amber-200' : 'text-slate-400'}`}
        >
          {voiceError ??
            (loading
              ? 'Processing your question using stored match data…'
              : !recognitionSupported
                ? 'Voice input is not supported in this browser. You can still type questions.'
              : isStarting
                ? voiceStatus || 'Checking microphone access…'
                : isListening
                  ? 'Listening…'
                  : isSpeaking
                    ? 'Speaking the answer.'
                    : voiceStatus || 'Select the microphone and allow access when your browser asks.')}
        </p>
        {isSpeaking && (
          <button
            type="button"
            onClick={stopSpeaking}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-300 transition hover:border-emerald-400/60 hover:text-white"
          >
            <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
            Stop speech
          </button>
        )}
      </div>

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
