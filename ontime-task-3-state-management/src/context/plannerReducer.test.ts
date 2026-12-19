import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INITIAL_POMODORO_STATS,
  createInitialPlannerState,
  plannerReducer,
} from './plannerReducer';
import type { Assignment, StudyPlanResponse, TodoItem } from '../types';

const SAMPLE_ASSIGNMENT: Assignment = {
  id: 'asg_1',
  userId: 'u1',
  subject: 'Physics',
  title: 'Lab Report',
  description: '',
  dueDate: '2026-12-20T18:00',
  priority: 'high',
  completed: false,
  createdAt: '2026-12-15T08:00:00Z',
  updatedAt: '2026-12-15T08:00:00Z',
};

const SAMPLE_TODO: TodoItem = {
  id: 'todo_1',
  userId: 'u1',
  text: 'Bring calculator',
  completed: false,
  createdAt: '2026-12-15T08:00:00Z',
  updatedAt: '2026-12-15T08:00:00Z',
};

const SAMPLE_PLAN: StudyPlanResponse = {
  summary: 'Balanced 3-day focus plan',
  days: [
    {
      day: 'Monday',
      dateLabel: 'Dec 15',
      focus: 'Physics Lab',
      tasks: [
        {
          assignmentTitle: 'Lab Report',
          subject: 'Physics',
          duration: '45m',
          tip: 'Draft data table first',
        },
      ],
    },
  ],
};

test('Pomodoro timer persists across tab switches and updates focus minutes immediately on completion', () => {
  let state = createInitialPlannerState('unsupported');
  state = plannerReducer(state, {
    type: 'HYDRATE_USER_DATA',
    assignments: [SAMPLE_ASSIGNMENT],
    todos: [],
    studyPlan: null,
    pomodoroStats: { ...INITIAL_POMODORO_STATS },
    syncQueue: [],
  });

  // Start running on Dashboard tab
  state = plannerReducer(state, { type: 'POMODORO_TOGGLE_RUNNING' });
  state = plannerReducer(state, { type: 'POMODORO_TICK' });
  state = plannerReducer(state, { type: 'POMODORO_TICK' });
  assert.equal(state.pomodoro.isRunning, true);
  assert.equal(state.pomodoro.secondsLeft, 25 * 60 - 2);

  // Switch to Focus tab and back: timer remains running with exact secondsLeft
  state = plannerReducer(state, { type: 'SET_ACTIVE_TAB', tab: 'focus' });
  assert.equal(state.pomodoro.isRunning, true);
  assert.equal(state.pomodoro.secondsLeft, 25 * 60 - 2);

  // Complete focus phase: increments sessions & totalFocusMinutes and enqueues Firestore sync
  state = plannerReducer(state, {
    type: 'POMODORO_PHASE_COMPLETED',
    sessionDate: '2026-12-15',
    queuedAt: '2026-12-15T09:00:00Z',
    completedAssignmentTitle: 'Lab Report',
  });

  assert.equal(state.pomodoro.isRunning, false);
  assert.equal(state.pomodoro.phase, 'short_break');
  assert.equal(state.pomodoro.stats.completedSessions, 1);
  assert.equal(state.pomodoro.stats.totalFocusMinutes, 25);
  assert.equal(state.syncQueue.some((op) => op.kind === 'pomodoro_stats_save'), true);
});

test('Todos and Assignments remain completely independent in centralized state', () => {
  let state = createInitialPlannerState('unsupported');
  state = plannerReducer(state, {
    type: 'ASSIGNMENT_SAVED',
    assignment: SAMPLE_ASSIGNMENT,
    isNew: true,
    queuedAt: '2026-12-15T08:05:00Z',
  });
  state = plannerReducer(state, {
    type: 'TODO_ADDED',
    todo: SAMPLE_TODO,
    queuedAt: '2026-12-15T08:06:00Z',
  });
  state = plannerReducer(state, {
    type: 'TODO_TOGGLED',
    todoId: SAMPLE_TODO.id,
    completed: true,
    updatedAt: '2026-12-15T08:07:00Z',
    queuedAt: '2026-12-15T08:07:00Z',
  });
  state = plannerReducer(state, {
    type: 'TODOS_CLEARED_COMPLETED',
    queuedAt: '2026-12-15T08:08:00Z',
  });

  assert.equal(state.todos.length, 0);
  assert.equal(state.assignments.length, 1);
  assert.equal(state.assignments[0].completed, false);
});

test('Study plan persists in state and enqueues Firestore save without losing pending offline plans on empty snapshot', () => {
  let state = createInitialPlannerState('unsupported');
  state = plannerReducer(state, {
    type: 'STUDY_PLAN_SAVED',
    plan: SAMPLE_PLAN,
    queuedAt: '2026-12-15T08:10:00Z',
  });
  assert.equal(state.studyPlan?.summary, 'Balanced 3-day focus plan');
  assert.equal(state.syncQueue.some((op) => op.kind === 'study_plan_save'), true);

  // Remote null snapshot while save is pending must NOT clear the local plan
  state = plannerReducer(state, {
    type: 'REMOTE_STUDY_PLAN_RECEIVED',
    plan: null,
  });
  assert.equal(state.studyPlan?.summary, 'Balanced 3-day focus plan');
});
