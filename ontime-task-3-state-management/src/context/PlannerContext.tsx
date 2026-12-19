import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
} from 'react';
import {
  auth,
  deleteAssignmentFromFirestore,
  deleteTodoFromFirestore,
  isStudyPlanConflictError,
  saveAssignmentToFirestore,
  savePomodoroStatsToFirestore,
  saveStudyPlanToFirestore,
  saveTodoToFirestore,
  subscribePomodoroStats,
  subscribeStudyPlan,
  subscribeUserAssignments,
  subscribeUserTodos,
  toggleAssignmentInFirestore,
  toggleTodoInFirestore,
} from '../firebase';
import type {
  ActiveTab,
  Assignment,
  AssignmentFilter,
  AssignmentFormInput,
  PendingSyncOperation,
  StudentUser,
  StudyPlanResponse,
  SyncStatusState,
  TodoItem,
} from '../types';
import {
  filterAssignments,
  getDeadlineStatus,
  isDueWithin24Hours,
  isValidFirestoreId,
  sortAssignmentsByDueDate,
} from '../utils/assignments';
import {
  POMODORO_PHASE_LABELS,
  formatTimerSeconds,
  type PomodoroPhase,
} from '../utils/pomodoro';
import {
  appendStudyPlanConflictBackup,
  createSampleAssignments,
  getNotifiedMap,
  loadLocalAssignments,
  loadLocalStudyPlan,
  loadLocalTodos,
  loadPomodoroStats,
  loadStudyPlanMeta,
  loadSyncQueue,
  markAssignmentNotified,
  saveLocalAssignments,
  saveLocalStudyPlan,
  saveLocalTodos,
  savePomodoroStats,
  saveStudyPlanMeta,
  saveSyncQueue,
} from '../utils/storage';
import {
  POMODORO_OP_KEY,
  enqueueSyncOperation,
  getSyncStatusSummary,
  isConflictOperation,
  isRetryableNetworkError,
  resolveStudyPlanConflictInQueue,
} from '../utils/syncQueue';
import {
  createSessionGuard,
  filterOwnedQueue,
  isOperationOwnedByUid,
} from '../utils/sessionIsolation';
import { createTodoItem, getTodoMetrics, sortTodos } from '../utils/todos';
import { sanitizeUiErrorMessage } from '../utils/errorSanitization';
import { generateSecureId } from '../utils/random';
import {
  createInitialPlannerState,
  plannerReducer,
  type PomodoroState,
} from './plannerReducer';

const BASE_TITLE = 'OnTime';

function playCompletionChime(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    [523.25, 659.25].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.16);
      gain.gain.setValueAtTime(0.08, now + idx * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.16 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.16);
      osc.stop(now + idx * 0.16 + 0.36);
    });

    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 800);
  } catch {
    // Audio playback may be blocked in restricted contexts
  }
}

export interface AssignmentStats {
  overdue: number;
  dueSoon: number;
  safe: number;
  completed: number;
}

export interface PlannerContextValue {
  user: StudentUser | null;
  assignments: Assignment[];
  sortedAssignments: Assignment[];
  filteredAssignments: Assignment[];
  pendingAssignments: Assignment[];
  dueWithin24h: Assignment[];
  stats: AssignmentStats;

  todos: TodoItem[];
  sortedTodos: TodoItem[];
  todoMetrics: { total: number; completed: number; pending: number };

  studyPlan: StudyPlanResponse | null;
  pomodoro: PomodoroState;

  filter: AssignmentFilter;
  searchQuery: string;
  activeTab: ActiveTab;
  isAssignmentModalOpen: boolean;
  editingAssignment: Assignment | null;
  now: Date;
  notificationPermission: NotificationPermission | 'unsupported';
  syncStatus: SyncStatusState;
  subscriptionError: string | null;

  setActiveTab: (tab: ActiveTab) => void;
  setFilter: (filter: AssignmentFilter) => void;
  setSearchQuery: (query: string) => void;
  openAssignmentModal: (editing?: Assignment | null) => void;
  closeAssignmentModal: () => void;

  saveAssignment: (input: AssignmentFormInput, existingId?: string) => void;
  toggleAssignmentDone: (assignment: Assignment) => void;
  deleteAssignment: (assignment: Assignment) => void;
  loadSampleAssignments: () => void;

  addTodo: (text: string) => void;
  toggleTodo: (todo: TodoItem) => void;
  deleteTodo: (todoId: string) => void;
  clearCompletedTodos: () => void;

  saveStudyPlan: (plan: StudyPlanResponse) => void;
  resolveStudyPlanConflict: (
    resolution: 'keep_local' | 'keep_latest_local' | 'keep_server'
  ) => void;

