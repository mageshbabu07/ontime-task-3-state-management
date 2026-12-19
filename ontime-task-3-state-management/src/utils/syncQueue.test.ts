import test from 'node:test';
import assert from 'node:assert/strict';
import {
  POMODORO_OP_KEY,
  assignmentOpKey,
  clearOperationErrors,
  enqueueSyncOperation,
  getSyncStatusSummary,
  markOperationFailed,
  reconcileAssignmentsWithQueue,
  reconcileTodosWithQueue,
  todoOpKey,
} from './syncQueue';
import type { Assignment, PendingSyncOperation, TodoItem } from '../types';

const BASE_ASG: Assignment = {
  id: 'asg_1',
  userId: 'u1',
  subject: 'Math',
  title: 'Homework 1',
  description: '',
  dueDate: '2026-12-20T23:59',
  priority: 'medium',
  completed: false,
  createdAt: '2026-12-15T08:00:00Z',
  updatedAt: '2026-12-15T08:00:00Z',
};

const BASE_TODO: TodoItem = {
  id: 'todo_1',
  userId: 'u1',
  text: 'Buy index cards',
  completed: false,
  createdAt: '2026-12-15T08:00:00Z',
  updatedAt: '2026-12-15T08:00:00Z',
};

test('enqueueSyncOperation coalesces offline create + toggle + delete cleanly', () => {
  let queue: PendingSyncOperation[] = [];
  queue = enqueueSyncOperation(queue, {
    key: assignmentOpKey('asg_1'),
    kind: 'assignment_upsert',
    assignment: BASE_ASG,
    isNew: true,
    queuedAt: '2026-12-15T08:01:00Z',
  });
  queue = enqueueSyncOperation(queue, {
    key: assignmentOpKey('asg_1'),
    kind: 'assignment_toggle',
    assignmentId: 'asg_1',
    completed: true,
    updatedAt: '2026-12-15T08:02:00Z',
    queuedAt: '2026-12-15T08:02:00Z',
  });

  assert.equal(queue.length, 1);
  assert.equal(queue[0].kind, 'assignment_upsert');
  if (queue[0].kind === 'assignment_upsert') {
    assert.equal(queue[0].assignment.completed, true);
    assert.equal(queue[0].isNew, true);
  }

  // Deleting an item created offline cancels out the pending upsert
  queue = enqueueSyncOperation(queue, {
    key: assignmentOpKey('asg_1'),
    kind: 'assignment_delete',
    assignmentId: 'asg_1',
    queuedAt: '2026-12-15T08:03:00Z',
  });
  assert.equal(queue.length, 0);
});

test('reconcileAssignmentsWithQueue and reconcileTodosWithQueue preserve local unsynced mutations over stale snapshots', () => {
  const queue: PendingSyncOperation[] = [
    {
      key: assignmentOpKey('asg_new'),
      kind: 'assignment_upsert',
      assignment: { ...BASE_ASG, id: 'asg_new', title: 'Offline created' },
      isNew: true,
      queuedAt: '2026-12-15T08:05:00Z',
    },
    {
      key: assignmentOpKey('asg_1'),
      kind: 'assignment_toggle',
      assignmentId: 'asg_1',
      completed: true,
      updatedAt: '2026-12-15T08:06:00Z',
      queuedAt: '2026-12-15T08:06:00Z',
    },
    {
      key: todoOpKey('todo_1'),
      kind: 'todo_delete',
      todoId: 'todo_1',
      queuedAt: '2026-12-15T08:07:00Z',
    },
    {
      key: todoOpKey('todo_2'),
      kind: 'todo_upsert',
      todo: { ...BASE_TODO, id: 'todo_2', text: 'Offline todo' },
      isNew: true,
      queuedAt: '2026-12-15T08:08:00Z',
    },
  ];

  const mergedAssignments = reconcileAssignmentsWithQueue([BASE_ASG], queue);
  assert.equal(mergedAssignments.length, 2);
  assert.equal(
    mergedAssignments.find((a) => a.id === 'asg_1')?.completed,
    true
  );
  assert.equal(
    mergedAssignments.find((a) => a.id === 'asg_new')?.title,
    'Offline created'
  );

  const mergedTodos = reconcileTodosWithQueue([BASE_TODO], queue);
  assert.deepEqual(
    mergedTodos.map((t) => t.id),
    ['todo_2']
  );
});

test('markOperationFailed, clearOperationErrors, and getSyncStatusSummary track failed and retryable states', () => {
  let queue: PendingSyncOperation[] = [
    {
      key: POMODORO_OP_KEY,
      kind: 'pomodoro_stats_save',
      stats: {
        completedSessions: 2,
        totalFocusMinutes: 50,
        lastSessionDate: '2026-12-15',
      },
      queuedAt: '2026-12-15T08:10:00Z',
    },
  ];

  queue = markOperationFailed(queue, POMODORO_OP_KEY, 'Permission denied');
  assert.deepEqual(getSyncStatusSummary(queue, false), {
    pendingCount: 1,
    failedCount: 1,
    conflictCount: 0,
    isSyncing: false,
    lastError: 'Permission denied',
    studyPlanConflict: null,
  });

  queue = clearOperationErrors(queue);
  assert.deepEqual(getSyncStatusSummary(queue, true), {
    pendingCount: 1,
    failedCount: 0,
    conflictCount: 0,
    isSyncing: true,
    lastError: null,
    studyPlanConflict: null,
  });
});
