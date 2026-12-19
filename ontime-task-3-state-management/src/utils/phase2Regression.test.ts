import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  handleFirestoreError,
  OperationType,
  isLegacyStudyPlanExceedingLimits,
  sanitizeStudyPlanForFirestore,
} from '../firebase';
import {
  STUDY_PLAN_OP_KEY,
  clearOperationErrors,
  enqueueSyncOperation,
  getSyncStatusSummary,
  isConflictOperation,
  isRetryableNetworkError,
  markOperationConflict,
  markOperationFailed,
  resolveStudyPlanConflictInQueue,
  todoOpKey,
} from './syncQueue';
import {
  StudyPlanConflictError,
  evaluateStudyPlanWrite,
  extractServerVersion,
  isStudyPlanConflictError,
} from './studyPlanConcurrency';
import {
  createInitialPlannerState,
  plannerReducer,
} from '../context/plannerReducer';
import {
  parseStudyPlanApiResponse,
  validateReceivedStudyPlan,
} from '../components/StudyPlanView';
import {
  StudyPlanValidationError,
  classifyGeminiError,
  createApp,
  extractBearerToken,
  redactPotentialSecrets,
  normalizeGeneratedStudyPlan,
  type FirebaseTokenVerifier,
  type GeminiClientLike,
} from '../../server';
import type {
  PendingSyncOperation,
  StudyPlanConflictInfo,
  StudyPlanResponse,
} from '../types';

function makePlan(label: string, dayCount = 1, tasksPerDay = 1): StudyPlanResponse {
  return {
    summary: `Plan ${label}`,
    days: Array.from({ length: dayCount }, (_, dIdx) => ({
      day: `Day ${dIdx + 1}`,
      dateLabel: `Dec ${15 + dIdx}`,
      focus: `Focus ${label} ${dIdx + 1}`,
      tasks: Array.from({ length: tasksPerDay }, (_, tIdx) => ({
        assignmentTitle: `Task ${label} ${dIdx + 1}.${tIdx + 1}`,
        subject: 'Math',
        duration: '45 min',
        tip: 'Review notes first',
      })),
    })),
  };
}

function ts(seconds: number, nanoseconds = 0) {
  return { seconds, nanoseconds };
}

/* -------------------------------------------------------------------------- */
/*  Existing Phase 2 baseline regression tests                                */
/* -------------------------------------------------------------------------- */

test('handleFirestoreError preserves original Firebase error code on thrown error object', () => {
  const original = new Error('Unavailable backend');
  (original as { code?: string }).code = 'unavailable';

  try {
    handleFirestoreError(original, OperationType.WRITE, 'users/u1/studyPlans/current');
    assert.fail('Expected error to be thrown');
  } catch (err: unknown) {
    assert.ok(err instanceof Error);
    assert.equal((err as { code?: string }).code, 'unavailable');
  }
});

test('isRetryableNetworkError correctly classifies error codes and messages', () => {
  const errUnavailable = new Error('Service unavailable');
  (errUnavailable as { code?: string }).code = 'unavailable';
  assert.equal(isRetryableNetworkError(errUnavailable), true);

  const errDeadline = new Error('Deadline exceeded');
  (errDeadline as { code?: string }).code = 'deadline-exceeded';
  assert.equal(isRetryableNetworkError(errDeadline), true);

  const errPerm = new Error('Permission denied');
  (errPerm as { code?: string }).code = 'permission-denied';
  assert.equal(isRetryableNetworkError(errPerm), false);

  const errConflict = new StudyPlanConflictError({
    reason: 'version-mismatch',
    message: 'Conflict',
    serverPlan: makePlan('Server'),
    serverVersion: '1765800002.000000000',
    baseServerVersion: '1765800001.000000000',
  });
  assert.equal(isStudyPlanConflictError(errConflict), true);
  assert.equal(isRetryableNetworkError(errConflict), false);

  assert.equal(isRetryableNetworkError(new Error('Network request failed')), true);
  assert.equal(isRetryableNetworkError(new Error('permission-denied error')), false);
});

test('Study plan sanitizer and legacy limit checks enforce 7x2 bounds correctly', () => {
  const validPlan = makePlan('Valid', 1, 1);
  assert.equal(isLegacyStudyPlanExceedingLimits(validPlan), false);

  const oversizedDaysPlan = makePlan('EightDays', 8, 1);
  assert.equal(isLegacyStudyPlanExceedingLimits(oversizedDaysPlan), true);

  const oversizedTasksPlan = makePlan('ThreeTasks', 1, 3);
  assert.equal(isLegacyStudyPlanExceedingLimits(oversizedTasksPlan), true);

  const sanitized = sanitizeStudyPlanForFirestore(oversizedTasksPlan);
  assert.equal(sanitized.days[0].tasks.length, 2);
});

/* -------------------------------------------------------------------------- */
/*  ISSUE 1 – Server-version optimistic concurrency (unit / simulation tests) */
/* -------------------------------------------------------------------------- */

test('Issue 1: older queued update versus newer server update is rejected with conflict', () => {
  const v1 = extractServerVersion(ts(1765800000, 100000000));
  const decision = evaluateStudyPlanWrite({
    serverExists: true,
    serverUpdatedAt: ts(1765800005, 500000000),
    serverPlan: makePlan('ServerV2'),
    incomingPlan: makePlan('ClientFromV1'),
    baseServerVersion: v1.token,
    basePlanExists: true,
  });

  assert.equal(decision.action, 'conflict');
  if (decision.action === 'conflict') {
    assert.equal(decision.reason, 'version-mismatch');
    assert.equal(decision.serverPlan?.summary, 'Plan ServerV2');
    assert.equal(decision.serverVersion, '1765800005.500000000');
    assert.equal(decision.baseServerVersion, '1765800000.100000000');
  }
});

