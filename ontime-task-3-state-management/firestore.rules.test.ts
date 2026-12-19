import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');
const rulesText = fs.readFileSync(RULES_PATH, 'utf8');

interface MockAuth {
  uid: string;
  token: {
    email_verified?: boolean;
    email?: string | null;
  };
}

class TimestampMarker {
  constructor(public readonly ms: number) {}
}

const SERVER_TIME = new TimestampMarker(1765800000000);
const OLDER_TIME = new TimestampMarker(1765700000000);

interface RuleContext {
  auth: MockAuth | null;
  requestTime: TimestampMarker;
  parentUserExists: boolean;
}

const ID_RE = /^[a-zA-Z0-9_\-]+$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DUE_DATE_RE =
  /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])(T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})?)?)?$/;
const LAST_SESSION_DATE_RE = /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;

function hasExactKeys(obj: unknown, expected: string[]): obj is Record<string, unknown> {
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return false;
  const keys = Object.keys(obj);
  return (
    expected.every((k) => keys.includes(k)) &&
    keys.every((k) => expected.includes(k))
  );
}

function diffAffectedKeys(
  incoming: Record<string, unknown>,
  existing: Record<string, unknown>
): string[] {
  const allKeys = new Set([...Object.keys(incoming), ...Object.keys(existing)]);
  const changed: string[] = [];
  for (const key of allKeys) {
    if (JSON.stringify(incoming[key]) !== JSON.stringify(existing[key])) {
      changed.push(key);
    }
  }
  return changed;
}

function affectedKeysHasOnly(
  incoming: Record<string, unknown>,
  existing: Record<string, unknown>,
  allowed: string[]
): boolean {
  return diffAffectedKeys(incoming, existing).every((k) => allowed.includes(k));
}

function isValidId(id: unknown): id is string {
  return typeof id === 'string' && id.length >= 1 && id.length <= 128 && ID_RE.test(id);
}

function isSignedIn(ctx: RuleContext): boolean {
  return ctx.auth !== null && ctx.auth.token.email_verified === true;
}

function isOwner(ctx: RuleContext, userId: string): boolean {
  return isSignedIn(ctx) && ctx.auth!.uid === userId;
}

function isValidEmailString(email: unknown): email is string {
  return (
    typeof email === 'string' &&
    email.length >= 3 &&
    email.length <= 160 &&
    EMAIL_RE.test(email)
  );
}

function isValidDueDateString(dueDate: unknown): dueDate is string {
  return (
    typeof dueDate === 'string' &&
    dueDate.length >= 10 &&
    dueDate.length <= 40 &&
    DUE_DATE_RE.test(dueDate)
  );
}

function isValidUserProfile(
  data: unknown,
  userId: string,
  ctx: RuleContext
): data is Record<string, unknown> {
  if (!hasExactKeys(data, ['uid', 'name', 'email', 'createdAt', 'updatedAt'])) {
    return false;
  }
  if (!isValidId(data.uid) || data.uid !== userId || data.uid !== ctx.auth?.uid) {
    return false;
  }
  if (typeof data.name !== 'string' || data.name.trim().length < 1 || data.name.length > 80) {
    return false;
  }
  if (!isValidEmailString(data.email)) {
    return false;
  }
  const tokenEmail = ctx.auth?.token.email;
  if (
    'email' in (ctx.auth?.token ?? {}) &&
    tokenEmail !== null &&
    tokenEmail !== undefined &&
    data.email.toLowerCase() !== tokenEmail.toLowerCase()
  ) {
    return false;
  }
  return data.createdAt instanceof TimestampMarker && data.updatedAt instanceof TimestampMarker;
}

function isValidAssignment(
  data: unknown,
  userId: string,
  assignmentId: string,
  ctx: RuleContext
): data is Record<string, unknown> {
  if (
    !hasExactKeys(data, [
      'id',
      'userId',
      'subject',
      'title',
      'description',
      'dueDate',
      'priority',
      'completed',
      'createdAt',
      'updatedAt',
    ])
  ) {
    return false;
  }
  return (
    isValidId(data.id) &&
    data.id === assignmentId &&
    isValidId(data.userId) &&
    data.userId === userId &&
    data.userId === ctx.auth?.uid &&
    typeof data.subject === 'string' &&
    data.subject.trim().length >= 1 &&
    data.subject.length <= 80 &&
    typeof data.title === 'string' &&
    data.title.trim().length >= 1 &&
    data.title.length <= 120 &&
    typeof data.description === 'string' &&
    data.description.length <= 1000 &&
    isValidDueDateString(data.dueDate) &&
    typeof data.priority === 'string' &&
    ['low', 'medium', 'high'].includes(data.priority) &&
    typeof data.completed === 'boolean' &&
    data.createdAt instanceof TimestampMarker &&
    data.updatedAt instanceof TimestampMarker
  );
}

