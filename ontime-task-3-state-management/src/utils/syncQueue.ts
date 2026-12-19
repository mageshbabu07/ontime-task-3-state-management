import type {
  Assignment,
  PendingSyncOperation,
  StudyPlanConflictInfo,
  StudyPlanResponse,
  SyncStatusState,
  TodoItem,
} from '../types';
import {
  areStudyPlansEqual,
  isStudyPlanConflictError,
} from './studyPlanConcurrency';
import {
  getOperationOwnerUid,
  isOperationOwnedByUid,
} from './sessionIsolation';

export function assignmentOpKey(assignmentId: string): string {
  return `assignment:${assignmentId}`;
}

export function todoOpKey(todoId: string): string {
  return `todo:${todoId}`;
}

export const POMODORO_OP_KEY = 'pomodoro:stats';
export const STUDY_PLAN_OP_KEY = 'study_plan:current';

/**
 * Adds or coalesces an operation into the per-user offline sync queue
 * so redundant edits on the same entity never conflict or duplicate writes.
 */
export function enqueueSyncOperation(
  queue: PendingSyncOperation[],
  nextOp: PendingSyncOperation
): PendingSyncOperation[] {
  const existingIdx = queue.findIndex((op) => op.key === nextOp.key);
  if (existingIdx === -1) {
    return [...queue, nextOp];
  }

  const existing = queue[existingIdx];
  const existingOwner = getOperationOwnerUid(existing);
  const nextOwner = getOperationOwnerUid(nextOp);
  // Never coalesce operations belonging to different student accounts
  if (existingOwner && nextOwner && existingOwner !== nextOwner) {
    return queue;
  }
  const mergedOwner = nextOwner ?? existingOwner ?? undefined;
  const ownerPatch = mergedOwner ? { ownerUid: mergedOwner } : {};
  const rest = queue.filter((_, idx) => idx !== existingIdx);

  // Assignment coalescing
  if (existing.kind === 'assignment_upsert' && nextOp.kind === 'assignment_upsert') {
    return [
      ...rest,
      {
        ...nextOp,
        ...ownerPatch,
        isNew: existing.isNew,
        failedError: undefined,
      },
    ];
  }

  if (existing.kind === 'assignment_upsert' && nextOp.kind === 'assignment_toggle') {
    return [
      ...rest,
      {
        ...existing,
        ...ownerPatch,
        assignment: {
          ...existing.assignment,
          completed: nextOp.completed,
          updatedAt: nextOp.updatedAt,
        },
        queuedAt: nextOp.queuedAt,
        failedError: undefined,
      },
    ];
  }

  if (existing.kind === 'assignment_upsert' && nextOp.kind === 'assignment_delete') {
    if (existing.isNew) {
      // Created and deleted offline before ever reaching Firestore -> drop cleanly
      return rest;
    }
    return [...rest, { ...nextOp, ...ownerPatch, failedError: undefined }];
  }

  if (existing.kind === 'assignment_delete' && nextOp.kind === 'assignment_upsert') {
    return [...rest, { ...nextOp, ...ownerPatch, isNew: false, failedError: undefined }];
  }

  // To-Do coalescing
  if (existing.kind === 'todo_upsert' && nextOp.kind === 'todo_upsert') {
    return [
      ...rest,
      {
        ...nextOp,
        ...ownerPatch,
        isNew: existing.isNew,
        failedError: undefined,
      },
    ];
  }

  if (existing.kind === 'todo_upsert' && nextOp.kind === 'todo_toggle') {
    return [
      ...rest,
      {
        ...existing,
        ...ownerPatch,
        todo: {
          ...existing.todo,
          completed: nextOp.completed,
          updatedAt: nextOp.updatedAt,
        },
        queuedAt: nextOp.queuedAt,
        failedError: undefined,
      },
    ];
  }

  if (existing.kind === 'todo_upsert' && nextOp.kind === 'todo_delete') {
    if (existing.isNew) {
      return rest;
    }
    return [...rest, { ...nextOp, ...ownerPatch, failedError: undefined }];
  }

  if (existing.kind === 'todo_delete' && nextOp.kind === 'todo_upsert') {
    return [...rest, { ...nextOp, ...ownerPatch, isNew: false, failedError: undefined }];
  }

  // Study Plan coalescing:
  // Never let a newer save overwrite an unresolved conflict or discard its baseline.
  if (existing.kind === 'study_plan_save' && nextOp.kind === 'study_plan_save') {
    if (existing.conflict) {
      const priorDrafts = existing.conflict.queuedLocalPlans ?? [];
      const alreadyStored =
        areStudyPlansEqual(existing.plan, nextOp.plan) ||
        priorDrafts.some((draft) => areStudyPlansEqual(draft, nextOp.plan));
      const queuedLocalPlans = alreadyStored
        ? priorDrafts
        : [...priorDrafts, nextOp.plan];

      return [
        ...rest,
        {
          ...existing,
          ...ownerPatch,
          conflict: {
            ...existing.conflict,
            ...(mergedOwner ? { ownerUid: existing.conflict.ownerUid ?? mergedOwner } : {}),
            queuedLocalPlans,
          },
        },
      ];
    }

    const baseServerVersion =
      existing.baseServerVersion !== undefined
        ? existing.baseServerVersion
        : nextOp.baseServerVersion;
    const basePlanExists =
      existing.basePlanExists !== undefined
        ? existing.basePlanExists
        : nextOp.basePlanExists;
    const allowLegacyTimestampOverwrite =
      existing.allowLegacyTimestampOverwrite ??
      nextOp.allowLegacyTimestampOverwrite;
    const expectedLegacyServerPlan =
      existing.expectedLegacyServerPlan !== undefined
        ? existing.expectedLegacyServerPlan
        : nextOp.expectedLegacyServerPlan;

    return [
      ...rest,
      {
        ...nextOp,
        ...ownerPatch,
        baseServerVersion,
        basePlanExists,
        ...(allowLegacyTimestampOverwrite
          ? { allowLegacyTimestampOverwrite: true }
          : {}),
        ...(expectedLegacyServerPlan !== undefined
          ? { expectedLegacyServerPlan }
          : {}),
        failedError: undefined,
      },
    ];
  }

  // Default: replace older op on the same key cleanly
  return [...rest, { ...nextOp, ...ownerPatch, failedError: undefined }];
}

