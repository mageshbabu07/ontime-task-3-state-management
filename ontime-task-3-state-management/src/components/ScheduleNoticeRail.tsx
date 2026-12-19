import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  Timer,
} from 'lucide-react';
import { usePlanner } from '../context/PlannerContext';
import { formatDisplayDueDate, getDeadlineStatus } from '../utils/assignments';
import {
  addDays,
  formatAssignmentTime,
  formatTimelineDayHeading,
  getAssignmentsForDateKey,
  toDateKey,
} from '../utils/schedule';

interface ScheduleNoticeRailProps {
  onFocusRequested?: () => void;
}

/**
 * Right-hand column replicating the Class Schedule + Notice Board layout
 * from the dashboard reference image using real assignment deadlines and 24h reminders.
 */
export const ScheduleNoticeRail: React.FC<ScheduleNoticeRailProps> = ({
  onFocusRequested,
}) => {
  const {
    assignments,
    dueWithin24h,
    now,
    notificationPermission,
    requestNotifications,
    openAssignmentModal,
    focusAssignment,
    setActiveTab,
  } = usePlanner();

  const [selectedDate, setSelectedDate] = useState<Date>(() => now);
  const selectedDateKey = toDateKey(selectedDate);
  const todayKey = toDateKey(now);
  const prevTodayKeyRef = useRef(todayKey);

  useEffect(() => {
    if (prevTodayKeyRef.current !== todayKey) {
      if (selectedDateKey === prevTodayKeyRef.current) {
        setSelectedDate(now);
      }
      prevTodayKeyRef.current = todayKey;
    }
  }, [todayKey, selectedDateKey, now]);

  const dayAssignments = useMemo(
    () => getAssignmentsForDateKey(assignments, selectedDateKey),
    [assignments, selectedDateKey]
  );

  // Fall back to next 3 upcoming pending assignments when selected day is empty so schedule feels helpful
  const scheduleItems = useMemo(() => {
    if (dayAssignments.length > 0) {
      return dayAssignments.slice(0, 4);
    }
    if (selectedDateKey === todayKey) {
      return assignments.filter((a) => !a.completed).slice(0, 3);
    }
    return [];
  }, [dayAssignments, selectedDateKey, todayKey, assignments]);

  const isShowingUpcomingFallback =
    dayAssignments.length === 0 &&
    selectedDateKey === todayKey &&
    scheduleItems.length > 0;

  // Notice items: 24h urgent assignments + overdue alerts
  const noticeItems = useMemo(() => {
    const overdue = assignments.filter(
      (a) => getDeadlineStatus(a, now) === 'overdue'
    );
    const merged = [...dueWithin24h];
    for (const item of overdue) {
      if (!merged.some((m) => m.id === item.id)) {
        merged.push(item);
      }
    }
    return merged.slice(0, 3);
  }, [assignments, dueWithin24h, now]);

  return (
    <div className="space-y-6">
      {/* Task / Class Schedule Section */}
      <section aria-labelledby="schedule-heading" data-testid="schedule-calendar-panel">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2
              id="schedule-heading"
              className="font-display text-base font-bold text-[#111827]"
            >
              Task Schedule
            </h2>
            <p className="mt-0.5 text-xs text-[#6B7280]">
              {isShowingUpcomingFallback
                ? `Next due · ${formatTimelineDayHeading(selectedDate)}`
                : formatTimelineDayHeading(selectedDate)}
            </p>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setSelectedDate((prev) => addDays(prev, -1))}
              aria-label="Previous day"
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-white border border-slate-200 text-[#374151] hover:bg-slate-50 transition-colors"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setSelectedDate((prev) => addDays(prev, 1))}
              aria-label="Next day"
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-white border border-slate-200 text-[#374151] hover:bg-slate-50 transition-colors"
            >
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="mt-3.5 space-y-3" data-testid="schedule-day-timeline">
          {scheduleItems.length > 0 ? (
            scheduleItems.map((item) => {
              const status = getDeadlineStatus(item, now);
              const stripeColor =
                status === 'overdue'
                  ? 'bg-red-500'
                  : status === 'due_soon'
                  ? 'bg-amber-500'
                  : status === 'safe'
                  ? 'bg-emerald-500'
                  : 'bg-[#2456F5]';

              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 rounded-xl bg-white p-4 shadow-[0_4px_16px_rgba(15,23,42,0.04)] border border-slate-100/90"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      aria-hidden="true"
                      className={`h-9 w-[3px] rounded-full shrink-0 ${stripeColor}`}
                    />
                    <button
                      type="button"
                      onClick={() => openAssignmentModal(item)}
                      className="min-w-0 text-left group"
                    >
                      <p className="font-mono text-xs font-semibold text-[#111827] tabular-nums">
                        {isShowingUpcomingFallback
                          ? formatDisplayDueDate(item.dueDate)
                          : `${formatAssignmentTime(item.dueDate)} Due`}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-[#6B7280] group-hover:text-[#111827] transition-colors">
                        {item.title} · {item.subject}
                      </p>
                    </button>
                  </div>

                  {!item.completed && (
                    <button
                      type="button"
                      onClick={() => {
                        focusAssignment(item);
                        onFocusRequested?.();
                      }}
                      aria-label={`Focus on "${item.title}"`}
                      className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-50 text-[#2456F5] hover:bg-blue-50 transition-colors shrink-0"
                    >
                      <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            })
          ) : (
            <div className="rounded-xl bg-white p-4 text-center shadow-[0_4px_16px_rgba(15,23,42,0.04)] border border-slate-100/90">
              <Clock
                className="mx-auto h-4 w-4 text-[#9CA3AF]"
                aria-hidden="true"
              />
              <p className="mt-1.5 text-xs text-[#6B7280]">
                No assignments scheduled on this day.
              </p>
              <button
                type="button"
                onClick={() => openAssignmentModal(null)}
                className="mt-2 text-xs font-semibold text-[#2456F5] hover:underline"
              >
                Add assignment
              </button>
            </div>
          )}
        </div>

        <div className="mt-2.5 flex items-center justify-between">
          {selectedDateKey !== todayKey ? (
            <button
              type="button"
              onClick={() => setSelectedDate(now)}
              className="text-xs font-medium text-[#2456F5] hover:underline"
            >
              Back to today
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={() => setActiveTab('plan')}
            className="text-xs font-medium text-[#6B7280] hover:text-[#111827] transition-colors"
          >
            See all...
          </button>
        </div>
      </section>

      {/* Notice Board Section (24h Deadline Reminders & Alerts) */}
      <section aria-labelledby="notice-board-heading">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2
              id="notice-board-heading"
              className="font-display text-base font-bold text-[#111827]"
            >
              Notice Board
            </h2>
            <p className="mt-0.5 text-xs text-[#6B7280]">
              Deadlines &amp; reminders
            </p>
          </div>

          {notificationPermission === 'default' && (
            <button
              type="button"
              onClick={() => {
                void requestNotifications();
              }}
              className="rounded-lg bg-white border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-[#2456F5] hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              Enable alerts
            </button>
          )}
        </div>

        <div className="mt-3.5 space-y-3" role="status">
          {noticeItems.length > 0 ? (
            noticeItems.map((item) => {
              const isOverdue = getDeadlineStatus(item, now) === 'overdue';
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openAssignmentModal(item)}
                  className="flex w-full items-center gap-3 rounded-xl bg-white p-3.5 text-left shadow-[0_4px_16px_rgba(15,23,42,0.04)] border border-slate-100/90 hover:border-slate-200 transition-colors"
                >
                  <div
                    className={`flex h-10 w-10 items-center justify-center rounded-xl shrink-0 ${
                      isOverdue
                        ? 'bg-red-50 text-red-600'
                        : 'bg-amber-50 text-amber-600'
                    }`}
                  >
                    <Bell className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold text-[#111827]">
                      {item.title}
                    </p>
                    <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[#6B7280]">
                      <span className="truncate">{item.subject}</span>
                      <span className="font-mono shrink-0 tabular-nums">
                        {formatDisplayDueDate(item.dueDate)}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })
          ) : (
            <div className="flex items-center gap-3 rounded-xl bg-white p-3.5 shadow-[0_4px_16px_rgba(15,23,42,0.04)] border border-slate-100/90">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-[#2456F5] shrink-0">
                <CalendarDays className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[#111827]">
                  No urgent 24h alerts
                </p>
                <p className="mt-0.5 text-[11px] text-[#6B7280]">
                  Reminders check automatically every minute.
                </p>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
