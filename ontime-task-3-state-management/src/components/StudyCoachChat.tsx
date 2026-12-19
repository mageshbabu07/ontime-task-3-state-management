import React, { useEffect, useRef, useState } from 'react';
import { Bot, Loader2, Send, Trash2, WifiOff } from 'lucide-react';
import type { ChatMessage } from '../types';
import { auth, fetchWithFirebaseAuth } from '../firebase';
import { loadChatHistory, saveChatHistory } from '../utils/storage';
import { sanitizeUiErrorMessage } from '../utils/errorSanitization';
import { usePlanner } from '../context/PlannerContext';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

const STARTER_PROMPTS = [
  'What should I work on first today?',
  'Break down my highest-priority assignment into steps.',
  'How can I fit my upcoming deadlines into 2-hour study blocks?',
];

function renderFormattedText(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const StudyCoachChat: React.FC = () => {
  const { user, pendingAssignments } = usePlanner();
  const userId = user?.uid ?? null;
  const studentName = user?.name ?? 'Student';
  const isOnline = useOnlineStatus();

  const [messages, setMessages] = useState<ChatMessage[]>(() =>
    loadChatHistory(userId)
  );
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // Track the exact UID whose messages are currently loaded in memory so an account switch
  // can never write the previous student's transcript under the new student's storage key.
  const loadedUidRef = useRef<string | null>(userId);
  const activeUidRef = useRef<string | null>(userId);
  const requestIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Reload isolated conversation thread and cancel any pending request whenever userId switches
  useEffect(() => {
    activeUidRef.current = userId;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    requestIdRef.current += 1;
    loadedUidRef.current = userId;
    setMessages(loadChatHistory(userId));
    setInput('');
    setSending(false);
    setErrorMsg(null);
  }, [userId]);

  useEffect(() => {
    return () => {
      activeUidRef.current = null;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!userId || loadedUidRef.current !== userId) return;
    saveChatHistory(userId, messages);
  }, [messages, userId]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, sending]);

  const sendMessageText = async (textToSend: string) => {
    const trimmed = textToSend.trim();
    if (!trimmed || sending || !userId) return;

    setErrorMsg(null);
    if (!isOnline) {
      setErrorMsg(
        'Study Coach is unavailable offline. Reconnect to the internet to chat with Gemini.'
      );
      return;
    }

    const originUid = userId;
    const originReqId = (requestIdRef.current += 1);
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const isStillCurrent = () =>
      !controller.signal.aborted &&
      requestIdRef.current === originReqId &&
      activeUidRef.current === originUid &&
      loadedUidRef.current === originUid &&
      auth.currentUser?.uid === originUid;

    const userTurn: ChatMessage = {
      id: `m_${Date.now()}_u`,
      role: 'user',
      text: trimmed,
      timestamp: new Date().toISOString(),
    };

    const nextHistory = [...messages, userTurn];
    setMessages(nextHistory);
    setInput('');
    setSending(true);

    try {
      const response = await fetchWithFirebaseAuth('/api/gemini/chat', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentName,
          messages: nextHistory.map((m) => ({ role: m.role, text: m.text })),
          assignments: pendingAssignments.map((a) => ({
            subject: a.subject,
            title: a.title,
            description: a.description,
            dueDate: a.dueDate,
            priority: a.priority,
          })),
        }),
      });

      if (!isStillCurrent()) return;

      let data: { reply?: unknown; error?: unknown } | null = null;
      try {
        const parsed = await response.json();
        if (typeof parsed === 'object' && parsed !== null) {
          data = parsed as { reply?: unknown; error?: unknown };
        }
      } catch {
        data = null;
      }

      if (!isStillCurrent()) return;

      if (!response.ok) {
        const rawServerMsg =
          typeof data?.error === 'string' && data.error.trim()
            ? data.error.trim()
            : null;
        if (response.status === 401) {
          throw new Error(
            sanitizeUiErrorMessage(
              rawServerMsg,
              'Your session could not be verified. Please sign in again.'
            )
          );
        }
        if (response.status === 403) {
          throw new Error(
            sanitizeUiErrorMessage(
              rawServerMsg,
              'Please verify your email address before using Study Coach.'
            )
          );
        }
        throw new Error(
          sanitizeUiErrorMessage(rawServerMsg, 'Could not reach Study Coach.')
        );
      }

      const modelTurn: ChatMessage = {
        id: `m_${Date.now()}_m`,
        role: 'model',
        text:
          typeof data?.reply === 'string' && data.reply.trim()
            ? data.reply
            : 'Let me know what assignment you want to tackle next.',
        timestamp: new Date().toISOString(),
      };
      if (isStillCurrent()) {
        setMessages((prev) => [...prev, modelTurn]);
      }
    } catch (error) {
      if (!isStillCurrent()) return;
      if (error instanceof Error && error.name === 'AbortError') return;
      const msg = error instanceof Error ? error.message : '';
      const isNetworkFailure =
        !navigator.onLine ||
        error instanceof TypeError ||
        /failed to fetch|networkerror|network request failed/i.test(msg);

      if (isNetworkFailure) {
        setErrorMsg(
          'You are offline right now. Reconnect to the internet to continue chatting with Study Coach.'
        );
      } else {
        setErrorMsg(
          sanitizeUiErrorMessage(msg, 'Unable to send message.')
        );
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (requestIdRef.current === originReqId && activeUidRef.current === originUid) {
        setSending(false);
      }
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendMessageText(input);
  };

  return (
    <section
      aria-labelledby="coach-heading"
      className="flex h-[560px] flex-col rounded-2xl border border-slate-100 bg-white overflow-hidden shadow-[0_4px_20px_rgba(15,23,42,0.04)]"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-[#2456F5]">
            <Bot className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h2
              id="coach-heading"
              className="font-display text-base font-bold text-slate-900"
            >
              Study Coach
            </h2>
            <p className="text-xs text-slate-500">
              Knows your {pendingAssignments.length} pending{' '}
              {pendingAssignments.length === 1 ? 'assignment' : 'assignments'}
            </p>
          </div>
        </div>

        {messages.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setMessages([]);
              setErrorMsg(null);
            }}
            aria-label="Clear Study Coach conversation"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 transition-colors"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Clear</span>
          </button>
        )}
      </div>

      {/* Scrollable Message Thread */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-4 py-4 sm:px-5 space-y-3 bg-slate-50/50"
      >
        {messages.length === 0 ? (
          <div className="flex h-full flex-col justify-center items-center text-center px-4">
            <p className="font-display text-sm font-semibold text-slate-900">
              Ask your Study Coach anything
            </p>
            <p className="mt-1 max-w-sm text-xs leading-relaxed text-slate-600">
              Get help prioritizing deadlines, breaking large projects into study
              sessions, or overcoming tough coursework.
            </p>

            <div className="mt-4 flex w-full max-w-md flex-col gap-2">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => {
                    void sendMessageText(prompt);
                  }}
                  className="min-h-[44px] rounded-2xl border border-sky-100 bg-white px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:border-sky-300 hover:bg-sky-50/50 transition-colors"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex ${
                msg.role === 'user' ? 'justify-end' : 'justify-start'
              }`}
            >
              <div
                className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${
                  msg.role === 'user'
                    ? 'bg-[#222325] text-white'
                    : 'border border-slate-100 bg-white text-slate-800'
                }`}
              >
                {msg.role === 'model' ? renderFormattedText(msg.text) : msg.text}
              </div>
            </div>
          ))
        )}

        {sending && (
          <div className="flex justify-start">
            <div className="inline-flex items-center gap-2 rounded-2xl border border-slate-100 bg-white px-4 py-2.5 text-xs font-medium text-slate-600">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#2456F5]" />
              <span>Thinking...</span>
            </div>
          </div>
        )}
      </div>

      {!isOnline && (
        <div className="border-t border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 flex items-center gap-2">
          <WifiOff className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
          <span>Offline: connect to chat with Gemini Study Coach.</span>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="border-t border-red-200 bg-red-50 px-4 py-2 text-xs font-medium text-red-800"
        >
          {errorMsg}
        </div>
      )}

      {/* Input form */}
      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-2 border-t border-slate-100 bg-white p-3"
      >
        <label htmlFor="coach-message-input" className="sr-only">
          Ask Study Coach
        </label>
        <input
          id="coach-message-input"
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={
            isOnline
              ? 'Ask about deadlines or study tips...'
              : 'Reconnect to message Study Coach...'
          }
          className="min-h-[44px] flex-1 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#2456F5] focus:outline-none focus:ring-2 focus:ring-[#2456F5]/15"
        />
        <button
          type="submit"
          disabled={sending || !input.trim()}
          aria-label="Send message to Study Coach"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl bg-[#2456F5] px-4 py-2 text-sm font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-50 transition-colors"
        >
          <Send className="h-4 w-4" aria-hidden="true" />
        </button>
      </form>
    </section>
  );
};
