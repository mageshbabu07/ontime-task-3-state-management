import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';
import type {
  Assignment,
  ChatMessage,
  PendingSyncOperation,
  StudyPlanResponse,
  TodoItem,
} from '../types';
import {
  createInitialPlannerState,
  plannerReducer,
} from '../context/plannerReducer';
import {
  createSessionGuard,
  filterOwnedAssignments,
  filterOwnedQueue,
  filterOwnedTodos,
  isCrossTabUidMismatch,
  isOperationOwnedByUid,
  parseCrossTabAuthMessage,
  stampOperationOwner,
} from './sessionIsolation';
import {
  appendStudyPlanConflictBackup,
  cleanStorageUid,
  createSampleAssignments,
  getNotifiedMap,
  loadChatHistory,
  loadLocalAssignments,
  loadLocalStudyPlan,
  loadLocalTodos,
  loadPomodoroStats,
  loadStudyPlanConflictBackups,
  loadStudyPlanMeta,
  loadSyncQueue,
  markAssignmentNotified,
  saveChatHistory,
  saveLocalAssignments,
  saveLocalStudyPlan,
  saveLocalTodos,
  savePomodoroStats,
  saveStudyPlanMeta,
  saveSyncQueue,
} from './storage';
import {
  STUDY_PLAN_OP_KEY,
  assignmentOpKey,
  enqueueSyncOperation,
  markOperationConflict,
  reconcileAssignmentsWithQueue,
  reconcileTodosWithQueue,
  resolveStudyPlanConflictInQueue,
  todoOpKey,
} from './syncQueue';

class MemoryStorage implements Storage {
  private readonly store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }

  keys(): string[] {
    return Array.from(this.store.keys());
  }
}

let originalLocalStorageDescriptor: PropertyDescriptor | undefined;
let mockStorage: MemoryStorage;

beforeEach(() => {
  originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'localStorage'
  );
  mockStorage = new MemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: mockStorage,
  });
});

afterEach(() => {
  if (originalLocalStorageDescriptor) {
    Object.defineProperty(
      globalThis,
      'localStorage',
      originalLocalStorageDescriptor
    );
  } else {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  }
});

function makeAssignment(
  id: string,
  userId: string,
  title = `Assignment ${id}`
): Assignment {
  return {
    id,
    userId,
    subject: 'Mathematics',
    title,
    description: `Private notes for ${userId}`,
    dueDate: '2026-12-20T12:00',
    priority: 'medium',
    completed: false,
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
  };
}

function makeTodo(id: string, userId: string, text = `Todo ${id}`): TodoItem {
  return {
    id,
    userId,
    text,
    completed: false,
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
  };
}

function makePlan(label: string): StudyPlanResponse {
  return {
    summary: `Plan ${label}`,
    days: [
      {
        day: 'Monday',
        dateLabel: 'Dec 15',
        focus: label,
        tasks: [
          {
            assignmentTitle: `Study ${label}`,
            subject: 'Math',
            duration: '45 min',
            tip: `Tip ${label}`,
          },
        ],
      },
    ],
  };
}

function makeChat(id: string, text: string): ChatMessage {
  return {
    id,
    role: 'user',
    text,
    timestamp: '2026-12-15T10:00:00.000Z',
  };
}

test('Scenario 1: Student A login and hydration binds state and UID-scoped storage to A', () => {
  const guard = createSessionGuard(null);
  const sessionA = guard.transition('student-a');
  const assignA = makeAssignment('a1', 'student-a', 'A Calculus');
  const todoA = makeTodo('t-a1', 'student-a', 'A Read Ch 2');
  const planA = makePlan('Student A');

  saveLocalAssignments('student-a', [assignA]);
  saveLocalTodos('student-a', [todoA]);
  saveChatHistory('student-a', [makeChat('c-a1', 'Hello from A')]);

  const state = plannerReducer(createInitialPlannerState(), {
    type: 'HYDRATE_USER_DATA',
    uid: 'student-a',
    assignments: loadLocalAssignments('student-a'),
    todos: loadLocalTodos('student-a'),
    studyPlan: planA,
    studyPlanServerVersion: '2026-12-15T10:00:00.000Z',
    studyPlanServerExists: true,
    pomodoroStats: {
      completedSessions: 3,
      totalFocusMinutes: 75,
      lastSessionDate: '2026-12-15',
    },
    syncQueue: [],
  });

  assert.equal(guard.isCurrent(sessionA.sessionId, 'student-a'), true);
  assert.equal(state.activeUid, 'student-a');
  assert.deepEqual(
    state.assignments.map((a) => a.title),
    ['A Calculus']
  );
  assert.deepEqual(
    state.todos.map((t) => t.text),
    ['A Read Ch 2']
  );
  assert.equal(state.studyPlan?.summary, 'Plan Student A');
  assert.equal(state.pomodoro.stats.completedSessions, 3);
  assert.equal(loadChatHistory('student-a')[0]?.text, 'Hello from A');
});

