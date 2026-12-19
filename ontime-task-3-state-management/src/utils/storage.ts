import type {
  Assignment,
  ChatMessage,
  PendingSyncOperation,
  StudyPlanResponse,
  TodoItem,
} from '../types';
import {
  filterOwnedAssignments,
  filterOwnedTodos,
} from './sessionIsolation';
import { sanitizeUiErrorMessage } from './errorSanitization';

const ASSIGNMENTS_PREFIX = 'sat_assignments_v1_';
const TODOS_PREFIX = 'sat_todos_v1_';
const STUDY_PLAN_PREFIX = 'sat_study_plan_v1_';
const SYNC_QUEUE_PREFIX = 'sat_sync_queue_v1_';
const NOTIFIED_PREFIX = 'sat_notified_v1_';
const POMODORO_PREFIX = 'sat_pomodoro_v1_';
const CHAT_PREFIX = 'sat_chat_v1_';

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const STORAGE_UID_MAX_LENGTH = 128;
const DATE_YYYY_MM_DD_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
const VALID_SYNC_OP_KINDS = new Set<PendingSyncOperation['kind']>([
  'assignment_upsert',
  'assignment_toggle',
  'assignment_delete',
  'todo_upsert',
  'todo_toggle',
  'todo_delete',
  'pomodoro_stats_save',
  'study_plan_save',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeDeserializedValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDeserializedValue(item));
  }
  if (!isPlainRecord(value)) {
    return value;
  }
  const clean: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) {
      continue;
    }
    clean[key] = sanitizeDeserializedValue(value[key]);
  }
  return clean;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as unknown;
    return sanitizeDeserializedValue(parsed) as T;
  } catch {
    return fallback;
  }
}

function writeJson<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

/**
 * Generates realistic sample assignments relative to the current date
 * so students can explore all status states right away.
 */
export function createSampleAssignments(
  userId: string | null | undefined,
  now: Date = new Date()
): Assignment[] {
  const uid = cleanStorageUid(userId);
  if (!uid) return [];
  const formatLocal = (offsetHours: number) => {
    const d = new Date(now.getTime() + offsetHours * 60 * 60 * 1000);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
  };

  const created = now.toISOString();

  return [
    {
      id: `sample_1_${uid.slice(0, 6)}`,
      userId: uid,
      subject: 'Calculus II',
      title: 'Integration by Parts Problem Set',
      description: 'Finish problems 4–18 in Section 7.1 and upload scanned work.',
      dueDate: formatLocal(14), // Due within 24h -> yellow + reminder
      priority: 'high',
      completed: false,
      createdAt: created,
      updatedAt: created,
    },
    {
      id: `sample_2_${uid.slice(0, 6)}`,
      userId: uid,
      subject: 'Organic Chemistry',
      title: 'Lab 4 Pre-Lab Safety & Mechanism Notes',
      description: 'Draw reaction mechanism and list reagent boiling points.',
      dueDate: formatLocal(40), // Within 48h -> yellow
      priority: 'medium',
      completed: false,
      createdAt: created,
      updatedAt: created,
    },
    {
      id: `sample_3_${uid.slice(0, 6)}`,
      userId: uid,
      subject: 'World History',
      title: 'Primary Source Response Paper',
      description: '750-word analysis comparing two 19th-century letters.',
      dueDate: formatLocal(96), // 4 days out -> green
      priority: 'medium',
      completed: false,
      createdAt: created,
      updatedAt: created,
    },
    {
      id: `sample_4_${uid.slice(0, 6)}`,
      userId: uid,
      subject: 'Computer Science',
      title: 'Binary Search Tree Unit Tests',
      description: 'Achieve 100% branch coverage on insert and delete.',
      dueDate: formatLocal(-6), // Past due -> red
      priority: 'high',
      completed: false,
      createdAt: created,
      updatedAt: created,
    },
    {
      id: `sample_5_${uid.slice(0, 6)}`,
      userId: uid,
      subject: 'Academic Writing',
      title: 'Annotated Bibliography Draft',
      description: 'Five peer-reviewed sources formatted in APA 7th.',
      dueDate: formatLocal(-24),
      priority: 'low',
      completed: true, // Completed -> grey
      createdAt: created,
      updatedAt: created,
    },
  ];
}