function isValidTodoItem(
  data: unknown,
  userId: string,
  todoId: string,
  ctx: RuleContext
): data is Record<string, unknown> {
  if (!hasExactKeys(data, ['id', 'userId', 'text', 'completed', 'createdAt', 'updatedAt'])) {
    return false;
  }
  return (
    isValidId(data.id) &&
    data.id === todoId &&
    isValidId(data.userId) &&
    data.userId === userId &&
    data.userId === ctx.auth?.uid &&
    typeof data.text === 'string' &&
    data.text.trim().length >= 1 &&
    data.text.length <= 160 &&
    typeof data.completed === 'boolean' &&
    data.createdAt instanceof TimestampMarker &&
    data.updatedAt instanceof TimestampMarker
  );
}

function isValidPomodoroStats(
  data: unknown,
  userId: string,
  ctx: RuleContext
): data is Record<string, unknown> {
  if (
    !hasExactKeys(data, [
      'userId',
      'completedSessions',
      'totalFocusMinutes',
      'lastSessionDate',
      'createdAt',
      'updatedAt',
    ])
  ) {
    return false;
  }
  const sessions = data.completedSessions;
  const minutes = data.totalFocusMinutes;
  const sessionsValid =
    typeof sessions === 'number' && Number.isInteger(sessions) && sessions >= 0 && sessions <= 100000;
  const minutesValid =
    typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= 0 && minutes <= 1000000;
  if (!sessionsValid || !minutesValid) return false;

  const consistent =
    (sessions === 0 && minutes === 0) ||
    (sessions > 0 && minutes >= sessions && minutes <= sessions * 180);

  return (
    isValidId(data.userId) &&
    data.userId === userId &&
    data.userId === ctx.auth?.uid &&
    consistent &&
    typeof data.lastSessionDate === 'string' &&
    data.lastSessionDate.length <= 20 &&
    (data.lastSessionDate === '' || LAST_SESSION_DATE_RE.test(data.lastSessionDate)) &&
    data.createdAt instanceof TimestampMarker &&
    data.updatedAt instanceof TimestampMarker
  );
}

function isValidStudyPlanTask(task: unknown): boolean {
  if (!hasExactKeys(task, ['assignmentTitle', 'subject', 'duration', 'tip'])) return false;
  return (
    typeof task.assignmentTitle === 'string' &&
    task.assignmentTitle.trim().length >= 1 &&
    task.assignmentTitle.length <= 120 &&
    typeof task.subject === 'string' &&
    task.subject.trim().length >= 1 &&
    task.subject.length <= 80 &&
    typeof task.duration === 'string' &&
    task.duration.trim().length >= 1 &&
    task.duration.length <= 40 &&
    typeof task.tip === 'string' &&
    task.tip.length <= 300
  );
}

function isValidStudyPlanDay(dayItem: unknown): boolean {
  if (!hasExactKeys(dayItem, ['day', 'dateLabel', 'focus', 'tasks'])) return false;
  if (
    typeof dayItem.day !== 'string' ||
    dayItem.day.trim().length < 1 ||
    dayItem.day.length > 40 ||
    typeof dayItem.dateLabel !== 'string' ||
    dayItem.dateLabel.length > 60 ||
    typeof dayItem.focus !== 'string' ||
    dayItem.focus.length > 200 ||
    !Array.isArray(dayItem.tasks) ||
    dayItem.tasks.length > 2
  ) {
    return false;
  }
  const size = dayItem.tasks.length;
  if (size >= 1 && !isValidStudyPlanTask(dayItem.tasks[0])) return false;
  if (size >= 2 && !isValidStudyPlanTask(dayItem.tasks[1])) return false;
  return true;
}

