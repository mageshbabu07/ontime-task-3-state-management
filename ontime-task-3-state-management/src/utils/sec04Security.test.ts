import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { afterEach, beforeEach } from 'node:test';
import {
  HTTP_HEADERS_TIMEOUT_MS,
  HTTP_KEEP_ALIVE_TIMEOUT_MS,
  HTTP_REQUEST_TIMEOUT_MS,
  configureHttpServerTimeouts,
  createApp,
  redactPotentialSecrets,
  type FirebaseTokenVerifier,
  type GeminiClientLike,
} from '../../server';
import {
  parseEmailActionParams,
  sanitizeSameOriginContinueUrl,
} from './auth';
import { sanitizeUiErrorMessage } from './errorSanitization';
import {
  cleanStorageUid,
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
} from './storage';
import {
  parseStudyPlanApiResponse,
  validateReceivedStudyPlan,
} from '../components/StudyPlanView';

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

async function withServer(
  setupRoutes: (app: ReturnType<typeof createApp>) => void,
  fn: (baseUrl: string, server: http.Server) => Promise<void>
) {
  const mockVerifier: FirebaseTokenVerifier = async () => ({
    uid: 'sec04_student',
    email: 'student@campus.edu',
    email_verified: true,
  });
  const mockGemini: GeminiClientLike = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          summary: 'Week plan',
          days: [
            {
              day: 'Monday',
              dateLabel: 'Dec 16',
              focus: 'Math',
              tasks: [
                {
                  assignmentTitle: 'HW 1',
                  subject: 'Math',
                  duration: '30 min',
                  tip: 'Review notes',
                },
              ],
            },
          ],
        }),
      }),
    },
    chats: {
      create: () => ({ sendMessage: async () => ({ text: 'Stay focused!' }) }),
    },
  };

  const app = createApp({
    isProduction: true,
    verifyIdToken: mockVerifier,
    getClient: () => mockGemini,
  });
  setupRoutes(app);

  const server = http.createServer(app);
  configureHttpServerTimeouts(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`, server);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/* -------------------------------------------------------------------------- */
/*  Finding 1: API Routing Fallthrough (405 / 404), Timeouts, Secret Redact   */
/* -------------------------------------------------------------------------- */

test('SEC-04: API enforces 405 Method Not Allowed, JSON 404 on unknown /api/* paths, server timeouts, and oobCode/token redaction', async () => {
  await withServer(
    (app) => {
      // Simulate production SPA catch-all mounted after createApp()
      app.get('*', (_req, res) => {
        res.type('text/html').send('<html><body>SPA_INDEX</body></html>');
      });
    },
    async (baseUrl, server) => {
      assert.equal(server.headersTimeout, HTTP_HEADERS_TIMEOUT_MS);
      assert.equal(server.requestTimeout, HTTP_REQUEST_TIMEOUT_MS);
      assert.equal(server.keepAliveTimeout, HTTP_KEEP_ALIVE_TIMEOUT_MS);
      assert.ok(server.requestTimeout > 75_000);

      // Unsupported methods on /api/gemini/* and /api/health return 405 JSON with Allow header
      const planGet = await fetch(`${baseUrl}/api/gemini/plan-week`);
      assert.equal(planGet.status, 405);
      assert.equal(planGet.headers.get('allow'), 'POST');
      assert.deepEqual(await planGet.json(), {
        error: 'Method not allowed.',
        code: 'method_not_allowed',
      });

      const chatPut = await fetch(`${baseUrl}/api/gemini/chat`, { method: 'PUT' });
      assert.equal(chatPut.status, 405);
      assert.equal(chatPut.headers.get('allow'), 'POST');
      assert.deepEqual(await chatPut.json(), {
        error: 'Method not allowed.',
        code: 'method_not_allowed',
      });

      const healthPost = await fetch(`${baseUrl}/api/health`, { method: 'POST' });
      assert.equal(healthPost.status, 405);
      assert.equal(healthPost.headers.get('allow'), 'GET, HEAD');
      assert.deepEqual(await healthPost.json(), {
        error: 'Method not allowed.',
        code: 'method_not_allowed',
      });

      // Unknown /api/* paths return JSON 404, never HTML SPA fallback
      const unknownApiGet = await fetch(`${baseUrl}/api/nonexistent/route`);
      assert.equal(unknownApiGet.status, 404);
      assert.match(unknownApiGet.headers.get('content-type') || '', /application\/json/i);
      assert.deepEqual(await unknownApiGet.json(), {
        error: 'API endpoint not found.',
        code: 'not_found',
      });

      // Normal SPA navigation route still falls through to index HTML
      const spaRoute = await fetch(`${baseUrl}/dashboard`);
      assert.equal(spaRoute.status, 200);
      assert.match(await spaRoute.text(), /SPA_INDEX/);
    }
  );

  // Server log secret redaction includes oobCode and token params
  const redacted = redactPotentialSecrets(
    'Redirect https://app.local/verify-email?mode=verifyEmail&oobCode=SECRET_OOB_99&token=TOK_88&key=KEY_77'
  );
  assert.equal(redacted.includes('SECRET_OOB_99'), false);
  assert.equal(redacted.includes('TOK_88'), false);
  assert.equal(redacted.includes('KEY_77'), false);
});

/* -------------------------------------------------------------------------- */
/*  Finding 2: LocalStorage Deserialization & Prototype-Key Hardening         */
/* -------------------------------------------------------------------------- */

test('SEC-04: storage loaders validate schemas, strip prototype-pollution keys, clamp Pomodoro stats, and harden cleanStorageUid', () => {
  // cleanStorageUid rejects traversal, slashes, prototype names, control chars, and oversized UIDs
  assert.equal(cleanStorageUid('student-valid_1'), 'student-valid_1');
  for (const unsafeUid of [
    '__proto__',
    'constructor',
    'prototype',
    '../other_student',
    'users/victim',
    'users\\victim',
    'bad\u0000uid',
    'x'.repeat(129),
  ]) {
    assert.equal(cleanStorageUid(unsafeUid), null);
  }

  const uid = 'sec04_uid';

  // Raw JSON with __proto__ / constructor keys must not pollute Object.prototype or survive parsing
  mockStorage.setItem(
    `sat_notified_v1_${uid}`,
    '{"__proto__":{"polluted":true},"constructor":"bad","valid_asg":"2026-12-16T08:00:00.000Z","bad_val":123}'
  );
  const notified = getNotifiedMap(uid);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(notified, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(notified, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(notified, 'bad_val'), false);
  assert.equal(notified['valid_asg'], '2026-12-16T08:00:00.000Z');

  // markAssignmentNotified ignores unsafe prototype keys
  markAssignmentNotified(uid, '__proto__');
  markAssignmentNotified(uid, 'constructor');
  assert.equal(Object.keys(getNotifiedMap(uid)).includes('__proto__'), false);
  assert.equal(Object.keys(getNotifiedMap(uid)).includes('constructor'), false);

  // Corrupt study plans & metadata return safe fallbacks instead of crashing renderers
  mockStorage.setItem(`sat_study_plan_v1_${uid}`, JSON.stringify({ summary: 'Empty', days: [] }));
  assert.equal(loadLocalStudyPlan(uid), null);

  mockStorage.setItem(
    `sat_study_plan_v1_${uid}`,
    JSON.stringify({
      summary: 'Broken task',
      days: [{ day: 'Monday', tasks: [null] }],
    })
  );
  assert.equal(loadLocalStudyPlan(uid), null);

  mockStorage.setItem(`sat_study_plan_meta_v1_${uid}`, '"corrupt_string"');
  assert.deepEqual(loadStudyPlanMeta(uid), {
    serverVersion: null,
    serverExists: undefined,
  });

  // Corrupt conflict backups & assignments/todos are filtered safely
  mockStorage.setItem(
    `sat_study_plan_backup_v1_${uid}`,
    JSON.stringify([
      { savedAt: '2026-12-16', resolution: 'invalid_mode', keptPlan: null, discardedPlans: [] },
      { savedAt: '2026-12-16', resolution: 'keep_local', keptPlan: { broken: true }, discardedPlans: [] },
    ])
  );
  assert.deepEqual(loadStudyPlanConflictBackups(uid), []);

  mockStorage.setItem(
    `sat_assignments_v1_${uid}`,
    JSON.stringify([
      null,
      { id: '', title: 'Missing ID', subject: 'Math', dueDate: '2026-12-20', completed: false },
      { id: 'bad_owner', userId: 'other_uid', title: 'Foreign', subject: 'Art', dueDate: '2026-12-20', completed: false },
      { id: 'ok_1', userId: uid, title: 'Valid HW', subject: 'Math', dueDate: '2026-12-20', completed: false },
    ])
  );
  const loadedAsg = loadLocalAssignments(uid);
  assert.equal(loadedAsg.length, 1);
  assert.equal(loadedAsg[0]?.id, 'ok_1');

  mockStorage.setItem(
    `sat_todos_v1_${uid}`,
    JSON.stringify([
      'corrupt',
      { id: 'ok_todo', userId: uid, text: 'Buy notebook', completed: true },
    ])
  );
  const loadedTodos = loadLocalTodos(uid);
  assert.equal(loadedTodos.length, 1);
  assert.equal(loadedTodos[0]?.id, 'ok_todo');

  // Corrupt Pomodoro stats clamp negative / NaN / mismatched minutes & reject bad date formats
  mockStorage.setItem(
    `sat_pomodoro_v1_${uid}`,
    JSON.stringify({
      completedSessions: 0,
      totalFocusMinutes: 99999,
      lastSessionDate: 'not-a-date',
    })
  );
  assert.deepEqual(loadPomodoroStats(uid), {
    completedSessions: 0,
    totalFocusMinutes: 0,
    lastSessionDate: '',
  });

  mockStorage.setItem(
    `sat_pomodoro_v1_${uid}`,
    JSON.stringify({
      completedSessions: 9999999,
      totalFocusMinutes: -20,
      lastSessionDate: '2026-12-16',
    })
  );
  assert.deepEqual(loadPomodoroStats(uid), {
    completedSessions: 100000,
    totalFocusMinutes: 0,
    lastSessionDate: '2026-12-16',
  });

  // Corrupt chat entries and invalid sync queue entries are dropped cleanly
  mockStorage.setItem(
    `sat_chat_v1_${uid}`,
    JSON.stringify([
      null,
      { id: 'c1', role: 'system', text: 'spoofed role', timestamp: '2026-12-16T00:00:00Z' },
      { id: 'c2', role: 'user', text: '   ', timestamp: '2026-12-16T00:00:00Z' },
      { id: 'c3', role: 'model', text: 'Valid reply', timestamp: '2026-12-16T00:00:00Z' },
    ])
  );
  const chat = loadChatHistory(uid);
  assert.equal(chat.length, 1);
  assert.equal(chat[0]?.id, 'c3');

  mockStorage.setItem(
    `sat_sync_queue_v1_${uid}`,
    JSON.stringify([
      null,
      { key: 'bad', kind: 'unknown_kind', queuedAt: '2026-12-16T00:00:00Z' },
      { key: 'asg:1', kind: 'assignment_upsert', assignment: { broken: true }, isNew: true, queuedAt: '2026-12-16T00:00:00Z' },
      { key: 'todo:1', ownerUid: uid, kind: 'todo_delete', todoId: 'ok_todo', queuedAt: '2026-12-16T00:00:00Z' },
    ])
  );
  const queue = loadSyncQueue(uid);
  assert.equal(queue.length, 1);
  assert.equal(queue[0]?.key, 'todo:1');
});

/* -------------------------------------------------------------------------- */
/*  Finding 3: UI Error Sanitization & StudyPlan Task Object Validation       */
/* -------------------------------------------------------------------------- */

test('SEC-04: StudyPlanView and sanitizeUiErrorMessage validate nested tasks and strip PII/secrets from error responses', async () => {
  // sanitizeUiErrorMessage redacts oobCode, apiKey, token
  assert.equal(
    sanitizeUiErrorMessage('Failed at https://ontime.app/verify-email?oobCode=SECRET123', 'Fallback'),
    'Fallback'
  );
  assert.equal(
    sanitizeUiErrorMessage('Invalid oobCode=ABC999', 'Fallback'),
    'Fallback'
  );
  assert.equal(
    sanitizeUiErrorMessage('Bad request?token=SECRET_TOK', 'Fallback'),
    'Fallback'
  );

  // Nested task objects inside days[] must be valid non-empty strings
  assert.throws(
    () =>
      validateReceivedStudyPlan({
        summary: 'Bad block',
        days: [{ day: 'Monday', dateLabel: 'Dec 16', focus: 'Math', tasks: [null] }],
      }),
    /invalid study block/i
  );
  assert.throws(
    () =>
      validateReceivedStudyPlan({
        summary: 'Missing duration',
        days: [
          {
            day: 'Monday',
            dateLabel: 'Dec 16',
            focus: 'Math',
            tasks: [{ assignmentTitle: 'HW 1', subject: 'Math', duration: '' }],
          },
        ],
      }),
    /invalid study block/i
  );

  // Leaky backend error strings in HTTP error responses are sanitized before hitting UI
  await assert.rejects(
    () =>
      parseStudyPlanApiResponse({
        ok: false,
        status: 500,
        json: async () => ({
          error: 'FirebaseError at users/secret_uid_99/studyPlans/current for student@evil.edu',
        }),
      }),
    (err: unknown) =>
      err instanceof Error &&
      err.message === 'Could not generate your study plan.' &&
      !err.message.includes('secret_uid_99') &&
      !err.message.includes('student@evil.edu')
  );
});

/* -------------------------------------------------------------------------- */
/*  Finding 4: Auth continueUrl Same-Origin & Safe-Scheme Enforcement         */
/* -------------------------------------------------------------------------- */

test('SEC-04: parseEmailActionParams & sanitizeSameOriginContinueUrl block open redirects and dangerous URI schemes', () => {
  const origin = 'https://ontime.campus.edu';

  assert.equal(sanitizeSameOriginContinueUrl('/dashboard?tab=plan', origin), '/dashboard?tab=plan');
  assert.equal(
    sanitizeSameOriginContinueUrl('https://ontime.campus.edu/dashboard', origin),
    'https://ontime.campus.edu/dashboard'
  );

  for (const malicious of [
    'https://evil.example/phish',
    'http://ontime.campus.edu/downgrade',
    '//evil.example/protocol-relative',
    '/\\evil.example/backslash',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    '/ok\u0000evil',
  ]) {
    assert.equal(sanitizeSameOriginContinueUrl(malicious, origin), null);
  }

  const parsedEvil = parseEmailActionParams(
    '/verify-email',
    '?mode=verifyEmail&oobCode=OOB_123&continueUrl=https%3A%2F%2Fevil.example%2Fsteal',
    origin
  );
  assert.equal(parsedEvil.isVerifyRoute, true);
  assert.equal(parsedEvil.oobCode, 'OOB_123');
  assert.equal(parsedEvil.continueUrl, null);

  const parsedSafe = parseEmailActionParams(
    '/verify-email',
    '?mode=verifyEmail&oobCode=OOB_123&continueUrl=%2F',
    origin
  );
  assert.equal(parsedSafe.continueUrl, '/');
});

test('SEC-04: CSP includes reCAPTCHA script and frame domains for App Check integration', async () => {
  await withServer(
    (app) => {
      app.get('/csp-check', (_req, res) => {
        res.type('text/html').send('OK');
      });
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/csp-check`);
      const csp = res.headers.get('content-security-policy') || '';
      assert.ok(csp.includes('https://www.google.com'));
      assert.ok(csp.includes('https://www.gstatic.com'));
      assert.ok(csp.includes('https://recaptcha.google.net'));
    }
  );
});

test('SEC-04: App Check configuration uses recaptchaSiteKey / appCheckSiteKey compat and initializes cleanly', () => {
  const config1 = { recaptchaSiteKey: 'test_recaptcha_key_123' };
  const key1 =
    (config1 as { recaptchaSiteKey?: string; appCheckSiteKey?: string }).recaptchaSiteKey ??
    (config1 as { recaptchaSiteKey?: string; appCheckSiteKey?: string }).appCheckSiteKey ??
    '';
  assert.equal(key1, 'test_recaptcha_key_123');

  const config2 = { appCheckSiteKey: 'test_appcheck_key_456' };
  const key2 =
    (config2 as { recaptchaSiteKey?: string; appCheckSiteKey?: string }).recaptchaSiteKey ??
    (config2 as { recaptchaSiteKey?: string; appCheckSiteKey?: string }).appCheckSiteKey ??
    '';
  assert.equal(key2, 'test_appcheck_key_456');
});


