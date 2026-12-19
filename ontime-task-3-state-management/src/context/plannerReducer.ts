import type {
  ActiveTab,
  Assignment,
  AssignmentFilter,
  PendingSyncOperation,
  StudyPlanConflictInfo,
  StudyPlanResponse,
  TodoItem,
} from '../types';
import {
  POMODORO_DURATIONS_SEC,
  POMODORO_PHASE_LABELS,
  getNextPomodoroPhase,
  pickDefaultFocusAssignmentId,
  type PomodoroPhase,
  type PomodoroStats,
} from '../utils/pomodoro';
import {
  POMODORO_OP_KEY,
  STUDY_PLAN_OP_KEY,
  assignmentOpKey,
  clearOperationErrors,
  enqueueSyncOperation,
  markOperationConflict,
  markOperationFailed,
  reconcileAssignmentsWithQueue,
  reconcileTodosWithQueue,
  removeOperation,
  resolveStudyPlanConflictInQueue,
  todoOpKey,
} from '../utils/syncQueue';

export interface PomodoroState {
  phase: PomodoroPhase;
  secondsLeft: number;
  isRunning: boolean;
  selectedAssignmentId: string | null;
  stats: PomodoroStats;
  statusNotice: string | null;
}

export interface PlannerState {
  activeUid: string | null;
  assignments: Assignment[];
  todos: TodoItem[];
  studyPlan: StudyPlanResponse | null;
  studyPlanServerVersion: string | null;
  studyPlanServerExists: boolean | undefined;
  filter: AssignmentFilter;
  searchQuery: string;
  activeTab: ActiveTab;
  isAssignmentModalOpen: boolean;
  editingAssignment: Assignment | null;
  now: Date;
  notificationPermission: NotificationPermission | 'unsupported';
  pomodoro: PomodoroState;
  syncQueue: PendingSyncOperation[];
  isSyncing: boolean;
  subscriptionError: string | null;
}

export const INITIAL_POMODORO_STATS: PomodoroStats = {
  completedSessions: 0,
  totalFocusMinutes: 0,
  lastSessionDate: '',
};

export function createInitialPlannerState(
  initialPermission: NotificationPermission | 'unsupported' = 'unsupported'
): PlannerState {
  return {
    activeUid: null,
    assignments: [],
    todos: [],
    studyPlan: null,
    studyPlanServerVersion: null,
    studyPlanServerExists: undefined,
    filter: 'all',
    searchQuery: '',
    activeTab: 'assignments',
    isAssignmentModalOpen: false,
    editingAssignment: null,
    now: new Date(),
    notificationPermission: initialPermission,
    pomodoro: {
      phase: 'focus',
      secondsLeft: POMODORO_DURATIONS_SEC.focus,
      isRunning: false,
      selectedAssignmentId: null,
      stats: { ...INITIAL_POMODORO_STATS },
      statusNotice: null,
    },
    syncQueue: [],
    isSyncing: false,
    subscriptionError: null,
  };
}