function isValidStudyPlan(
  data: unknown,
  userId: string,
  ctx: RuleContext
): data is Record<string, unknown> {
  if (!hasExactKeys(data, ['userId', 'summary', 'days', 'createdAt', 'updatedAt'])) {
    return false;
  }
  if (
    !isValidId(data.userId) ||
    data.userId !== userId ||
    data.userId !== ctx.auth?.uid ||
    typeof data.summary !== 'string' ||
    data.summary.length > 1000 ||
    !Array.isArray(data.days) ||
    data.days.length > 7 ||
    !(data.createdAt instanceof TimestampMarker) ||
    !(data.updatedAt instanceof TimestampMarker)
  ) {
    return false;
  }
  const size = data.days.length;
  for (let i = 0; i < size; i++) {
    if (!isValidStudyPlanDay(data.days[i])) return false;
  }
  return true;
}

function evaluateRule(params: {
  path: string;
  op: 'get' | 'list' | 'create' | 'update' | 'delete';
  ctx: RuleContext;
  incoming?: Record<string, unknown>;
  existing?: Record<string, unknown>;
}): boolean {
  const parts = params.path.replace(/^\/+|\/+$/g, '').split('/');
  const { op, ctx, incoming, existing } = params;

  // Match /users/{userId}
  if (parts.length === 2 && parts[0] === 'users') {
    const userId = parts[1];
    if (op === 'get') return isValidId(userId) && isOwner(ctx, userId);
    if (op === 'list' || op === 'delete') return false;
    if (op === 'create' && incoming) {
      return (
        isValidId(userId) &&
        isOwner(ctx, userId) &&
        isValidUserProfile(incoming, userId, ctx) &&
        incoming.createdAt === ctx.requestTime &&
        incoming.updatedAt === ctx.requestTime
      );
    }
    if (op === 'update' && incoming && existing) {
      return (
        isValidId(userId) &&
        isOwner(ctx, userId) &&
        isValidUserProfile(incoming, userId, ctx) &&
        incoming.uid === existing.uid &&
        incoming.createdAt === existing.createdAt &&
        incoming.updatedAt === ctx.requestTime &&
        affectedKeysHasOnly(incoming, existing, ['name', 'email', 'updatedAt'])
      );
    }
    return false;
  }

  // Match /users/{userId}/assignments/{assignmentId}
  if (parts.length === 4 && parts[0] === 'users' && parts[2] === 'assignments') {
    const [, userId, , assignmentId] = parts;
    if (op === 'get') return isValidId(userId) && isValidId(assignmentId) && isOwner(ctx, userId);
    if (op === 'list') {
      return isValidId(userId) && isOwner(ctx, userId) && existing?.userId === ctx.auth?.uid;
    }
    if (op === 'create' && incoming) {
      return (
        isValidId(userId) &&
        isValidId(assignmentId) &&
        isOwner(ctx, userId) &&
        isValidAssignment(incoming, userId, assignmentId, ctx) &&
        incoming.createdAt === ctx.requestTime &&
        incoming.updatedAt === ctx.requestTime &&
        ctx.parentUserExists
      );
    }
    if (op === 'update' && incoming && existing) {
      return (
        isValidId(userId) &&
        isValidId(assignmentId) &&
        isOwner(ctx, userId) &&
        isValidAssignment(incoming, userId, assignmentId, ctx) &&
        incoming.id === existing.id &&
        incoming.userId === existing.userId &&
        incoming.createdAt === existing.createdAt &&
        incoming.updatedAt === ctx.requestTime &&
        (affectedKeysHasOnly(incoming, existing, ['completed', 'updatedAt']) ||
          affectedKeysHasOnly(incoming, existing, [
            'subject',
            'title',
            'description',
            'dueDate',
            'priority',
            'completed',
            'updatedAt',
          ]))
      );
    }
    if (op === 'delete') return isValidId(userId) && isValidId(assignmentId) && isOwner(ctx, userId);
    return false;
  }

  // Match /users/{userId}/todos/{todoId}
  if (parts.length === 4 && parts[0] === 'users' && parts[2] === 'todos') {
    const [, userId, , todoId] = parts;
    if (op === 'get') return isValidId(userId) && isValidId(todoId) && isOwner(ctx, userId);
    if (op === 'list') {
      return isValidId(userId) && isOwner(ctx, userId) && existing?.userId === ctx.auth?.uid;
    }
    if (op === 'create' && incoming) {
      return (
        isValidId(userId) &&
        isValidId(todoId) &&
        isOwner(ctx, userId) &&
        isValidTodoItem(incoming, userId, todoId, ctx) &&
        incoming.createdAt === ctx.requestTime &&
        incoming.updatedAt === ctx.requestTime &&
        ctx.parentUserExists
      );
    }
    if (op === 'update' && incoming && existing) {
      return (
        isValidId(userId) &&
        isValidId(todoId) &&
        isOwner(ctx, userId) &&
        isValidTodoItem(incoming, userId, todoId, ctx) &&
        incoming.id === existing.id &&
        incoming.userId === existing.userId &&
        incoming.createdAt === existing.createdAt &&
        incoming.updatedAt === ctx.requestTime &&
        (affectedKeysHasOnly(incoming, existing, ['completed', 'updatedAt']) ||
          affectedKeysHasOnly(incoming, existing, ['text', 'completed', 'updatedAt']))
      );
    }
    if (op === 'delete') return isValidId(userId) && isValidId(todoId) && isOwner(ctx, userId);
    return false;
  }

  // Match /users/{userId}/pomodoro/{docId}
  if (parts.length === 4 && parts[0] === 'users' && parts[2] === 'pomodoro') {
    const [, userId, , docId] = parts;
    if (op === 'get') {
      return isValidId(userId) && isValidId(docId) && docId === 'stats' && isOwner(ctx, userId);
    }
    if (op === 'list' || op === 'delete') return false;
    if (op === 'create' && incoming) {
      return (
        isValidId(userId) &&
        isValidId(docId) &&
        docId === 'stats' &&
        isOwner(ctx, userId) &&
        isValidPomodoroStats(incoming, userId, ctx) &&
        incoming.createdAt === ctx.requestTime &&
        incoming.updatedAt === ctx.requestTime &&
        ctx.parentUserExists
      );
    }
    if (op === 'update' && incoming && existing) {
      return (
        isValidId(userId) &&
        isValidId(docId) &&
        docId === 'stats' &&
        isOwner(ctx, userId) &&
        isValidPomodoroStats(incoming, userId, ctx) &&
        incoming.userId === existing.userId &&
        incoming.createdAt === existing.createdAt &&
        incoming.updatedAt === ctx.requestTime &&
        Number(incoming.completedSessions) >= Number(existing.completedSessions) &&
        Number(incoming.totalFocusMinutes) >= Number(existing.totalFocusMinutes) &&
        affectedKeysHasOnly(incoming, existing, [
          'completedSessions',
          'totalFocusMinutes',
          'lastSessionDate',
          'updatedAt',
        ])
      );
    }
    return false;
  }

  // Match /users/{userId}/studyPlans/{docId}
  if (parts.length === 4 && parts[0] === 'users' && parts[2] === 'studyPlans') {
    const [, userId, , docId] = parts;
    if (op === 'get') {
      return isValidId(userId) && isValidId(docId) && docId === 'current' && isOwner(ctx, userId);
    }
    if (op === 'list') return false;
    if (op === 'create' && incoming) {
      return (
        isValidId(userId) &&
        isValidId(docId) &&
        docId === 'current' &&
        isOwner(ctx, userId) &&
        isValidStudyPlan(incoming, userId, ctx) &&
        incoming.createdAt === ctx.requestTime &&
        incoming.updatedAt === ctx.requestTime &&
        ctx.parentUserExists
      );
    }
    if (op === 'update' && incoming && existing) {
      return (
        isValidId(userId) &&
        isValidId(docId) &&
        docId === 'current' &&
        isOwner(ctx, userId) &&
        isValidStudyPlan(incoming, userId, ctx) &&
        incoming.userId === existing.userId &&
        incoming.createdAt === existing.createdAt &&
        incoming.updatedAt === ctx.requestTime &&
        affectedKeysHasOnly(incoming, existing, ['summary', 'days', 'updatedAt'])
      );
    }
    if (op === 'delete') {
      return isValidId(userId) && isValidId(docId) && docId === 'current' && isOwner(ctx, userId);
    }
    return false;
  }

  // Global default deny for all unlisted collections/documents
  return false;
}