/**
 * Reconciles an incoming Firestore assignments snapshot with unsynced local operations
 * so offline or pending/failed edits are preserved until synced.
 */
export function reconcileAssignmentsWithQueue(
  remoteItems: Assignment[],
  queue: PendingSyncOperation[],
  activeUid?: string
): Assignment[] {
  const byId = new Map<string, Assignment>();
  for (const item of remoteItems) {
    if (activeUid && item.userId && item.userId !== activeUid) continue;
    byId.set(item.id, item);
  }

  for (const op of queue) {
    if (activeUid && !isOperationOwnedByUid(op, activeUid)) continue;
    if (op.kind === 'assignment_upsert') {
      byId.set(op.assignment.id, op.assignment);
    } else if (op.kind === 'assignment_toggle') {
      const target = byId.get(op.assignmentId);
      if (target) {
        byId.set(op.assignmentId, {
          ...target,
          completed: op.completed,
          updatedAt: op.updatedAt,
        });
      }
    } else if (op.kind === 'assignment_delete') {
      byId.delete(op.assignmentId);
    }
  }

  return Array.from(byId.values());
}

/**
 * Reconciles an incoming Firestore todos snapshot with unsynced local operations.
 */
export function reconcileTodosWithQueue(
  remoteItems: TodoItem[],
  queue: PendingSyncOperation[],
  activeUid?: string
): TodoItem[] {
  const byId = new Map<string, TodoItem>();
  for (const item of remoteItems) {
    if (activeUid && item.userId && item.userId !== activeUid) continue;
    byId.set(item.id, item);
  }

  for (const op of queue) {
    if (activeUid && !isOperationOwnedByUid(op, activeUid)) continue;
    if (op.kind === 'todo_upsert') {
      byId.set(op.todo.id, op.todo);
    } else if (op.kind === 'todo_toggle') {
      const target = byId.get(op.todoId);
      if (target) {
        byId.set(op.todoId, {
          ...target,
          completed: op.completed,
          updatedAt: op.updatedAt,
        });
      }
    } else if (op.kind === 'todo_delete') {
      byId.delete(op.todoId);
    }
  }

  return Array.from(byId.values());
}