  togglePomodoroRunning: () => void;
  selectPomodoroPhase: (phase: PomodoroPhase) => void;
  resetPomodoro: () => void;
  skipPomodoroPhase: () => void;
  selectPomodoroAssignment: (assignmentId: string) => void;
  focusAssignment: (assignment: Assignment) => void;

  requestNotifications: () => Promise<void>;
  retrySync: () => void;
}

const PlannerContext = createContext<PlannerContextValue | null>(null);

interface PlannerProviderProps {
  user: StudentUser | null;
  firebaseAuthReady: boolean;
  firebaseUid: string | null;
  children: React.ReactNode;
}

export const PlannerProvider: React.FC<PlannerProviderProps> = ({
  user,
  firebaseAuthReady,
  firebaseUid,
  children,
}) => {
  const initialPerm: NotificationPermission | 'unsupported' =
    typeof window !== 'undefined' && 'Notification' in window
      ? Notification.permission
      : 'unsupported';

  const [state, dispatch] = useReducer(
    plannerReducer,
    initialPerm,
    createInitialPlannerState
  );

  // Track active session identity & hydrated UID so logout/switch never writes or commits stale data
  const sessionGuardRef = useRef(createSessionGuard(null));
  const hydratedUidRef = useRef<string | null>(null);
  const quarantinedQueueRef = useRef<PendingSyncOperation[]>([]);
  const syncRunCounterRef = useRef(0);
  const activeSyncRunRef = useRef<{ runId: number; sessionId: number; uid: string } | null>(null);

  // Hydrate per-user local caches immediately on verified user login, reset on logout
  useEffect(() => {
    if (!user || !user.emailVerified) {
      sessionGuardRef.current.transition(null);
      hydratedUidRef.current = null;
      quarantinedQueueRef.current = [];
      activeSyncRunRef.current = null;
      dispatch({ type: 'RESET_STATE' });
      return;
    }

    sessionGuardRef.current.transition(user.uid);
    const cachedAssignments = loadLocalAssignments(user.uid);
    const cachedTodos = loadLocalTodos(user.uid);
    const cachedPlan = loadLocalStudyPlan(user.uid);
    const cachedPlanMeta = loadStudyPlanMeta(user.uid);
    const cachedPomodoro = loadPomodoroStats(user.uid);
    const rawQueue = loadSyncQueue(user.uid);

    // Partition queue: accept legacy entries lacking ownerUid only from this user's own storage key,
    // and preserve any foreign-UID operations untouched in quarantine without executing them.
    const partitioned = filterOwnedQueue(rawQueue, user.uid, {
      allowLegacyMissingOwner: true,
    });
    quarantinedQueueRef.current = partitioned.quarantined;
    let cachedQueue = partitioned.owned;

    // Preserve any pre-existing local Pomodoro sessions for Firestore sync
    if (
      (cachedPomodoro.completedSessions > 0 || cachedPomodoro.totalFocusMinutes > 0) &&
      !cachedQueue.some((op) => op.key === POMODORO_OP_KEY)
    ) {
      cachedQueue = enqueueSyncOperation(cachedQueue, {
        key: POMODORO_OP_KEY,
        ownerUid: user.uid,
        kind: 'pomodoro_stats_save',
        stats: cachedPomodoro,
        queuedAt: new Date().toISOString(),
      });
    }

    hydratedUidRef.current = user.uid;
    dispatch({
      type: 'HYDRATE_USER_DATA',
      uid: user.uid,
      assignments: cachedAssignments,
      todos: cachedTodos,
      studyPlan: cachedPlan,
      studyPlanServerVersion: cachedPlanMeta.serverVersion,
      studyPlanServerExists: cachedPlanMeta.serverExists,
      pomodoroStats: cachedPomodoro,
      syncQueue: cachedQueue,
    });
  }, [user]);

  // Persist domain slices to per-user localStorage whenever they change for the hydrated user
  useEffect(() => {
    if (!user || hydratedUidRef.current !== user.uid || state.activeUid !== user.uid) return;
    saveLocalAssignments(user.uid, state.assignments);
  }, [user, state.activeUid, state.assignments]);

  useEffect(() => {
    if (!user || hydratedUidRef.current !== user.uid || state.activeUid !== user.uid) return;
    saveLocalTodos(user.uid, state.todos);
  }, [user, state.activeUid, state.todos]);

  useEffect(() => {
    if (!user || hydratedUidRef.current !== user.uid || state.activeUid !== user.uid) return;
    saveLocalStudyPlan(user.uid, state.studyPlan);
  }, [user, state.activeUid, state.studyPlan]);

  useEffect(() => {
    if (!user || hydratedUidRef.current !== user.uid || state.activeUid !== user.uid) return;
    saveStudyPlanMeta(user.uid, {
      serverVersion: state.studyPlanServerVersion,
      serverExists: state.studyPlanServerExists,
    });
  }, [user, state.activeUid, state.studyPlanServerVersion, state.studyPlanServerExists]);

  useEffect(() => {
    if (!user || hydratedUidRef.current !== user.uid || state.activeUid !== user.uid) return;
    savePomodoroStats(user.uid, state.pomodoro.stats);
  }, [user, state.activeUid, state.pomodoro.stats]);

  useEffect(() => {
    if (!user || hydratedUidRef.current !== user.uid || state.activeUid !== user.uid) return;
    // Preserve any quarantined foreign operations untouched without mixing them into active execution
    saveSyncQueue(user.uid, [...state.syncQueue, ...quarantinedQueueRef.current]);
  }, [user, state.activeUid, state.syncQueue]);

  // Attach real-time Firestore listeners for Assignments, To-Dos, Pomodoro stats, and Weekly Study Plan
  useEffect(() => {
    if (
      !user ||
      !user.emailVerified ||
      !firebaseAuthReady ||
      firebaseUid !== user.uid
    ) {
      return;
    }

    const listenerUid = user.uid;
    const listenerSessionId = sessionGuardRef.current.current().sessionId;
    let active = true;
    const canDispatch = () =>
      active &&
      sessionGuardRef.current.isCurrent(listenerSessionId, listenerUid) &&
      auth.currentUser?.uid === listenerUid;

    const unsubAssignments = subscribeUserAssignments(
      listenerUid,
      (remoteItems) => {
        if (!canDispatch()) return;
        dispatch({
          type: 'REMOTE_ASSIGNMENTS_RECEIVED',
          expectedUid: listenerUid,
          assignments: remoteItems,
        });
      },
      (err) => {
        if (!canDispatch()) return;
        dispatch({
          type: 'SET_SUBSCRIPTION_ERROR',
          expectedUid: listenerUid,
          error: sanitizeUiErrorMessage(
            err?.message,
            'Cloud sync encountered an issue. Working from your saved device copy.'
          ),
        });
      }
    );

    const unsubTodos = subscribeUserTodos(
      listenerUid,
      (remoteTodos) => {
        if (!canDispatch()) return;
        dispatch({
          type: 'REMOTE_TODOS_RECEIVED',
          expectedUid: listenerUid,
          todos: remoteTodos,
        });
      },
      (err) => {
        if (!canDispatch()) return;
        dispatch({
          type: 'SET_SUBSCRIPTION_ERROR',
          expectedUid: listenerUid,
          error: sanitizeUiErrorMessage(
            err?.message,
            'Cloud sync encountered an issue. Working from your saved device copy.'
          ),
        });
      }
    );

    const unsubPomodoro = subscribePomodoroStats(
      listenerUid,
      (remoteStats) => {
        if (!canDispatch()) return;
        dispatch({
          type: 'REMOTE_POMODORO_STATS_RECEIVED',
          expectedUid: listenerUid,
          stats: remoteStats,
        });
      },
      (err) => {
        if (!canDispatch()) return;
        dispatch({
          type: 'SET_SUBSCRIPTION_ERROR',
          expectedUid: listenerUid,
          error: sanitizeUiErrorMessage(
            err?.message,
            'Cloud sync encountered an issue. Working from your saved device copy.'
          ),
        });
      }
    );

    const unsubStudyPlan = subscribeStudyPlan(
      listenerUid,
      (remotePlan, meta) => {
        if (!canDispatch()) return;
        dispatch({
          type: 'REMOTE_STUDY_PLAN_RECEIVED',
          expectedUid: listenerUid,
          plan: remotePlan,
          serverVersion: meta?.serverVersion,
          serverExists: meta?.serverExists,
          hasPendingWrites: meta?.hasPendingWrites,
        });
      },
      (err) => {
        if (!canDispatch()) return;
        dispatch({
          type: 'SET_SUBSCRIPTION_ERROR',
          expectedUid: listenerUid,
          error: sanitizeUiErrorMessage(
            err?.message,
            'Cloud sync encountered an issue. Working from your saved device copy.'
          ),
        });
      }
    );

    return () => {
      active = false;
      unsubAssignments();
      unsubTodos();
      unsubPomodoro();
      unsubStudyPlan();
    };
  }, [user, firebaseAuthReady, firebaseUid]);

  // Execute a single queued Firestore write operation
  const executeSyncOperation = useCallback(
    async (uid: string, op: PendingSyncOperation) => {
      if (!isOperationOwnedByUid(op, uid)) {
        throw new Error('Blocked sync operation due to account ownership mismatch.');
      }
      if (!auth.currentUser || auth.currentUser.uid !== uid) {
        throw new Error('Authentication mismatch: active user does not own this record.');
      }
      switch (op.kind) {
        case 'assignment_upsert':
          await saveAssignmentToFirestore(op.assignment, op.isNew);
          return;
        case 'assignment_toggle':
          await toggleAssignmentInFirestore(uid, op.assignmentId, op.completed);
          return;
        case 'assignment_delete':
          await deleteAssignmentFromFirestore(uid, op.assignmentId);
          return;
        case 'todo_upsert':
          await saveTodoToFirestore(op.todo, op.isNew);
          return;
        case 'todo_toggle':
          await toggleTodoInFirestore(uid, op.todoId, op.completed);
          return;
        case 'todo_delete':
          await deleteTodoFromFirestore(uid, op.todoId);
          return;
        case 'pomodoro_stats_save':
          await savePomodoroStatsToFirestore(uid, op.stats);
          return;
        case 'study_plan_save':
          await saveStudyPlanToFirestore(uid, op.plan, {
            baseServerVersion: op.baseServerVersion,
            basePlanExists: op.basePlanExists,
            allowLegacyTimestampOverwrite: op.allowLegacyTimestampOverwrite,
            expectedLegacyServerPlan: op.expectedLegacyServerPlan,
          });
          return;
      }
    },
    []
  );

  // Flush pending offline/queued writes sequentially whenever online & authenticated
  useEffect(() => {
    if (
      !user ||
      !user.emailVerified ||
      !firebaseAuthReady ||
      firebaseUid !== user.uid ||
      state.activeUid !== user.uid
    ) {
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return;
    }

    const nextRunnable = state.syncQueue.find(
      (op) =>
        !op.failedError &&
        !isConflictOperation(op) &&
        isOperationOwnedByUid(op, user.uid)
    );
    if (!nextRunnable || activeSyncRunRef.current) {
      return;
    }

    const runUid = user.uid;
    const runSessionId = sessionGuardRef.current.current().sessionId;
    const thisRunId = (syncRunCounterRef.current += 1);
    let cancelled = false;
    activeSyncRunRef.current = { runId: thisRunId, sessionId: runSessionId, uid: runUid };
    const isRunCurrent = () =>
      !cancelled &&
      sessionGuardRef.current.isCurrent(runSessionId, runUid) &&
      auth.currentUser?.uid === runUid;

    dispatch({ type: 'SYNC_STARTED', expectedUid: runUid });

    void (async () => {
      try {
        if (!isRunCurrent()) return;
        await executeSyncOperation(runUid, nextRunnable);
        if (isRunCurrent()) {
          dispatch({
            type: 'SYNC_OP_SUCCEEDED',
            expectedUid: runUid,
            key: nextRunnable.key,
          });
        }
      } catch (error) {
        if (isRunCurrent()) {
          if (isStudyPlanConflictError(error)) {
            dispatch({
              type: 'SYNC_OP_CONFLICT',
              expectedUid: runUid,
              key: nextRunnable.key,
              conflict: {
                ownerUid: runUid,
                reason: error.reason ?? 'version-mismatch',
                message:
                  error.message ||
                  'Your study plan changed on another device. Both versions are preserved for review.',
                detectedAt: new Date().toISOString(),
                serverPlan: error.serverPlan ?? null,
                serverVersion: error.serverVersion ?? null,
                baseServerVersion: error.baseServerVersion ?? null,
              },
            });
          } else if (!isRetryableNetworkError(error)) {
            const rawMessage =
              error instanceof Error ? error.message : 'Cloud sync failed.';
            const message = sanitizeUiErrorMessage(rawMessage, 'Cloud sync failed.');
            dispatch({
              type: 'SYNC_OP_FAILED',
              expectedUid: runUid,
              key: nextRunnable.key,
              error: message,
            });
          }
        }
      } finally {
        if (activeSyncRunRef.current?.runId === thisRunId) {
          activeSyncRunRef.current = null;
        }
        if (isRunCurrent()) {
          dispatch({ type: 'SYNC_FINISHED', expectedUid: runUid });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    user,
    firebaseAuthReady,
    firebaseUid,
    state.activeUid,
    state.syncQueue,
    executeSyncOperation,
  ]);

  // Automatically resume sync queue when browser regains connectivity
  useEffect(() => {
    if (!user || typeof window === 'undefined') return;
    const handleOnline = () => {
      const uid = user.uid;
      if (hydratedUidRef.current !== uid || auth.currentUser?.uid !== uid) return;
      dispatch({ type: 'SYNC_RETRY_REQUESTED', expectedUid: uid });
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [user]);

  // Request Notification permission when verified student signs in
  useEffect(() => {
    if (!user || typeof window === 'undefined' || !('Notification' in window)) {
      return;
    }
    const capturedUid = user.uid;
    const capturedSessionId = sessionGuardRef.current.current().sessionId;
    dispatch({
      type: 'SET_NOTIFICATION_PERMISSION',
      permission: Notification.permission,
    });
    if (Notification.permission === 'default') {
      try {
        void Notification.requestPermission()
          .then((perm) => {
            if (!sessionGuardRef.current.isCurrent(capturedSessionId, capturedUid)) return;
            dispatch({ type: 'SET_NOTIFICATION_PERMISSION', permission: perm });
          })
          .catch(() => {});
      } catch {
        // Ignore synchronous errors in restricted environments
      }
    }
  }, [user]);

  // Tick every 60s and check 24h deadline reminders
  useEffect(() => {
    if (!user || hydratedUidRef.current !== user.uid || state.activeUid !== user.uid) return;

    const checkReminders = () => {
      if (hydratedUidRef.current !== user.uid || state.activeUid !== user.uid) return;
      const currentNow = new Date();
      dispatch({ type: 'SET_NOW', now: currentNow });

      if (
        typeof window === 'undefined' ||
        !('Notification' in window) ||
        Notification.permission !== 'granted'
      ) {
        return;
      }

      const notified = getNotifiedMap(user.uid);
      for (const item of state.assignments) {
        if (item.userId !== user.uid) continue;
                const overdueKey = `overdue-${item.id}`;
        if (
          !item.completed &&
          getDeadlineStatus(item, currentNow) === 'overdue' &&
          !notified[overdueKey]
        ) {
          try {
            new Notification('Assignment overdue', {
              body: `${item.subject}: ${item.title}`,
              tag: `overdue-${item.id}`,
            });
            markAssignmentNotified(user.uid, overdueKey);
          } catch {
            // Ignore notification failures in restricted webviews
          }
        }
        if (isDueWithin24Hours(item, currentNow) && !notified[item.id]) {
          try {
            new Notification('Assignment due within 24 hours', {
              body: `${item.subject}: ${item.title}`,
              tag: `due-24h-${item.id}`,
            });
            markAssignmentNotified(user.uid, item.id);
          } catch {
            // Ignore notification failures in restricted webviews
          }
        }
      }
    };

    checkReminders();
    const intervalId = window.setInterval(checkReminders, 60_000);
    return () => window.clearInterval(intervalId);
  }, [user, state.activeUid, state.assignments]);

  // Centralized 1-second Pomodoro countdown (survives Dashboard <-> Focus tab switches)
  useEffect(() => {
    if (!state.pomodoro.isRunning) return;
    const timerId = window.setInterval(() => {
      dispatch({ type: 'POMODORO_TICK' });
    }, 1000);
    return () => window.clearInterval(timerId);
  }, [state.pomodoro.isRunning]);

  // Centralized Pomodoro phase completion handler (updates Overview stats immediately)
  useEffect(() => {
    if (!state.pomodoro.isRunning || state.pomodoro.secondsLeft > 0) return;
    if (!user || state.activeUid !== user.uid) return;

    const activeAssignment = state.assignments.find(
      (a) => !a.completed && a.id === state.pomodoro.selectedAssignmentId
    );
    const completedPhase = state.pomodoro.phase;
    const nowIso = new Date().toISOString();

    playCompletionChime();
    dispatch({
      type: 'POMODORO_PHASE_COMPLETED',
      expectedUid: user.uid,
      sessionDate: nowIso.slice(0, 10),
      queuedAt: nowIso,
      completedAssignmentTitle: activeAssignment?.title ?? null,
    });

    if (
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'granted'
    ) {
      try {
        new Notification(
          completedPhase === 'focus'
            ? 'Focus session completed'
            : 'Short break finished',
          {
            body:
              completedPhase === 'focus'
                ? activeAssignment
                  ? `Focus block done for "${activeAssignment.title}".`
                  : 'Focus session completed. Time for a break.'
                : 'Break finished. Ready for your next focus session.',
            tag: 'pomodoro-phase-complete',
          }
        );
      } catch {
        // Ignore restricted notification errors
      }
    }
  }, [
    user,
    state.activeUid,
    state.pomodoro.isRunning,
    state.pomodoro.secondsLeft,
    state.pomodoro.phase,
    state.pomodoro.selectedAssignmentId,
    state.assignments,
  ]);

  // Keep browser document.title synchronized while Pomodoro runs
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (state.pomodoro.isRunning) {
      document.title = `${formatTimerSeconds(state.pomodoro.secondsLeft)} · ${POMODORO_PHASE_LABELS[state.pomodoro.phase]} — ${BASE_TITLE}`;
    } else {
      document.title = BASE_TITLE;
    }
    return () => {
      document.title = BASE_TITLE;
    };
  }, [state.pomodoro.isRunning, state.pomodoro.secondsLeft, state.pomodoro.phase]);

  // Derived selectors
  const sortedAssignments = useMemo(
    () => sortAssignmentsByDueDate(state.assignments),
    [state.assignments]
  );

  const filteredAssignments = useMemo(() => {
    const byTab = filterAssignments(sortedAssignments, state.filter);
    const q = state.searchQuery.trim().toLowerCase();
    if (!q) return byTab;
    return byTab.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.subject.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
    );
  }, [sortedAssignments, state.filter, state.searchQuery]);

  const pendingAssignments = useMemo(
    () => sortedAssignments.filter((a) => !a.completed),
    [sortedAssignments]
  );

  const dueWithin24h = useMemo(
    () => pendingAssignments.filter((a) => isDueWithin24Hours(a, state.now)),
    [pendingAssignments, state.now]
  );

  const stats = useMemo<AssignmentStats>(() => {
    let overdue = 0;
    let dueSoon = 0;
    let safe = 0;
    let completed = 0;

    for (const item of state.assignments) {
      const status = getDeadlineStatus(item, state.now);
      if (status === 'overdue') overdue += 1;
      else if (status === 'due_soon') dueSoon += 1;
      else if (status === 'safe') safe += 1;
      else completed += 1;
    }

    return { overdue, dueSoon, safe, completed };
  }, [state.assignments, state.now]);

  const sortedTodos = useMemo(() => sortTodos(state.todos), [state.todos]);
  const todoMetrics = useMemo(() => getTodoMetrics(state.todos), [state.todos]);
  const syncStatus = useMemo(
    () => getSyncStatusSummary(state.syncQueue, state.isSyncing),
    [state.syncQueue, state.isSyncing]
  );

  // Actions
  const setActiveTab = useCallback((tab: ActiveTab) => {
    dispatch({ type: 'SET_ACTIVE_TAB', tab });
  }, []);

  const setFilter = useCallback((filter: AssignmentFilter) => {
    dispatch({ type: 'SET_FILTER', filter });
  }, []);

  const setSearchQuery = useCallback((query: string) => {
    dispatch({ type: 'SET_SEARCH_QUERY', query });
  }, []);

  const openAssignmentModal = useCallback((editing: Assignment | null = null) => {
    dispatch({ type: 'OPEN_ASSIGNMENT_MODAL', editing });
  }, []);

  const closeAssignmentModal = useCallback(() => {
    dispatch({ type: 'CLOSE_ASSIGNMENT_MODAL' });
  }, []);

  const saveAssignment = useCallback(
    (input: AssignmentFormInput, existingId?: string) => {
      if (!user || hydratedUidRef.current !== user.uid || state.activeUid !== user.uid) return;
      const timestamp = new Date().toISOString();
      const isNew = !existingId;
      const existing = existingId
        ? state.assignments.find((a) => a.id === existingId && a.userId === user.uid)
        : undefined;

      const assignment: Assignment = existingId
        ? {
            id: existingId,
            userId: user.uid,
            subject: input.subject,
            title: input.title,
            description: input.description,
            dueDate: input.dueDate,
            priority: input.priority,
            completed: existing?.completed ?? false,
            createdAt: existing?.createdAt ?? timestamp,
            updatedAt: timestamp,
          }
        : {
            id: generateSecureId('asg', Date.now(), 8),
            userId: user.uid,
            subject: input.subject,
            title: input.title,
            description: input.description,
            dueDate: input.dueDate,
            priority: input.priority,
            completed: false,
            createdAt: timestamp,
            updatedAt: timestamp,
          };

      dispatch({
        type: 'ASSIGNMENT_SAVED',
        expectedUid: user.uid,
        assignment,
        isNew,
        queuedAt: timestamp,
      });
    },
    [user, state.activeUid, state.assignments]
  );

  const toggleAssignmentDone = useCallback(
    (assignment: Assignment) => {
      if (!user || hydratedUidRef.current !== user.uid || assignment.userId !== user.uid) return;
      const timestamp = new Date().toISOString();
      dispatch({
        type: 'ASSIGNMENT_TOGGLED',
        expectedUid: user.uid,
        assignmentId: assignment.id,
        completed: !assignment.completed,
        updatedAt: timestamp,
        queuedAt: timestamp,
      });
    },
    [user]
  );

  const deleteAssignment = useCallback(
    (assignment: Assignment) => {
      if (!user || hydratedUidRef.current !== user.uid || assignment.userId !== user.uid) return;
      dispatch({
        type: 'ASSIGNMENT_DELETED',
        expectedUid: user.uid,
        assignmentId: assignment.id,
        queuedAt: new Date().toISOString(),
      });
    },
    [user]
  );

  const loadSampleAssignments = useCallback(() => {
    if (!user || hydratedUidRef.current !== user.uid || state.activeUid !== user.uid) return;
    const samples = createSampleAssignments(user.uid);
    dispatch({
      type: 'ASSIGNMENTS_SAMPLES_LOADED',
      expectedUid: user.uid,
      samples,
      queuedAt: new Date().toISOString(),
    });
  }, [user, state.activeUid]);

    // Remove demo assignments (IDs starting with "sample_") left over from the old sample feature.
  useEffect(() => {
    if (!user || hydratedUidRef.current !== user.uid || state.activeUid !== user.uid) return;
    for (const item of state.assignments) {
      if (item.id.startsWith('sample_') && item.userId === user.uid) {
        deleteAssignment(item);
      }
    }
  }, [user, state.activeUid, state.assignments, deleteAssignment]);
  const addTodo = useCallback(
    (text: string) => {
      if (!user || hydratedUidRef.current !== user.uid || state.activeUid !== user.uid) return;
      const now = new Date();
      const todo = createTodoItem(user.uid, text, now);
      dispatch({
        type: 'TODO_ADDED',
        expectedUid: user.uid,
        todo,
        queuedAt: now.toISOString(),
      });
    },
    [user, state.activeUid]
  );

  const toggleTodo = useCallback(
    (todo: TodoItem) => {
      if (!user || hydratedUidRef.current !== user.uid || state.activeUid !== user.uid || todo.userId !== user.uid) return;
      const timestamp = new Date().toISOString();
      dispatch({
        type: 'TODO_TOGGLED',
        expectedUid: user.uid,
        todoId: todo.id,
        completed: !todo.completed,
        updatedAt: timestamp,
        queuedAt: timestamp,
      });
    },
    [user, state.activeUid]
  );

  const deleteTodo = useCallback(
    (todoId: string) => {
      if (!user || hydratedUidRef.current !== user.uid || state.activeUid !== user.uid) return;
      if (!isValidFirestoreId(todoId)) return;
      const target = state.todos.find((t) => t.id === todoId);
      if (target && target.userId !== user.uid) return;
      dispatch({
        type: 'TODO_DELETED',
        expectedUid: user.uid,
        todoId,
        queuedAt: new Date().toISOString(),
      });
    },
    [user, state.activeUid, state.todos]
  );

  const clearCompletedTodos = useCallback(() => {
    if (!user || hydratedUidRef.current !== user.uid || state.activeUid !== user.uid) return;
    dispatch({
      type: 'TODOS_CLEARED_COMPLETED',
      expectedUid: user.uid,
      queuedAt: new Date().toISOString(),
    });
  }, [user, state.activeUid]);

  const saveStudyPlan = useCallback(
    (plan: StudyPlanResponse) => {
      if (!user || hydratedUidRef.current !== user.uid || auth.currentUser?.uid !== user.uid) return;
      dispatch({
        type: 'STUDY_PLAN_SAVED',
        expectedUid: user.uid,
        plan,
        queuedAt: new Date().toISOString(),
      });
    },
    [user]
  );

  const resolveStudyPlanConflict = useCallback(
    (resolution: 'keep_local' | 'keep_latest_local' | 'keep_server') => {
      if (!user || hydratedUidRef.current !== user.uid || state.activeUid !== user.uid) return;
      const resolvedAt = new Date().toISOString();
      const preview = resolveStudyPlanConflictInQueue(
        state.syncQueue,
        resolution,
        resolvedAt,
        user.uid
      );
      if (preview.resolved && preview.discardedPlans.length > 0) {
        appendStudyPlanConflictBackup(user.uid, {
          ownerUid: user.uid,
          savedAt: resolvedAt,
          resolution: resolution === 'keep_server' ? 'keep_server' : 'keep_local',
          keptPlan: preview.keptPlan,
          discardedPlans: preview.discardedPlans,
        });
      }
      dispatch({
        type: 'STUDY_PLAN_CONFLICT_RESOLVED',
        expectedUid: user.uid,
        resolution,
        resolvedAt,
      });
    },
    [user, state.activeUid, state.syncQueue]
  );

  const togglePomodoroRunning = useCallback(() => {
    dispatch({ type: 'POMODORO_TOGGLE_RUNNING' });
  }, []);

  const selectPomodoroPhase = useCallback((phase: PomodoroPhase) => {
    dispatch({ type: 'POMODORO_SELECT_PHASE', phase });
  }, []);

  const resetPomodoro = useCallback(() => {
    dispatch({ type: 'POMODORO_RESET' });
  }, []);

  const skipPomodoroPhase = useCallback(() => {
    dispatch({ type: 'POMODORO_SKIP_PHASE' });
  }, []);

  const selectPomodoroAssignment = useCallback((assignmentId: string) => {
    dispatch({ type: 'POMODORO_SELECT_ASSIGNMENT', assignmentId });
  }, []);

  const focusAssignment = useCallback(
    (assignment: Assignment) => {
      if (
        !user ||
        hydratedUidRef.current !== user.uid ||
        state.activeUid !== user.uid ||
        assignment.userId !== user.uid ||
        !isValidFirestoreId(assignment.id)
      ) {
        return;
      }
      dispatch({ type: 'POMODORO_FOCUS_ASSIGNMENT', assignmentId: assignment.id });
    },
    [user, state.activeUid]
  );

  const requestNotifications = useCallback(async () => {
    if (!user || typeof window === 'undefined' || !('Notification' in window)) return;
    const capturedUid = user.uid;
    const capturedSessionId = sessionGuardRef.current.current().sessionId;
    try {
      const perm = await Notification.requestPermission();
      if (!sessionGuardRef.current.isCurrent(capturedSessionId, capturedUid)) return;
      dispatch({ type: 'SET_NOTIFICATION_PERMISSION', permission: perm });
    } catch {
      // Ignore browser block
    }
  }, [user]);

  const retrySync = useCallback(() => {
    if (!user || hydratedUidRef.current !== user.uid || state.activeUid !== user.uid) return;
    dispatch({ type: 'SYNC_RETRY_REQUESTED', expectedUid: user.uid });
  }, [user, state.activeUid]);

  const value = useMemo<PlannerContextValue>(
    () => ({
      user,
      assignments: state.assignments,
      sortedAssignments,
      filteredAssignments,
      pendingAssignments,
      dueWithin24h,
      stats,
      todos: state.todos,
      sortedTodos,
      todoMetrics,
      studyPlan: state.studyPlan,
      pomodoro: state.pomodoro,
      filter: state.filter,
      searchQuery: state.searchQuery,
      activeTab: state.activeTab,
      isAssignmentModalOpen: state.isAssignmentModalOpen,
      editingAssignment: state.editingAssignment,
      now: state.now,
      notificationPermission: state.notificationPermission,
      syncStatus,
      subscriptionError: state.subscriptionError,
      setActiveTab,
      setFilter,
      setSearchQuery,
      openAssignmentModal,
      closeAssignmentModal,
      saveAssignment,
      toggleAssignmentDone,
      deleteAssignment,
      loadSampleAssignments,
      addTodo,
      toggleTodo,
      deleteTodo,
      clearCompletedTodos,
      saveStudyPlan,
      resolveStudyPlanConflict,
      togglePomodoroRunning,
      selectPomodoroPhase,
      resetPomodoro,
      skipPomodoroPhase,
      selectPomodoroAssignment,
      focusAssignment,
      requestNotifications,
      retrySync,
    }),
    [
      user,
      state.assignments,
      sortedAssignments,
      filteredAssignments,
      pendingAssignments,
      dueWithin24h,
      stats,
      state.todos,
      sortedTodos,
      todoMetrics,
      state.studyPlan,
      state.pomodoro,
      state.filter,
      state.searchQuery,
      state.activeTab,
      state.isAssignmentModalOpen,
      state.editingAssignment,
      state.now,
      state.notificationPermission,
      syncStatus,
      state.subscriptionError,
      setActiveTab,
      setFilter,
      setSearchQuery,
      openAssignmentModal,
      closeAssignmentModal,
      saveAssignment,
      toggleAssignmentDone,
      deleteAssignment,
      loadSampleAssignments,
      addTodo,
      toggleTodo,
      deleteTodo,
      clearCompletedTodos,
      saveStudyPlan,
      resolveStudyPlanConflict,
      togglePomodoroRunning,
      selectPomodoroPhase,
      resetPomodoro,
      skipPomodoroPhase,
      selectPomodoroAssignment,
      focusAssignment,
      requestNotifications,
      retrySync,
    ]
  );

  return (
    <PlannerContext.Provider value={value}>{children}</PlannerContext.Provider>
  );
};

export function usePlanner(): PlannerContextValue {
  const ctx = useContext(PlannerContext);
  if (!ctx) {
    throw new Error('usePlanner must be used within a PlannerProvider.');
  }
  return ctx;
}
