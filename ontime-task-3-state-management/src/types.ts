export type Priority = 'low' | 'medium' | 'high';

export type DeadlineStatus = 'overdue' | 'due_soon' | 'safe' | 'completed';

export type AssignmentFilter = 'all' | 'pending' | 'completed';

export interface StudentUser {
  uid: string;
  name: string;
  email: string;
  emailVerified: boolean;
  authProvider: 'password' | 'google';
}

export interface Assignment {
  id: string;
  userId: string;
  subject: string;
  title: string;
  description: string;
  dueDate: string;
  priority: Priority;
  completed: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AssignmentFormInput {
  subject: string;
  title: string;
  description: string;
  dueDate: string;
  priority: Priority;
}

export interface AssignmentFormErrors {
  subject?: string;
  title?: string;
  description?: string;
  dueDate?: string;
  priority?: string;
}

export interface AuthFormErrors {
  name?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
  captcha?: string;
  resetEmail?: string;
}

export interface StudyPlanTask {
  assignmentTitle: string;
  subject: string;
  duration: string;
  tip: string;
}

export interface StudyPlanDay {
  day: string;
  dateLabel: string;
  focus: string;
  tasks: StudyPlanTask[];
}

export interface StudyPlanResponse {
  summary: string;
  days: StudyPlanDay[];
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  timestamp: string;
}

export type ActiveTab = 'assignments' | 'plan' | 'focus' | 'coach';

export interface TodoItem {
  id: string;
  userId: string;
  text: string;
  completed: boolean;
  createdAt: string;
  updatedAt: string;
}

export type StudyPlanConflictReason =
  | 'version-mismatch'
  | 'missing-base-version'
  | 'created-on-server'
  | 'deleted-on-server'
  | 'missing-server-timestamp'
  | 'invalid-server-timestamp';

export interface StudyPlanConflictInfo {
  ownerUid?: string;
  reason: StudyPlanConflictReason;
  message: string;
  detectedAt: string;
  serverPlan: StudyPlanResponse | null;
  serverVersion: string | null;
  baseServerVersion: string | null;
  queuedLocalPlans?: StudyPlanResponse[];
}

export type PendingSyncOperation =
  | {
      key: string;
      ownerUid?: string;
      kind: 'assignment_upsert';
      assignment: Assignment;
      isNew: boolean;
      queuedAt: string;
      failedError?: string;
      isConflict?: boolean;
    }
  | {
      key: string;
      ownerUid?: string;
      kind: 'assignment_toggle';
      assignmentId: string;
      completed: boolean;
      updatedAt: string;
      queuedAt: string;
      failedError?: string;
      isConflict?: boolean;
    }
  | {
      key: string;
      ownerUid?: string;
      kind: 'assignment_delete';
      assignmentId: string;
      queuedAt: string;
      failedError?: string;
      isConflict?: boolean;
    }
  | {
      key: string;
      ownerUid?: string;
      kind: 'todo_upsert';
      todo: TodoItem;
      isNew: boolean;
      queuedAt: string;
      failedError?: string;
      isConflict?: boolean;
    }
  | {
      key: string;
      ownerUid?: string;
      kind: 'todo_toggle';
      todoId: string;
      completed: boolean;
      updatedAt: string;
      queuedAt: string;
      failedError?: string;
      isConflict?: boolean;
    }
  | {
      key: string;
      ownerUid?: string;
      kind: 'todo_delete';
      todoId: string;
      queuedAt: string;
      failedError?: string;
      isConflict?: boolean;
    }
  | {
      key: string;
      ownerUid?: string;
      kind: 'pomodoro_stats_save';
      stats: {
        completedSessions: number;
        totalFocusMinutes: number;
        lastSessionDate: string;
      };
      queuedAt: string;
      failedError?: string;
      isConflict?: boolean;
    }
  | {
      key: string;
      ownerUid?: string;
      kind: 'study_plan_save';
      plan: StudyPlanResponse;
      baseUpdatedAt?: string | null;
      forceOverwrite?: boolean;
      queuedAt: string;
      baseServerVersion?: string | null;
      basePlanExists?: boolean;
      allowLegacyTimestampOverwrite?: boolean;
      expectedLegacyServerPlan?: StudyPlanResponse | null;
      conflict?: StudyPlanConflictInfo;
      failedError?: string;
      isConflict?: boolean;
    };

export interface SyncStatusState {
  pendingCount: number;
  failedCount: number;
  conflictCount: number;
  isSyncing: boolean;
  lastError: string | null;
  studyPlanConflict: StudyPlanConflictInfo | null;
}