test('Scenario 2: Student A logout resets private state and invalidates A session token', () => {
  const guard = createSessionGuard(null);
  const sessionA = guard.transition('student-a');

  const loggedInState = plannerReducer(createInitialPlannerState(), {
    type: 'HYDRATE_USER_DATA',
    uid: 'student-a',
    assignments: [makeAssignment('a1', 'student-a')],
    todos: [makeTodo('t-a1', 'student-a')],
    studyPlan: makePlan('A'),
    pomodoroStats: {
      completedSessions: 5,
      totalFocusMinutes: 125,
      lastSessionDate: '2026-12-15',
    },
    syncQueue: [
      {
        key: assignmentOpKey('a1'),
        ownerUid: 'student-a',
        kind: 'assignment_upsert',
        assignment: makeAssignment('a1', 'student-a'),
        isNew: true,
        queuedAt: '2026-12-15T10:00:00.000Z',
      },
    ],
  });

  const logoutState = plannerReducer(loggedInState, { type: 'RESET_STATE' });
  guard.transition(null);

  assert.equal(guard.isCurrent(sessionA.sessionId, 'student-a'), false);
  assert.equal(logoutState.activeUid, null);
  assert.deepEqual(logoutState.assignments, []);
  assert.deepEqual(logoutState.todos, []);
  assert.equal(logoutState.studyPlan, null);
  assert.deepEqual(logoutState.syncQueue, []);
  assert.equal(logoutState.pomodoro.stats.completedSessions, 0);
});

test('Scenario 3: Student B login and hydration loads strictly B records', () => {
  saveLocalAssignments('student-a', [makeAssignment('a1', 'student-a', 'A Secret')]);
  saveLocalAssignments('student-b', [
    makeAssignment('b1', 'student-b', 'B Essay'),
    // Corrupted foreign item accidentally inside B's key must be filtered out
    makeAssignment('a-leaked', 'student-a', 'A Leaked'),
  ]);
  saveLocalTodos('student-b', [
    makeTodo('t-b1', 'student-b', 'B Task'),
    makeTodo('t-a-leaked', 'student-a', 'A Leaked Todo'),
  ]);

  const stateB = plannerReducer(createInitialPlannerState(), {
    type: 'HYDRATE_USER_DATA',
    uid: 'student-b',
    assignments: loadLocalAssignments('student-b'),
    todos: loadLocalTodos('student-b'),
    studyPlan: makePlan('B'),
    pomodoroStats: {
      completedSessions: 1,
      totalFocusMinutes: 25,
      lastSessionDate: '2026-12-15',
    },
    syncQueue: [],
  });

  assert.equal(stateB.activeUid, 'student-b');
  assert.deepEqual(
    stateB.assignments.map((a) => a.title),
    ['B Essay']
  );
  assert.deepEqual(
    stateB.todos.map((t) => t.text),
    ['B Task']
  );
  assert.equal(stateB.studyPlan?.summary, 'Plan B');
});

test('Scenario 4: No Student A data visible to B, including chat history overwrite regression check', () => {
  saveChatHistory('student-a', [makeChat('m-a', 'Student A private prompt')]);
  saveChatHistory('student-b', [makeChat('m-b', 'Student B own prompt')]);

  // Simulate StudyCoachChat loadedUidRef guard: when switching from A -> B before B's history loads,
  // persist must NOT write A's in-memory messages under student-b's key.
  let loadedUid: string | null = 'student-a';
  let messages = loadChatHistory('student-a');
  const persistIfLoaded = (currentUid: string | null) => {
    if (currentUid && loadedUid === currentUid) {
      saveChatHistory(currentUid, messages);
    }
  };

  // Switch active user to B BEFORE effect reloads B's transcript
  persistIfLoaded('student-b');
  assert.equal(loadChatHistory('student-b')[0]?.text, 'Student B own prompt');

  // Now reload effect runs for B
  loadedUid = 'student-b';
  messages = loadChatHistory('student-b');
  assert.deepEqual(
    messages.map((m) => m.text),
    ['Student B own prompt']
  );
  persistIfLoaded('student-b');
  assert.equal(loadChatHistory('student-a')[0]?.text, 'Student A private prompt');
  assert.equal(loadChatHistory('student-b')[0]?.text, 'Student B own prompt');
});