const studentACtx: RuleContext = {
  auth: { uid: 'student_A', token: { email_verified: true, email: 'a@university.edu' } },
  requestTime: SERVER_TIME,
  parentUserExists: true,
};

const studentBCtx: RuleContext = {
  auth: { uid: 'student_B', token: { email_verified: true, email: 'b@university.edu' } },
  requestTime: SERVER_TIME,
  parentUserExists: true,
};

const unverifiedCtx: RuleContext = {
  auth: { uid: 'student_A', token: { email_verified: false, email: 'a@university.edu' } },
  requestTime: SERVER_TIME,
  parentUserExists: true,
};

const unauthCtx: RuleContext = {
  auth: null,
  requestTime: SERVER_TIME,
  parentUserExists: true,
};

const existingProfileA = {
  uid: 'student_A',
  name: 'Alice Student',
  email: 'a@university.edu',
  createdAt: OLDER_TIME,
  updatedAt: OLDER_TIME,
};

const existingAssignmentA = {
  id: 'asg_1',
  userId: 'student_A',
  subject: 'Calculus II',
  title: 'Problem Set 4',
  description: 'Complete odd exercises',
  dueDate: '2026-12-20T23:59',
  priority: 'high',
  completed: false,
  createdAt: OLDER_TIME,
  updatedAt: OLDER_TIME,
};

