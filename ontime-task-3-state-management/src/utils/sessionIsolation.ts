import type {
  Assignment,
  PendingSyncOperation,
  TodoItem,
} from '../types';

export const AUTH_BROADCAST_CHANNEL_NAME = 'ontime-auth-sync';

export interface CrossTabAuthMessage {
  type: 'auth-changed';
  uid: string | null;
  at: number;
}

export interface SessionSnapshot {
  sessionId: number;
  uid: string | null;
}

export interface SessionGuard {
  /** Advances the monotonic session ID and records the new active UID (or null). */
  transition: (nextUid: string | null) => SessionSnapshot;
  /** Returns the current session ID and active UID. */
  current: () => SessionSnapshot;
  /** True only when both the session ID and UID still match the active session. */
  isCurrent: (sessionId: number, uid: string | null) => boolean;
}

/**
 * Tracks a monotonic authentication session identity so delayed async requests,
 * Firestore listeners, and sync continuations from previous users or pre-logout
 * sessions can never commit results into the currently active session.
 */
export function createSessionGuard(initialUid: string | null = null): SessionGuard {
  let sessionId = 0;
  let activeUid: string | null = initialUid;

  return {
    transition(nextUid: string | null): SessionSnapshot {
      sessionId += 1;
      activeUid = nextUid;
      return { sessionId, uid: activeUid };
    },
    current(): SessionSnapshot {
      return { sessionId, uid: activeUid };
    },
    isCurrent(expectedSessionId: number, expectedUid: string | null): boolean {
      return sessionId === expectedSessionId && activeUid === expectedUid;
    },
  };
}

/**
 * Extracts any explicit or entity-embedded owner UID from a queued sync operation.
 */
export function getOperationOwnerUid(op: PendingSyncOperation): string | null {
  if (typeof op.ownerUid === 'string' && op.ownerUid.trim().length > 0) {
    return op.ownerUid.trim();
  }
  if (op.kind === 'assignment_upsert' && typeof op.assignment?.userId === 'string') {
    const embedded = op.assignment.userId.trim();
    if (embedded.length > 0) return embedded;
  }
  if (op.kind === 'todo_upsert' && typeof op.todo?.userId === 'string') {
    const embedded = op.todo.userId.trim();
    if (embedded.length > 0) return embedded;
  }
  if (
    op.kind === 'study_plan_save' &&
    typeof op.conflict?.ownerUid === 'string' &&
    op.conflict.ownerUid.trim().length > 0
  ) {
    return op.conflict.ownerUid.trim();
  }
  return null;
}

export interface OwnershipCheckOptions {
  /**
   * When hydrating a legacy queue loaded from the user's own UID-scoped storage key
   * (`sat_sync_queue_v1_${uid}`), operations saved before Phase 3 may lack `ownerUid`.
   * Set to true only in that hydration boundary; runtime execution must pass false.
   */
  allowLegacyMissingOwner?: boolean;
}

/**
 * Strictly verifies whether a queued sync operation belongs to `uid`.
 * Rejects any conflicting explicit `ownerUid`, embedded entity `userId`, or
 * conflict metadata `ownerUid`.
 */
export function isOperationOwnedByUid(
  op: PendingSyncOperation,
  uid: string,
  options: OwnershipCheckOptions = {}
): boolean {
  const cleanUid = typeof uid === 'string' ? uid.trim() : '';
  if (!cleanUid) return false;

  const hasExplicitOwner =
    typeof op.ownerUid === 'string' && op.ownerUid.trim().length > 0;
  if (hasExplicitOwner && op.ownerUid!.trim() !== cleanUid) {
    return false;
  }

  if (op.kind === 'assignment_upsert') {
    const entityUid = typeof op.assignment?.userId === 'string' ? op.assignment.userId.trim() : '';
    if (entityUid && entityUid !== cleanUid) {
      return false;
    }
    if (!hasExplicitOwner && !entityUid && !options.allowLegacyMissingOwner) {
      return false;
    }
    return true;
  }

  if (op.kind === 'todo_upsert') {
    const entityUid = typeof op.todo?.userId === 'string' ? op.todo.userId.trim() : '';
    if (entityUid && entityUid !== cleanUid) {
      return false;
    }
    if (!hasExplicitOwner && !entityUid && !options.allowLegacyMissingOwner) {
      return false;
    }
    return true;
  }

  if (op.kind === 'study_plan_save' && op.conflict) {
    const conflictOwner =
      typeof op.conflict.ownerUid === 'string' ? op.conflict.ownerUid.trim() : '';
    if (conflictOwner && conflictOwner !== cleanUid) {
      return false;
    }
  }

  if (!hasExplicitOwner) {
    return Boolean(options.allowLegacyMissingOwner);
  }

  return true;
}