test('Scenario 5: Rapid A -> B switching rejects late actions and listener callbacks from A', () => {
  const guard = createSessionGuard(null);
  const sA = guard.transition('student-a');
  const sB = guard.transition('student-b');

  assert.equal(guard.isCurrent(sA.sessionId, 'student-a'), false);
  assert.equal(guard.isCurrent(sB.sessionId, 'student-b'), true);

  let state = plannerReducer(createInitialPlannerState(), {
    type: 'HYDRATE_USER_DATA',
    uid: 'student-b',
    assignments: [makeAssignment('b1', 'student-b')],
    todos: [],
    studyPlan: makePlan('B'),
    pomodoroStats: {
      completedSessions: 1,
      totalFocusMinutes: 25,
      lastSessionDate: '2026-12-15',
    },
    syncQueue: [],
  });

  // Even direct reducer actions carrying A's expectedUid or A's entity userId are rejected
  state = plannerReducer(state, {
    type: 'ASSIGNMENT_SAVED',
    expectedUid: 'student-a',
    assignment: makeAssignment('a1', 'student-a'),
    isNew: true,
    queuedAt: '2026-12-15T10:01:00.000Z',
  });
  state = plannerReducer(state, {
    type: 'ASSIGNMENT_SAVED',
    expectedUid: 'student-b',
    assignment: makeAssignment('a2', 'student-a'),
    isNew: true,
    queuedAt: '2026-12-15T10:01:00.000Z',
  });
  state = plannerReducer(state, {
    type: 'TODO_ADDED',
    expectedUid: 'student-a',
    todo: makeTodo('t-a', 'student-a'),
    queuedAt: '2026-12-15T10:01:00.000Z',
  });

  assert.deepEqual(
    state.assignments.map((a) => a.id),
    ['b1']
  );
  assert.deepEqual(state.todos, []);
  assert.deepEqual(state.syncQueue, []);
});

test('Scenario 6: A -> logout -> B transition never leaks A state, backups, or sync lock', () => {
  const guard = createSessionGuard(null);
  const sA = guard.transition('student-a');

  appendStudyPlanConflictBackup('student-a', {
    ownerUid: 'student-a',
    savedAt: '2026-12-15T10:00:00.000Z',
    resolution: 'keep_local',
    keptPlan: makePlan('A kept'),
    discardedPlans: [makePlan('A discarded')],
  });
  // Attempted cross-user backup write into B's key must be dropped
  appendStudyPlanConflictBackup('student-b', {
    ownerUid: 'student-a',
    savedAt: '2026-12-15T10:00:00.000Z',
    resolution: 'keep_local',
    keptPlan: makePlan('A injected into B'),
    discardedPlans: [],
  });
  assert.equal(loadStudyPlanConflictBackups('student-b').length, 0);
  assert.equal(loadStudyPlanConflictBackups('student-a').length, 1);

  // Simulate logout then login as B with monotonic sync run tokens
  guard.transition(null);
  const sB = guard.transition('student-b');

  let activeSyncRun: number | null = null;
  let syncCounter = 0;

  // A starts sync run 1
  const runA = ++syncCounter;
  activeSyncRun = runA;
  // A logs out, B starts sync run 2
  const runB = ++syncCounter;
  activeSyncRun = runB;

  // A's stale finally block tries to clear activeSyncRun
  if (activeSyncRun === runA) {
    activeSyncRun = null;
  }
  assert.equal(activeSyncRun, runB);
  assert.equal(guard.isCurrent(sA.sessionId, 'student-a'), false);
  assert.equal(guard.isCurrent(sB.sessionId, 'student-b'), true);
});

test('Scenario 7: Old Firestore listener callback after switching is blocked', () => {
  let state = plannerReducer(createInitialPlannerState(), {
    type: 'HYDRATE_USER_DATA',
    uid: 'student-b',
    assignments: [makeAssignment('b1', 'student-b', 'B Original')],
    todos: [makeTodo('t-b1', 'student-b', 'B Todo')],
    studyPlan: makePlan('B Original'),
    studyPlanServerVersion: '2026-12-15T11:00:00.000Z',
    studyPlanServerExists: true,
    pomodoroStats: {
      completedSessions: 1,
      totalFocusMinutes: 25,
      lastSessionDate: '2026-12-15',
    },
    syncQueue: [],
  });

  state = plannerReducer(state, {
    type: 'REMOTE_ASSIGNMENTS_RECEIVED',
    expectedUid: 'student-a',
    assignments: [makeAssignment('a1', 'student-a', 'A Remote')],
  });
  state = plannerReducer(state, {
    type: 'REMOTE_TODOS_RECEIVED',
    expectedUid: 'student-a',
    todos: [makeTodo('t-a1', 'student-a', 'A Remote Todo')],
  });
  state = plannerReducer(state, {
    type: 'REMOTE_STUDY_PLAN_RECEIVED',
    expectedUid: 'student-a',
    plan: makePlan('A Remote Plan'),
    serverVersion: '2026-12-15T12:00:00.000Z',
    serverExists: true,
    hasPendingWrites: false,
  });
  state = plannerReducer(state, {
    type: 'REMOTE_POMODORO_STATS_RECEIVED',
    expectedUid: 'student-a',
    stats: {
      completedSessions: 99,
      totalFocusMinutes: 2475,
      lastSessionDate: '2026-12-15',
    },
  });
  state = plannerReducer(state, {
    type: 'SET_SUBSCRIPTION_ERROR',
    expectedUid: 'student-a',
    error: 'A listener error',
  });

  assert.deepEqual(
    state.assignments.map((a) => a.title),
    ['B Original']
  );
  assert.deepEqual(
    state.todos.map((t) => t.text),
    ['B Todo']
  );
  assert.equal(state.studyPlan?.summary, 'Plan B Original');
  assert.equal(state.studyPlanServerVersion, '2026-12-15T11:00:00.000Z');
  assert.equal(state.pomodoro.stats.completedSessions, 1);
  assert.equal(state.subscriptionError, null);

  // Even if expectedUid matches B, foreign records inside remote snapshots are filtered out
  state = plannerReducer(state, {
    type: 'REMOTE_ASSIGNMENTS_RECEIVED',
    expectedUid: 'student-b',
    assignments: [
      makeAssignment('b1', 'student-b', 'B Updated'),
      makeAssignment('a-foreign', 'student-a', 'Foreign'),
    ],
  });
  assert.deepEqual(
    state.assignments.map((a) => a.id),
    ['b1']
  );
});