const existingTodoA = {
  id: 'todo_1',
  userId: 'student_A',
  text: 'Review lecture slides',
  completed: false,
  createdAt: OLDER_TIME,
  updatedAt: OLDER_TIME,
};

const existingPomodoroA = {
  userId: 'student_A',
  completedSessions: 2,
  totalFocusMinutes: 50,
  lastSessionDate: '2026-12-14',
  createdAt: OLDER_TIME,
  updatedAt: OLDER_TIME,
};

const existingPlanA = {
  userId: 'student_A',
  summary: 'Balanced 3-day Calculus focus plan.',
  days: [
    {
      day: 'Monday',
      dateLabel: 'Dec 15',
      focus: 'Calculus II',
      tasks: [
        {
          assignmentTitle: 'Problem Set 4',
          subject: 'Calculus II',
          duration: '45 mins',
          tip: 'Start with integration by parts.',
        },
      ],
    },
  ],
  createdAt: OLDER_TIME,
  updatedAt: OLDER_TIME,
};

test('Static structural invariants in firestore.rules', () => {
  assert.match(rulesText, /match \/\{document=\*\*\}[\s\S]*allow read, write: if false;/);
  assert.match(rulesText, /request\.auth != null && request\.auth\.token\.email_verified == true/);
  assert.match(rulesText, /request\.auth\.uid == userId/);
  assert.match(rulesText, /data\.email\.lower\(\) == request\.auth\.token\.email\.lower\(\)/);
  assert.match(rulesText, /isValidPomodoroStats/);
  assert.match(rulesText, /incoming\(\)\.completedSessions >= existing\(\)\.completedSessions/);
  assert.match(rulesText, /incoming\(\)\.totalFocusMinutes >= existing\(\)\.totalFocusMinutes/);
  assert.match(rulesText, /isValidStudyPlanTask/);
  assert.match(rulesText, /isValidStudyPlanDay/);
  assert.match(rulesText, /allow list: if false;/);
  assert.match(rulesText, /affectedKeys\(\)\.hasOnly/);
});

test('Checkpoint 1 & 6 & 7: User isolation, verified Auth gate, and UID ownership', () => {
  assert.equal(evaluateRule({ path: '/users/student_A', op: 'get', ctx: studentACtx }), true);
  assert.equal(evaluateRule({ path: '/users/student_B', op: 'get', ctx: studentACtx }), false);
  assert.equal(evaluateRule({ path: '/users/student_A', op: 'get', ctx: unverifiedCtx }), false);
  assert.equal(evaluateRule({ path: '/users/student_A', op: 'get', ctx: unauthCtx }), false);
  assert.equal(evaluateRule({ path: '/users/student_A', op: 'list', ctx: studentACtx }), false);
  assert.equal(evaluateRule({ path: '/users/student_A', op: 'delete', ctx: studentACtx }), false);

  assert.equal(
    evaluateRule({
      path: '/users/student_A',
      op: 'create',
      ctx: studentACtx,
      incoming: { ...existingProfileA, createdAt: SERVER_TIME, updatedAt: SERVER_TIME },
    }),
    true
  );

  // Email spoofing attempt in UserProfile
  assert.equal(
    evaluateRule({
      path: '/users/student_A',
      op: 'create',
      ctx: studentACtx,
      incoming: {
        ...existingProfileA,
        email: 'spoof@evil.com',
        createdAt: SERVER_TIME,
        updatedAt: SERVER_TIME,
      },
    }),
    false
  );

  // Whitespace-only profile name
  assert.equal(
    evaluateRule({
      path: '/users/student_A',
      op: 'update',
      ctx: studentACtx,
      existing: existingProfileA,
      incoming: { ...existingProfileA, name: '   ', updatedAt: SERVER_TIME },
    }),
    false
  );
});

