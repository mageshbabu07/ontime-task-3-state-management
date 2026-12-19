import type { Assignment } from '../types';

export type PomodoroPhase = 'focus' | 'short_break' | 'long_break';

export const POMODORO_DURATIONS_SEC: Record<PomodoroPhase, number> = {
  focus: 25 * 60,
  short_break: 5 * 60,
  long_break: 15 * 60,
};

export const POMODORO_PHASE_LABELS: Record<PomodoroPhase, string> = {
  focus: 'Focus',
  short_break: 'Short break',
  long_break: 'Rest break',
};

export interface PomodoroStats {
  completedSessions: number;
  totalFocusMinutes: number;
  lastSessionDate: string;
}

/**
 * Formats remaining seconds as MM:SS with zero-padding and clamps negatives to 00:00.
 */
export function formatTimerSeconds(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safeSeconds / 60);
  const secs = safeSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Computes elapsed percentage (0–100) for the active Pomodoro phase.
 */
export function getPomodoroProgress(
  remainingSeconds: number,
  totalSeconds: number
): number {
  if (totalSeconds <= 0) return 0;
  const elapsed = totalSeconds - remainingSeconds;
  const ratio = (elapsed / totalSeconds) * 100;
  return Math.min(100, Math.max(0, Math.round(ratio)));
}

/**
 * Determines the next Pomodoro phase after the current phase finishes:
 * - Every 4th completed focus block triggers a long break.
 * - Focus blocks 1–3 trigger a short break.
 * - Any break transitions back to focus.
 */
export function getNextPomodoroPhase(
  currentPhase: PomodoroPhase,
  completedFocusSessionsBeforeThis: number
): PomodoroPhase {
  if (currentPhase === 'focus') {
    const nextTotal = Math.max(0, completedFocusSessionsBeforeThis) + 1;
    return nextTotal % 4 === 0 ? 'long_break' : 'short_break';
  }
  return 'focus';
}

/**
 * Keeps the selected pending assignment ID if it is still pending;
 * otherwise picks the first pending assignment (or null if none remain).
 */
export function pickDefaultFocusAssignmentId(
  pendingAssignments: Pick<Assignment, 'id'>[],
  currentSelectedId: string | null
): string | null {
  if (pendingAssignments.length === 0) {
    return null;
  }
  if (
    currentSelectedId &&
    pendingAssignments.some((item) => item.id === currentSelectedId)
  ) {
    return currentSelectedId;
  }
  return pendingAssignments[0].id;
}
