import type { Assignment } from '../types';
import { parseDueDate, sortAssignmentsByDueDate } from './assignments';

export interface WeekStripDay {
  date: Date;
  dateKey: string;
  weekdayShort: string;
  dayNumber: string;
  isToday: boolean;
}

export interface CompletionMetrics {
  total: number;
  completed: number;
  pending: number;
  percentage: number;
}

/**
 * Formats a Date into local YYYY-MM-DD key.
 */
export function toDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Extracts local YYYY-MM-DD key from an assignment dueDate string.
 */
export function getAssignmentDateKey(dueDate: string): string | null {
  const parsed = parseDueDate(dueDate);
  return parsed ? toDateKey(parsed) : null;
}

/**
 * Formats month label for the schedule strip (e.g., "December 2026").
 */
export function formatMonthHeading(date: Date): string {
  return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(
    date
  );
}

/**
 * Formats selected day heading for the timeline (e.g., "Monday, Dec 14").
 */
export function formatTimelineDayHeading(date: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  }).format(date);
}

/**
 * Formats short time label (e.g., "11:59 PM") from dueDate.
 */
export function formatAssignmentTime(dueDate: string): string {
  const parsed = parseDueDate(dueDate);
  if (!parsed) return 'Due';
  return new Intl.DateTimeFormat('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(parsed);
}

/**
 * Builds a 5-day horizontal date strip starting at `startDate`.
 */
export function buildDayStrip(
  startDate: Date,
  today: Date = new Date(),
  count = 5
): WeekStripDay[] {
  const todayKey = toDateKey(today);
  const days: WeekStripDay[] = [];

  for (let i = 0; i < count; i += 1) {
    const d = new Date(
      startDate.getFullYear(),
      startDate.getMonth(),
      startDate.getDate() + i
    );
    const dateKey = toDateKey(d);
    days.push({
      date: d,
      dateKey,
      weekdayShort: new Intl.DateTimeFormat('en-US', { weekday: 'short' }).format(d),
      dayNumber: String(d.getDate()),
      isToday: dateKey === todayKey,
    });
  }

  return days;
}

/**
 * Shifts a Date by N days cleanly at local midnight.
 */
export function addDays(date: Date, deltaDays: number): Date {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + deltaDays
  );
}

/**
 * Filters and sorts assignments occurring on a given YYYY-MM-DD local date key.
 */
export function getAssignmentsForDateKey(
  assignments: Assignment[],
  dateKey: string
): Assignment[] {
  const matching = assignments.filter(
    (item) => getAssignmentDateKey(item.dueDate) === dateKey
  );
  return sortAssignmentsByDueDate(matching);
}

/**
 * Computes real completion metrics from the student's assignment list.
 */
export function getCompletionMetrics(
  assignments: Pick<Assignment, 'completed'>[]
): CompletionMetrics {
  const total = assignments.length;
  if (total === 0) {
    return { total: 0, completed: 0, pending: 0, percentage: 0 };
  }
  const completed = assignments.filter((item) => item.completed).length;
  const pending = total - completed;
  const percentage = Math.round((completed / total) * 100);
  return { total, completed, pending, percentage };
}