test('Issue 1: update matching current server version succeeds regardless of client clock skew', () => {
  const serverTs = ts(1765800000, 123456789);
  const v1 = extractServerVersion(serverTs);

  // Even when a device's clock is 24h behind or 24h ahead, only the server token is evaluated.
  const stateBehind = plannerReducer(createInitialPlannerState('unsupported'), {
    type: 'REMOTE_STUDY_PLAN_RECEIVED',
    plan: makePlan('ServerV1'),
    serverVersion: v1.token,
    serverExists: true,
    hasPendingWrites: false,
  });
  const afterSkewedSave = plannerReducer(stateBehind, {
    type: 'STUDY_PLAN_SAVED',
    plan: makePlan('ClientEdit'),
    queuedAt: '2020-01-01T00:00:00.000Z', // wildly behind clock
  });
  const op = afterSkewedSave.syncQueue.find((item) => item.key === STUDY_PLAN_OP_KEY);
  assert.ok(op && op.kind === 'study_plan_save');
  assert.equal(op.baseServerVersion, '1765800000.123456789');

  const allowedDecision = evaluateStudyPlanWrite({
    serverExists: true,
    serverUpdatedAt: serverTs,
    serverPlan: makePlan('ServerV1'),
    incomingPlan: op.plan,
    baseServerVersion: op.baseServerVersion,
    basePlanExists: op.basePlanExists,
  });
  assert.equal(allowedDecision.action, 'update');

  // Conversely, a client clock 24h in the FUTURE cannot bypass a stale server version!
  const futureClockState = plannerReducer(stateBehind, {
    type: 'STUDY_PLAN_SAVED',
    plan: makePlan('StaleFutureClock'),
    queuedAt: '2099-12-31T23:59:59.000Z', // wildly ahead clock
  });
  const futureOp = futureClockState.syncQueue.find(
    (item) => item.key === STUDY_PLAN_OP_KEY
  );
  assert.ok(futureOp && futureOp.kind === 'study_plan_save');
  const blockedDecision = evaluateStudyPlanWrite({
    serverExists: true,
    serverUpdatedAt: ts(1765800001, 0), // server advanced by 1s since baseline
    serverPlan: makePlan('NewerServer'),
    incomingPlan: futureOp.plan,
    baseServerVersion: futureOp.baseServerVersion,
    basePlanExists: futureOp.basePlanExists,
  });
  assert.equal(blockedDecision.action, 'conflict');
  if (blockedDecision.action === 'conflict') {
    assert.equal(blockedDecision.reason, 'version-mismatch');
  }
});

test('Issue 1: missing and invalid server timestamps safely produce conflicts unless explicitly resolved', () => {
  const missingResult = evaluateStudyPlanWrite({
    serverExists: true,
    serverUpdatedAt: undefined,
    serverPlan: makePlan('LegacyMissing'),
    incomingPlan: makePlan('Incoming'),
    baseServerVersion: '1765800000.000000000',
    basePlanExists: true,
  });
  assert.equal(missingResult.action, 'conflict');
  if (missingResult.action === 'conflict') {
    assert.equal(missingResult.reason, 'missing-server-timestamp');
  }

  for (const badTs of ['not-a-date', 123456, { seconds: -1, nanoseconds: 0 }, { seconds: 10, nanoseconds: 2_000_000_000 }, { toDate: () => { throw new Error('boom'); } }]) {
    const invalidResult = evaluateStudyPlanWrite({
      serverExists: true,
      serverUpdatedAt: badTs,
      serverPlan: makePlan('LegacyInvalid'),
      incomingPlan: makePlan('Incoming'),
      baseServerVersion: '1765800000.000000000',
      basePlanExists: true,
    });
    assert.equal(invalidResult.action, 'conflict');
    if (invalidResult.action === 'conflict') {
      assert.equal(invalidResult.reason, 'invalid-server-timestamp');
    }
  }

  // Explicit user confirmation for a legacy missing-timestamp conflict permits update
  // ONLY when the exact reviewed cloud snapshot matches the current cloud document.
  const reviewedLegacyPlan = makePlan('LegacyMissing');
  const explicitResult = evaluateStudyPlanWrite({
    serverExists: true,
    serverUpdatedAt: null,
    serverPlan: reviewedLegacyPlan,
    incomingPlan: makePlan('UserConfirmed'),
    baseServerVersion: null,
    basePlanExists: true,
    allowLegacyTimestampOverwrite: true,
    expectedLegacyServerPlan: reviewedLegacyPlan,
  });
  assert.equal(explicitResult.action, 'update');

  // Without expectedLegacyServerPlan, allowLegacyTimestampOverwrite MUST NOT bypass content check.
  const bypassedAttempt = evaluateStudyPlanWrite({
    serverExists: true,
    serverUpdatedAt: null,
    serverPlan: reviewedLegacyPlan,
    incomingPlan: makePlan('UserConfirmed'),
    baseServerVersion: null,
    basePlanExists: true,
    allowLegacyTimestampOverwrite: true,
  });
  assert.equal(bypassedAttempt.action, 'conflict');
});