export function cleanStorageUid(userId: unknown): string | null {
  if (typeof userId !== 'string') return null;
  const trimmed = userId.trim();
  if (!trimmed || trimmed.length > STORAGE_UID_MAX_LENGTH) return null;
  if (
    UNSAFE_OBJECT_KEYS.has(trimmed) ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    /[\x00-\x1F\x7F]/.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function normalizeStoredAssignment(raw: unknown): Assignment | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (typeof raw.subject !== 'string' || typeof raw.title !== 'string') return null;
  if (typeof raw.dueDate !== 'string' || typeof raw.completed !== 'boolean') return null;
  const priority =
    raw.priority === 'low' || raw.priority === 'medium' || raw.priority === 'high'
      ? raw.priority
      : 'medium';
  return {
    id: raw.id.trim(),
    userId: typeof raw.userId === 'string' ? raw.userId.trim() : '',
    subject: raw.subject,
    title: raw.title,
    description: typeof raw.description === 'string' ? raw.description : '',
    dueDate: raw.dueDate,
    priority,
    completed: raw.completed,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
}

function normalizeStoredTodo(raw: unknown): TodoItem | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (typeof raw.text !== 'string' || typeof raw.completed !== 'boolean') return null;
  return {
    id: raw.id.trim(),
    userId: typeof raw.userId === 'string' ? raw.userId.trim() : '',
    text: raw.text,
    completed: raw.completed,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
}

function normalizeStoredStudyPlan(raw: unknown): StudyPlanResponse | null {
  if (!isPlainRecord(raw)) return null;
  if (!Array.isArray(raw.days) || raw.days.length === 0 || raw.days.length > 50) {
    return null;
  }
  const normalizedDays: StudyPlanResponse['days'] = [];
  for (const dayItem of raw.days) {
    if (!isPlainRecord(dayItem)) return null;
    if (typeof dayItem.day !== 'string' || !dayItem.day.trim()) return null;
    if (!Array.isArray(dayItem.tasks) || dayItem.tasks.length > 20) return null;

    const normalizedTasks: StudyPlanResponse['days'][number]['tasks'] = [];
    for (const taskItem of dayItem.tasks) {
      if (!isPlainRecord(taskItem)) return null;
      if (
        typeof taskItem.assignmentTitle !== 'string' ||
        !taskItem.assignmentTitle.trim() ||
        typeof taskItem.subject !== 'string' ||
        !taskItem.subject.trim() ||
        typeof taskItem.duration !== 'string' ||
        !taskItem.duration.trim()
      ) {
        return null;
      }
      normalizedTasks.push({
        assignmentTitle: taskItem.assignmentTitle,
        subject: taskItem.subject,
        duration: taskItem.duration,
        tip: typeof taskItem.tip === 'string' ? taskItem.tip : '',
      });
    }

    normalizedDays.push({
      day: dayItem.day,
      dateLabel: typeof dayItem.dateLabel === 'string' ? dayItem.dateLabel : '',
      focus: typeof dayItem.focus === 'string' ? dayItem.focus : '',
      tasks: normalizedTasks,
    });
  }

  return {
    summary: typeof raw.summary === 'string' ? raw.summary : '',
    days: normalizedDays,
  };
}

export function loadLocalAssignments(userId: string | null | undefined): Assignment[] {
  const uid = cleanStorageUid(userId);
  if (!uid) return [];
  const raw = readJson<unknown>(`${ASSIGNMENTS_PREFIX}${uid}`, []);
  if (!Array.isArray(raw)) return [];
  const valid = raw
    .map((item) => normalizeStoredAssignment(item))
    .filter((item): item is Assignment => item !== null);
  return filterOwnedAssignments(valid, uid);
}

export function saveLocalAssignments(
  userId: string | null | undefined,
  assignments: Assignment[]
): void {
  const uid = cleanStorageUid(userId);
  if (!uid) return;
  writeJson(`${ASSIGNMENTS_PREFIX}${uid}`, filterOwnedAssignments(assignments, uid));
}

export function loadLocalTodos(userId: string | null | undefined): TodoItem[] {
  const uid = cleanStorageUid(userId);
  if (!uid) return [];
  const raw = readJson<unknown>(`${TODOS_PREFIX}${uid}`, []);
  if (!Array.isArray(raw)) return [];
  const valid = raw
    .map((item) => normalizeStoredTodo(item))
    .filter((item): item is TodoItem => item !== null);
  return filterOwnedTodos(valid, uid);
}

export function saveLocalTodos(
  userId: string | null | undefined,
  todos: TodoItem[]
): void {
  const uid = cleanStorageUid(userId);
  if (!uid) return;
  writeJson(`${TODOS_PREFIX}${uid}`, filterOwnedTodos(todos, uid));
}

export function loadLocalStudyPlan(
  userId: string | null | undefined
): StudyPlanResponse | null {
  const uid = cleanStorageUid(userId);
  if (!uid) return null;
  const raw = readJson<unknown>(`${STUDY_PLAN_PREFIX}${uid}`, null);
  return normalizeStoredStudyPlan(raw);
}

export function saveLocalStudyPlan(
  userId: string | null | undefined,
  plan: StudyPlanResponse | null
): void {
  const uid = cleanStorageUid(userId);
  if (!uid) return;
  if (!plan) {
    try {
      localStorage.removeItem(`${STUDY_PLAN_PREFIX}${uid}`);
    } catch {
      // Ignore storage errors
    }
    return;
  }
  writeJson(`${STUDY_PLAN_PREFIX}${uid}`, plan);
}

export interface StoredStudyPlanMeta {
  serverVersion: string | null;
  serverExists: boolean | undefined;
}

const STUDY_PLAN_META_PREFIX = 'sat_study_plan_meta_v1_';
const STUDY_PLAN_BACKUP_PREFIX = 'sat_study_plan_backup_v1_';

export function loadStudyPlanMeta(
  userId: string | null | undefined
): StoredStudyPlanMeta {
  const defaultMeta: StoredStudyPlanMeta = {
    serverVersion: null,
    serverExists: undefined,
  };
  const uid = cleanStorageUid(userId);
  if (!uid) return defaultMeta;
  const raw = readJson<unknown>(`${STUDY_PLAN_META_PREFIX}${uid}`, null);
  if (!isPlainRecord(raw)) return defaultMeta;
  return {
    serverVersion: typeof raw.serverVersion === 'string' ? raw.serverVersion : null,
    serverExists: typeof raw.serverExists === 'boolean' ? raw.serverExists : undefined,
  };
}

export function saveStudyPlanMeta(
  userId: string | null | undefined,
  meta: StoredStudyPlanMeta
): void {
  const uid = cleanStorageUid(userId);
  if (!uid) return;
  writeJson(`${STUDY_PLAN_META_PREFIX}${uid}`, meta);
}

export interface StoredStudyPlanConflictBackup {
  ownerUid?: string;
  savedAt: string;
  resolution: 'keep_local' | 'keep_server';
  keptPlan: StudyPlanResponse | null;
  discardedPlans: StudyPlanResponse[];
}

function normalizeConflictBackupEntry(
  raw: unknown,
  uid: string
): StoredStudyPlanConflictBackup | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.ownerUid === 'string' && raw.ownerUid && raw.ownerUid !== uid) {
    return null;
  }
  if (raw.resolution !== 'keep_local' && raw.resolution !== 'keep_server') {
    return null;
  }
  const savedAt = typeof raw.savedAt === 'string' ? raw.savedAt : '';
  if (!savedAt) return null;
  const keptPlan =
    raw.keptPlan === null ? null : normalizeStoredStudyPlan(raw.keptPlan);
  if (raw.keptPlan !== null && !keptPlan) return null;
  if (!Array.isArray(raw.discardedPlans)) return null;
  const discardedPlans = raw.discardedPlans
    .map((p) => normalizeStoredStudyPlan(p))
    .filter((p): p is StudyPlanResponse => p !== null);

  return {
    ...(typeof raw.ownerUid === 'string' && raw.ownerUid ? { ownerUid: raw.ownerUid } : {}),
    savedAt,
    resolution: raw.resolution,
    keptPlan,
    discardedPlans,
  };
}