/**
 * Returns a copy of `op` stamped with `ownerUid: uid` (and matching conflict `ownerUid`).
 */
export function stampOperationOwner<T extends PendingSyncOperation>(
  op: T,
  uid: string
): T {
  const cleanUid = uid.trim();
  if (op.kind === 'study_plan_save' && op.conflict) {
    return {
      ...op,
      ownerUid: cleanUid,
      conflict: {
        ...op.conflict,
        ownerUid: op.conflict.ownerUid ?? cleanUid,
      },
    };
  }
  return {
    ...op,
    ownerUid: cleanUid,
  };
}

export interface PartitionedSyncQueue {
  owned: PendingSyncOperation[];
  quarantined: PendingSyncOperation[];
}

/**
 * Splits a queue into operations owned by `uid` (stamped with `ownerUid` when
 * migrating legacy entries loaded from the user's own storage key) and any
 * foreign/mismatched operations to preserve untouched without executing.
 */
export function filterOwnedQueue(
  queue: PendingSyncOperation[],
  uid: string,
  options: OwnershipCheckOptions = {}
): PartitionedSyncQueue {
  const owned: PendingSyncOperation[] = [];
  const quarantined: PendingSyncOperation[] = [];

  for (const op of queue) {
    if (!op || typeof op !== 'object') {
      continue;
    }
    if (isOperationOwnedByUid(op, uid, options)) {
      owned.push(stampOperationOwner(op, uid));
    } else {
      quarantined.push(op);
    }
  }

  return { owned, quarantined };
}

/**
 * Filters out assignment records whose `userId` does not match `uid`.
 */
export function filterOwnedAssignments(items: Assignment[], uid: string): Assignment[] {
  const cleanUid = uid.trim();
  if (!cleanUid) return [];
  return items.filter(
    (item) =>
      item &&
      typeof item === 'object' &&
      (!item.userId || item.userId === cleanUid)
  );
}

/**
 * Filters out to-do records whose `userId` does not match `uid`.
 */
export function filterOwnedTodos(items: TodoItem[], uid: string): TodoItem[] {
  const cleanUid = uid.trim();
  if (!cleanUid) return [];
  return items.filter(
    (item) =>
      item &&
      typeof item === 'object' &&
      (!item.userId || item.userId === cleanUid)
  );
}

/**
 * Validates and normalizes cross-tab auth notification payloads (BroadcastChannel).
 */
export function parseCrossTabAuthMessage(raw: unknown): CrossTabAuthMessage | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const candidate = raw as { type?: unknown; uid?: unknown; at?: unknown };
  if (candidate.type !== 'auth-changed') return null;
  if (candidate.uid !== null && typeof candidate.uid !== 'string') return null;
  const normalizedUid =
    typeof candidate.uid === 'string' && candidate.uid.trim().length > 0
      ? candidate.uid.trim()
      : null;
  const at = typeof candidate.at === 'number' && Number.isFinite(candidate.at)
    ? candidate.at
    : Date.now();
  return {
    type: 'auth-changed',
    uid: normalizedUid,
    at,
  };
}

/**
 * Returns true when another tab reports an auth state that disagrees with this tab's active UID.
 */
export function isCrossTabUidMismatch(
  activeUid: string | null,
  reportedUid: string | null
): boolean {
  return activeUid !== reportedUid;
}