test('Scenario 8: Old asynchronous study-plan / chat response completing after switching is ignored', async () => {
  const guard = createSessionGuard(null);
  const sA = guard.transition('student-a');

  let state = plannerReducer(createInitialPlannerState(), {
    type: 'HYDRATE_USER_DATA',
    uid: 'student-a',
    assignments: [],
    todos: [],
    studyPlan: makePlan('A Initial'),
    pomodoroStats: {
      completedSessions: 0,
      totalFocusMinutes: 0,
      lastSessionDate: '',
    },
    syncQueue: [],
  });

  // Start async study plan generation for A
  const delayedPlanForA = new Promise<StudyPlanResponse>((resolve) => {
    setTimeout(() => resolve(makePlan('A Delayed Response')), 5);
  });

  // Switch to B before promise resolves
  guard.transition('student-b');
  state = plannerReducer(createInitialPlannerState(), {
    type: 'HYDRATE_USER_DATA',
    uid: 'student-b',
    assignments: [],
    todos: [],
    studyPlan: makePlan('B Current'),
    pomodoroStats: {
      completedSessions: 0,
      totalFocusMinutes: 0,
      lastSessionDate: '',
    },
    syncQueue: [],
  });

  const resolvedPlan = await delayedPlanForA;
  assert.equal(guard.isCurrent(sA.sessionId, 'student-a'), false);

  // Even if caller dispatched without checking guard, reducer blocks mismatched expectedUid
  state = plannerReducer(state, {
    type: 'STUDY_PLAN_SAVED',
    expectedUid: 'student-a',
    plan: resolvedPlan,
    queuedAt: '2026-12-15T10:05:00.000Z',
  });

  assert.equal(state.studyPlan?.summary, 'Plan B Current');
  assert.equal(state.syncQueue.length, 0);
});

test('Scenario 9: Old offline queue operation cannot execute, coalesce, or reconcile under B', () => {
  const opFromA: PendingSyncOperation = {
    key: assignmentOpKey('shared-id'),
    ownerUid: 'student-a',
    kind: 'assignment_upsert',
    assignment: makeAssignment('shared-id', 'student-a', 'A Item'),
    isNew: true,
    queuedAt: '2026-12-15T10:00:00.000Z',
  };
  const opFromB: PendingSyncOperation = {
    key: assignmentOpKey('shared-id'),
    ownerUid: 'student-b',
    kind: 'assignment_upsert',
    assignment: makeAssignment('shared-id', 'student-b', 'B Item'),
    isNew: true,
    queuedAt: '2026-12-15T10:01:00.000Z',
  };
  const mismatchedEntityOp: PendingSyncOperation = {
    key: todoOpKey('t-mixed'),
    ownerUid: 'student-b',
    kind: 'todo_upsert',
    todo: makeTodo('t-mixed', 'student-a', 'A Todo with B ownerUid'),
    isNew: true,
    queuedAt: '2026-12-15T10:01:00.000Z',
  };

  // Runtime ownership rejects A's op and mismatched entity op under B
  assert.equal(isOperationOwnedByUid(opFromA, 'student-b'), false);
  assert.equal(isOperationOwnedByUid(mismatchedEntityOp, 'student-b'), false);

  // Coalescing refuses to merge different owners
  const coalesced = enqueueSyncOperation([opFromA], opFromB);
  assert.equal(coalesced.length, 1);
  assert.equal(coalesced[0]?.ownerUid, 'student-a');

  // Reconcile under B ignores A's queued ops and foreign remote records
  const reconciledAssignments = reconcileAssignmentsWithQueue(
    [makeAssignment('a-remote', 'student-a'), makeAssignment('b1', 'student-b')],
    [opFromA],
    'student-b'
  );
  assert.deepEqual(
    reconciledAssignments.map((a) => a.id),
    ['b1']
  );

  const reconciledTodos = reconcileTodosWithQueue(
    [makeTodo('t-a', 'student-a'), makeTodo('t-b', 'student-b')],
    [mismatchedEntityOp],
    'student-b'
  );
  assert.deepEqual(
    reconciledTodos.map((t) => t.id),
    ['t-b']
  );

  // Partitioning quarantines foreign ops without deleting them
  const partitioned = filterOwnedQueue([opFromA, opFromB, mismatchedEntityOp], 'student-b');
  assert.equal(partitioned.owned.length, 1);
  assert.equal(partitioned.owned[0]?.ownerUid, 'student-b');
  assert.equal(partitioned.quarantined.length, 2);
});