test('Issue 1 (legacy race): Keep my version verifies reviewed cloud snapshot, rejects post-review edits, handles deletion & valid timestamp upgrades, and survives refresh', () => {
  const reviewedMissingPlan = makePlan('CloudLegacyMissing');
  const reviewedInvalidPlan = makePlan('CloudLegacyInvalid');
  const localPlan = makePlan('LocalConfirmed');
  const otherDevicePlan = makePlan('OtherDeviceEdit');

  // 1) Legacy doc with missing updatedAt -> conflict preserves exact cloud snapshot
  const initialMissingConflict = evaluateStudyPlanWrite({
    serverExists: true,
    serverUpdatedAt: undefined,
    serverPlan: reviewedMissingPlan,
    incomingPlan: localPlan,
    baseServerVersion: null,
    basePlanExists: true,
  });
  assert.equal(initialMissingConflict.action, 'conflict');
  if (initialMissingConflict.action !== 'conflict') assert.fail('Expected conflict');
  assert.equal(initialMissingConflict.reason, 'missing-server-timestamp');
  assert.equal(initialMissingConflict.serverPlan?.summary, reviewedMissingPlan.summary);

  // User chooses "Keep my version" -> queue stores reviewed snapshot alongside flag
  let missingQueue = markOperationConflict(
    [
      {
        key: STUDY_PLAN_OP_KEY,
        kind: 'study_plan_save',
        plan: localPlan,
        queuedAt: '2026-12-15T12:00:00.000Z',
        baseServerVersion: null,
        basePlanExists: true,
      },
    ],
    STUDY_PLAN_OP_KEY,
    {
      reason: initialMissingConflict.reason,
      message: initialMissingConflict.message,
      detectedAt: '2026-12-15T12:00:00.000Z',
      serverPlan: initialMissingConflict.serverPlan,
      serverVersion: initialMissingConflict.serverVersion,
      baseServerVersion: initialMissingConflict.baseServerVersion,
    }
  );
  const resolvedMissing = resolveStudyPlanConflictInQueue(
    missingQueue,
    'keep_local',
    '2026-12-15T12:05:00.000Z'
  );
  assert.equal(resolvedMissing.resolved, true);
  assert.deepEqual(resolvedMissing.discardedPlans, [reviewedMissingPlan]);
  const resolvedMissingOp = resolvedMissing.queue[0];
  assert.ok(resolvedMissingOp && resolvedMissingOp.kind === 'study_plan_save');
  assert.equal(resolvedMissingOp.allowLegacyTimestampOverwrite, true);
  assert.deepEqual(resolvedMissingOp.expectedLegacyServerPlan, reviewedMissingPlan);

  // 2) Refresh survival: round-trip through JSON serialization preserves expectedLegacyServerPlan
  const afterRefreshQueue: PendingSyncOperation[] = JSON.parse(
    JSON.stringify(resolvedMissing.queue)
  );
  const hydrated = plannerReducer(createInitialPlannerState('unsupported'), {
    type: 'HYDRATE_USER_DATA',
    assignments: [],
    todos: [],
    studyPlan: localPlan,
    studyPlanServerVersion: null,
    studyPlanServerExists: true,
    pomodoroStats: { completedSessions: 0, totalFocusMinutes: 0, lastSessionDate: '' },
    syncQueue: afterRefreshQueue,
  });
  const hydratedOp = hydrated.syncQueue[0];
  assert.ok(hydratedOp && hydratedOp.kind === 'study_plan_save');
  assert.deepEqual(hydratedOp.expectedLegacyServerPlan, reviewedMissingPlan);

  // 3) Cloud content unchanged -> save succeeds
  const unchangedCommit = evaluateStudyPlanWrite({
    serverExists: true,
    serverUpdatedAt: undefined,
    serverPlan: reviewedMissingPlan,
    incomingPlan: hydratedOp.plan,
    baseServerVersion: hydratedOp.baseServerVersion,
    basePlanExists: hydratedOp.basePlanExists,
    allowLegacyTimestampOverwrite: hydratedOp.allowLegacyTimestampOverwrite,
    expectedLegacyServerPlan: hydratedOp.expectedLegacyServerPlan,
  });
  assert.equal(unchangedCommit.action, 'update');

  // 4) Cloud content changed after review -> rejected with new conflict preserving BOTH versions
  const changedAfterReview = evaluateStudyPlanWrite({
    serverExists: true,
    serverUpdatedAt: undefined,
    serverPlan: otherDevicePlan,
    incomingPlan: hydratedOp.plan,
    baseServerVersion: hydratedOp.baseServerVersion,
    basePlanExists: hydratedOp.basePlanExists,
    allowLegacyTimestampOverwrite: hydratedOp.allowLegacyTimestampOverwrite,
    expectedLegacyServerPlan: hydratedOp.expectedLegacyServerPlan,
  });
  assert.equal(changedAfterReview.action, 'conflict');
  if (changedAfterReview.action === 'conflict') {
    assert.equal(changedAfterReview.reason, 'missing-server-timestamp');
    assert.equal(changedAfterReview.serverPlan?.summary, otherDevicePlan.summary);
  }

  // 5) Legacy doc with invalid updatedAt changed after review -> rejected
  const invalidChanged = evaluateStudyPlanWrite({
    serverExists: true,
    serverUpdatedAt: 'corrupted-ts',
    serverPlan: otherDevicePlan,
    incomingPlan: localPlan,
    baseServerVersion: null,
    basePlanExists: true,
    allowLegacyTimestampOverwrite: true,
    expectedLegacyServerPlan: reviewedInvalidPlan,
  });
  assert.equal(invalidChanged.action, 'conflict');
  if (invalidChanged.action === 'conflict') {
    assert.equal(invalidChanged.reason, 'invalid-server-timestamp');
    assert.equal(invalidChanged.serverPlan?.summary, otherDevicePlan.summary);
  }

  // 6) Legacy doc upgraded to a valid server timestamp after review -> rejected as version-mismatch
  const upgradedToValidTs = evaluateStudyPlanWrite({
    serverExists: true,
    serverUpdatedAt: ts(1765800099, 0),
    serverPlan: otherDevicePlan,
    incomingPlan: localPlan,
    baseServerVersion: null,
    basePlanExists: true,
    allowLegacyTimestampOverwrite: true,
    expectedLegacyServerPlan: reviewedMissingPlan,
  });
  assert.equal(upgradedToValidTs.action, 'conflict');
  if (upgradedToValidTs.action === 'conflict') {
    assert.equal(upgradedToValidTs.reason, 'version-mismatch');
    assert.equal(upgradedToValidTs.serverVersion, '1765800099.000000000');
  }

  // 7) Legacy doc deleted after review -> rejected as deleted-on-server
  const deletedAfterReview = evaluateStudyPlanWrite({
    serverExists: false,
    serverUpdatedAt: undefined,
    serverPlan: null,
    incomingPlan: localPlan,
    baseServerVersion: null,
    basePlanExists: true,
    allowLegacyTimestampOverwrite: true,
    expectedLegacyServerPlan: reviewedMissingPlan,
  });
  assert.equal(deletedAfterReview.action, 'conflict');
  if (deletedAfterReview.action === 'conflict') {
    assert.equal(deletedAfterReview.reason, 'deleted-on-server');
  }

  // 8) Simulated transaction retry: attempt 1 matches reviewed snapshot, attempt 2 sees concurrent edit
  const retryAttempts = [
    { exists: true, updatedAt: 'bad-ts' as unknown, plan: reviewedInvalidPlan },
    { exists: true, updatedAt: 'bad-ts' as unknown, plan: otherDevicePlan },
  ];
  const retryDecisions = retryAttempts.map((snap) =>
    evaluateStudyPlanWrite({
      serverExists: snap.exists,
      serverUpdatedAt: snap.updatedAt,
      serverPlan: snap.plan,
      incomingPlan: localPlan,
      baseServerVersion: null,
      basePlanExists: true,
      allowLegacyTimestampOverwrite: true,
      expectedLegacyServerPlan: reviewedInvalidPlan,
    }).action
  );
  assert.deepEqual(retryDecisions, ['update', 'conflict']);

  // 9) Follow-up local save before sync preserves expectedLegacyServerPlan during coalescing
  const coalesced = enqueueSyncOperation(resolvedMissing.queue, {
    key: STUDY_PLAN_OP_KEY,
    kind: 'study_plan_save',
    plan: makePlan('LocalConfirmedV2'),
    queuedAt: '2026-12-15T12:06:00.000Z',
    baseServerVersion: null,
    basePlanExists: true,
  });
  const coalescedOp = coalesced[0];
  assert.ok(coalescedOp && coalescedOp.kind === 'study_plan_save');
  assert.equal(coalescedOp.allowLegacyTimestampOverwrite, true);
  assert.deepEqual(coalescedOp.expectedLegacyServerPlan, reviewedMissingPlan);
});