export function isConflictOperation(op: PendingSyncOperation): boolean {
  return op.kind === 'study_plan_save' && Boolean(op.conflict);
}

export function markOperationFailed(
  queue: PendingSyncOperation[],
  key: string,
  errorMessage: string
): PendingSyncOperation[] {
  return queue.map((op) => {
    if (op.key !== key) return op;
    // Never downgrade an unresolved conflict to an ordinary retryable failure
    if (isConflictOperation(op)) return op;
    return { ...op, failedError: errorMessage };
  });
}

export function markOperationConflict(
  queue: PendingSyncOperation[],
  key: string,
  conflict: StudyPlanConflictInfo
): PendingSyncOperation[] {
  return queue.map((op) => {
    if (op.key !== key || op.kind !== 'study_plan_save') return op;
    const ownerUid = op.ownerUid ?? conflict.ownerUid;
    if (op.ownerUid && conflict.ownerUid && op.ownerUid !== conflict.ownerUid) {
      return op;
    }
    const existingDrafts = op.conflict?.queuedLocalPlans ?? [];
    const nextDrafts = conflict.queuedLocalPlans ?? existingDrafts;
    return {
      ...op,
      ...(ownerUid ? { ownerUid } : {}),
      failedError: undefined,
      conflict: {
        ...conflict,
        ...(ownerUid ? { ownerUid } : {}),
        queuedLocalPlans: nextDrafts.length > 0 ? nextDrafts : undefined,
      },
    };
  });
}

export interface StudyPlanConflictResolutionResult {
  queue: PendingSyncOperation[];
  resolved: boolean;
  keptPlan: StudyPlanResponse | null;
  discardedPlans: StudyPlanResponse[];
  resolvedServerVersion: string | null;
  resolvedServerExists: boolean | undefined;
}

/**
 * Resolves an unresolved Study Plan conflict explicitly while returning all
 * non-chosen versions so the caller can preserve backups without data loss.
 */