test('Scenario 10: Failed sync retry and sync lifecycle actions from A do not affect B', () => {
  const opB: PendingSyncOperation = {
    key: assignmentOpKey('b1'),
    ownerUid: 'student-b',
    kind: 'assignment_upsert',
    assignment: makeAssignment('b1', 'student-b'),
    isNew: true,
    queuedAt: '2026-12-15T10:00:00.000Z',
    failedError: 'Network unavailable',
  };

  let state = plannerReducer(createInitialPlannerState(), {
    type: 'HYDRATE_USER_DATA',
    uid: 'student-b',
    assignments: [makeAssignment('b1', 'student-b')],
    todos: [],
    studyPlan: null,
    pomodoroStats: {
      completedSessions: 0,
      totalFocusMinutes: 0,
      lastSessionDate: '',
    },
    syncQueue: [opB],
  });

  state = plannerReducer(state, { type: 'SYNC_STARTED', expectedUid: 'student-a' });
  assert.equal(state.isSyncing, false);

  state = plannerReducer(state, {
    type: 'SYNC_OP_SUCCEEDED',
    expectedUid: 'student-a',
    key: assignmentOpKey('b1'),
  });
  assert.equal(state.syncQueue.length, 1);

  state = plannerReducer(state, {
    type: 'SYNC_OP_FAILED',
    expectedUid: 'student-a',
    key: assignmentOpKey('b1'),
    error: 'A error',
  });
  assert.equal(state.syncQueue[0]?.failedError, 'Network unavailable');

  state = plannerReducer(state, {
    type: 'SYNC_RETRY_REQUESTED',
    expectedUid: 'student-a',
  });
  assert.equal(state.syncQueue[0]?.failedError, 'Network unavailable');

  // Matching UID retry clears error cleanly
  state = plannerReducer(state, {
    type: 'SYNC_RETRY_REQUESTED',
    expectedUid: 'student-b',
  });
  assert.equal(state.syncQueue[0]?.failedError, undefined);
});

test('Scenario 11: Study Plan conflict resolution cannot cross user boundaries', () => {
  const conflictOpA: Extract<PendingSyncOperation, { kind: 'study_plan_save' }> = {
    key: STUDY_PLAN_OP_KEY,
    ownerUid: 'student-a',
    kind: 'study_plan_save',
    plan: makePlan('A Local'),
    queuedAt: '2026-12-15T10:00:00.000Z',
    conflict: {
      ownerUid: 'student-a',
      reason: 'version-mismatch',
      message: 'Cloud version is newer',
      serverPlan: makePlan('A Cloud'),
      serverVersion: '2026-12-15T11:00:00.000Z',
      baseServerVersion: '2026-12-15T09:00:00.000Z',
      detectedAt: '2026-12-15T11:00:05.000Z',
    },
  };

  // B cannot resolve A's conflict
  const blocked = resolveStudyPlanConflictInQueue(
    [conflictOpA],
    'keep_local',
    '2026-12-15T11:01:00.000Z',
    'student-b'
  );
  assert.equal(blocked.resolved, false);
  assert.equal(blocked.queue[0]?.ownerUid, 'student-a');

  // markOperationConflict refuses mismatched owner conflict metadata
  const unchanged = markOperationConflict([conflictOpA], STUDY_PLAN_OP_KEY, {
    ownerUid: 'student-b',
    reason: 'version-mismatch',
    message: 'Foreign conflict',
    serverPlan: makePlan('B Cloud'),
    serverVersion: '2026-12-15T12:00:00.000Z',
    baseServerVersion: '2026-12-15T09:00:00.000Z',
    detectedAt: '2026-12-15T12:00:05.000Z',
  });
  assert.equal(
    unchanged[0]?.kind === 'study_plan_save'
      ? unchanged[0].conflict?.ownerUid
      : undefined,
    'student-a'
  );

  // Reducer blocks A's conflict resolution action when activeUid is B
  let stateB = plannerReducer(createInitialPlannerState(), {
    type: 'HYDRATE_USER_DATA',
    uid: 'student-b',
    assignments: [],
    todos: [],
    studyPlan: makePlan('B Plan'),
    pomodoroStats: {
      completedSessions: 0,
      totalFocusMinutes: 0,
      lastSessionDate: '',
    },
    syncQueue: [
      {
        ...conflictOpA,
        ownerUid: 'student-b',
        plan: makePlan('B Local'),
        conflict: {
          ...conflictOpA.conflict!,
          ownerUid: 'student-b',
          serverPlan: makePlan('B Cloud'),
        },
      },
    ],
  });
  stateB = plannerReducer(stateB, {
    type: 'STUDY_PLAN_CONFLICT_RESOLVED',
    expectedUid: 'student-a',
    resolution: 'keep_server',
    resolvedAt: '2026-12-15T11:02:00.000Z',
  });
  assert.equal(stateB.studyPlan?.summary, 'Plan B Plan');

  // A resolving A's own conflict preserves ownerUid on the re-queued op
  const resolvedA = resolveStudyPlanConflictInQueue(
    [conflictOpA],
    'keep_local',
    '2026-12-15T11:03:00.000Z',
    'student-a'
  );
  assert.equal(resolvedA.resolved, true);
  assert.equal(resolvedA.queue[0]?.ownerUid, 'student-a');
});