test('Issue 1 (simulation): transaction retry re-reads and detects concurrent modification on attempt 2', () => {
  // Simulates Firestore retry loop invoking the evaluator on each attempt.
  // Note: this is a unit simulation, NOT a live Firestore or Emulator test.
  const snapshots = [
    { exists: true, updatedAt: ts(1765800000, 0), plan: makePlan('V1') }, // Attempt 1 sees V1
    { exists: true, updatedAt: ts(1765800010, 0), plan: makePlan('V2') }, // Attempt 2 after contention sees V2
  ];
  const decisions: string[] = [];

  for (const snap of snapshots) {
    const decision = evaluateStudyPlanWrite({
      serverExists: snap.exists,
      serverUpdatedAt: snap.updatedAt,
      serverPlan: snap.plan,
      incomingPlan: makePlan('ClientFromV1'),
      baseServerVersion: '1765800000.000000000',
      basePlanExists: true,
    });
    decisions.push(decision.action);
  }

  assert.deepEqual(decisions, ['update', 'conflict']);
});

/* -------------------------------------------------------------------------- */
/*  ISSUE 2 – Distinct Study Plan conflict preservation & resolution          */
/* -------------------------------------------------------------------------- */

function seedConflictState() {
  const localPlan = makePlan('LocalV1');
  const serverPlan = makePlan('ServerV2');
  const conflict: StudyPlanConflictInfo = {
    reason: 'version-mismatch',
    message: 'Study plan changed on another device.',
    detectedAt: '2026-12-15T12:00:00.000Z',
    serverPlan,
    serverVersion: '1765800010.000000000',
    baseServerVersion: '1765800000.000000000',
  };

  let state = createInitialPlannerState('unsupported');
  state = plannerReducer(state, {
    type: 'REMOTE_STUDY_PLAN_RECEIVED',
    plan: makePlan('ServerV1'),
    serverVersion: '1765800000.000000000',
    serverExists: true,
    hasPendingWrites: false,
  });
  state = plannerReducer(state, {
    type: 'STUDY_PLAN_SAVED',
    plan: localPlan,
    queuedAt: '2026-12-15T11:55:00.000Z',
  });
  state = plannerReducer(state, {
    type: 'SYNC_OP_CONFLICT',
    key: STUDY_PLAN_OP_KEY,
    conflict,
  });
  return { state, localPlan, serverPlan, conflict };
}

test('Issue 2: ordinary retry and online events preserve conflict while clearing ordinary failed ops', () => {
  let { state } = seedConflictState();

  // Add an ordinary failed todo operation alongside the conflict
  state = plannerReducer(state, {
    type: 'TODO_ADDED',
    todo: {
      id: 'todo_err',
      userId: 'u1',
      text: 'Retry me',
      completed: false,
      createdAt: '2026-12-15T12:01:00.000Z',
      updatedAt: '2026-12-15T12:01:00.000Z',
    },
    queuedAt: '2026-12-15T12:01:00.000Z',
  });
  state = plannerReducer(state, {
    type: 'SYNC_OP_FAILED',
    key: todoOpKey('todo_err'),
    error: 'Temporary failure',
  });

  // Attempting to downgrade a conflict via markOperationFailed must be a no-op
  const protectedQueue = markOperationFailed(state.syncQueue, STUDY_PLAN_OP_KEY, 'Overwrite');
  const conflictOpBefore = protectedQueue.find((op) => op.key === STUDY_PLAN_OP_KEY);
  assert.ok(conflictOpBefore && isConflictOperation(conflictOpBefore));
  assert.equal(conflictOpBefore.failedError, undefined);

  const summaryBefore = getSyncStatusSummary(state.syncQueue, false);
  assert.equal(summaryBefore.conflictCount, 1);
  assert.equal(summaryBefore.failedCount, 1);
  assert.equal(summaryBefore.lastError, 'Temporary failure');

  // Ordinary Retry Sync AND browser online event both dispatch SYNC_RETRY_REQUESTED
  state = plannerReducer(state, { type: 'SYNC_RETRY_REQUESTED' });
  const summaryAfter = getSyncStatusSummary(state.syncQueue, false);
  assert.equal(summaryAfter.failedCount, 0);
  assert.equal(summaryAfter.conflictCount, 1);
  assert.ok(summaryAfter.studyPlanConflict);

  // Direct clearOperationErrors also skips conflicts
  const afterClear = clearOperationErrors(state.syncQueue);
  assert.equal(afterClear.filter(isConflictOperation).length, 1);
});

