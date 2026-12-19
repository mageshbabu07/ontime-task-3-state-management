import React, { useEffect, useRef, useState } from 'react';
import { CalendarDays, Loader2, Sparkles, WifiOff } from 'lucide-react';
import type { StudyPlanResponse } from '../types';
import { auth, fetchWithFirebaseAuth } from '../firebase';
import {
  STUDY_PLAN_MAX_DAYS,
  STUDY_PLAN_MAX_TASKS_PER_DAY,
} from '../utils/studyPlanConcurrency';
import { sanitizeUiErrorMessage } from '../utils/errorSanitization';
import { usePlanner } from '../context/PlannerContext';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

interface StudyPlanViewProps {
  compact?: boolean;
}

export function validateReceivedStudyPlan(raw: unknown): StudyPlanResponse {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Received an unexpected plan format. Please try again.');
  }
  const obj = raw as { summary?: unknown; days?: unknown };
  if (!Array.isArray(obj.days)) {
    throw new Error('Received an unexpected plan format. Please try again.');
  }
  if (obj.days.length === 0) {
    throw new Error(
      'The generated study plan did not contain any days. Please try again.'
    );
  }
  if (obj.days.length > STUDY_PLAN_MAX_DAYS) {
    throw new Error(
      `The generated study plan contained ${obj.days.length} days (maximum is ${STUDY_PLAN_MAX_DAYS}). Your existing saved plan was kept—please try generating again.`
    );
  }
  for (const dayItem of obj.days) {
    if (typeof dayItem !== 'object' || dayItem === null || Array.isArray(dayItem)) {
      throw new Error(
        'The generated study plan included an invalid day entry. Your existing saved plan was kept—please try again.'
      );
    }
    const d = dayItem as { day?: unknown; tasks?: unknown };
    if (typeof d.day !== 'string' || !d.day.trim()) {
      throw new Error(
        'The generated study plan included a day without a label. Your existing saved plan was kept—please try again.'
      );
    }
    if (!Array.isArray(d.tasks)) {
      throw new Error(
        'The generated study plan included invalid study tasks. Your existing saved plan was kept—please try again.'
      );
    }
    if (d.tasks.length > STUDY_PLAN_MAX_TASKS_PER_DAY) {
      throw new Error(
        `The generated study plan exceeded the maximum of ${STUDY_PLAN_MAX_TASKS_PER_DAY} focused study blocks per day. Your existing saved plan was kept—please try generating again.`
      );
    }
    for (const taskItem of d.tasks) {
      if (typeof taskItem !== 'object' || taskItem === null || Array.isArray(taskItem)) {
        throw new Error(
          'The generated study plan included an invalid study block. Your existing saved plan was kept—please try again.'
        );
      }
      const t = taskItem as {
        assignmentTitle?: unknown;
        subject?: unknown;
        duration?: unknown;
      };
      if (
        typeof t.assignmentTitle !== 'string' ||
        !t.assignmentTitle.trim() ||
        typeof t.subject !== 'string' ||
        !t.subject.trim() ||
        typeof t.duration !== 'string' ||
        !t.duration.trim()
      ) {
        throw new Error(
          'The generated study plan included an invalid study block. Your existing saved plan was kept—please try again.'
        );
      }
    }
  }
  return obj as StudyPlanResponse;
}

export async function parseStudyPlanApiResponse(
  response: { ok: boolean; status: number; json: () => Promise<unknown> }
): Promise<StudyPlanResponse> {
  let data: { plan?: unknown; error?: unknown } | null = null;
  try {
    const parsed = await response.json();
    if (typeof parsed === 'object' && parsed !== null) {
      data = parsed as { plan?: unknown; error?: unknown };
    }
  } catch {
    data = null;
  }

  if (!response.ok) {
    const rawServerMsg =
      typeof data?.error === 'string' && data.error.trim()
        ? data.error.trim()
        : null;
    if (response.status === 401) {
      throw new Error(
        sanitizeUiErrorMessage(
          rawServerMsg,
          'Your session could not be verified. Please sign in again and retry.'
        )
      );
    }
    if (response.status === 403) {
      throw new Error(
        sanitizeUiErrorMessage(
          rawServerMsg,
          'Please verify your email address before generating a study plan.'
        )
      );
    }
    if (response.status === 422) {
      throw new Error(
        sanitizeUiErrorMessage(
          rawServerMsg,
          'The generated study plan did not meet the 7-day, 2-block schedule limits. Your existing saved plan was kept—please try again.'
        )
      );
    }
    if (response.status === 504) {
      throw new Error(
        sanitizeUiErrorMessage(
          rawServerMsg,
          'The study planner request timed out. Your existing saved plan was kept—please try again.'
        )
      );
    }
    throw new Error(
      sanitizeUiErrorMessage(rawServerMsg, 'Could not generate your study plan.')
    );
  }

  return validateReceivedStudyPlan(data?.plan);
}

