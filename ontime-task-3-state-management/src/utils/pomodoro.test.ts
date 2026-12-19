import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatTimerSeconds,
  getNextPomodoroPhase,
  getPomodoroProgress,
  pickDefaultFocusAssignmentId,
  POMODORO_DURATIONS_SEC,
  POMODORO_PHASE_LABELS,
} from './pomodoro';

test('formatTimerSeconds formats MM:SS and clamps negative values', () => {
  assert.equal(formatTimerSeconds(POMODORO_DURATIONS_SEC.focus), '25:00');
  assert.equal(formatTimerSeconds(249), '04:09');
  assert.equal(formatTimerSeconds(5), '00:05');
  assert.equal(formatTimerSeconds(0), '00:00');
  assert.equal(formatTimerSeconds(-12), '00:00');
});

test('getPomodoroProgress calculates clamped elapsed percentage', () => {
  assert.equal(getPomodoroProgress(1500, 1500), 0);
  assert.equal(getPomodoroProgress(750, 1500), 50);
  assert.equal(getPomodoroProgress(0, 1500), 100);
  assert.equal(getPomodoroProgress(1800, 1500), 0);
  assert.equal(getPomodoroProgress(-10, 1500), 100);
});

test('getNextPomodoroPhase rotates short breaks and triggers long break every 4th focus session', () => {
  assert.equal(getNextPomodoroPhase('focus', 0), 'short_break');
  assert.equal(getNextPomodoroPhase('focus', 1), 'short_break');
  assert.equal(getNextPomodoroPhase('focus', 2), 'short_break');
  assert.equal(getNextPomodoroPhase('focus', 3), 'long_break');
  assert.equal(getNextPomodoroPhase('focus', 7), 'long_break');
  assert.equal(getNextPomodoroPhase('short_break', 2), 'focus');
  assert.equal(getNextPomodoroPhase('long_break', 4), 'focus');
});

test('pickDefaultFocusAssignmentId retains valid pending selection and falls back cleanly', () => {
  const pending = [{ id: 'a1' }, { id: 'a2' }];
  assert.equal(pickDefaultFocusAssignmentId(pending, 'a2'), 'a2');
  assert.equal(pickDefaultFocusAssignmentId(pending, 'completed_id'), 'a1');
  assert.equal(pickDefaultFocusAssignmentId(pending, null), 'a1');
  assert.equal(pickDefaultFocusAssignmentId([], 'a1'), null);
});

test('POMODORO_PHASE_LABELS uses Focus Time terminology: Focus, Short break, Rest break', () => {
  assert.equal(POMODORO_PHASE_LABELS.focus, 'Focus');
  assert.equal(POMODORO_PHASE_LABELS.short_break, 'Short break');
  assert.equal(POMODORO_PHASE_LABELS.long_break, 'Rest break');
});