export type PlannerAction =
  | {
      type: 'HYDRATE_USER_DATA';
      uid?: string;
      assignments: Assignment[];
      todos: TodoItem[];
      studyPlan: StudyPlanResponse | null;
      studyPlanServerVersion?: string | null;
      studyPlanServerExists?: boolean | undefined;
      pomodoroStats: PomodoroStats;
      syncQueue: PendingSyncOperation[];
    }
  | { type: 'RESET_STATE' }
  | { type: 'SET_ACTIVE_TAB'; tab: ActiveTab }
  | { type: 'SET_FILTER'; filter: AssignmentFilter }
  | { type: 'SET_SEARCH_QUERY'; query: string }
  | { type: 'OPEN_ASSIGNMENT_MODAL'; editing: Assignment | null }
  | { type: 'CLOSE_ASSIGNMENT_MODAL' }
  | { type: 'SET_NOW'; now: Date }
  | {
      type: 'SET_NOTIFICATION_PERMISSION';
      permission: NotificationPermission | 'unsupported';
    }
  | {
      type: 'ASSIGNMENT_SAVED';
      expectedUid?: string;
      assignment: Assignment;
      isNew: boolean;
      queuedAt: string;
    }
  | {
      type: 'ASSIGNMENT_TOGGLED';
      expectedUid?: string;
      assignmentId: string;
      completed: boolean;
      updatedAt: string;
      queuedAt: string;
    }
  | {
      type: 'ASSIGNMENT_DELETED';
      expectedUid?: string;
      assignmentId: string;
      queuedAt: string;
    }
  | {
      type: 'ASSIGNMENTS_SAMPLES_LOADED';
      expectedUid?: string;
      samples: Assignment[];
      queuedAt: string;
    }
  | {
      type: 'REMOTE_ASSIGNMENTS_RECEIVED';
      expectedUid?: string;
      assignments: Assignment[];
    }
  | { type: 'TODO_ADDED'; expectedUid?: string; todo: TodoItem; queuedAt: string }
  | {
      type: 'TODO_TOGGLED';
      expectedUid?: string;
      todoId: string;
      completed: boolean;
      updatedAt: string;
      queuedAt: string;
    }
  | { type: 'TODO_DELETED'; expectedUid?: string; todoId: string; queuedAt: string }
  | { type: 'TODOS_CLEARED_COMPLETED'; expectedUid?: string; queuedAt: string }
  | { type: 'REMOTE_TODOS_RECEIVED'; expectedUid?: string; todos: TodoItem[] }
  | {
      type: 'STUDY_PLAN_SAVED';
      expectedUid?: string;
      plan: StudyPlanResponse;
      queuedAt: string;
    }
  | {
      type: 'REMOTE_STUDY_PLAN_RECEIVED';
      expectedUid?: string;
      plan: StudyPlanResponse | null;
      serverVersion?: string | null;
      serverExists?: boolean;
      hasPendingWrites?: boolean;
    }
  | {
      type: 'STUDY_PLAN_CONFLICT_RESOLVED';
      expectedUid?: string;
      resolution: 'keep_local' | 'keep_latest_local' | 'keep_server';
      resolvedAt: string;
    }
  | { type: 'POMODORO_TICK' }
  | { type: 'POMODORO_TOGGLE_RUNNING' }
  | { type: 'POMODORO_SELECT_PHASE'; phase: PomodoroPhase }
  | { type: 'POMODORO_RESET' }
  | { type: 'POMODORO_SKIP_PHASE' }
  | { type: 'POMODORO_SELECT_ASSIGNMENT'; assignmentId: string }
  | { type: 'POMODORO_FOCUS_ASSIGNMENT'; assignmentId: string }
  | {
      type: 'POMODORO_PHASE_COMPLETED';
      expectedUid?: string;
      sessionDate: string;
      queuedAt: string;
      completedAssignmentTitle?: string | null;
    }
  | {
      type: 'REMOTE_POMODORO_STATS_RECEIVED';
      expectedUid?: string;
      stats: PomodoroStats | null;
    }
  | { type: 'SYNC_STARTED'; expectedUid?: string }
  | { type: 'SYNC_FINISHED'; expectedUid?: string }
  | { type: 'SYNC_OP_SUCCEEDED'; expectedUid?: string; key: string }
  | { type: 'SYNC_OP_FAILED'; expectedUid?: string; key: string; error: string }
  | {
      type: 'SYNC_OP_CONFLICT';
      expectedUid?: string;
      key: string;
      conflict: StudyPlanConflictInfo;
    }
  | { type: 'SYNC_RETRY_REQUESTED'; expectedUid?: string }
  | { type: 'SET_SUBSCRIPTION_ERROR'; expectedUid?: string; error: string | null };

function isActionAuthorizedForState(
  state: PlannerState,
  expectedUid?: string
): boolean {
  if (expectedUid === undefined) {
    return true;
  }
  return state.activeUid !== null && state.activeUid === expectedUid;
}

function ownerFieldForState(state: PlannerState): { ownerUid?: string } {
  return state.activeUid ? { ownerUid: state.activeUid } : {};
}

function resolveSelectedAssignmentId(
  assignments: Assignment[],
  currentSelectedId: string | null
): string | null {
  if (currentSelectedId === '__general__') {
    return '__general__';
  }
  const pending = assignments.filter((a) => !a.completed);
  return pickDefaultFocusAssignmentId(pending, currentSelectedId);
}

