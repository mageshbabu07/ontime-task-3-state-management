import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  BURST_WINDOW_1M_MS,
  CAPACITY_RETRY_AFTER_SECONDS,
  CONCURRENCY_RETRY_AFTER_SECONDS,
  ROLLING_WINDOW_24H_MS,
  createGeminiRateLimiter,
  getDefaultGeminiRateLimiterConfig,
  parsePositiveIntEnv,
  type GeminiRateLimiter,
} from '../../serverRateLimiter';
import {
  createApp,
  type FirebaseTokenVerifier,
  type GeminiClientLike,
} from '../../server';

function makePlanJson(label = 'Week') {
  return JSON.stringify({
    summary: `Plan ${label}`,
    days: [
      {
        day: 'Monday',
        dateLabel: 'Dec 15',
        focus: 'Calculus',
        tasks: [
          {
            assignmentTitle: 'Problem Set 4',
            subject: 'Calculus',
            duration: '45 min',
            tip: 'Work through odd problems first',
          },
        ],
      },
    ],
  });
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

const SAMPLE_CHAT_BODY = {
  studentName: 'Alex',
  messages: [{ role: 'user', text: 'Help me prioritize calculus today.' }],
  assignments: SAMPLE_PLAN_BODY.assignments,
};

const multiStudentVerifier: FirebaseTokenVerifier = async (token) => {
  if (token === 'token-student-a') {
    return { uid: 'student_a', email: 'a@example.edu', email_verified: true };
  }
  if (token === 'token-student-b') {
    return { uid: 'student_b', email: 'b@example.edu', email_verified: true };
  }
  if (token === 'token-empty-uid') {
    return { uid: '   ', email: 'blank@example.edu', email_verified: true };
  }
  if (token === 'token-nonstring-uid') {
    return { uid: 12345 as unknown as string, email: 'num@example.edu', email_verified: true };
  }
  const err = new Error('Invalid token');
  (err as { code?: string }).code = 'auth/invalid-id-token';
  throw err;
};

async function withMockServer(
  options: {
    getClient?: () => GeminiClientLike | null;
    totalTimeoutMs?: number;
    verifyIdToken?: FirebaseTokenVerifier;
    rateLimiter?: GeminiRateLimiter;
  },
  fn: (baseUrl: string, limiter: GeminiRateLimiter) => Promise<void>
) {
  const rateLimiter = options.rateLimiter ?? createGeminiRateLimiter();
  const app = createApp({
    getClient:
      options.getClient ??
      (() => ({
        models: { generateContent: async () => ({ text: makePlanJson() }) },
        chats: { create: () => ({ sendMessage: async () => ({ text: 'Stay focused!' }) }) },
      })),
    totalTimeoutMs: options.totalTimeoutMs ?? 500,
    verifyIdToken: options.verifyIdToken ?? multiStudentVerifier,
    rateLimiter,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`, rateLimiter);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rateLimiter.dispose();
  }
}

function authHeaders(token: string, extra: Record<string, string> = {}) {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    ...extra,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('SEC-01 (env config): defaults are conservative and invalid/zero env values fall back safely', () => {
  assert.equal(parsePositiveIntEnv(undefined, 8), 8);
  assert.equal(parsePositiveIntEnv('', 8), 8);
  assert.equal(parsePositiveIntEnv('0', 8), 8);
  assert.equal(parsePositiveIntEnv('-5', 8), 8);
  assert.equal(parsePositiveIntEnv('NaN', 8), 8);
  assert.equal(parsePositiveIntEnv('3.5', 8), 8);
  assert.equal(parsePositiveIntEnv('abc', 8), 8);
  assert.equal(parsePositiveIntEnv('12', 8), 12);

  const defaults = getDefaultGeminiRateLimiterConfig({});
  assert.equal(defaults.chat.burstMax, 8);
  assert.equal(defaults.chat.burstWindowMs, BURST_WINDOW_1M_MS);
  assert.equal(defaults.chat.rollingMax, 60);
  assert.equal(defaults.chat.rollingWindowMs, ROLLING_WINDOW_24H_MS);
  assert.equal(defaults.chat.maxConcurrent, 2);

  assert.equal(defaults['plan-week'].burstMax, 3);
  assert.equal(defaults['plan-week'].burstWindowMs, BURST_WINDOW_1M_MS);
  assert.equal(defaults['plan-week'].rollingMax, 15);
  assert.equal(defaults['plan-week'].rollingWindowMs, ROLLING_WINDOW_24H_MS);
  assert.equal(defaults['plan-week'].maxConcurrent, 1);

  const overridden = getDefaultGeminiRateLimiterConfig({
    GEMINI_CHAT_BURST_MAX: '10',
    GEMINI_CHAT_DAILY_MAX: '0',
    GEMINI_CHAT_MAX_CONCURRENT: '-1',
    GEMINI_PLAN_BURST_MAX: 'not-a-number',
    GEMINI_PLAN_DAILY_MAX: '20',
    GEMINI_PLAN_MAX_CONCURRENT: '2',
  });
  assert.equal(overridden.chat.burstMax, 10);
  assert.equal(overridden.chat.rollingMax, 60);
  assert.equal(overridden.chat.maxConcurrent, 2);
  assert.equal(overridden['plan-week'].burstMax, 3);
  assert.equal(overridden['plan-week'].rollingMax, 20);
  assert.equal(overridden['plan-week'].maxConcurrent, 2);
});

test('SEC-01 (isolation): different student UIDs have independent limits and one student cannot block another', async () => {
  const limiter = createGeminiRateLimiter({
    chat: {
      burstMax: 2,
      burstWindowMs: 60_000,
      rollingMax: 10,
      rollingWindowMs: ROLLING_WINDOW_24H_MS,
      maxConcurrent: 2,
    },
  });

  await withMockServer({ rateLimiter: limiter }, async (baseUrl) => {
    // Student A exhausts their burst quota of 2
    for (let i = 0; i < 2; i += 1) {
      const res = await fetch(`${baseUrl}/api/gemini/chat`, {
        method: 'POST',
        headers: authHeaders('token-student-a'),
        body: JSON.stringify(SAMPLE_CHAT_BODY),
      });
      assert.equal(res.status, 200);
    }

    // Student A's 3rd request hits 429
    const blockedA = await fetch(`${baseUrl}/api/gemini/chat`, {
      method: 'POST',
      headers: authHeaders('token-student-a'),
      body: JSON.stringify(SAMPLE_CHAT_BODY),
    });
    assert.equal(blockedA.status, 429);

    // Student B still gets full independent quota even if Student A spoofed X-Forwarded-For or body uid
    for (let i = 0; i < 2; i += 1) {
      const resB = await fetch(`${baseUrl}/api/gemini/chat`, {
        method: 'POST',
        headers: authHeaders('token-student-b', { 'X-Forwarded-For': '203.0.113.99' }),
        body: JSON.stringify({ ...SAMPLE_CHAT_BODY, uid: 'student_a' }),
      });
      assert.equal(resB.status, 200);
    }
  });
});

test('SEC-01 (endpoint separation): chat and plan-week limits are enforced independently per UID', async () => {
  const limiter = createGeminiRateLimiter({
    chat: {
      burstMax: 2,
      burstWindowMs: 60_000,
      rollingMax: 10,
      rollingWindowMs: ROLLING_WINDOW_24H_MS,
      maxConcurrent: 2,
    },
    'plan-week': {
      burstMax: 1,
      burstWindowMs: 60_000,
      rollingMax: 5,
      rollingWindowMs: ROLLING_WINDOW_24H_MS,
      maxConcurrent: 1,
    },
  });

  await withMockServer({ rateLimiter: limiter }, async (baseUrl) => {
    const plan1 = await fetch(`${baseUrl}/api/gemini/plan-week`, {
      method: 'POST',
      headers: authHeaders('token-student-a'),
      body: JSON.stringify(SAMPLE_PLAN_BODY),
    });
    assert.equal(plan1.status, 200);

    const plan2 = await fetch(`${baseUrl}/api/gemini/plan-week`, {
      method: 'POST',
      headers: authHeaders('token-student-a'),
      body: JSON.stringify(SAMPLE_PLAN_BODY),
    });
    assert.equal(plan2.status, 429);

    // Same student can still use /api/gemini/chat independently
    const chat1 = await fetch(`${baseUrl}/api/gemini/chat`, {
      method: 'POST',
      headers: authHeaders('token-student-a'),
      body: JSON.stringify(SAMPLE_CHAT_BODY),
    });
    assert.equal(chat1.status, 200);
  });
});

test('SEC-01 (429 + Retry-After + spoof immunity + malformed counting): returns 429 with valid Retry-After and safe JSON', async () => {
  let nowMs = 1_700_000_000_000;
  const limiter = createGeminiRateLimiter({
    now: () => nowMs,
    chat: {
      burstMax: 2,
      burstWindowMs: 30_000,
      rollingMax: 3,
      rollingWindowMs: 120_000,
      maxConcurrent: 2,
    },
  });

  await withMockServer({ rateLimiter: limiter }, async (baseUrl) => {
    // Request 1: malformed 400 still counts against verified UID quota
    const malformedRes = await fetch(`${baseUrl}/api/gemini/chat`, {
      method: 'POST',
      headers: authHeaders('token-student-a'),
      body: JSON.stringify({ messages: [] }),
    });
    assert.equal(malformedRes.status, 400);

    // Request 2 (10s later): valid 200, spoofing body.uid/email/role/X-Forwarded-For does NOT bypass quota
    nowMs += 10_000;
    const validRes = await fetch(`${baseUrl}/api/gemini/chat`, {
      method: 'POST',
      headers: authHeaders('token-student-a', { 'X-Forwarded-For': '198.51.100.77' }),
      body: JSON.stringify({
        ...SAMPLE_CHAT_BODY,
        uid: 'spoofed_other_uid',
        email: 'admin@example.com',
        role: 'admin',
      }),
    });
    assert.equal(validRes.status, 200);

    // Request 3 (12s after start): hits burst limit (2 per 30s). Oldest timestamp at t=0 -> 18s remaining
    nowMs += 2_000;
    const burstBlocked = await fetch(`${baseUrl}/api/gemini/chat`, {
      method: 'POST',
      headers: authHeaders('token-student-a', { 'X-Forwarded-For': '198.51.100.88' }),
      body: JSON.stringify({ ...SAMPLE_CHAT_BODY, uid: 'another_spoof' }),
    });
    assert.equal(burstBlocked.status, 429);
    const retryAfterBurst = burstBlocked.headers.get('retry-after');
    assert.ok(retryAfterBurst);
    assert.match(retryAfterBurst, /^[1-9]\d*$/);
    assert.equal(Number(retryAfterBurst), 18);

    const burstBody = (await burstBlocked.json()) as { error: string; code: string };
    assert.equal(burstBody.code, 'rate_limited');
    assert.equal(typeof burstBody.error, 'string');
    assert.equal(burstBody.error.includes('student_a'), false);
    assert.equal(burstBody.error.includes('AIza'), false);

    // Advance past burst window (t=31s): 3rd rolling request succeeds, 4th hits 24h/rolling limit
    nowMs += 19_000; // t = 31s
    const thirdAllowed = await fetch(`${baseUrl}/api/gemini/chat`, {
      method: 'POST',
      headers: authHeaders('token-student-a'),
      body: JSON.stringify(SAMPLE_CHAT_BODY),
    });
    assert.equal(thirdAllowed.status, 200);

    // Advance past burst window again (t=62s) while still inside rollingWindowMs (120s)
    nowMs += 31_000; // t = 62s; oldest rolling timestamp at t=0 -> 58s remaining
    const rollingBlocked = await fetch(`${baseUrl}/api/gemini/chat`, {
      method: 'POST',
      headers: authHeaders('token-student-a'),
      body: JSON.stringify(SAMPLE_CHAT_BODY),
    });
    assert.equal(rollingBlocked.status, 429);
    const retryAfterRolling = rollingBlocked.headers.get('retry-after');
    assert.ok(retryAfterRolling);
    assert.match(retryAfterRolling, /^[1-9]\d*$/);
    assert.equal(Number(retryAfterRolling), 58);

    // Advance past rolling window (t=121s): oldest entry expired, quota allows next request
    nowMs += 59_000; // t = 121s
    const recovered = await fetch(`${baseUrl}/api/gemini/chat`, {
      method: 'POST',
      headers: authHeaders('token-student-a'),
      body: JSON.stringify(SAMPLE_CHAT_BODY),
    });
    assert.equal(recovered.status, 200);
  });
});

test('SEC-01 (concurrency + isolation): simultaneous requests respect maxConcurrent and do not block unrelated users', async () => {
  const firstInFlight = createDeferred<{ text?: string }>();
  const startedSignal = createDeferred<void>();
  let callCount = 0;

  const limiter = createGeminiRateLimiter({
    'plan-week': {
      burstMax: 10,
      burstWindowMs: 60_000,
      rollingMax: 20,
      rollingWindowMs: ROLLING_WINDOW_24H_MS,
      maxConcurrent: 1,
    },
  });

  await withMockServer(
    {
      rateLimiter: limiter,
      totalTimeoutMs: 2_000,
      getClient: () => ({
        models: {
          generateContent: async () => {
            callCount += 1;
            if (callCount === 1) {
              startedSignal.resolve();
              return firstInFlight.promise;
            }
            return { text: makePlanJson('FastOtherUser') };
          },
        },
        chats: { create: () => ({ sendMessage: async () => ({ text: 'ok' }) }) },
      }),
    },
    async (baseUrl) => {
      const req1Promise = fetch(`${baseUrl}/api/gemini/plan-week`, {
        method: 'POST',
        headers: authHeaders('token-student-a'),
        body: JSON.stringify(SAMPLE_PLAN_BODY),
      });

      await startedSignal.promise;
      assert.equal(limiter.getActiveConcurrency('plan-week', 'student_a'), 1);

      // Simultaneous 2nd request from student A must fail with 429 + Retry-After
      const req2 = await fetch(`${baseUrl}/api/gemini/plan-week`, {
        method: 'POST',
        headers: authHeaders('token-student-a'),
        body: JSON.stringify(SAMPLE_PLAN_BODY),
      });
      assert.equal(req2.status, 429);
      assert.equal(
        req2.headers.get('retry-after'),
        String(CONCURRENCY_RETRY_AFTER_SECONDS)
      );
      const body2 = (await req2.json()) as { error: string; code: string };
      assert.equal(body2.code, 'rate_limited');

      // Student B is completely unaffected by Student A's active request
      const reqB = await fetch(`${baseUrl}/api/gemini/plan-week`, {
        method: 'POST',
        headers: authHeaders('token-student-b'),
        body: JSON.stringify(SAMPLE_PLAN_BODY),
      });
      assert.equal(reqB.status, 200);
      assert.equal(limiter.getActiveConcurrency('plan-week', 'student_b'), 0);

      // Complete Student A's first request -> concurrency slot released
      firstInFlight.resolve({ text: makePlanJson('Done') });
      const req1 = await req1Promise;
      assert.equal(req1.status, 200);
      assert.equal(limiter.getActiveConcurrency('plan-week', 'student_a'), 0);

      // Follow-up request from Student A now succeeds
      const req3 = await fetch(`${baseUrl}/api/gemini/plan-week`, {
        method: 'POST',
        headers: authHeaders('token-student-a'),
        body: JSON.stringify(SAMPLE_PLAN_BODY),
      });
      assert.equal(req3.status, 200);
      assert.equal(limiter.getActiveConcurrency('plan-week', 'student_a'), 0);
    }
  );
});

test('SEC-01 (slot release on errors): concurrency slots always release on 503, 400, 422, and upstream 500/503 errors', async () => {
  let mode: 'missing_client' | 'upstream_error' | 'overflow_422' | 'ok' = 'missing_client';
  const limiter = createGeminiRateLimiter({
    'plan-week': {
      burstMax: 20,
      burstWindowMs: 60_000,
      rollingMax: 50,
      rollingWindowMs: ROLLING_WINDOW_24H_MS,
      maxConcurrent: 1,
    },
  });

  await withMockServer(
    {
      rateLimiter: limiter,
      getClient: () => {
        if (mode === 'missing_client') return null;
        return {
          models: {
            generateContent: async () => {
              if (mode === 'upstream_error') {
                const err = new Error('Upstream crash');
                (err as { status?: number }).status = 503;
                throw err;
              }
              if (mode === 'overflow_422') {
                return {
                  text: JSON.stringify({
                    summary: 'Too many days',
                    days: Array.from({ length: 8 }, (_, idx) => ({
                      day: `Day ${idx + 1}`,
                      dateLabel: `Dec ${15 + idx}`,
                      focus: 'Focus',
                      tasks: [
                        {
                          assignmentTitle: 'Task',
                          subject: 'Math',
                          duration: '30 min',
                          tip: 'Tip',
                        },
                      ],
                    })),
                  }),
                };
              }
              return { text: makePlanJson('Recovered') };
            },
          },
          chats: { create: () => ({ sendMessage: async () => ({ text: 'ok' }) }) },
        };
      },
    },
    async (baseUrl) => {
      // 1) Missing API key -> 503
      const r503 = await fetch(`${baseUrl}/api/gemini/plan-week`, {
        method: 'POST',
        headers: authHeaders('token-student-a'),
        body: JSON.stringify(SAMPLE_PLAN_BODY),
      });
      assert.equal(r503.status, 503);
      assert.equal(limiter.getActiveConcurrency('plan-week', 'student_a'), 0);

      // 2) Bad request -> 400
      mode = 'ok';
      const r400 = await fetch(`${baseUrl}/api/gemini/plan-week`, {
        method: 'POST',
        headers: authHeaders('token-student-a'),
        body: JSON.stringify({ assignments: [] }),
      });
      assert.equal(r400.status, 400);
      assert.equal(limiter.getActiveConcurrency('plan-week', 'student_a'), 0);

      // 3) Upstream error -> 503
      mode = 'upstream_error';
      const rUpstream = await fetch(`${baseUrl}/api/gemini/plan-week`, {
        method: 'POST',
        headers: authHeaders('token-student-a'),
        body: JSON.stringify(SAMPLE_PLAN_BODY),
      });
      assert.equal(rUpstream.status, 503);
      assert.equal(limiter.getActiveConcurrency('plan-week', 'student_a'), 0);

      // 4) Overflow -> 422
      mode = 'overflow_422';
      const r422 = await fetch(`${baseUrl}/api/gemini/plan-week`, {
        method: 'POST',
        headers: authHeaders('token-student-a'),
        body: JSON.stringify(SAMPLE_PLAN_BODY),
      });
      assert.equal(r422.status, 422);
      assert.equal(limiter.getActiveConcurrency('plan-week', 'student_a'), 0);

      // 5) Subsequent normal request succeeds (not wedged at concurrency 1)
      mode = 'ok';
      const r200 = await fetch(`${baseUrl}/api/gemini/plan-week`, {
        method: 'POST',
        headers: authHeaders('token-student-a'),
        body: JSON.stringify(SAMPLE_PLAN_BODY),
      });
      assert.equal(r200.status, 200);
      assert.equal(limiter.getActiveConcurrency('plan-week', 'student_a'), 0);
    }
  );
});

test('SEC-01 (timeout & client abort release): concurrency slots release cleanly on 504 timeout and mid-flight client cancellation', async () => {
  const limiter = createGeminiRateLimiter({
    chat: {
      burstMax: 20,
      burstWindowMs: 60_000,
      rollingMax: 50,
      rollingWindowMs: ROLLING_WINDOW_24H_MS,
      maxConcurrent: 1,
    },
  });

  // 1) Timeout -> 504 releases concurrency slot
  await withMockServer(
    {
      rateLimiter: limiter,
      totalTimeoutMs: 50,
      getClient: () => ({
        models: { generateContent: async () => ({ text: makePlanJson() }) },
        chats: {
          create: () => ({
            sendMessage: (params) =>
              new Promise((_resolve, reject) => {
                const sig = (params.config as { abortSignal?: AbortSignal })?.abortSignal;
                sig?.addEventListener('abort', () => reject(new Error('Timed out')));
              }),
          }),
        },
      }),
    },
    async (baseUrl) => {
      const timedOut = await fetch(`${baseUrl}/api/gemini/chat`, {
        method: 'POST',
        headers: authHeaders('token-student-a'),
        body: JSON.stringify(SAMPLE_CHAT_BODY),
      });
      assert.equal(timedOut.status, 504);
      assert.equal(limiter.getActiveConcurrency('chat', 'student_a'), 0);
    }
  );

  // 2) Client HTTP abort mid-flight releases concurrency slot and aborts upstream Gemini call
  const abortLimiter = createGeminiRateLimiter({
    chat: {
      burstMax: 20,
      burstWindowMs: 60_000,
      rollingMax: 50,
      rollingWindowMs: ROLLING_WINDOW_24H_MS,
      maxConcurrent: 1,
    },
  });
  let requestEntered = createDeferred<void>();
  let upstreamAborted = createDeferred<void>();
  let attemptNumber = 0;

  await withMockServer(
    {
      rateLimiter: abortLimiter,
      totalTimeoutMs: 5_000,
      getClient: () => ({
        models: { generateContent: async () => ({ text: makePlanJson() }) },
        chats: {
          create: () => ({
            sendMessage: (params) => {
              attemptNumber += 1;
              if (attemptNumber === 1) {
                requestEntered.resolve();
                return new Promise((_resolve, reject) => {
                  const sig = (params.config as { abortSignal?: AbortSignal })?.abortSignal;
                  sig?.addEventListener('abort', () => {
                    upstreamAborted.resolve();
                    const err = new Error('Client aborted');
                    err.name = 'AbortError';
                    reject(err);
                  });
                });
              }
              return Promise.resolve({ text: 'Recovered after abort' });
            },
          }),
        },
      }),
    },
    async (baseUrl) => {
      const clientAbort = new AbortController();
      const pendingFetch = fetch(`${baseUrl}/api/gemini/chat`, {
        method: 'POST',
        headers: authHeaders('token-student-a'),
        body: JSON.stringify(SAMPLE_CHAT_BODY),
        signal: clientAbort.signal,
      });

      await requestEntered.promise;
      assert.equal(abortLimiter.getActiveConcurrency('chat', 'student_a'), 1);

      clientAbort.abort();
      await assert.rejects(() => pendingFetch);
      await upstreamAborted.promise;

      // Give event loop one tick for socket close/finally to finish
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(abortLimiter.getActiveConcurrency('chat', 'student_a'), 0);

      // Next request succeeds without being blocked by stale concurrency slot
      const followUp = await fetch(`${baseUrl}/api/gemini/chat`, {
        method: 'POST',
        headers: authHeaders('token-student-a'),
        body: JSON.stringify(SAMPLE_CHAT_BODY),
      });
      assert.equal(followUp.status, 200);
      assert.equal(abortLimiter.getActiveConcurrency('chat', 'student_a'), 0);
    }
  );
});

test('SEC-01 (memory cleanup): cleanupExpired removes idle expired buckets while preserving active/unexpired ones', () => {
  let nowMs = 1_700_000_000_000;
  const limiter = createGeminiRateLimiter({
    now: () => nowMs,
    maxTrackedBuckets: 10,
    chat: {
      burstMax: 5,
      burstWindowMs: 10_000,
      rollingMax: 10,
      rollingWindowMs: 60_000,
      maxConcurrent: 2,
    },
  });

  try {
    const activeHandle = limiter.acquire('chat', 'active_student');
    assert.equal(activeHandle.allowed, true);
    const idleHandle = limiter.acquire('chat', 'idle_student');
    assert.equal(idleHandle.allowed, true);
    if (idleHandle.allowed) idleHandle.release();

    assert.equal(limiter.getTrackedBucketCount(), 2);

    // Advance past burst window (10s) but inside rolling window (60s): nothing deleted yet
    nowMs += 15_000;
    assert.equal(limiter.cleanupExpired(), 0);
    assert.equal(limiter.getTrackedBucketCount(), 2);

    // Advance past rolling window (60s): idle_student deleted, active_student PRESERVED because activeConcurrent=1
    nowMs += 50_000;
    assert.equal(limiter.cleanupExpired(), 1);
    assert.equal(limiter.getTrackedBucketCount(), 1);
    assert.equal(limiter.getActiveConcurrency('chat', 'active_student'), 1);

    // Once active_student completes, cleanup reclaims the expired bucket
    if (activeHandle.allowed) activeHandle.release();
    assert.equal(limiter.getActiveConcurrency('chat', 'active_student'), 0);
    assert.equal(limiter.cleanupExpired(), 1);
    assert.equal(limiter.getTrackedBucketCount(), 0);
  } finally {
    limiter.dispose();
  }
});

test('SEC-01 (fail-closed identity): missing, malformed, or empty UID never falls back to a shared limiter key', async () => {
  const limiter = createGeminiRateLimiter();
  try {
    for (const badUid of ['', '   ', null, undefined, 123]) {
      const result = limiter.acquire('chat', badUid);
      assert.equal(result.allowed, false);
      if (!result.allowed) {
        assert.equal(result.status, 401);
        assert.equal(result.code, 'unauthenticated');
      }
    }
    assert.equal(limiter.getTrackedBucketCount(), 0);
  } finally {
    limiter.dispose();
  }

  let geminiCalls = 0;
  await withMockServer(
    {
      getClient: () => ({
        models: {
          generateContent: async () => {
            geminiCalls += 1;
            return { text: makePlanJson() };
          },
        },
        chats: {
          create: () => ({
            sendMessage: async () => {
              geminiCalls += 1;
              return { text: 'ok' };
            },
          }),
        },
      }),
    },
    async (baseUrl, activeLimiter) => {
      for (const path of ['/api/gemini/chat', '/api/gemini/plan-week']) {
        const noAuth = await fetch(`${baseUrl}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(path.endsWith('chat') ? SAMPLE_CHAT_BODY : SAMPLE_PLAN_BODY),
        });
        assert.equal(noAuth.status, 401);

        const blankUid = await fetch(`${baseUrl}${path}`, {
          method: 'POST',
          headers: authHeaders('token-empty-uid'),
          body: JSON.stringify(path.endsWith('chat') ? SAMPLE_CHAT_BODY : SAMPLE_PLAN_BODY),
        });
        assert.equal(blankUid.status, 401);

        const numUid = await fetch(`${baseUrl}${path}`, {
          method: 'POST',
          headers: authHeaders('token-nonstring-uid'),
          body: JSON.stringify(path.endsWith('chat') ? SAMPLE_CHAT_BODY : SAMPLE_PLAN_BODY),
        });
        assert.equal(numUid.status, 401);
      }

      assert.equal(geminiCalls, 0);
      assert.equal(activeLimiter.getTrackedBucketCount(), 0);
    }
  );
});

