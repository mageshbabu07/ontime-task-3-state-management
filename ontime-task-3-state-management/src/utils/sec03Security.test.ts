import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { afterEach, beforeEach } from 'node:test';
import express from 'express';
import {
  OperationType,
  StudyPlanConflictError,
  handleFirestoreError,
  isStudyPlanConflictError,
} from '../firebase';
import { formatFirebaseAuthError } from './auth';
import {
  CAPTCHA_CHARSET,
  generateCaptchaText,
  isValidFirestoreId,
} from './assignments';
import {
  sanitizeFirestoreError,
  sanitizeUiErrorMessage,
} from './errorSanitization';
import {
  generateSecureId,
  secureRandomInt,
} from './random';
import {
  clearUserLocalStorageOnLogout,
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
  appendStudyPlanConflictBackup,
} from './storage';
import {
  STUDY_PLAN_OP_KEY,
  assignmentOpKey,
  isRetryableNetworkError,
} from './syncQueue';
import { createTodoItem } from './todos';
import {
  buildContentSecurityPolicy,
  createApp,
  createExpressErrorHandler,
  type FirebaseTokenVerifier,
  type GeminiClientLike,
} from '../../server';
import type {
  Assignment,
  ChatMessage,
  PendingSyncOperation,
  StudyPlanResponse,
  TodoItem,
} from '../types';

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

function makeAssignment(id: string, userId: string): Assignment {
  return {
    id,
    userId,
    subject: 'Physics',
    title: `Lab ${id}`,
    description: 'Notes',
    dueDate: '2026-12-20T12:00',
    priority: 'high',
    completed: false,
    createdAt: '2026-12-16T08:00:00.000Z',
    updatedAt: '2026-12-16T08:00:00.000Z',
  };
}

function makeTodo(id: string, userId: string): TodoItem {
  return {
    id,
    userId,
    text: `Task ${id}`,
    completed: false,
    createdAt: '2026-12-16T08:00:00.000Z',
    updatedAt: '2026-12-16T08:00:00.000Z',
  };
}