export function loadStudyPlanConflictBackups(
  userId: string | null | undefined
): StoredStudyPlanConflictBackup[] {
  const uid = cleanStorageUid(userId);
  if (!uid) return [];
  const raw = readJson<unknown>(`${STUDY_PLAN_BACKUP_PREFIX}${uid}`, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => normalizeConflictBackupEntry(entry, uid))
    .filter((entry): entry is StoredStudyPlanConflictBackup => entry !== null);
}

export function appendStudyPlanConflictBackup(
  userId: string | null | undefined,
  entry: StoredStudyPlanConflictBackup
): void {
  const uid = cleanStorageUid(userId);
  if (!uid) return;
  if (entry.ownerUid && entry.ownerUid !== uid) return;
  const safeExisting = loadStudyPlanConflictBackups(uid);
  const stamped: StoredStudyPlanConflictBackup = { ...entry, ownerUid: uid };
  const next = [stamped, ...safeExisting].slice(0, 10);
  writeJson(`${STUDY_PLAN_BACKUP_PREFIX}${uid}`, next);
}

function normalizeStoredPomodoroStats(raw: unknown): StoredPomodoroStats {
  const defaultStats: StoredPomodoroStats = {
    completedSessions: 0,
    totalFocusMinutes: 0,
    lastSessionDate: '',
  };
  if (!isPlainRecord(raw)) return defaultStats;
  const completedRaw =
    typeof raw.completedSessions === 'number' && Number.isFinite(raw.completedSessions)
      ? Math.floor(raw.completedSessions)
      : 0;
  const completedSessions = Math.min(100000, Math.max(0, completedRaw));

  const minutesRaw =
    typeof raw.totalFocusMinutes === 'number' && Number.isFinite(raw.totalFocusMinutes)
      ? Math.floor(raw.totalFocusMinutes)
      : 0;
  const totalFocusMinutes =
    completedSessions === 0
      ? 0
      : Math.min(1000000, Math.max(0, minutesRaw));

  const rawDate =
    typeof raw.lastSessionDate === 'string' ? raw.lastSessionDate.trim() : '';
  const lastSessionDate = DATE_YYYY_MM_DD_RE.test(rawDate) ? rawDate : '';

  return {
    completedSessions,
    totalFocusMinutes,
    lastSessionDate,
  };
}

