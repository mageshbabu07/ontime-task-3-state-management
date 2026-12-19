import React, { useMemo, useState } from 'react';
import {
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Clock,
  Timer,
} from 'lucide-react';
import type { Assignment } from '../types';
import { getDeadlineStatus } from '../utils/assignments';
import {
  addDays,
  buildDayStrip,
  formatAssignmentTime,
  formatMonthHeading,
  formatTimelineDayHeading,
  getAssignmentDateKey,
  getAssignmentsForDateKey,
  toDateKey,
} from '../utils/schedule';

interface ScheduleCalendarPanelProps {
  assignments: Assignment[];
  now: Date;
  onAddAssignment: () => void;
  onEditAssignment: (assignment: Assignment) => void;
  onFocusAssignment: (assignment: Assignment) => void;
}

/**
 * Interactive 5-day calendar strip and daily deadline timeline inspired by
 * the reference schedule view, styled in white and sky-blue.
 */
export const ScheduleCalendarPanel: React.FC<ScheduleCalendarPanelProps> = ({
  assignments,
  now,
  onAddAssignment,
  onEditAssignment,
  onFocusAssignment,
}) => {
  const [stripStart, setStripStart] = useState<Date>(() => addDays(now, -1));
  const [selectedDate, setSelectedDate] = useState<Date>(() => now);

  const selectedDateKey = toDateKey(selectedDate);
  const todayKey = toDateKey(now);

  const weekStrip = useMemo(
    () => buildDayStrip(stripStart, now, 5),
    [stripStart, now]
  );

  // Map dateKey -> count of assignments on that day
  const countsByDate = useMemo(() => {
    const map: Record<string, number> = {};
    for (const item of assignments) {
      const key = getAssignmentDateKey(item.dueDate);
      if (key) {
        map[key] = (map[key] ?? 0) + 1;
      }
    }
    return map;
  }, [assignments]);

  const dayAssignments = useMemo(
    () => getAssignmentsForDateKey(assignments, selectedDateKey),
    [assignments, selectedDateKey]
  );

  const handleShiftStrip = (delta: number) => {
    setStripStart((prev) => addDays(prev, delta));
  };

  return (
    <section
      aria-label="Weekly schedule calendar"
      data-testid="schedule-calendar-panel"
      className="overflow-hidden rounded-3xl border border-sky-100 bg-white shadow-[0_2px_16px_rgba(14,165,233,0.06)]"
    >
      {/* Top Ocean-Sky Calendar Strip */}
      <div className="relative overflow-hidden bg-[#0C3B5E] p-5 text-white">
        <div
          aria-hidden="true"
          className="pointer-events-none -bottom-10 -right-10 absolute h-36 w-36 rounded-full border-[16px] border-sky-300/[0.08]"
        />

        {/* Month Navigation Row */}
        <div className="relative flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => handleShiftStrip(-5)}
            aria-label="Previous 5 days"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-sky-100 hover:bg-white/10 transition-colors shrink-0"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>

          <h2 className="font-display text-sm font-semibold tracking-tight text-white">
            {formatMonthHeading(selectedDate)}
          </h2>

          <button
            type="button"
            onClick={() => handleShiftStrip(5)}
            aria-label="Next 5 days"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-sky-100 hover:bg-white/10 transition-colors shrink-0"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* 5-Day Date Selector */}
        <div
          role="listbox"
          aria-label="Select schedule day"
          className="relative mt-3 grid grid-cols-5 gap-1.5"
        >
          {weekStrip.map((day) => {
            const isSelected = day.dateKey === selectedDateKey;
            const hasTasks = (countsByDate[day.dateKey] ?? 0) > 0;

            return (
              <button
                key={day.dateKey}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => setSelectedDate(day.date)}
                className="flex min-h-[60px] flex-col items-center justify-center gap-1 rounded-2xl py-1.5 transition-colors hover:bg-white/10"
              >
                <span className="text-[11px] font-medium text-sky-200">
                  {day.weekdayShort}
                </span>
                <span
                  className={`flex h-8 w-8 items-center justify-center rounded-full font-mono text-xs font-semibold tabular-nums transition-colors ${
                    isSelected
                      ? 'bg-sky-400 text-slate-950 shadow-sm'
                      : day.isToday
                      ? 'border border-sky-300/60 text-white'
                      : 'text-white'
                  }`}
                >
                  {day.dayNumber}
                </span>
                <span
                  aria-hidden="true"
                  className={`h-0.5 w-3.5 rounded-full ${
                    hasTasks ? 'bg-sky-300' : 'bg-transparent'
                  }`}
                />
              </button>
            );
          })}
        </div>

        {/* Primary Add CTA matching reference action button */}
        <button
          type="button"
          onClick={onAddAssignment}
          className="relative mt-4 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl bg-sky-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-400 transition-colors shadow-sm whitespace-nowrap"
        >
          <CalendarPlus className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Add assignment</span>
        </button>
      </div>

      {/* Selected Day Timeline */}
      <div className="p-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-display text-sm font-bold text-slate-900">
            {formatTimelineDayHeading(selectedDate)}
          </h3>

          {selectedDateKey !== todayKey && (
            <button
              type="button"
              onClick={() => {
                setSelectedDate(now);
                setStripStart(addDays(now, -1));
              }}
              className="text-xs font-semibold text-sky-600 hover:text-sky-700 transition-colors whitespace-nowrap"
            >
              Today
            </button>
          )}
        </div>

        {dayAssignments.length > 0 ? (
          <div className="mt-4 space-y-3" data-testid="schedule-day-timeline">
            {dayAssignments.map((item, idx) => {
              const status = getDeadlineStatus(item, now);
              const isHighlightSurface = idx % 2 === 0;

              return (
                <div
                  key={item.id}
                  className="grid grid-cols-[52px_1fr] items-start gap-3"
                >
                  <span className="pt-3 font-mono text-xs font-medium text-slate-500 tabular-nums">
                    {formatAssignmentTime(item.dueDate)}
                  </span>

                  <div
                    className={`rounded-2xl border p-3.5 transition-colors ${
                      isHighlightSurface
                        ? 'border-sky-100 bg-sky-50/75'
                        : 'border-slate-200/80 bg-white'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onEditAssignment(item)}
                        className="text-left group"
                      >
                        <p
                          className={`font-display text-xs font-semibold leading-snug group-hover:text-sky-700 transition-colors ${
                            item.completed
                              ? 'text-slate-500 line-through'
                              : 'text-slate-900'
                          }`}
                        >
                          {item.title}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-600">
                          {item.subject}
                          <span aria-hidden="true"> · </span>
                          <span
                            className={
                              status === 'overdue'
                                ? 'font-medium text-red-700'
                                : status === 'due_soon'
                                ? 'font-medium text-amber-800'
                                : status === 'safe'
                                ? 'font-medium text-emerald-700'
                                : 'text-slate-500'
                            }
                          >
                            {status === 'overdue'
                              ? 'Overdue'
                              : status === 'due_soon'
                              ? 'Due soon'
                              : status === 'safe'
                              ? 'Safe'
                              : 'Done'}
                          </span>
                        </p>
                      </button>

                      {!item.completed && (
                        <button
                          type="button"
                          onClick={() => onFocusAssignment(item)}
                          aria-label={`Focus on "${item.title}"`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-sky-200 bg-white text-sky-600 hover:bg-sky-50 transition-colors shrink-0"
                        >
                          <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="mt-4 flex items-center gap-3 rounded-2xl border border-dashed border-sky-200 bg-sky-50/40 p-4 text-left">
            <Clock className="h-4 w-4 text-sky-600 shrink-0" aria-hidden="true" />
            <p className="text-xs leading-relaxed text-slate-600">
              No assignments due on this date. Select another day above or tap
              Add assignment.
            </p>
          </div>
        )}
      </div>
    </section>
  );
};