test('Scenario 12: Browser refresh hydrates legacy queue entries without ownerUid safely under owning UID', () => {
  const legacyPlanOp: PendingSyncOperation = {
    key: STUDY_PLAN_OP_KEY,
    kind: 'study_plan_save',
    plan: makePlan('Legacy A'),
    queuedAt: '2026-12-14T10:00:00.000Z',
    baseServerVersion: null,
    basePlanExists: false,
  };
  const foreignOp: PendingSyncOperation = {
    key: assignmentOpKey('b-foreign'),
    ownerUid: 'student-b',
    kind: 'assignment_upsert',
    assignment: makeAssignment('b-foreign', 'student-b'),
    isNew: true,
    queuedAt: '2026-12-14T10:00:00.000Z',
  };

  saveSyncQueue('student-a', [legacyPlanOp, foreignOp]);

  // Simulate refresh reading raw JSON from student-a's scoped key
  const reloadedRaw = loadSyncQueue('student-a');
  const { owned, quarantined } = filterOwnedQueue(reloadedRaw, 'student-a', {
    allowLegacyMissingOwner: true,
  });

  assert.equal(owned.length, 1);
  assert.equal(owned[0]?.ownerUid, 'student-a');
  assert.equal(quarantined.length, 1);
  assert.equal(quarantined[0]?.ownerUid, 'student-b');

  // Persisting merged owned + quarantined preserves foreign entry without executing it
  saveSyncQueue('student-a', [...owned, ...quarantined]);
  assert.equal(loadSyncQueue('student-a').length, 2);

  // Runtime check (allowLegacyMissingOwner: false) strictly rejects unstamped legacy op
  assert.equal(isOperationOwnedByUid(legacyPlanOp, 'student-a'), false);
  assert.equal(isOperationOwnedByUid(stampOperationOwner(legacyPlanOp, 'student-a'), 'student-a'), true);
});

test('Scenario 13: Cross-tab auth messages validate payloads and detect mismatched tabs', () => {
  assert.equal(parseCrossTabAuthMessage(null), null);
  assert.equal(parseCrossTabAuthMessage({ type: 'other', uid: 'student-a' }), null);
  assert.equal(parseCrossTabAuthMessage({ type: 'auth-changed', uid: 123 }), null);

  const signInB = parseCrossTabAuthMessage({
    type: 'auth-changed',
    uid: 'student-b',
    at: 1700000000000,
  });
  assert.deepEqual(signInB, {
    type: 'auth-changed',
    uid: 'student-b',
    at: 1700000000000,
  });

  const signOut = parseCrossTabAuthMessage({
    type: 'auth-changed',
    uid: '',
    at: 1700000000001,
  });
  assert.equal(signOut?.uid, null);

  // Tab 1 has A active; Tab 2 switches to B or signs out
  assert.equal(isCrossTabUidMismatch('student-a', 'student-b'), true);
  assert.equal(isCrossTabUidMismatch('student-a', null), true);
  assert.equal(isCrossTabUidMismatch('student-a', 'student-a'), false);
  assert.equal(isCrossTabUidMismatch(null, null), false);
});

test('Scenario 14: Logout while a request is pending aborts and invalidates commit path', async () => {
  const guard = createSessionGuard(null);
  const sA = guard.transition('student-a');
  const controller = new AbortController();

  let committed = false;
  const pending = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => resolve('A response'), 10);
    controller.signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    });
  }).then((value) => {
    if (guard.isCurrent(sA.sessionId, 'student-a') && !controller.signal.aborted) {
      committed = true;
    }
    return value;
  });

  // Logout happens while request is in flight
  guard.transition(null);
  controller.abort();

  await assert.rejects(() => pending, { name: 'AbortError' });
  assert.equal(committed, false);
  assert.equal(guard.current().uid, null);
});

test('Scenario 15: Null auth during initialization never reads or writes guest storage keys', () => {
  assert.deepEqual(loadChatHistory(null), []);
  assert.deepEqual(loadChatHistory(undefined), []);
  assert.deepEqual(loadChatHistory(''), []);

  saveChatHistory(null, [makeChat('g1', 'Should not persist')]);
  saveChatHistory('', [makeChat('g2', 'Should not persist')]);
  saveLocalAssignments('', [makeAssignment('x1', '')]);
  saveLocalTodos('', [makeTodo('t-x1', '')]);
  savePomodoroStats('', {
    completedSessions: 2,
    totalFocusMinutes: 50,
    lastSessionDate: '2026-12-15',
  });

  assert.equal(mockStorage.getItem('sat_chat_v1_guest'), null);
  assert.deepEqual(mockStorage.keys(), []);
  assert.deepEqual(filterOwnedAssignments([makeAssignment('a1', 'student-a')], ''), []);
  assert.deepEqual(filterOwnedTodos([makeTodo('t1', 'student-a')], ''), []);
});