function isValidStoredSyncOp(op: unknown): op is PendingSyncOperation {
  if (!isPlainRecord(op)) return false;
  if (typeof op.key !== 'string' || !op.key.trim()) return false;
  if (typeof op.queuedAt !== 'string') return false;
  if (typeof op.kind !== 'string' || !VALID_SYNC_OP_KINDS.has(op.kind as PendingSyncOperation['kind'])) {
    return false;
  }

  switch (op.kind) {
    case 'assignment_upsert':
      return normalizeStoredAssignment(op.assignment) !== null && typeof op.isNew === 'boolean';
    case 'assignment_toggle':
      return (
        typeof op.assignmentId === 'string' &&
        op.assignmentId.trim().length > 0 &&
        typeof op.completed === 'boolean'
      );
    case 'assignment_delete':
      return typeof op.assignmentId === 'string' && op.assignmentId.trim().length > 0;
    case 'todo_upsert':
      return normalizeStoredTodo(op.todo) !== null && typeof op.isNew === 'boolean';
    case 'todo_toggle':
      return (
        typeof op.todoId === 'string' &&
        op.todoId.trim().length > 0 &&
        typeof op.completed === 'boolean'
      );
    case 'todo_delete':
      return typeof op.todoId === 'string' && op.todoId.trim().length > 0;
    case 'pomodoro_stats_save':
      return isPlainRecord(op.stats);
    case 'study_plan_save':
      return normalizeStoredStudyPlan(op.plan) !== null;
    default:
      return false;
  }
}