export function plannerReducer(
  state: PlannerState,
  action: PlannerAction
): PlannerState {
  switch (action.type) {
    case 'HYDRATE_USER_DATA': {
      const nextActiveUid = action.uid ?? null;
      const reconciledAssignments = reconcileAssignmentsWithQueue(
        action.assignments,
        action.syncQueue,
        nextActiveUid ?? undefined
      );
      const reconciledTodos = reconcileTodosWithQueue(
        action.todos,
        action.syncQueue,
        nextActiveUid ?? undefined
      );
      return {
        ...state,
        activeUid: nextActiveUid,
        assignments: reconciledAssignments,
        todos: reconciledTodos,
        studyPlan: action.studyPlan,
        studyPlanServerVersion: action.studyPlanServerVersion ?? null,
        studyPlanServerExists: action.studyPlanServerExists,
        syncQueue: action.syncQueue,
        isSyncing: false,
        subscriptionError: null,
        activeTab: 'assignments',
        filter: 'all',
        searchQuery: '',
        isAssignmentModalOpen: false,
        editingAssignment: null,
        pomodoro: {
          phase: 'focus',
          secondsLeft: POMODORO_DURATIONS_SEC.focus,
          isRunning: false,
          selectedAssignmentId: resolveSelectedAssignmentId(
            reconciledAssignments,
            null
          ),
          stats: action.pomodoroStats,
          statusNotice: null,
        },
      };
    }

    case 'RESET_STATE':
      return {
        ...createInitialPlannerState(state.notificationPermission),
        now: state.now,
      };

    case 'SET_ACTIVE_TAB':
      return { ...state, activeTab: action.tab };

    case 'SET_FILTER':
      return { ...state, filter: action.filter };

    case 'SET_SEARCH_QUERY':
      return {
        ...state,
        searchQuery: action.query,
        activeTab:
          action.query && state.activeTab !== 'assignments'
            ? 'assignments'
            : state.activeTab,
      };

    case 'OPEN_ASSIGNMENT_MODAL':
      return {
        ...state,
        isAssignmentModalOpen: true,
        editingAssignment: action.editing,
      };

    case 'CLOSE_ASSIGNMENT_MODAL':
      return {
        ...state,
        isAssignmentModalOpen: false,
        editingAssignment: null,
      };

    case 'SET_NOW':
      return { ...state, now: action.now };

    case 'SET_NOTIFICATION_PERMISSION':
      return { ...state, notificationPermission: action.permission };

    case 'ASSIGNMENT_SAVED': {
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      if (state.activeUid && action.assignment.userId !== state.activeUid) return state;
      const nextAssignments = action.isNew
        ? [...state.assignments, action.assignment]
        : state.assignments.map((a) =>
            a.id === action.assignment.id ? action.assignment : a
          );
      const nextQueue = enqueueSyncOperation(state.syncQueue, {
        key: assignmentOpKey(action.assignment.id),
        ...ownerFieldForState(state),
        kind: 'assignment_upsert',
        assignment: action.assignment,
        isNew: action.isNew,
        queuedAt: action.queuedAt,
      });
      return {
        ...state,
        assignments: nextAssignments,
        syncQueue: nextQueue,
        pomodoro: {
          ...state.pomodoro,
          selectedAssignmentId: resolveSelectedAssignmentId(
            nextAssignments,
            state.pomodoro.selectedAssignmentId
          ),
        },
      };
    }

    case 'ASSIGNMENT_TOGGLED': {
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      const nextAssignments = state.assignments.map((a) =>
        a.id === action.assignmentId
          ? { ...a, completed: action.completed, updatedAt: action.updatedAt }
          : a
      );
      const nextQueue = enqueueSyncOperation(state.syncQueue, {
        key: assignmentOpKey(action.assignmentId),
        ...ownerFieldForState(state),
        kind: 'assignment_toggle',
        assignmentId: action.assignmentId,
        completed: action.completed,
        updatedAt: action.updatedAt,
        queuedAt: action.queuedAt,
      });
      return {
        ...state,
        assignments: nextAssignments,
        syncQueue: nextQueue,
        pomodoro: {
          ...state.pomodoro,
          selectedAssignmentId: resolveSelectedAssignmentId(
            nextAssignments,
            state.pomodoro.selectedAssignmentId
          ),
        },
      };
    }

    case 'ASSIGNMENT_DELETED': {
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      const nextAssignments = state.assignments.filter(
        (a) => a.id !== action.assignmentId
      );
      const nextQueue = enqueueSyncOperation(state.syncQueue, {
        key: assignmentOpKey(action.assignmentId),
        ...ownerFieldForState(state),
        kind: 'assignment_delete',
        assignmentId: action.assignmentId,
        queuedAt: action.queuedAt,
      });
      return {
        ...state,
        assignments: nextAssignments,
        syncQueue: nextQueue,
        pomodoro: {
          ...state.pomodoro,
          selectedAssignmentId: resolveSelectedAssignmentId(
            nextAssignments,
            state.pomodoro.selectedAssignmentId
          ),
        },
      };
    }

    case 'ASSIGNMENTS_SAMPLES_LOADED': {
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      const safeSamples = state.activeUid
        ? action.samples.filter((s) => s.userId === state.activeUid)
        : action.samples;
      const nextAssignments = [...state.assignments, ...safeSamples];
      let nextQueue = state.syncQueue;
      for (const sample of safeSamples) {
        nextQueue = enqueueSyncOperation(nextQueue, {
          key: assignmentOpKey(sample.id),
          ...ownerFieldForState(state),
          kind: 'assignment_upsert',
          assignment: sample,
          isNew: true,
          queuedAt: action.queuedAt,
        });
      }
      return {
        ...state,
        assignments: nextAssignments,
        syncQueue: nextQueue,
        pomodoro: {
          ...state.pomodoro,
          selectedAssignmentId: resolveSelectedAssignmentId(
            nextAssignments,
            state.pomodoro.selectedAssignmentId
          ),
        },
      };
    }

    case 'REMOTE_ASSIGNMENTS_RECEIVED': {
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      const reconciled = reconcileAssignmentsWithQueue(
        action.assignments,
        state.syncQueue,
        state.activeUid ?? undefined
      );
      return {
        ...state,
        assignments: reconciled,
        subscriptionError: null,
        pomodoro: {
          ...state.pomodoro,
          selectedAssignmentId: resolveSelectedAssignmentId(
            reconciled,
            state.pomodoro.selectedAssignmentId
          ),
        },
      };
    }

    case 'TODO_ADDED': {
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      if (state.activeUid && action.todo.userId !== state.activeUid) return state;
      const nextTodos = [action.todo, ...state.todos];
      const nextQueue = enqueueSyncOperation(state.syncQueue, {
        key: todoOpKey(action.todo.id),
        ...ownerFieldForState(state),
        kind: 'todo_upsert',
        todo: action.todo,
        isNew: true,
        queuedAt: action.queuedAt,
      });
      return {
        ...state,
        todos: nextTodos,
        syncQueue: nextQueue,
      };
    }

    case 'TODO_TOGGLED': {
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      const nextTodos = state.todos.map((t) =>
        t.id === action.todoId
          ? { ...t, completed: action.completed, updatedAt: action.updatedAt }
          : t
      );
      const nextQueue = enqueueSyncOperation(state.syncQueue, {
        key: todoOpKey(action.todoId),
        ...ownerFieldForState(state),
        kind: 'todo_toggle',
        todoId: action.todoId,
        completed: action.completed,
        updatedAt: action.updatedAt,
        queuedAt: action.queuedAt,
      });
      return {
        ...state,
        todos: nextTodos,
        syncQueue: nextQueue,
      };
    }

    case 'TODO_DELETED': {
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      const nextTodos = state.todos.filter((t) => t.id !== action.todoId);
      const nextQueue = enqueueSyncOperation(state.syncQueue, {
        key: todoOpKey(action.todoId),
        ...ownerFieldForState(state),
        kind: 'todo_delete',
        todoId: action.todoId,
        queuedAt: action.queuedAt,
      });
      return {
        ...state,
        todos: nextTodos,
        syncQueue: nextQueue,
      };
    }

    case 'TODOS_CLEARED_COMPLETED': {
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      const removed = state.todos.filter((t) => t.completed);
      if (removed.length === 0) return state;
      const nextTodos = state.todos.filter((t) => !t.completed);
      let nextQueue = state.syncQueue;
      for (const item of removed) {
        nextQueue = enqueueSyncOperation(nextQueue, {
          key: todoOpKey(item.id),
          ...ownerFieldForState(state),
          kind: 'todo_delete',
          todoId: item.id,
          queuedAt: action.queuedAt,
        });
      }
      return {
        ...state,
        todos: nextTodos,
        syncQueue: nextQueue,
      };
    }

    case 'REMOTE_TODOS_RECEIVED': {
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      return {
        ...state,
        todos: reconcileTodosWithQueue(
          action.todos,
          state.syncQueue,
          state.activeUid ?? undefined
        ),
      };
    }

    case 'STUDY_PLAN_SAVED': {
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      const nextQueue = enqueueSyncOperation(state.syncQueue, {
        key: STUDY_PLAN_OP_KEY,
        ...ownerFieldForState(state),
        kind: 'study_plan_save',
        plan: action.plan,
        queuedAt: action.queuedAt,
        baseServerVersion: state.studyPlanServerVersion,
        basePlanExists: state.studyPlanServerExists,
      });
      return {
        ...state,
        studyPlan: action.plan,
        syncQueue: nextQueue,
      };
    }

    case 'REMOTE_STUDY_PLAN_RECEIVED': {
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      const isAuthoritative = !action.hasPendingWrites;
      const nextServerVersion =
        isAuthoritative && action.serverVersion !== undefined
          ? action.serverVersion
          : state.studyPlanServerVersion;
      const nextServerExists =
        isAuthoritative && action.serverExists !== undefined
          ? action.serverExists
          : state.studyPlanServerExists;

      const hasPendingPlanSave = state.syncQueue.some(
        (op) => op.key === STUDY_PLAN_OP_KEY
      );
      if (hasPendingPlanSave || !action.plan) {
        return {
          ...state,
          studyPlanServerVersion: nextServerVersion,
          studyPlanServerExists: nextServerExists,
        };
      }
      return {
        ...state,
        studyPlan: action.plan,
        studyPlanServerVersion: nextServerVersion,
        studyPlanServerExists: nextServerExists,
      };
    }

    case 'STUDY_PLAN_CONFLICT_RESOLVED': {
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      const result = resolveStudyPlanConflictInQueue(
        state.syncQueue,
        action.resolution,
        action.resolvedAt,
        state.activeUid ?? undefined
      );
      if (!result.resolved) {
        return state;
      }
      return {
        ...state,
        studyPlan:
          action.resolution === 'keep_server'
            ? result.keptPlan
            : result.keptPlan ?? state.studyPlan,
        studyPlanServerVersion:
          result.resolvedServerVersion !== null
            ? result.resolvedServerVersion
            : action.resolution === 'keep_server'
              ? null
              : state.studyPlanServerVersion,
        studyPlanServerExists:
          result.resolvedServerExists !== undefined
            ? result.resolvedServerExists
            : state.studyPlanServerExists,
        syncQueue: result.queue,
      };
    }

    case 'POMODORO_TICK': {
      if (!state.pomodoro.isRunning) return state;
      return {
        ...state,
        pomodoro: {
          ...state.pomodoro,
          secondsLeft: Math.max(0, state.pomodoro.secondsLeft - 1),
        },
      };
    }

    case 'POMODORO_TOGGLE_RUNNING':
      return {
        ...state,
        pomodoro: {
          ...state.pomodoro,
          isRunning: !state.pomodoro.isRunning,
          statusNotice: null,
        },
      };

    case 'POMODORO_SELECT_PHASE':
      return {
        ...state,
        pomodoro: {
          ...state.pomodoro,
          isRunning: false,
          phase: action.phase,
          secondsLeft: POMODORO_DURATIONS_SEC[action.phase],
          statusNotice: null,
        },
      };

    case 'POMODORO_RESET':
      return {
        ...state,
        pomodoro: {
          ...state.pomodoro,
          isRunning: false,
          secondsLeft: POMODORO_DURATIONS_SEC[state.pomodoro.phase],
          statusNotice: null,
        },
      };

    case 'POMODORO_SKIP_PHASE': {
      const nextPhase = getNextPomodoroPhase(
        state.pomodoro.phase,
        state.pomodoro.stats.completedSessions
      );
      return {
        ...state,
        pomodoro: {
          ...state.pomodoro,
          isRunning: false,
          phase: nextPhase,
          secondsLeft: POMODORO_DURATIONS_SEC[nextPhase],
          statusNotice: null,
        },
      };
    }

    case 'POMODORO_SELECT_ASSIGNMENT':
      return {
        ...state,
        pomodoro: {
          ...state.pomodoro,
          selectedAssignmentId: action.assignmentId,
          statusNotice: null,
        },
      };

    case 'POMODORO_FOCUS_ASSIGNMENT':
      return {
        ...state,
        pomodoro: {
          ...state.pomodoro,
          selectedAssignmentId: action.assignmentId,
          phase: 'focus',
          secondsLeft: POMODORO_DURATIONS_SEC.focus,
          isRunning: true,
          statusNotice: null,
        },
      };

    case 'POMODORO_PHASE_COMPLETED': {
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      const currentPhase = state.pomodoro.phase;
      const currentStats = state.pomodoro.stats;
      let nextStats = currentStats;
      let nextQueue = state.syncQueue;

      if (currentPhase === 'focus') {
        nextStats = {
          completedSessions: currentStats.completedSessions + 1,
          totalFocusMinutes: currentStats.totalFocusMinutes + 25,
          lastSessionDate: action.sessionDate,
        };
        nextQueue = enqueueSyncOperation(state.syncQueue, {
          key: POMODORO_OP_KEY,
          ...ownerFieldForState(state),
          kind: 'pomodoro_stats_save',
          stats: nextStats,
          queuedAt: action.queuedAt,
        });
      }

      const nextPhase = getNextPomodoroPhase(
        currentPhase,
        currentStats.completedSessions
      );

      const statusNotice =
        currentPhase === 'focus'
          ? action.completedAssignmentTitle
            ? `Focus session completed for "${action.completedAssignmentTitle}". Time for a ${POMODORO_PHASE_LABELS[nextPhase].toLowerCase()}.`
            : `Focus session completed. Time for a ${POMODORO_PHASE_LABELS[nextPhase].toLowerCase()}.`
          : 'Break finished. Ready for your next focus session.';

      return {
        ...state,
        syncQueue: nextQueue,
        pomodoro: {
          ...state.pomodoro,
          isRunning: false,
          phase: nextPhase,
          secondsLeft: POMODORO_DURATIONS_SEC[nextPhase],
          stats: nextStats,
          statusNotice,
        },
      };
    }

    case 'REMOTE_POMODORO_STATS_RECEIVED': {
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      const hasPendingStats = state.syncQueue.some(
        (op) => op.key === POMODORO_OP_KEY
      );
      if (hasPendingStats || !action.stats) {
        return state;
      }
      // Prefer whichever record reflects higher recorded progress so legacy local sessions aren't lost
      if (
        action.stats.completedSessions < state.pomodoro.stats.completedSessions ||
        action.stats.totalFocusMinutes < state.pomodoro.stats.totalFocusMinutes
      ) {
        return state;
      }
      return {
        ...state,
        pomodoro: {
          ...state.pomodoro,
          stats: action.stats,
        },
      };
    }

    case 'SYNC_STARTED':
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      return { ...state, isSyncing: true };

    case 'SYNC_FINISHED':
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      return { ...state, isSyncing: false };

    case 'SYNC_OP_SUCCEEDED':
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      return {
        ...state,
        syncQueue: removeOperation(state.syncQueue, action.key),
      };

    case 'SYNC_OP_FAILED':
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      return {
        ...state,
        syncQueue: markOperationFailed(state.syncQueue, action.key, action.error),
      };

    case 'SYNC_OP_CONFLICT':
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      return {
        ...state,
        syncQueue: markOperationConflict(
          state.syncQueue,
          action.key,
          state.activeUid
            ? { ...action.conflict, ownerUid: action.conflict.ownerUid ?? state.activeUid }
            : action.conflict
        ),
      };

    case 'SYNC_RETRY_REQUESTED':
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      return {
        ...state,
        syncQueue: clearOperationErrors(state.syncQueue),
      };

    case 'SET_SUBSCRIPTION_ERROR':
      if (!isActionAuthorizedForState(state, action.expectedUid)) return state;
      return { ...state, subscriptionError: action.error };

    default:
      return state;
  }
}