export function resolveStudyPlanConflictInQueue(
  queue: PendingSyncOperation[],
  resolution: 'keep_local' | 'keep_latest_local' | 'keep_server',
  resolvedAt: string,
  ownerUid?: string
): StudyPlanConflictResolutionResult {
  const target = queue.find(
    (op): op is Extract<PendingSyncOperation, { kind: 'study_plan_save' }> =>
      op.key === STUDY_PLAN_OP_KEY &&
      op.kind === 'study_plan_save' &&
      Boolean(op.conflict) &&
      (!ownerUid || isOperationOwnedByUid(op, ownerUid, { allowLegacyMissingOwner: true }))
  );

  if (!target || !target.conflict) {
    return {
      queue,
      resolved: false,
      keptPlan: null,
      discardedPlans: [],
      resolvedServerVersion: null,
      resolvedServerExists: undefined,
    };
  }

  const conflict = target.conflict;
  const resolvedOwnerUid = ownerUid ?? target.ownerUid ?? conflict.ownerUid;
  const queuedDrafts = conflict.queuedLocalPlans ?? [];
  const rest = queue.filter((op) => op.key !== STUDY_PLAN_OP_KEY);

  const uniquePlans = (plans: (StudyPlanResponse | null | undefined)[]): StudyPlanResponse[] => {
    const out: StudyPlanResponse[] = [];
    for (const p of plans) {
      if (!p) continue;
      if (!out.some((existing) => areStudyPlansEqual(existing, p))) {
        out.push(p);
      }
    }
    return out;
  };

  if (resolution === 'keep_server') {
    const discardedPlans = uniquePlans([target.plan, ...queuedDrafts]);
    return {
      queue: rest,
      resolved: true,
      keptPlan: conflict.serverPlan,
      discardedPlans,
      resolvedServerVersion: conflict.serverVersion,
      resolvedServerExists: conflict.serverPlan !== null,
    };
  }

  const chosenLocal =
    resolution === 'keep_latest_local' && queuedDrafts.length > 0
      ? queuedDrafts[queuedDrafts.length - 1]
      : target.plan;

  const discardedPlans = uniquePlans([
    conflict.serverPlan,
    target.plan,
    ...queuedDrafts,
  ]).filter((p) => !areStudyPlansEqual(p, chosenLocal));

  const isLegacyTimestampConflict =
    conflict.reason === 'missing-server-timestamp' ||
    conflict.reason === 'invalid-server-timestamp';

  // Re-enqueue against the exact server version (or exact reviewed legacy snapshot)
  // so no cloud edit occurring after review can be silently overwritten.
  const resolvedOp: PendingSyncOperation = {
    key: STUDY_PLAN_OP_KEY,
    ...(resolvedOwnerUid ? { ownerUid: resolvedOwnerUid } : {}),
    kind: 'study_plan_save',
    plan: chosenLocal,
    queuedAt: resolvedAt,
    baseServerVersion: conflict.serverVersion,
    basePlanExists: conflict.serverPlan !== null,
    ...(isLegacyTimestampConflict
      ? {
          allowLegacyTimestampOverwrite: true,
          expectedLegacyServerPlan: conflict.serverPlan,
        }
      : {}),
  };

  return {
    queue: [...rest, resolvedOp],
    resolved: true,
    keptPlan: chosenLocal,
    discardedPlans,
    resolvedServerVersion: conflict.serverVersion,
    resolvedServerExists: conflict.serverPlan !== null,
  };
}

/**
 * Clears ordinary transient failure markers so retryable ops can run again.
 * Deliberately preserves unresolved conflict operations untouched.
 */
export function clearOperationErrors(
  queue: PendingSyncOperation[]
): PendingSyncOperation[] {
  return queue.map((op) => {
    if (isConflictOperation(op)) {
      return op;
    }
    return op.failedError ? { ...op, failedError: undefined } : op;
  });
}

export function removeOperation(
  queue: PendingSyncOperation[],
  key: string
): PendingSyncOperation[] {
  return queue.filter((op) => op.key !== key);
}

export function getSyncStatusSummary(
  queue: PendingSyncOperation[],
  isSyncing: boolean
): SyncStatusState {
  const conflictOps = queue.filter(
    (op): op is Extract<PendingSyncOperation, { kind: 'study_plan_save' }> =>
      isConflictOperation(op)
  );
  const failedOps = queue.filter(
    (op) => !isConflictOperation(op) && Boolean(op.failedError)
  );
  return {
    pendingCount: queue.length,
    failedCount: failedOps.length,
    conflictCount: conflictOps.length,
    isSyncing,
    lastError: failedOps.length > 0 ? failedOps[0].failedError ?? null : null,
    studyPlanConflict: conflictOps[0]?.conflict ?? null,
  };
}

/**
 * Distinguishes transient connectivity errors (wait for reconnect) from hard write errors.
 */
export function isRetryableNetworkError(error: unknown): boolean {
  if (isStudyPlanConflictError(error)) {
    return false;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  if (
    code === 'permission-denied' ||
    code === 'invalid-argument' ||
    code === 'not-found' ||
    code === 'already-exists' ||
    code === 'study-plan-conflict'
  ) {
    return false;
  }
  if (/unavailable|deadline-exceeded|aborted|resource-exhausted/i.test(code)) {
    return true;
  }
  const msg = error instanceof Error ? error.message : String(error ?? '');
  if (/permission-denied|invalid-argument|study-plan-conflict/i.test(msg)) {
    return false;
  }
  return /client is offline|unavailable|aborted|deadline-exceeded|network|failed to fetch|timed out|timeout/i.test(
    msg
  );
}