test('Issue 2: new save while conflict exists preserves conflicting op, server plan, and new draft', () => {
  let { state, localPlan, serverPlan } = seedConflictState();
  const newerDraft = makePlan('LocalDraftV3');

  state = plannerReducer(state, {
    type: 'STUDY_PLAN_SAVED',
    plan: newerDraft,
    queuedAt: '2026-12-15T12:05:00.000Z',
  });

  const op = state.syncQueue.find((item) => item.key === STUDY_PLAN_OP_KEY);
  assert.ok(op && op.kind === 'study_plan_save');
  assert.ok(op.conflict);
  assert.equal(op.plan.summary, localPlan.summary);
  assert.equal(op.conflict.serverPlan?.summary, serverPlan.summary);
  assert.equal(op.conflict.queuedLocalPlans?.length, 1);
  assert.equal(op.conflict.queuedLocalPlans?.[0].summary, newerDraft.summary);
});

test('Issue 2: conflict persists identically across JSON serialization (page refresh)', () => {
  const { state, localPlan, serverPlan } = seedConflictState();
  const roundTrippedQueue: PendingSyncOperation[] = JSON.parse(
    JSON.stringify(state.syncQueue)
  );
  const hydrated = plannerReducer(createInitialPlannerState('unsupported'), {
    type: 'HYDRATE_USER_DATA',
    assignments: [],
    todos: [],
    studyPlan: state.studyPlan,
    studyPlanServerVersion: state.studyPlanServerVersion,
    studyPlanServerExists: state.studyPlanServerExists,
    pomodoroStats: { completedSessions: 0, totalFocusMinutes: 0, lastSessionDate: '' },
    syncQueue: roundTrippedQueue,
  });

  const summary = getSyncStatusSummary(hydrated.syncQueue, false);
  assert.equal(summary.conflictCount, 1);
  assert.equal(summary.studyPlanConflict?.serverPlan?.summary, serverPlan.summary);
  const op = hydrated.syncQueue.find((item) => item.key === STUDY_PLAN_OP_KEY);
  assert.ok(op && op.kind === 'study_plan_save');
  assert.equal(op.plan.summary, localPlan.summary);
});

test('Issue 2: explicit resolution preserves discarded version for backup and binds reviewed serverVersion', () => {
  const { state, localPlan, serverPlan } = seedConflictState();
  const newerDraft = makePlan('LocalDraftV3');
  const queueWithDraft = enqueueSyncOperation(state.syncQueue, {
    key: STUDY_PLAN_OP_KEY,
    kind: 'study_plan_save',
    plan: newerDraft,
    queuedAt: '2026-12-15T12:05:00.000Z',
    baseServerVersion: '1765800000.000000000',
    basePlanExists: true,
  });

  // Keep server: discards local + draft into discardedPlans, clears queue op
  const keepServer = resolveStudyPlanConflictInQueue(
    queueWithDraft,
    'keep_server',
    '2026-12-15T12:10:00.000Z'
  );
  assert.equal(keepServer.resolved, true);
  assert.equal(keepServer.keptPlan?.summary, serverPlan.summary);
  assert.deepEqual(
    keepServer.discardedPlans.map((p) => p.summary),
    [localPlan.summary, newerDraft.summary]
  );
  assert.equal(keepServer.queue.length, 0);

  // Keep latest local: keeps newerDraft, backs up server + original local, targets reviewed serverVersion
  const keepLatest = resolveStudyPlanConflictInQueue(
    queueWithDraft,
    'keep_latest_local',
    '2026-12-15T12:10:00.000Z'
  );
  assert.equal(keepLatest.resolved, true);
  assert.equal(keepLatest.keptPlan?.summary, newerDraft.summary);
  assert.deepEqual(
    keepLatest.discardedPlans.map((p) => p.summary),
    [serverPlan.summary, localPlan.summary]
  );
  const resolvedOp = keepLatest.queue[0];
  assert.ok(resolvedOp && resolvedOp.kind === 'study_plan_save');
  assert.equal(resolvedOp.baseServerVersion, '1765800010.000000000');
  assert.equal(resolvedOp.conflict, undefined);

  // Legacy missing-timestamp resolution sets allowLegacyTimestampOverwrite only in that case
  const legacyQueue = markOperationConflict(
    [
      {
        key: STUDY_PLAN_OP_KEY,
        kind: 'study_plan_save',
        plan: localPlan,
        queuedAt: '2026-12-15T12:00:00.000Z',
      },
    ],
    STUDY_PLAN_OP_KEY,
    {
      reason: 'missing-server-timestamp',
      message: 'Missing server timestamp',
      detectedAt: '2026-12-15T12:00:00.000Z',
      serverPlan,
      serverVersion: null,
      baseServerVersion: null,
    }
  );
  const resolvedLegacy = resolveStudyPlanConflictInQueue(
    legacyQueue,
    'keep_local',
    '2026-12-15T12:10:00.000Z'
  );
  assert.equal(
    resolvedLegacy.queue[0].kind === 'study_plan_save' &&
      resolvedLegacy.queue[0].allowLegacyTimestampOverwrite,
    true
  );
});