test('Checkpoint 2 & 8 & 9: Assignment CRUD, field validation, and immutability', () => {
  // Legitimate owner operations
  assert.equal(
    evaluateRule({
      path: '/users/student_A/assignments/asg_1',
      op: 'create',
      ctx: studentACtx,
      incoming: { ...existingAssignmentA, createdAt: SERVER_TIME, updatedAt: SERVER_TIME },
    }),
    true
  );
  assert.equal(
    evaluateRule({
      path: '/users/student_A/assignments/asg_1',
      op: 'list',
      ctx: studentACtx,
      existing: existingAssignmentA,
    }),
    true
  );
  assert.equal(
    evaluateRule({
      path: '/users/student_A/assignments/asg_1',
      op: 'update',
      ctx: studentACtx,
      existing: existingAssignmentA,
      incoming: { ...existingAssignmentA, completed: true, updatedAt: SERVER_TIME },
    }),
    true
  );
  assert.equal(
    evaluateRule({
      path: '/users/student_A/assignments/asg_1',
      op: 'delete',
      ctx: studentACtx,
    }),
    true
  );

  // Cross-student read/write/delete denied
  assert.equal(
    evaluateRule({ path: '/users/student_A/assignments/asg_1', op: 'get', ctx: studentBCtx }),
    false
  );
  assert.equal(
    evaluateRule({
      path: '/users/student_A/assignments/asg_1',
      op: 'list',
      ctx: studentBCtx,
      existing: existingAssignmentA,
    }),
    false
  );
  assert.equal(
    evaluateRule({ path: '/users/student_A/assignments/asg_1', op: 'delete', ctx: studentBCtx }),
    false
  );

  // Malformed dueDate rejected
  assert.equal(
    evaluateRule({
      path: '/users/student_A/assignments/asg_1',
      op: 'create',
      ctx: studentACtx,
      incoming: {
        ...existingAssignmentA,
        dueDate: '2026-99-99',
        createdAt: SERVER_TIME,
        updatedAt: SERVER_TIME,
      },
    }),
    false
  );

  // Whitespace-only subject or title rejected
  assert.equal(
    evaluateRule({
      path: '/users/student_A/assignments/asg_1',
      op: 'create',
      ctx: studentACtx,
      incoming: {
        ...existingAssignmentA,
        title: '   ',
        createdAt: SERVER_TIME,
        updatedAt: SERVER_TIME,
      },
    }),
    false
  );

  // Shadow role field & ownership mutation rejected
  assert.equal(
    evaluateRule({
      path: '/users/student_A/assignments/asg_1',
      op: 'create',
      ctx: studentACtx,
      incoming: {
        ...existingAssignmentA,
        role: 'admin',
        createdAt: SERVER_TIME,
        updatedAt: SERVER_TIME,
      },
    }),
    false
  );
  assert.equal(
    evaluateRule({
      path: '/users/student_A/assignments/asg_1',
      op: 'update',
      ctx: studentACtx,
      existing: existingAssignmentA,
      incoming: { ...existingAssignmentA, userId: 'student_B', updatedAt: SERVER_TIME },
    }),
    false
  );
  assert.equal(
    evaluateRule({
      path: '/users/student_A/assignments/asg_1',
      op: 'create',
      ctx: { ...studentACtx, parentUserExists: false },
      incoming: { ...existingAssignmentA, createdAt: SERVER_TIME, updatedAt: SERVER_TIME },
    }),
    false
  );
});