test('Scenario 16: Empty, null, undefined, or whitespace UID reads return safe defaults without creating keys', () => {
  const invalidUids = ['', '   ', null, undefined];

  for (const badUid of invalidUids) {
    // 1. loadLocalStudyPlan
    assert.equal(loadLocalStudyPlan(badUid), null);
    // 2. loadStudyPlanMeta
    assert.deepEqual(loadStudyPlanMeta(badUid), {
      serverVersion: null,
      serverExists: undefined,
    });
    // 3. loadSyncQueue
    assert.deepEqual(loadSyncQueue(badUid), []);
    // 4. getNotifiedMap
    assert.deepEqual(getNotifiedMap(badUid), {});
    // 5. loadPomodoroStats
    assert.deepEqual(loadPomodoroStats(badUid), {
      completedSessions: 0,
      totalFocusMinutes: 0,
      lastSessionDate: '',
    });
    // 6. loadLocalAssignments
    assert.deepEqual(loadLocalAssignments(badUid), []);
    // 7. loadLocalTodos
    assert.deepEqual(loadLocalTodos(badUid), []);
    // 8. loadStudyPlanConflictBackups
    assert.deepEqual(loadStudyPlanConflictBackups(badUid), []);
    // 9. loadChatHistory
    assert.deepEqual(loadChatHistory(badUid), []);
    // 10. createSampleAssignments
    assert.deepEqual(createSampleAssignments(badUid), []);
  }

  // Verify that no keys were created in localStorage
  assert.deepEqual(mockStorage.keys(), []);
});

test('Scenario 17: Empty, null, undefined, or whitespace UID writes perform no storage writes', () => {
  const invalidUids = ['', '   ', null, undefined];
  const samplePlan = makePlan('Unsaved');
  const sampleOp: PendingSyncOperation = {
    key: assignmentOpKey('x1'),
    kind: 'assignment_upsert',
    assignment: makeAssignment('x1', 'x'),
    isNew: true,
    queuedAt: '2026-12-16T00:00:00.000Z',
  };

  for (const badUid of invalidUids) {
    saveLocalStudyPlan(badUid, samplePlan);
    saveLocalStudyPlan(badUid, null);
    saveStudyPlanMeta(badUid, { serverVersion: '123', serverExists: true });
    saveSyncQueue(badUid, [sampleOp]);
    markAssignmentNotified(badUid, 'assign-1');
    savePomodoroStats(badUid, {
      completedSessions: 10,
      totalFocusMinutes: 250,
      lastSessionDate: '2026-12-16',
    });
    saveLocalAssignments(badUid, [makeAssignment('a1', 'x')]);
    saveLocalTodos(badUid, [makeTodo('t1', 'x')]);
    saveChatHistory(badUid, [makeChat('m1', 'hi')]);
    appendStudyPlanConflictBackup(badUid, {
      savedAt: '2026-12-16T00:00:00.000Z',
      resolution: 'keep_local',
      keptPlan: samplePlan,
      discardedPlans: [],
    });
  }

  // Verify zero writes were performed and no keys exist
  assert.deepEqual(mockStorage.keys(), []);
  assert.equal(mockStorage.getItem('sat_study_plan_v1_'), null);
  assert.equal(mockStorage.getItem('sat_study_plan_meta_v1_'), null);
  assert.equal(mockStorage.getItem('sat_sync_queue_v1_'), null);
  assert.equal(mockStorage.getItem('sat_notified_v1_'), null);
  assert.equal(mockStorage.getItem('sat_pomodoro_v1_'), null);
  assert.equal(mockStorage.getItem('sat_assignments_v1_'), null);
  assert.equal(mockStorage.getItem('sat_todos_v1_'), null);
  assert.equal(mockStorage.getItem('sat_chat_v1_'), null);
  assert.equal(mockStorage.getItem('sat_study_plan_backup_v1_'), null);
});