/* -------------------------------------------------------------------------- */
/*  ISSUE 3 & ISSUE 4 – Controlled mock server tests (NO live Gemini calls)   */
/* -------------------------------------------------------------------------- */

const MOCK_VERIFIED_HEADERS = {
  'Content-Type': 'application/json',
  Authorization: 'Bearer mock-verified-student-token',
};

const defaultMockVerifier: FirebaseTokenVerifier = async (token) => {
  if (token === 'mock-verified-student-token') {
    return {
      uid: 'verified_student_1',
      email: 'student@example.edu',
      email_verified: true,
    };
  }
  const err = new Error('Invalid token');
  (err as { code?: string }).code = 'auth/invalid-id-token';
  throw err;
};

async function withMockServer(
  mockClient: GeminiClientLike | null,
  totalTimeoutMs: number,
  fn: (baseUrl: string) => Promise<void>,
  verifyIdToken: FirebaseTokenVerifier = defaultMockVerifier
) {
  const app = createApp({
    getClient: () => mockClient,
    totalTimeoutMs,
    verifyIdToken,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const SAMPLE_PLAN_BODY = {
  studentName: 'Alex',
  currentDateIso: '2026-12-15T10:00:00.000Z',
  assignments: [
    {
      subject: 'Calculus',
      title: 'Problem Set 4',
      description: 'Section 7.2',
      dueDate: '2026-12-18',
      priority: 'high',
    },
  ],
};

test('Issue 3 (mock): successful response returns normalized 7-day plan', async () => {
  const sevenDayPlan = makePlan('Seven', 7, 2);
  const mockClient: GeminiClientLike = {
    models: {
      generateContent: async () => ({ text: JSON.stringify(sevenDayPlan) }),
    },
    chats: {
      create: () => ({ sendMessage: async () => ({ text: 'Hi!' }) }),
    },
  };

  await withMockServer(mockClient, 500, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/gemini/plan-week`, {
      method: 'POST',
      headers: MOCK_VERIFIED_HEADERS,
      body: JSON.stringify(SAMPLE_PLAN_BODY),
    });
    assert.equal(res.status, 200);
    const parsed = await parseStudyPlanApiResponse(res);
    assert.equal(parsed.days.length, 7);
    assert.equal(parsed.days[0].tasks.length, 2);
  });
});

test('Issue 3 (mock): upstream 503, 504, timeout, auth error, and internal SDK exception return safe messages without leaking secrets', async () => {
  // 1) Upstream 503
  await withMockServer(
    {
      models: {
        generateContent: async () => {
          const err = new Error('Google internal 503 detail AIzaSySECRETKEY123456789');
          (err as { status?: number }).status = 503;
          throw err;
        },
      },
      chats: { create: () => ({ sendMessage: async () => ({ text: '' }) }) },
    },
    500,
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/gemini/plan-week`, {
        method: 'POST',
        headers: MOCK_VERIFIED_HEADERS,
        body: JSON.stringify(SAMPLE_PLAN_BODY),
      });
      assert.equal(res.status, 503);
      const body = (await res.json()) as { error: string; code: string };
      assert.equal(body.code, 'upstream_unavailable');
      assert.equal(body.error.includes('AIza'), false);
      assert.equal(body.error.includes('Google internal'), false);
    }
  );

  // 2) Upstream 504
  await withMockServer(
    {
      models: {
        generateContent: async () => {
          const err = new Error('Gateway timeout upstream');
          (err as { status?: number }).status = 504;
          throw err;
        },
      },
      chats: { create: () => ({ sendMessage: async () => ({ text: '' }) }) },
    },
    500,
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/gemini/plan-week`, {
        method: 'POST',
        headers: MOCK_VERIFIED_HEADERS,
        body: JSON.stringify(SAMPLE_PLAN_BODY),
      });
      assert.equal(res.status, 504);
      const body = (await res.json()) as { error: string; code: string };
      assert.equal(body.code, 'timeout');
    }
  );

  // 3) Hard request deadline timeout triggers abortSignal and returns HTTP 504
  let signalAborted = false;
  await withMockServer(
    {
      models: {
        generateContent: (params) =>
          new Promise((_resolve, reject) => {
            const sig = (params.config as { abortSignal?: AbortSignal })?.abortSignal;
            sig?.addEventListener('abort', () => {
              signalAborted = true;
              reject(new Error('Aborted'));
            });
          }),
      },
      chats: { create: () => ({ sendMessage: async () => ({ text: '' }) }) },
    },
    60,
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/gemini/plan-week`, {
        method: 'POST',
        headers: MOCK_VERIFIED_HEADERS,
        body: JSON.stringify(SAMPLE_PLAN_BODY),
      });
      assert.equal(res.status, 504);
      assert.equal(signalAborted, true);
      const body = (await res.json()) as { error: string; code: string };
      assert.equal(body.code, 'timeout');
    }
  );

  // 4) Internal SDK exception never leaks stack traces, keys, or SDK internals
  await withMockServer(
    {
      models: {
        generateContent: async () => {
          throw new Error('Unexpected crash Bearer super-secret-token key=AIzaSyABC1234567890');
        },
      },
      chats: { create: () => ({ sendMessage: async () => ({ text: '' }) }) },
    },
    500,
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/gemini/plan-week`, {
        method: 'POST',
        headers: MOCK_VERIFIED_HEADERS,
        body: JSON.stringify(SAMPLE_PLAN_BODY),
      });
      assert.equal(res.status, 500);
      const body = (await res.json()) as { error: string; code: string };
      assert.equal(body.code, 'internal_error');
      assert.equal(body.error.includes('Bearer'), false);
      assert.equal(body.error.includes('AIza'), false);
      assert.equal(body.error.includes('Unexpected crash'), false);
    }
  );

  // Secret redactor sanity check for server logs (including JWTs)
  const redacted = redactPotentialSecrets(
    'Failed at https://example.com?key=abc123&x=1 AIzaSyTestKey123456789 Bearer tok_secret eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOiIxMjMifQ.signature'
  );
  assert.equal(redacted.includes('abc123'), false);
  assert.equal(redacted.includes('AIzaSyTestKey'), false);
  assert.equal(redacted.includes('tok_secret'), false);
  assert.equal(redacted.includes('eyJhbGci'), false);

  // Auth error classification
  const authClassified = classifyGeminiError(
    Object.assign(new Error('API key not valid'), { status: 401 })
  );
  assert.equal(authClassified.status, 503);
  assert.equal(authClassified.code, 'auth_error');

  // Chat endpoint forwards abortSignal, static systemInstruction, and structured assignment context
  let receivedChatSystemInstruction = '';
  let receivedChatMessage = '';
  let receivedChatSignal: AbortSignal | undefined;
  await withMockServer(
    {
      models: { generateContent: async () => ({ text: '' }) },
      chats: {
        create: () => ({
          sendMessage: async (params) => {
            const cfg = params.config as {
              systemInstruction?: string;
              abortSignal?: AbortSignal;
            };
            receivedChatSystemInstruction = cfg?.systemInstruction ?? '';
            receivedChatMessage = typeof params.message === 'string' ? params.message : '';
            receivedChatSignal = cfg?.abortSignal;
            return { text: 'Stay focused!' };
          },
        }),
      },
    },
    500,
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/gemini/chat`, {
        method: 'POST',
        headers: MOCK_VERIFIED_HEADERS,
        body: JSON.stringify({
          studentName: 'Alex',
          messages: [{ role: 'user', text: 'Help me prioritize' }],
          assignments: SAMPLE_PLAN_BODY.assignments,
        }),
      });
      assert.equal(res.status, 200);
      assert.ok(receivedChatSystemInstruction.includes('Study Coach'));
      assert.equal(receivedChatSystemInstruction.includes('Problem Set 4'), false);
      assert.ok(receivedChatMessage.includes('Problem Set 4'));
      assert.ok(receivedChatSignal instanceof AbortSignal);
    }
  );
});