test('SEC-01 (bucket saturation regression): never evicts unexpired burst, rolling, or active buckets; fails closed for new identities', () => {
  let nowMs = 1_700_000_000_000;
  const limiter = createGeminiRateLimiter({
    now: () => nowMs,
    maxTrackedBuckets: 3,
    chat: {
      burstMax: 2,
      burstWindowMs: 10_000,
      rollingMax: 3,
      rollingWindowMs: 120_000,
      maxConcurrent: 1,
    },
  });

  try {
    // Student 1 exhausts daily (rolling) quota across two burst windows and is now idle (activeConcurrent === 0)
    const s1r1 = limiter.acquire('chat', 'student_exhausted');
    assert.equal(s1r1.allowed, true);
    if (s1r1.allowed) s1r1.release();

    const s1r2 = limiter.acquire('chat', 'student_exhausted');
    assert.equal(s1r2.allowed, true);
    if (s1r2.allowed) s1r2.release();

    // Advance past burstWindowMs (10s) so burstTimestamps are empty, while rollingTimestamps remain unexpired
    nowMs += 15_000;
    const s1r3 = limiter.acquire('chat', 'student_exhausted');
    assert.equal(s1r3.allowed, true);
    if (s1r3.allowed) s1r3.release();

    // Advance past burstWindowMs again so student_exhausted has ONLY unexpired rolling timestamps & activeConcurrent=0
    nowMs += 15_000;
    const s1Blocked = limiter.acquire('chat', 'student_exhausted');
    assert.equal(s1Blocked.allowed, false);
    if (!s1Blocked.allowed) {
      assert.equal(s1Blocked.status, 429);
      assert.equal(s1Blocked.reason, 'rolling_limit');
    }

    // Student 2 has an unexpired burst timestamp and is idle
    nowMs += 1_000;
    const s2r1 = limiter.acquire('chat', 'student_burst');
    assert.equal(s2r1.allowed, true);
    if (s2r1.allowed) s2r1.release();

    // Student 3 holds an active concurrent request
    const s3Active = limiter.acquire('chat', 'student_active');
    assert.equal(s3Active.allowed, true);

    assert.equal(limiter.getTrackedBucketCount(), 3);

    // Attempt to create a 4th student's bucket -> must fail closed with 503 without evicting anyone
    const newStudentAttempt = limiter.acquire('chat', 'student_new');
    assert.equal(newStudentAttempt.allowed, false);
    if (!newStudentAttempt.allowed) {
      assert.equal(newStudentAttempt.status, 503);
      assert.equal(newStudentAttempt.code, 'service_unavailable');
      assert.equal(newStudentAttempt.reason, 'capacity_exceeded');
      assert.equal(newStudentAttempt.retryAfterSeconds, CAPACITY_RETRY_AFTER_SECONDS);
    }
    assert.equal(limiter.getTrackedBucketCount(), 3);

    // Student 1's exhausted daily quota MUST remain intact (no reset / bypass!)
    const s1StillBlocked = limiter.acquire('chat', 'student_exhausted');
    assert.equal(s1StillBlocked.allowed, false);
    if (!s1StillBlocked.allowed) {
      assert.equal(s1StillBlocked.status, 429);
      assert.equal(s1StillBlocked.reason, 'rolling_limit');
    }

    // Student 2's unexpired burst history remains intact (2nd request allowed, 3rd hits burst limit)
    const s2r2 = limiter.acquire('chat', 'student_burst');
    assert.equal(s2r2.allowed, true);
    if (s2r2.allowed) s2r2.release();
    const s2Blocked = limiter.acquire('chat', 'student_burst');
    assert.equal(s2Blocked.allowed, false);
    if (!s2Blocked.allowed) {
      assert.equal(s2Blocked.status, 429);
      assert.equal(s2Blocked.reason, 'burst_limit');
    }

    // Student 3's active concurrency is never evicted
    assert.equal(limiter.getActiveConcurrency('chat', 'student_active'), 1);
    const s3Concurrent = limiter.acquire('chat', 'student_active');
    assert.equal(s3Concurrent.allowed, false);
    if (!s3Concurrent.allowed) {
      assert.equal(s3Concurrent.status, 429);
      assert.equal(s3Concurrent.reason, 'concurrency_limit');
    }

    // Advance past rollingWindowMs (120s) while student_active is STILL in-flight
    nowMs += 130_000;

    // Now student_exhausted & student_burst are fully expired & idle -> safely cleaned!
    // student_active STILL has activeConcurrent === 1 -> MUST NOT be evicted!
    const s4Allowed = limiter.acquire('chat', 'student_new');
    assert.equal(s4Allowed.allowed, true);
    if (s4Allowed.allowed) s4Allowed.release();
    assert.equal(limiter.getActiveConcurrency('chat', 'student_active'), 1);

    // Complete student_active and advance past rolling window -> cleanup reclaims it cleanly
    if (s3Active.allowed) s3Active.release();
    assert.equal(limiter.getActiveConcurrency('chat', 'student_active'), 0);
    nowMs += 130_000;
    assert.equal(limiter.cleanupExpired(), 2);
    assert.equal(limiter.getTrackedBucketCount(), 0);
  } finally {
    limiter.dispose();
  }
});