export const StudyPlanView: React.FC<StudyPlanViewProps> = ({
  compact = false,
}) => {
  const { user, pendingAssignments, studyPlan: plan, saveStudyPlan, syncStatus } = usePlanner();
  const userId = user?.uid ?? null;
  const studentName = user?.name ?? 'Student';
  const isOnline = useOnlineStatus();
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const activeUidRef = useRef<string | null>(userId);
  const requestIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    activeUidRef.current = userId;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    requestIdRef.current += 1;
    setLoading(false);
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

  const handleGeneratePlan = async () => {
    setErrorMsg(null);
    if (!userId) return;

    if (!isOnline) {
      setErrorMsg(
        'You are offline right now. Connect to the internet to generate a Gemini study plan—your assignments remain safely saved on your device.'
      );
      return;
    }

    if (pendingAssignments.length === 0) {
      setErrorMsg(
        'You have no pending assignments! Add an assignment first to build a weekly study plan.'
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
      auth.currentUser?.uid === originUid;

    setLoading(true);
    try {
      const response = await fetchWithFirebaseAuth('/api/gemini/plan-week', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentName,
          currentDateIso: new Date().toISOString(),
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
      const validatedPlan = await parseStudyPlanApiResponse(response);
      if (!isStillCurrent()) return;
      saveStudyPlan(validatedPlan);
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
          'You are offline right now. Connect to the internet to generate a Gemini study plan—your assignments remain safely saved on your device.'
        );
      } else {
        setErrorMsg(
          sanitizeUiErrorMessage(msg, 'Unable to generate study plan.')
        );
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (requestIdRef.current === originReqId && activeUidRef.current === originUid) {
        setLoading(false);
      }
    }
  };

  return (
    <section
      aria-labelledby="study-plan-heading"
      className="rounded-2xl border border-slate-100 bg-white p-5 sm:p-6 shadow-[0_4px_20px_rgba(15,23,42,0.04)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-[#2456F5]">
            <CalendarDays className="h-4 w-4" aria-hidden="true" />
            <span>AI Weekly Schedule</span>
          </div>
          <h2
            id="study-plan-heading"
            className="mt-1 font-display text-lg font-bold text-[#111827]"
          >
            Weekly study plan
          </h2>
          <p className="mt-1 text-sm text-[#6B7280]">
            Turn {pendingAssignments.length} pending{' '}
            {pendingAssignments.length === 1 ? 'assignment' : 'assignments'} into a
            day-by-day plan.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            void handleGeneratePlan();
          }}
          disabled={loading}
          className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#2456F5] px-4 py-2 text-sm font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
        >
          {loading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Planning...</span>
            </>
          ) : (
            <>
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              <span>Plan my week</span>
            </>
          )}
        </button>
      </div>

      {!isOnline && !errorMsg && (
        <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs leading-relaxed text-amber-900">
          <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
          <span>
            Offline mode active. Tap &ldquo;Plan my week&rdquo; once you are back online.
          </span>
        </div>
      )}

      {syncStatus.studyPlanConflict && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs leading-relaxed text-rose-900"
        >
          Unresolved sync conflict: both your device version and cloud version are
          preserved. Resolve the conflict using the banner at the top of the app.
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-900"
        >
          {errorMsg}
        </div>
      )}

      {plan ? (
        <div className="mt-5 space-y-4">
          {plan.summary && (
            <p className="rounded-xl bg-slate-50 p-3.5 text-sm leading-relaxed text-slate-700 border border-slate-200">
              {plan.summary}
            </p>
          )}

          <div
            className={
              compact
                ? 'space-y-3'
                : 'grid grid-cols-1 gap-3 md:grid-cols-2'
            }
          >
            {plan.days.map((dayItem, idx) => (
              <div
                key={`${dayItem.day}-${idx}`}
                className="rounded-xl border border-slate-100 bg-[#F8F9FB] p-4"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="font-display text-sm font-bold text-[#111827]">
                    {dayItem.day}
                  </h3>
                  <span className="font-mono text-xs text-[#6B7280]">
                    {dayItem.dateLabel}
                  </span>
                </div>
                <p className="mt-0.5 text-xs font-medium text-[#2456F5]">
                  {dayItem.focus}
                </p>

                {dayItem.tasks && dayItem.tasks.length > 0 ? (
                  <ul className="mt-3 space-y-2.5">
                    {dayItem.tasks.map((task, tIdx) => (
                      <li
                        key={`${task.assignmentTitle}-${tIdx}`}
                        className="border-t border-slate-200 pt-2 text-xs first:border-t-0 first:pt-0"
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="font-semibold text-slate-900">
                            {task.assignmentTitle}
                          </span>
                          <span className="font-mono text-[11px] text-slate-500 whitespace-nowrap shrink-0">
                            {task.duration}
                          </span>
                        </div>
                        <p className="mt-0.5 text-slate-600">
                          {task.subject} · {task.tip}
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2.5 text-xs text-slate-500">
                    Rest day or light review.
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="mt-5 rounded-2xl border border-dashed border-sky-200 bg-sky-50/40 p-5 text-center">
          <p className="text-sm font-medium text-slate-700">
            No study plan generated yet
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Click &ldquo;Plan my week&rdquo; to organize your pending deadlines into
            manageable daily study blocks.
          </p>
        </div>
      )}
    </section>
  );
};