test('Checkpoint 3: Quick To-Do CRUD, owner isolation, and field checks', () => {
  assert.equal(
    evaluateRule({
      path: '/users/student_A/todos/todo_1',
      op: 'create',
      ctx: studentACtx,
      incoming: { ...existingTodoA, createdAt: SERVER_TIME, updatedAt: SERVER_TIME },
    }),
    true
  );
  assert.equal(
    evaluateRule({
      path: '/users/student_A/todos/todo_1',
      op: 'update',
      ctx: studentACtx,
      existing: existingTodoA,
      incoming: { ...existingTodoA, completed: true, updatedAt: SERVER_TIME },
    }),
    true
  );
  assert.equal(
    evaluateRule({ path: '/users/student_A/todos/todo_1', op: 'delete', ctx: studentACtx }),
    true
  );

  // Whitespace-only To-Do rejected
  assert.equal(
    evaluateRule({
      path: '/users/student_A/todos/todo_1',
      op: 'create',
      ctx: studentACtx,
      incoming: { ...existingTodoA, text: '   ', createdAt: SERVER_TIME, updatedAt: SERVER_TIME },
    }),
    false
  );

  // Cross-student To-Do access denied
  assert.equal(
    evaluateRule({ path: '/users/student_A/todos/todo_1', op: 'get', ctx: studentBCtx }),
    false
  );
});

test('Checkpoint 4: Pomodoro stats access, consistency bounds, and monotonic updates', () => {
  assert.equal(
    evaluateRule({
      path: '/users/student_A/pomodoro/stats',
      op: 'create',
      ctx: studentACtx,
      incoming: { ...existingPomodoroA, createdAt: SERVER_TIME, updatedAt: SERVER_TIME },
    }),
    true
  );
  assert.equal(
    evaluateRule({
      path: '/users/student_A/pomodoro/stats',
      op: 'update',
      ctx: studentACtx,
      existing: existingPomodoroA,
      incoming: {
        ...existingPomodoroA,
        completedSessions: 3,
        totalFocusMinutes: 75,
        lastSessionDate: '2026-12-15',
        updatedAt: SERVER_TIME,
      },
    }),
    true
  );

  // List & delete disallowed, non-'stats' docId disallowed
  assert.equal(
    evaluateRule({ path: '/users/student_A/pomodoro/stats', op: 'list', ctx: studentACtx }),
    false
  );
  assert.equal(
    evaluateRule({ path: '/users/student_A/pomodoro/stats', op: 'delete', ctx: studentACtx }),
    false
  );
  assert.equal(
    evaluateRule({ path: '/users/student_A/pomodoro/other', op: 'get', ctx: studentACtx }),
    false
  );

  // Counter tampering & inconsistency rejected
  assert.equal(
    evaluateRule({
      path: '/users/student_A/pomodoro/stats',
      op: 'create',
      ctx: studentACtx,
      incoming: {
        ...existingPomodoroA,
        completedSessions: 0,
        totalFocusMinutes: 250,
        createdAt: SERVER_TIME,
        updatedAt: SERVER_TIME,
      },
    }),
    false
  );
  assert.equal(
    evaluateRule({
      path: '/users/student_A/pomodoro/stats',
      op: 'update',
      ctx: studentACtx,
      existing: existingPomodoroA,
      incoming: {
        ...existingPomodoroA,
        completedSessions: 1,
        totalFocusMinutes: 25,
        updatedAt: SERVER_TIME,
      },
    }),
    false
  );
  assert.equal(
    evaluateRule({
      path: '/users/student_A/pomodoro/stats',
      op: 'create',
      ctx: studentACtx,
      incoming: {
        ...existingPomodoroA,
        lastSessionDate: '12/15/2026',
        createdAt: SERVER_TIME,
        updatedAt: SERVER_TIME,
      },
    }),
    false
  );
});