test('SEC-01 (HTTP bucket saturation regression): returns 503 Retry-After for new student while preserving exhausted quota and active concurrency', async () => {
  let nowMs = 1_700_000_000_000;
  const activeDeferred = createDeferred<{ text?: string }>();
  const activeStarted = createDeferred<void>();

  const limiter = createGeminiRateLimiter({
    now: () => nowMs,
    maxTrackedBuckets: 2,
    chat: {
      burstMax: 5,
      burstWindowMs: 60_000,
      rollingMax: 2,
      rollingWindowMs: 120_000,
      maxConcurrent: 1,
    },
  });

  const verifier: FirebaseTokenVerifier = async (token) => {
    if (token === 'tok-1') return { uid: 'uid_one', email_verified: true };
    if (token === 'tok-2') return { uid: 'uid_two', email_verified: true };
    if (token === 'tok-3') return { uid: 'uid_three', email_verified: true };
    throw new Error('Bad token');
  };

  let callIndex = 0;
  await withMockServer(
    {
      rateLimiter: limiter,
      verifyIdToken: verifier,
      totalTimeoutMs: 2_000,
      getClient: () => ({
        models: { generateContent: async () => ({ text: makePlanJson() }) },
        chats: {
          create: () => ({
            sendMessage: async () => {
              callIndex += 1;
              if (callIndex === 3) {
                activeStarted.resolve();
                return activeDeferred.promise;
              }
              return { text: 'ok' };
            },
          }),
        },
      }),
    },
    async (baseUrl) => {
      // Student 1 exhausts daily quota (2 requests)
      for (let i = 0; i < 2; i += 1) {
        const res = await fetch(`${baseUrl}/api/gemini/chat`, {
          method: 'POST',
          headers: authHeaders('tok-1'),
          body: JSON.stringify(SAMPLE_CHAT_BODY),
        });
        assert.equal(res.status, 200);
      }

      // Student 2 starts an active in-flight request (fills maxTrackedBuckets = 2)
      const uidTwoPromise = fetch(`${baseUrl}/api/gemini/chat`, {
        method: 'POST',
        headers: authHeaders('tok-2'),
        body: JSON.stringify(SAMPLE_CHAT_BODY),
      });
      await activeStarted.promise;
      assert.equal(limiter.getTrackedBucketCount(), 2);
      assert.equal(limiter.getActiveConcurrency('chat', 'uid_two'), 1);

      // Student 3 attempts to create a new bucket -> HTTP 503 fail-closed with Retry-After
      const uidThreeBlocked = await fetch(`${baseUrl}/api/gemini/chat`, {
        method: 'POST',
        headers: authHeaders('tok-3'),
        body: JSON.stringify(SAMPLE_CHAT_BODY),
      });
      assert.equal(uidThreeBlocked.status, 503);
      assert.equal(
        uidThreeBlocked.headers.get('retry-after'),
        String(CAPACITY_RETRY_AFTER_SECONDS)
      );
      const body3 = (await uidThreeBlocked.json()) as { error: string; code: string };
      assert.equal(body3.code, 'service_unavailable');
      assert.equal(body3.error.includes('uid_'), false);

      // Student 1 still receives 429 (quota history preserved)
      const uidOneBlocked = await fetch(`${baseUrl}/api/gemini/chat`, {
        method: 'POST',
        headers: authHeaders('tok-1'),
        body: JSON.stringify(SAMPLE_CHAT_BODY),
      });
      assert.equal(uidOneBlocked.status, 429);

      // Student 2 still has active concurrency = 1 and second concurrent call returns 429
      const uidTwoConcurrent = await fetch(`${baseUrl}/api/gemini/chat`, {
        method: 'POST',
        headers: authHeaders('tok-2'),
        body: JSON.stringify(SAMPLE_CHAT_BODY),
      });
      assert.equal(uidTwoConcurrent.status, 429);

      // Finish Student 2's in-flight request and expire rolling window -> Student 3 succeeds
      activeDeferred.resolve({ text: 'done' });
      const uidTwoRes = await uidTwoPromise;
      assert.equal(uidTwoRes.status, 200);
      assert.equal(limiter.getActiveConcurrency('chat', 'uid_two'), 0);

      nowMs += 130_000;
      const uidThreeRecovered = await fetch(`${baseUrl}/api/gemini/chat`, {
        method: 'POST',
        headers: authHeaders('tok-3'),
        body: JSON.stringify(SAMPLE_CHAT_BODY),
      });
      assert.equal(uidThreeRecovered.status, 200);
    }
  );
});