function makePlan(label: string): StudyPlanResponse {
  return {
    summary: `Plan ${label}`,
    days: [
      {
        day: 'Monday',
        dateLabel: 'Dec 16',
        focus: label,
        tasks: [
          {
            assignmentTitle: `Study ${label}`,
            subject: 'Physics',
            duration: '45 min',
            tip: 'Focus',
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
    timestamp: '2026-12-16T08:00:00.000Z',
  };
}

/* -------------------------------------------------------------------------- */
/*  Finding 1: Error Sanitization & PII Removal                               */
/* -------------------------------------------------------------------------- */

test('SEC-03 Finding 1: handleFirestoreError strips PII, paths, and SDK internals while preserving code & retryability', () => {
  const secretUid = 'student_uid_secret_987';
  const secretEmail = 'private.student@university.edu';
  const secretPath = `users/${secretUid}/assignments/asg_42`;

  const cases: Array<{
    code: string;
    expectedRetryable: boolean;
  }> = [
    { code: 'unavailable', expectedRetryable: true },
    { code: 'deadline-exceeded', expectedRetryable: true },
    { code: 'aborted', expectedRetryable: true },
    { code: 'resource-exhausted', expectedRetryable: true },
    { code: 'permission-denied', expectedRetryable: false },
    { code: 'invalid-argument', expectedRetryable: false },
  ];

  const loggedLines: string[] = [];
  const origConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    loggedLines.push(args.map((a) => String(a)).join(' '));
  };

  try {
    for (const item of cases) {
      const sdkErr = new Error(
        `FirebaseError: [${item.code}] Missing or insufficient permissions at ${secretPath} for ${secretEmail} (uid=${secretUid})`
      );
      (sdkErr as { code?: string }).code = item.code;

      let caught: unknown;
      try {
        handleFirestoreError(sdkErr, OperationType.WRITE, secretPath, secretUid);
        assert.fail('Expected handleFirestoreError to throw');
      } catch (err) {
        caught = err;
      }

      assert.ok(caught instanceof Error);
      assert.equal((caught as { code?: string }).code, item.code);
      assert.equal(isRetryableNetworkError(caught), item.expectedRetryable);

      // Zero PII / paths / JSON / SDK internals on thrown message
      assert.equal(caught.message.includes(secretUid), false);
      assert.equal(caught.message.includes(secretEmail), false);
      assert.equal(caught.message.includes('users/'), false);
      assert.equal(caught.message.includes('authInfo'), false);
      assert.equal(caught.message.includes('providerInfo'), false);
      assert.equal(caught.message.includes('FirebaseError'), false);
      assert.equal(caught.message.startsWith('{'), false);
    }
  } finally {
    console.error = origConsoleError;
  }

  for (const line of loggedLines) {
    assert.equal(line.includes(secretUid), false);
    assert.equal(line.includes(secretEmail), false);
    assert.equal(line.includes('users/'), false);
    assert.equal(line.includes('authInfo'), false);
    assert.equal(line.includes('providerInfo'), false);
  }

  // StudyPlanConflictError continues to be classified non-retryable and intact
  const conflictErr = new StudyPlanConflictError({
    reason: 'version-mismatch',
    message: 'Cloud version is newer',
    serverPlan: makePlan('Cloud'),
    serverVersion: '10.0',
    baseServerVersion: '9.0',
  });
  assert.equal(isStudyPlanConflictError(conflictErr), true);
  assert.equal(isRetryableNetworkError(conflictErr), false);

  // Unknown uncoded error containing email & JSON path is replaced with safe fallback
  const sanitizedUncoded = sanitizeFirestoreError(
    new Error(`{"authInfo":{"email":"${secretEmail}","userId":"${secretUid}"}}`)
  );
  assert.equal(sanitizedUncoded.message.includes(secretEmail), false);
  assert.equal(sanitizedUncoded.message.includes(secretUid), false);
  assert.equal(sanitizedUncoded.message.includes('authInfo'), false);
});

test('SEC-03 Finding 1: sanitizeUiErrorMessage, formatFirebaseAuthError, and syncQueue storage strip leaked PII & SDK dumps', () => {
  // Benign copy preserved
  assert.equal(
    formatFirebaseAuthError(new Error('Custom auth issue')),
    'Custom auth issue'
  );
  assert.equal(sanitizeUiErrorMessage('Network unavailable'), 'Network unavailable');

  // Sensitive strings replaced
  const dangerousSamples = [
    '{"error":"Missing or insufficient permissions","authInfo":{"userId":"u123"}}',
    'Permission failed at users/student_123/todos/todo_9',
    'Error for alice.smith@campus.edu during write',
    'Firebase: Error (auth/internal-error).',
    'Crash Bearer secret_jwt_token AIzaSySecret1234567890',
    'Boom\n    at saveAssignment (/app/src/firebase.ts:10:5)',
  ];

  for (const sample of dangerousSamples) {
    const authFormatted = formatFirebaseAuthError(new Error(sample));
    assert.equal(authFormatted, 'Authentication failed. Please try again.');
    const uiSanitized = sanitizeUiErrorMessage(sample, 'Safe fallback');
    assert.equal(uiSanitized, 'Safe fallback');
  }

  // Storage syncQueue sanitizes both on write and defensively on read
  const uid = 'student_sanitize_1';
  const rawQueue: PendingSyncOperation[] = [
    {
      key: assignmentOpKey('a1'),
      ownerUid: uid,
      kind: 'assignment_upsert',
      assignment: makeAssignment('a1', uid),
      isNew: true,
      queuedAt: '2026-12-16T08:00:00.000Z',
      failedError: '{"authInfo":{"email":"secret@campus.edu"},"path":"users/u1/assignments/a1"}',
    },
  ];
  saveSyncQueue(uid, rawQueue);
  const loadedAfterWrite = loadSyncQueue(uid);
  assert.equal(loadedAfterWrite[0]?.failedError?.includes('secret@campus.edu'), false);
  assert.equal(loadedAfterWrite[0]?.failedError?.includes('authInfo'), false);

  // Even if legacy corrupted PII already existed in localStorage, loadSyncQueue sanitizes on read
  mockStorage.setItem(
    `sat_sync_queue_v1_${uid}`,
    JSON.stringify([
      {
        key: STUDY_PLAN_OP_KEY,
        ownerUid: uid,
        kind: 'study_plan_save',
        plan: makePlan('Local'),
        queuedAt: '2026-12-16T08:00:00.000Z',
        failedError: 'Failed at users/student_sanitize_1/studyPlans/current for bob@edu.org',
        conflict: {
          ownerUid: uid,
          reason: 'version-mismatch',
          message: 'Conflict at users/student_sanitize_1/studyPlans/current',
          detectedAt: '2026-12-16T08:00:00.000Z',
          serverPlan: null,
          serverVersion: null,
          baseServerVersion: null,
        },
      },
    ])
  );
  const defensivelyLoaded = loadSyncQueue(uid);
  assert.equal(defensivelyLoaded[0]?.failedError?.includes('bob@edu.org'), false);
  assert.equal(defensivelyLoaded[0]?.failedError?.includes('users/'), false);
  assert.equal(
    defensivelyLoaded[0]?.kind === 'study_plan_save' &&
      defensivelyLoaded[0].conflict?.message.includes('users/'),
    false
  );
});

/* -------------------------------------------------------------------------- */
/*  Finding 2: Express Security Headers & Centralized Error Handling          */
/* -------------------------------------------------------------------------- */

async function withServerApp(
  app: express.Express,
  fn: (baseUrl: string) => Promise<void>
) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('SEC-03 Finding 2: Express sets security headers, disables X-Powered-By, enforces /api no-store, and preserves AI Studio iframe embedding', async () => {
  const prodCsp = buildContentSecurityPolicy(true);
  const devCsp = buildContentSecurityPolicy(false);
  assert.equal(prodCsp.includes("'unsafe-inline'") && prodCsp.includes("script-src 'self' 'unsafe-inline'"), false);
  assert.ok(devCsp.includes("script-src 'self' 'unsafe-inline'"));
  assert.equal(prodCsp.includes('frame-ancestors'), false);
  assert.equal(devCsp.includes('frame-ancestors'), false);

  const mockVerifier: FirebaseTokenVerifier = async () => ({
    uid: 'sec03_student',
    email: 'student@campus.edu',
    email_verified: true,
  });
  const mockGemini: GeminiClientLike = {
    models: {
      generateContent: async () => ({ text: JSON.stringify(makePlan('Ok')) }),
    },
    chats: {
      create: () => ({ sendMessage: async () => ({ text: 'Hi!' }) }),
    },
  };

  const prodApp = createApp({
    isProduction: true,
    verifyIdToken: mockVerifier,
    getClient: () => mockGemini,
  });
  prodApp.get('/page-preview', (_req, res) => {
    res.type('text/html').send('<html><body>OK</body></html>');
  });

  await withServerApp(prodApp, async (baseUrl) => {
    const apiRes = await fetch(`${baseUrl}/api/health`, {
      headers: { 'X-Forwarded-Proto': 'https' },
    });
    assert.equal(apiRes.status, 200);
    assert.equal(apiRes.headers.get('x-powered-by'), null);
    assert.equal(apiRes.headers.get('x-frame-options'), null);
    assert.equal(apiRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(
      apiRes.headers.get('referrer-policy'),
      'strict-origin-when-cross-origin'
    );
    assert.ok(apiRes.headers.get('permissions-policy')?.includes('camera=()'));
    assert.ok(apiRes.headers.get('content-security-policy')?.includes("default-src 'self'"));
    assert.equal(
      apiRes.headers.get('cache-control'),
      'no-store, no-cache, must-revalidate, private'
    );
    assert.equal(apiRes.headers.get('pragma'), 'no-cache');
    assert.equal(apiRes.headers.get('expires'), '0');
    assert.equal(
      apiRes.headers.get('strict-transport-security'),
      'max-age=31536000; includeSubDomains'
    );

    // Non-API preview response receives security headers without /api no-store override or iframe blocking
    const pageRes = await fetch(`${baseUrl}/page-preview`);
    assert.equal(pageRes.status, 200);
    assert.equal(pageRes.headers.get('x-powered-by'), null);
    assert.equal(pageRes.headers.get('x-frame-options'), null);
    assert.equal(pageRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(pageRes.headers.get('strict-transport-security'), null);

    // Protected Gemini endpoint still succeeds with security headers
    const chatRes = await fetch(`${baseUrl}/api/gemini/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-token',
      },
      body: JSON.stringify({
        studentName: 'Jordan',
        messages: [{ role: 'user', text: 'Plan my evening' }],
        assignments: [],
      }),
    });
    assert.equal(chatRes.status, 200);
    assert.equal(
      chatRes.headers.get('cache-control'),
      'no-store, no-cache, must-revalidate, private'
    );
  });
});

test('SEC-03 Finding 2: centralized Express error handler returns sanitized responses without stack traces or secrets', async () => {
  const testApp = express();
  testApp.get('/api/boom', () => {
    throw new Error('DB crash AIzaSySECRETKEY123456 Bearer secret_tok at server.ts:99');
  });
  testApp.get('/page-boom', () => {
    throw new Error('View crash stack trace secret');
  });
  testApp.use(createExpressErrorHandler());

  const loggedLines: string[] = [];
  const origConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    loggedLines.push(args.map((a) => String(a)).join(' '));
  };

  try {
    await withServerApp(testApp, async (baseUrl) => {
      const apiErrRes = await fetch(`${baseUrl}/api/boom`);
      assert.equal(apiErrRes.status, 500);
      const apiBody = (await apiErrRes.json()) as { error: string; code: string };
      assert.equal(apiBody.code, 'internal_error');
      assert.equal(apiBody.error, 'An unexpected server error occurred.');
      assert.equal(JSON.stringify(apiBody).includes('AIzaSy'), false);
      assert.equal(JSON.stringify(apiBody).includes('Bearer'), false);
      assert.equal(JSON.stringify(apiBody).includes('server.ts'), false);

      const pageErrRes = await fetch(`${baseUrl}/page-boom`);
      assert.equal(pageErrRes.status, 500);
      const pageText = await pageErrRes.text();
      assert.equal(pageText, 'Unable to process the request right now.');
      assert.equal(pageText.includes('View crash'), false);
    });
  } finally {
    console.error = origConsoleError;
  }

  const serverLog = loggedLines.find((line) => line.includes('unhandled_server_error'));
  assert.ok(serverLog);
  assert.equal(serverLog.includes('AIzaSy'), false);
  assert.equal(serverLog.includes('secret_tok'), false);
});

/* -------------------------------------------------------------------------- */
/*  Finding 3: Safe Logout & LocalStorage Cleanup                             */
/* -------------------------------------------------------------------------- */

function seedStudentStorage(uid: string, withPendingSync: boolean) {
  saveLocalAssignments(uid, [makeAssignment(`a_${uid}`, uid)]);
  saveLocalTodos(uid, [makeTodo(`t_${uid}`, uid)]);
  saveLocalStudyPlan(uid, makePlan(uid));
  saveStudyPlanMeta(uid, { serverVersion: '10.0', serverExists: true });
  appendStudyPlanConflictBackup(uid, {
    ownerUid: uid,
    savedAt: '2026-12-16T08:00:00.000Z',
    resolution: 'keep_local',
    keptPlan: makePlan(uid),
    discardedPlans: [],
  });
  markAssignmentNotified(uid, `a_${uid}`);
  savePomodoroStats(uid, {
    completedSessions: 4,
    totalFocusMinutes: 100,
    lastSessionDate: '2026-12-16',
  });
  saveChatHistory(uid, [makeChat(`m_${uid}`, `Private chat for ${uid}`)]);
  if (withPendingSync) {
    saveSyncQueue(uid, [
      {
        key: assignmentOpKey(`a_${uid}`),
        ownerUid: uid,
        kind: 'assignment_upsert',
        assignment: makeAssignment(`a_${uid}`, uid),
        isNew: true,
        queuedAt: '2026-12-16T08:00:00.000Z',
      },
    ]);
  }
}

test('SEC-03 Finding 3: logout clears chat and synced caches when queue is empty, preserves caches when pending sync exists, and isolates other UIDs', () => {
  const uidA = 'student_a_clean';
  const uidB = 'student_b_other';

  seedStudentStorage(uidA, false);
  seedStudentStorage(uidB, false);
  mockStorage.setItem('ontime_remembered_email', 'remembered@campus.edu');

  const cleanResult = clearUserLocalStorageOnLogout(uidA);
  assert.deepEqual(cleanResult, {
    chatCleared: true,
    cachesCleared: true,
    preservedForPendingSync: false,
  });

  // Student A keys removed
  assert.deepEqual(loadChatHistory(uidA), []);
  assert.deepEqual(loadLocalAssignments(uidA), []);
  assert.deepEqual(loadLocalTodos(uidA), []);
  assert.equal(loadLocalStudyPlan(uidA), null);
  assert.deepEqual(loadStudyPlanMeta(uidA), {
    serverVersion: null,
    serverExists: undefined,
  });
  assert.deepEqual(loadStudyPlanConflictBackups(uidA), []);
  assert.deepEqual(loadSyncQueue(uidA), []);
  assert.deepEqual(getNotifiedMap(uidA), {});
  assert.deepEqual(loadPomodoroStats(uidA), {
    completedSessions: 0,
    totalFocusMinutes: 0,
    lastSessionDate: '',
  });

  // Student B & non-UID preference untouched
  assert.equal(loadChatHistory(uidB).length, 1);
  assert.equal(loadLocalAssignments(uidB).length, 1);
  assert.equal(loadLocalTodos(uidB).length, 1);
  assert.equal(loadLocalStudyPlan(uidB)?.summary, `Plan ${uidB}`);
  assert.equal(mockStorage.getItem('ontime_remembered_email'), 'remembered@campus.edu');

  // Pending offline sync operations MUST preserve sync queue & synced caches, while still clearing local-only chat
  seedStudentStorage(uidA, true);
  const pendingResult = clearUserLocalStorageOnLogout(uidA);
  assert.deepEqual(pendingResult, {
    chatCleared: true,
    cachesCleared: false,
    preservedForPendingSync: true,
  });

  assert.deepEqual(loadChatHistory(uidA), []);
  assert.equal(loadSyncQueue(uidA).length, 1);
  assert.equal(loadLocalAssignments(uidA).length, 1);
  assert.equal(loadLocalTodos(uidA).length, 1);
  assert.equal(loadLocalStudyPlan(uidA)?.summary, `Plan ${uidA}`);
  assert.equal(loadPomodoroStats(uidA).completedSessions, 4);

  // Null/empty UIDs perform zero deletes
  assert.deepEqual(clearUserLocalStorageOnLogout(null), {
    chatCleared: false,
    cachesCleared: false,
    preservedForPendingSync: false,
  });
  assert.deepEqual(clearUserLocalStorageOnLogout('   '), {
    chatCleared: false,
    cachesCleared: false,
    preservedForPendingSync: false,
  });
  assert.equal(loadLocalAssignments(uidB).length, 1);
});

/* -------------------------------------------------------------------------- */
/*  Finding 4: Cryptographic Randomness (No Math.random fallback)              */
/* -------------------------------------------------------------------------- */

test('SEC-03 Finding 4: CAPTCHA and local IDs use CSPRNG strictly without Math.random fallback', () => {
  const captcha = generateCaptchaText(6);
  assert.equal(captcha.length, 6);
  for (const ch of captcha) {
    assert.equal(CAPTCHA_CHARSET.includes(ch), true);
  }

  const todo = createTodoItem('uid_csprng', 'Finish problem set', new Date(1_765_800_000_000));
  assert.match(todo.id, /^todo_1765800000000_[0-9a-z]{8}$/);
  assert.equal(isValidFirestoreId(todo.id), true);

  const asgId = generateSecureId('asg', 1_765_800_000_000, 8);
  assert.match(asgId, /^asg_1765800000000_[0-9a-z]{8}$/);
  assert.equal(isValidFirestoreId(asgId), true);

  for (let i = 0; i < 50; i += 1) {
    const val = secureRandomInt(31);
    assert.equal(Number.isInteger(val) && val >= 0 && val < 31, true);
  }

  // Verify there is NO insecure Math.random() fallback when crypto.getRandomValues is unavailable
  const origCryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: undefined,
    });
    assert.throws(() => generateCaptchaText(5), /crypto\.getRandomValues/i);
    assert.throws(() => createTodoItem('uid_csprng', 'Test'), /crypto\.getRandomValues/i);
    assert.throws(() => generateSecureId('asg'), /crypto\.getRandomValues/i);
  } finally {
    if (origCryptoDescriptor) {
      Object.defineProperty(globalThis, 'crypto', origCryptoDescriptor);
    }
  }
});