test('Checkpoint 5: Weekly Study Plan access and nested task schema validation', () => {
  assert.equal(
    evaluateRule({
      path: '/users/student_A/studyPlans/current',
      op: 'create',
      ctx: studentACtx,
      incoming: { ...existingPlanA, createdAt: SERVER_TIME, updatedAt: SERVER_TIME },
    }),
    true
  );
  assert.equal(
    evaluateRule({ path: '/users/student_A/studyPlans/current', op: 'get', ctx: studentACtx }),
    true
  );
  assert.equal(
    evaluateRule({ path: '/users/student_A/studyPlans/current', op: 'list', ctx: studentACtx }),
    false
  );
  assert.equal(
    evaluateRule({ path: '/users/student_A/studyPlans/other', op: 'get', ctx: studentACtx }),
    false
  );

  // Nested extra/malformed task key rejected
  assert.equal(
    evaluateRule({
      path: '/users/student_A/studyPlans/current',
      op: 'create',
      ctx: studentACtx,
      incoming: {
        ...existingPlanA,
        days: [
          {
            day: 'Monday',
            dateLabel: 'Dec 15',
            focus: 'Math',
            tasks: [
              {
                assignmentTitle: 'Set 1',
                subject: 'Math',
                duration: '25 mins',
                tip: 'Go slow',
                injectedAdmin: true,
              },
            ],
          },
        ],
        createdAt: SERVER_TIME,
        updatedAt: SERVER_TIME,
      },
    }),
    false
  );

  // 7 days (valid) vs 8 days (invalid) simulation check
  const plan7Days = {
    ...existingPlanA,
    days: Array.from({ length: 7 }, (_, i) => ({
      day: `Day ${i + 1}`,
      dateLabel: `Dec ${15 + i}`,
      focus: 'Focus',
      tasks: [{ assignmentTitle: 'Task', subject: 'Sub', duration: '30m', tip: 'Tip' }],
    })),
  };
  const plan8Days = {
    ...existingPlanA,
    days: Array.from({ length: 8 }, (_, i) => ({
      day: `Day ${i + 1}`,
      dateLabel: `Dec ${15 + i}`,
      focus: 'Focus',
      tasks: [{ assignmentTitle: 'Task', subject: 'Sub', duration: '30m', tip: 'Tip' }],
    })),
  };
  assert.equal(
    evaluateRule({
      path: '/users/student_A/studyPlans/current',
      op: 'create',
      ctx: studentACtx,
      incoming: { ...plan7Days, createdAt: SERVER_TIME, updatedAt: SERVER_TIME },
    }),
    true
  );
  assert.equal(
    evaluateRule({
      path: '/users/student_A/studyPlans/current',
      op: 'create',
      ctx: studentACtx,
      incoming: { ...plan8Days, createdAt: SERVER_TIME, updatedAt: SERVER_TIME },
    }),
    false
  );

  // 2 tasks (valid) vs 3 tasks (invalid) per day simulation check
  const plan3Tasks = {
    ...existingPlanA,
    days: [
      {
        day: 'Monday',
        dateLabel: 'Dec 15',
        focus: 'Focus',
        tasks: [
          { assignmentTitle: 'T1', subject: 'Sub', duration: '30m', tip: 'Tip' },
          { assignmentTitle: 'T2', subject: 'Sub', duration: '30m', tip: 'Tip' },
          { assignmentTitle: 'T3', subject: 'Sub', duration: '30m', tip: 'Tip' },
        ],
      },
    ],
  };
  assert.equal(
    evaluateRule({
      path: '/users/student_A/studyPlans/current',
      op: 'create',
      ctx: studentACtx,
      incoming: { ...plan3Tasks, createdAt: SERVER_TIME, updatedAt: SERVER_TIME },
    }),
    false
  );

  // Blank and whitespace-only required task fields rejected
  const planBlankField = {
    ...existingPlanA,
    days: [
      {
        day: 'Monday',
        dateLabel: 'Dec 15',
        focus: 'Focus',
        tasks: [
          { assignmentTitle: '   ', subject: 'Sub', duration: '30m', tip: 'Tip' },
        ],
      },
    ],
  };
  assert.equal(
    evaluateRule({
      path: '/users/student_A/studyPlans/current',
      op: 'create',
      ctx: studentACtx,
      incoming: { ...planBlankField, createdAt: SERVER_TIME, updatedAt: SERVER_TIME },
    }),
    false
  );
});

test('Checkpoint 10: Unauthorized top-level and unlisted collections denied', () => {
  for (const pathItem of [
    '/assignments/a1',
    '/todos/t1',
    '/admin/settings',
    '/test/connection',
    '/users/student_A/notes/n1',
  ]) {
    assert.equal(evaluateRule({ path: pathItem, op: 'get', ctx: studentACtx }), false);
    assert.equal(
      evaluateRule({ path: pathItem, op: 'create', ctx: studentACtx, incoming: {} }),
      false
    );
  }
});