test('Scenario 18: Student A and Student B storage read/write isolation across all helpers', () => {
  const uidA = 'student-alpha';
  const uidB = 'student-beta';

  const planA = makePlan('Alpha Plan');
  const planB = makePlan('Beta Plan');
  const metaA = { serverVersion: 'alpha-v1', serverExists: true };
  const metaB = { serverVersion: 'beta-v1', serverExists: true };
  const queueA: PendingSyncOperation[] = [
    {
      key: assignmentOpKey('alpha-1'),
      ownerUid: uidA,
      kind: 'assignment_upsert',
      assignment: makeAssignment('alpha-1', uidA),
      isNew: true,
      queuedAt: '2026-12-16T01:00:00.000Z',
    },
  ];
  const queueB: PendingSyncOperation[] = [
    {
      key: assignmentOpKey('beta-1'),
      ownerUid: uidB,
      kind: 'assignment_upsert',
      assignment: makeAssignment('beta-1', uidB),
      isNew: true,
      queuedAt: '2026-12-16T02:00:00.000Z',
    },
  ];
  const pomodoroA = {
    completedSessions: 7,
    totalFocusMinutes: 175,
    lastSessionDate: '2026-12-16',
  };
  const pomodoroB = {
    completedSessions: 2,
    totalFocusMinutes: 50,
    lastSessionDate: '2026-12-16',
  };

  // Write Student A data
  saveLocalStudyPlan(uidA, planA);
  saveStudyPlanMeta(uidA, metaA);
  saveSyncQueue(uidA, queueA);
  markAssignmentNotified(uidA, 'alpha-assign-1');
  savePomodoroStats(uidA, pomodoroA);
  saveLocalAssignments(uidA, [makeAssignment('alpha-1', uidA)]);
  saveLocalTodos(uidA, [makeTodo('todo-alpha', uidA)]);
  saveChatHistory(uidA, [makeChat('chat-alpha', 'Alpha private note')]);

  // Write Student B data
  saveLocalStudyPlan(uidB, planB);
  saveStudyPlanMeta(uidB, metaB);
  saveSyncQueue(uidB, queueB);
  markAssignmentNotified(uidB, 'beta-assign-1');
  savePomodoroStats(uidB, pomodoroB);
  saveLocalAssignments(uidB, [makeAssignment('beta-1', uidB)]);
  saveLocalTodos(uidB, [makeTodo('todo-beta', uidB)]);
  saveChatHistory(uidB, [makeChat('chat-beta', 'Beta private note')]);

  // Assert Student A reads return ONLY Student A's data
  assert.equal(loadLocalStudyPlan(uidA)?.summary, 'Plan Alpha Plan');
  assert.deepEqual(loadStudyPlanMeta(uidA), metaA);
  assert.equal(loadSyncQueue(uidA)[0]?.key, assignmentOpKey('alpha-1'));
  assert.ok(getNotifiedMap(uidA)['alpha-assign-1']);
  assert.equal(getNotifiedMap(uidA)['beta-assign-1'], undefined);
  assert.deepEqual(loadPomodoroStats(uidA), pomodoroA);
  assert.equal(loadLocalAssignments(uidA)[0]?.id, 'alpha-1');
  assert.equal(loadLocalTodos(uidA)[0]?.id, 'todo-alpha');
  assert.equal(loadChatHistory(uidA)[0]?.text, 'Alpha private note');

  // Assert Student B reads return ONLY Student B's data
  assert.equal(loadLocalStudyPlan(uidB)?.summary, 'Plan Beta Plan');
  assert.deepEqual(loadStudyPlanMeta(uidB), metaB);
  assert.equal(loadSyncQueue(uidB)[0]?.key, assignmentOpKey('beta-1'));
  assert.ok(getNotifiedMap(uidB)['beta-assign-1']);
  assert.equal(getNotifiedMap(uidB)['alpha-assign-1'], undefined);
  assert.deepEqual(loadPomodoroStats(uidB), pomodoroB);
  assert.equal(loadLocalAssignments(uidB)[0]?.id, 'beta-1');
  assert.equal(loadLocalTodos(uidB)[0]?.id, 'todo-beta');
  assert.equal(loadChatHistory(uidB)[0]?.text, 'Beta private note');

  // Verify exact key names in localStorage
  const expectedKeys = [
    `sat_study_plan_v1_${uidA}`,
    `sat_study_plan_meta_v1_${uidA}`,
    `sat_sync_queue_v1_${uidA}`,
    `sat_notified_v1_${uidA}`,
    `sat_pomodoro_v1_${uidA}`,
    `sat_assignments_v1_${uidA}`,
    `sat_todos_v1_${uidA}`,
    `sat_chat_v1_${uidA}`,
    `sat_study_plan_v1_${uidB}`,
    `sat_study_plan_meta_v1_${uidB}`,
    `sat_sync_queue_v1_${uidB}`,
    `sat_notified_v1_${uidB}`,
    `sat_pomodoro_v1_${uidB}`,
    `sat_assignments_v1_${uidB}`,
    `sat_todos_v1_${uidB}`,
    `sat_chat_v1_${uidB}`,
  ];
  for (const k of expectedKeys) {
    assert.ok(mockStorage.getItem(k) !== null, `Expected key ${k} to exist`);
  }
  // Verify no shared or guest keys were created
  assert.equal(mockStorage.getItem('sat_study_plan_v1_'), null);
  assert.equal(mockStorage.getItem('sat_sync_queue_v1_'), null);
  assert.equal(mockStorage.getItem('sat_notified_v1_'), null);
  assert.equal(mockStorage.getItem('sat_pomodoro_v1_'), null);
});

test('Scenario 19: cleanStorageUid trims whitespace and rejects non-string or blank values', () => {
  assert.equal(cleanStorageUid('student_123'), 'student_123');
  assert.equal(cleanStorageUid('   student_456   '), 'student_456');
  assert.equal(cleanStorageUid(''), null);
  assert.equal(cleanStorageUid('   '), null);
  assert.equal(cleanStorageUid('\t\n'), null);
  assert.equal(cleanStorageUid(null), null);
  assert.equal(cleanStorageUid(undefined), null);
  assert.equal(cleanStorageUid(123), null);
  assert.equal(cleanStorageUid({}), null);
  assert.equal(cleanStorageUid(false), null);
});