function sanitizePendingSyncOps(
  ops: PendingSyncOperation[]
): PendingSyncOperation[] {
  return ops.filter(isValidStoredSyncOp).map((op) => {
    let nextOp = op;
    if (typeof op.failedError === 'string' && op.failedError.length > 0) {
      nextOp = {
        ...nextOp,
        failedError: sanitizeUiErrorMessage(
          op.failedError,
          'Cloud sync encountered an issue. Your changes remain saved on this device.'
        ),
      };
    }
    if (
      nextOp.kind === 'study_plan_save' &&
      nextOp.conflict &&
      typeof nextOp.conflict.message === 'string'
    ) {
      nextOp = {
        ...nextOp,
        conflict: {
          ...nextOp.conflict,
          message: sanitizeUiErrorMessage(
            nextOp.conflict.message,
            'Your study plan changed on another device. Both versions are preserved for review.'
          ),
        },
      };
    }
    return nextOp;
  });
}

export function loadSyncQueue(
  userId: string | null | undefined
): PendingSyncOperation[] {
  const uid = cleanStorageUid(userId);
  if (!uid) return [];
  const raw = readJson<unknown>(`${SYNC_QUEUE_PREFIX}${uid}`, []);
  return Array.isArray(raw) ? sanitizePendingSyncOps(raw as PendingSyncOperation[]) : [];
}

export function saveSyncQueue(
  userId: string | null | undefined,
  queue: PendingSyncOperation[]
): void {
  const uid = cleanStorageUid(userId);
  if (!uid) return;
  writeJson(`${SYNC_QUEUE_PREFIX}${uid}`, sanitizePendingSyncOps(queue));
}

export function getNotifiedMap(
  userId: string | null | undefined
): Record<string, string> {
  const uid = cleanStorageUid(userId);
  if (!uid) return {};
  const raw = readJson<unknown>(`${NOTIFIED_PREFIX}${uid}`, {});
  if (!isPlainRecord(raw)) return {};
  const safeMap: Record<string, string> = {};
  for (const key of Object.keys(raw)) {
    const cleanKey = key.trim();
    if (!cleanKey || UNSAFE_OBJECT_KEYS.has(cleanKey)) continue;
    const val = raw[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      safeMap[cleanKey] = val;
    }
  }
  return safeMap;
}

export function markAssignmentNotified(
  userId: string | null | undefined,
  assignmentId: string
): void {
  const uid = cleanStorageUid(userId);
  if (!uid || typeof assignmentId !== 'string') return;
  const cleanId = assignmentId.trim();
  if (!cleanId || cleanId.length > 128 || UNSAFE_OBJECT_KEYS.has(cleanId)) return;
  const map = getNotifiedMap(uid);
  map[cleanId] = new Date().toISOString();
  writeJson(`${NOTIFIED_PREFIX}${uid}`, map);
}

export interface StoredPomodoroStats {
  completedSessions: number;
  totalFocusMinutes: number;
  lastSessionDate: string;
}

export function loadPomodoroStats(
  userId: string | null | undefined
): StoredPomodoroStats {
  const defaultStats: StoredPomodoroStats = {
    completedSessions: 0,
    totalFocusMinutes: 0,
    lastSessionDate: '',
  };
  const uid = cleanStorageUid(userId);
  if (!uid) return defaultStats;
  const raw = readJson<unknown>(`${POMODORO_PREFIX}${uid}`, defaultStats);
  return normalizeStoredPomodoroStats(raw);
}