test('Issue 4: normalizeGeneratedStudyPlan and HTTP endpoint reject overflow without truncating', async () => {
  // Exactly 7 days -> valid
  const sevenDays = normalizeGeneratedStudyPlan(makePlan('ExactSeven', 7, 2));
  assert.equal(sevenDays.days.length, 7);

  // 8 days -> rejected (NOT truncated to 7)
  assert.throws(
    () => normalizeGeneratedStudyPlan(makePlan('Eight', 8, 1)),
    (err) => err instanceof StudyPlanValidationError && /maximum of 7 days/i.test(err.message)
  );

  // Empty days -> rejected
  assert.throws(
    () => normalizeGeneratedStudyPlan({ summary: 'Empty', days: [] }),
    (err) => err instanceof StudyPlanValidationError
  );

  // Invalid day structure -> rejected
  assert.throws(
    () => normalizeGeneratedStudyPlan({ summary: 'Bad', days: ['not-an-object'] }),
    (err) => err instanceof StudyPlanValidationError
  );
  assert.throws(
    () => normalizeGeneratedStudyPlan({ summary: 'NoLabel', days: [{ day: '', tasks: [] }] }),
    (err) => err instanceof StudyPlanValidationError
  );
  assert.throws(
    () => normalizeGeneratedStudyPlan({ summary: 'NoTasks', days: [{ day: 'Monday' }] }),
    (err) => err instanceof StudyPlanValidationError
  );

  // More than 2 tasks per day -> rejected
  assert.throws(
    () => normalizeGeneratedStudyPlan(makePlan('TooManyTasks', 1, 3)),
    (err) => err instanceof StudyPlanValidationError && /maximum of 2/i.test(err.message)
  );

  // Mock endpoint returns HTTP 422 for 8-day response and frontend helper rejects cleanly
  await withMockServer(
    {
      models: {
        generateContent: async () => ({
          text: JSON.stringify(makePlan('EightDays', 8, 1)),
        }),
      },
      chats: { create: () => ({ sendMessage: async () => ({ text: '' }) }) },
    },
    500,
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/gemini/plan-week`, {
        method: 'POST',
        headers: MOCK_VERIFIED_HEADERS,
        body: JSON.stringify(SAMPLE_PLAN_BODY),
      });
      assert.equal(res.status, 422);
      await assert.rejects(
        () => parseStudyPlanApiResponse(res),
        /maximum of 7 days/i
      );
    }
  );

  // Direct frontend validator also refuses 8 days and 3 tasks without truncating
  assert.throws(() => validateReceivedStudyPlan(makePlan('EightDays', 8, 1)), /8 days/);
  assert.throws(() => validateReceivedStudyPlan(makePlan('ThreeTasks', 1, 3)), /maximum of 2/);
  assert.throws(() => validateReceivedStudyPlan({ summary: '', days: [] }), /any days/);
  assert.equal(validateReceivedStudyPlan(makePlan('SevenValid', 7, 2)).days.length, 7);
});

/* -------------------------------------------------------------------------- */
/*  ISSUE 2 (Auth Pass) – Mocked Firebase ID-token auth on Gemini routes      */
/* -------------------------------------------------------------------------- */

test('Issue 2 (mock auth): both Gemini routes enforce Bearer ID-token verification, email_verified, safe errors, and verified UID precedence', async () => {
  assert.equal(extractBearerToken(undefined), null);
  assert.equal(extractBearerToken('Basic abc123'), null);
  assert.equal(extractBearerToken('Bearer '), null);
  assert.equal(extractBearerToken('Bearer two tokens'), null);
  assert.equal(extractBearerToken('Bearer valid_tok.123'), 'valid_tok.123');

  let geminiCalled = 0;
  const mockGemini: GeminiClientLike = {
    models: {
      generateContent: async () => {
        geminiCalled += 1;
        return { text: JSON.stringify(makePlan('Authed', 1, 1)) };
      },
    },
    chats: {
      create: () => ({
        sendMessage: async () => {
          geminiCalled += 1;
          return { text: 'Authenticated reply' };
        },
      }),
    },
  };

  const mockVerifier: FirebaseTokenVerifier = async (token) => {
    if (token === 'valid-verified') {
      return {
        uid: 'real_verified_uid',
        email: 'verified@example.edu',
        email_verified: true,
      };
    }
    if (token === 'valid-unverified') {
      return {
        uid: 'unverified_uid',
        email: 'unverified@example.edu',
        email_verified: false,
      };
    }
    if (token === 'expired-token') {
      const err = new Error('Token expired eyJhbGciOiJ.secret.payload');
      (err as { code?: string }).code = 'auth/id-token-expired';
      throw err;
    }
    if (token === 'invalid-token') {
      const err = new Error('Invalid signature');
      (err as { code?: string }).code = 'auth/invalid-id-token';
      throw err;
    }
    if (token === 'admin-crash') {
      throw new Error('Admin SDK crash AIzaSySECRET eyJheader.eyJbody.sig stack trace');
    }
    throw new Error('Unexpected token');
  };

  const endpoints = [
    { path: '/api/gemini/plan-week', body: SAMPLE_PLAN_BODY },
    {
      path: '/api/gemini/chat',
      body: {
        studentName: 'Alex',
        uid: 'spoofed_attacker_uid',
        email: 'attacker@evil.example',
        role: 'admin',
        messages: [{ role: 'user', text: 'Hello' }],
        assignments: SAMPLE_PLAN_BODY.assignments,
      },
    },
  ];

  await withMockServer(mockGemini, 500, async (baseUrl) => {
    for (const ep of endpoints) {
      // Missing Authorization header -> 401
      const missingRes = await fetch(`${baseUrl}${ep.path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ep.body),
      });
      assert.equal(missingRes.status, 401);

      // Malformed Bearer header -> 401
      for (const badHeader of ['Basic abc', 'Bearer', 'Bearer a b']) {
        const badRes = await fetch(`${baseUrl}${ep.path}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: badHeader,
          },
          body: JSON.stringify(ep.body),
        });
        assert.equal(badRes.status, 401);
      }

      // Invalid token -> 401
      const invalidRes = await fetch(`${baseUrl}${ep.path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer invalid-token',
        },
        body: JSON.stringify(ep.body),
      });
      assert.equal(invalidRes.status, 401);
      const invalidBody = (await invalidRes.json()) as { error: string; code: string };
      assert.equal(invalidBody.code, 'invalid_token');

      // Expired token -> 401 with code token_expired (no token leak)
      const expiredRes = await fetch(`${baseUrl}${ep.path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer expired-token',
        },
        body: JSON.stringify(ep.body),
      });
      assert.equal(expiredRes.status, 401);
      const expiredBody = (await expiredRes.json()) as { error: string; code: string };
      assert.equal(expiredBody.code, 'token_expired');
      assert.equal(expiredBody.error.includes('eyJ'), false);

      // Unverified email -> 403
      const unverifiedRes = await fetch(`${baseUrl}${ep.path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid-unverified',
        },
        body: JSON.stringify(ep.body),
      });
      assert.equal(unverifiedRes.status, 403);
      const unverifiedBody = (await unverifiedRes.json()) as { error: string; code: string };
      assert.equal(unverifiedBody.code, 'email_not_verified');

      // Unexpected Firebase Admin error -> safe 500 with no secret/token/stack leak
      const crashRes = await fetch(`${baseUrl}${ep.path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-crash',
        },
        body: JSON.stringify(ep.body),
      });
      assert.equal(crashRes.status, 500);
      const crashBody = (await crashRes.json()) as { error: string; code: string };
      assert.equal(crashBody.code, 'auth_verification_error');
      assert.equal(crashBody.error.includes('AIza'), false);
      assert.equal(crashBody.error.includes('eyJ'), false);
      assert.equal(crashBody.error.includes('stack'), false);
      assert.equal(crashBody.error.includes('Admin SDK crash'), false);
    }

    // Gemini must NOT have been called for any rejected auth request above
    assert.equal(geminiCalled, 0);

    // Valid verified student token succeeds on both routes
    const okPlanRes = await fetch(`${baseUrl}/api/gemini/plan-week`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-verified',
      },
      body: JSON.stringify({ ...SAMPLE_PLAN_BODY, uid: 'spoofed_uid' }),
    });
    assert.equal(okPlanRes.status, 200);

    const okChatRes = await fetch(`${baseUrl}/api/gemini/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-verified',
      },
      body: JSON.stringify(endpoints[1].body),
    });
    assert.equal(okChatRes.status, 200);
    assert.equal(geminiCalled, 2);
  }, mockVerifier);

  // Verify client-supplied uid NEVER overrides verified token UID in diagnostic logs
  const loggedLines: string[] = [];
  const origConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    loggedLines.push(args.map((a) => String(a)).join(' '));
  };
  try {
    await withMockServer(
      {
        models: {
          generateContent: async () => {
            throw new Error('Synthetic internal error');
          },
        },
        chats: { create: () => ({ sendMessage: async () => ({ text: '' }) }) },
      },
      500,
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/gemini/plan-week`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-verified',
          },
          body: JSON.stringify({ ...SAMPLE_PLAN_BODY, uid: 'spoofed_attacker_uid' }),
        });
        assert.equal(res.status, 500);
      },
      mockVerifier
    );
  } finally {
    console.error = origConsoleError;
  }

  const diagLog = loggedLines.find((line) => line.includes('gemini_request_error'));
  assert.ok(diagLog);
  assert.equal(diagLog.includes('real_verified_uid'), true);
  assert.equal(diagLog.includes('spoofed_attacker_uid'), false);
});