export function savePomodoroStats(
  userId: string | null | undefined,
  stats: StoredPomodoroStats
): void {
  const uid = cleanStorageUid(userId);
  if (!uid) return;
  writeJson(`${POMODORO_PREFIX}${uid}`, normalizeStoredPomodoroStats(stats));
}

export function loadChatHistory(userId: string | null | undefined): ChatMessage[] {
  const uid = cleanStorageUid(userId);
  if (!uid) return [];
  const raw = readJson<unknown>(`${CHAT_PREFIX}${uid}`, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry): entry is ChatMessage => {
      if (!isPlainRecord(entry)) return false;
      if (typeof entry.id !== 'string' || !entry.id.trim()) return false;
      if (entry.role !== 'user' && entry.role !== 'model') return false;
      if (typeof entry.text !== 'string' || !entry.text.trim()) return false;
      if (typeof entry.timestamp !== 'string') return false;
      return true;
    })
    .map((entry) => ({
      id: entry.id,
      role: entry.role,
      text: entry.text,
      timestamp: entry.timestamp,
    }));
}

export function saveChatHistory(
  userId: string | null | undefined,
  messages: ChatMessage[]
): void {
  const uid = cleanStorageUid(userId);
  if (!uid) return;
  writeJson(`${CHAT_PREFIX}${uid}`, messages);
}

export interface LogoutStorageCleanupResult {
  chatCleared: boolean;
  cachesCleared: boolean;
  preservedForPendingSync: boolean;
}

function removeStorageKeySafe(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storage removal errors
  }
}

/**
 * Clears local student data for the signing-out UID only, subject to strict safety rules:
 * - Always removes local-only AI chat history (`sat_chat_v1_<uid>`).
 * - Removes synced entity caches ONLY when zero pending offline sync operations exist
 *   for that UID; otherwise preserves the sync queue and all local data needed for sync.
 * - Never touches other UIDs' keys or device preferences (such as remembered email).
 */
export function clearUserLocalStorageOnLogout(
  userId: string | null | undefined,
  options?: { syncQueue?: PendingSyncOperation[] }
): LogoutStorageCleanupResult {
  const uid = cleanStorageUid(userId);
  if (!uid) {
    return {
      chatCleared: false,
      cachesCleared: false,
      preservedForPendingSync: false,
    };
  }

  // Local-only chat history is never synced and can always be removed on explicit logout.
  removeStorageKeySafe(`${CHAT_PREFIX}${uid}`);

  const storedQueue = loadSyncQueue(uid);
  const callerQueue = Array.isArray(options?.syncQueue) ? options.syncQueue : [];
  const hasPendingSyncOps = storedQueue.length > 0 || callerQueue.length > 0;

  if (hasPendingSyncOps) {
    return {
      chatCleared: true,
      cachesCleared: false,
      preservedForPendingSync: true,
    };
  }

  removeStorageKeySafe(`${ASSIGNMENTS_PREFIX}${uid}`);
  removeStorageKeySafe(`${TODOS_PREFIX}${uid}`);
  removeStorageKeySafe(`${STUDY_PLAN_PREFIX}${uid}`);
  removeStorageKeySafe(`${STUDY_PLAN_META_PREFIX}${uid}`);
  removeStorageKeySafe(`${STUDY_PLAN_BACKUP_PREFIX}${uid}`);
  removeStorageKeySafe(`${SYNC_QUEUE_PREFIX}${uid}`);
  removeStorageKeySafe(`${NOTIFIED_PREFIX}${uid}`);
  removeStorageKeySafe(`${POMODORO_PREFIX}${uid}`);

  return {
    chatCleared: true,
    cachesCleared: true,
    preservedForPendingSync: false,
  };
}

