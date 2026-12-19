export type GeminiRateLimitEndpoint = 'chat' | 'plan-week';

export interface EndpointRateLimitPolicy {
  /** Maximum admitted requests within burstWindowMs per UID (in-memory, single instance). */
  burstMax: number;
  /** Sliding window duration in milliseconds for burst protection. */
  burstWindowMs: number;
  /**
   * Maximum admitted requests within rollingWindowMs (24h sliding window) per UID.
   * Note: In-memory only — resets if the server instance restarts and is not shared across instances.
   */
  rollingMax: number;
  /** Rolling window duration in milliseconds (default: 24 hours = 86_400_000 ms). */
  rollingWindowMs: number;
  /** Maximum simultaneous in-flight requests per UID for this endpoint. */
  maxConcurrent: number;
}

export interface GeminiRateLimiterConfig {
  chat: EndpointRateLimitPolicy;
  'plan-week': EndpointRateLimitPolicy;
  /** How often expired idle entries are purged from the in-memory Map. */
  cleanupIntervalMs?: number;
  /** Soft upper bound on tracked Map entries before triggering eager cleanup/idle eviction. */
  maxTrackedBuckets?: number;
  /** Injectable clock for deterministic unit tests (defaults to Date.now). */
  now?: () => number;
}

export interface RateLimitAcquireSuccess {
  allowed: true;
  endpoint: GeminiRateLimitEndpoint;
  uid: string;
  /** Idempotent release function; safe to call from both res 'close' and finally blocks. */
  release: () => void;
}

export interface RateLimitAcquireRejected {
  allowed: false;
  endpoint: GeminiRateLimitEndpoint;
  reason:
    | 'burst_limit'
    | 'rolling_limit'
    | 'concurrency_limit'
    | 'invalid_identity'
    | 'capacity_exceeded';
  status: 401 | 429 | 503;
  code: 'unauthenticated' | 'rate_limited' | 'service_unavailable';
  retryAfterSeconds: number;
  message: string;
}

export type RateLimitAcquireResult = RateLimitAcquireSuccess | RateLimitAcquireRejected;

interface BucketState {
  activeConcurrent: number;
  burstTimestamps: number[];
  rollingTimestamps: number[];
  lastActivityAt: number;
}

export const DEFAULT_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
export const DEFAULT_MAX_TRACKED_BUCKETS = 10_000;
export const CONCURRENCY_RETRY_AFTER_SECONDS = 5;
export const CAPACITY_RETRY_AFTER_SECONDS = 60;
export const ROLLING_WINDOW_24H_MS = 24 * 60 * 60 * 1000;
export const BURST_WINDOW_1M_MS = 60 * 1000;

export function parsePositiveIntEnv(
  rawValue: string | undefined,
  fallback: number,
  options: { min?: number; max?: number } = {}
): number {
  const min = options.min ?? 1;
  const max = options.max ?? 1_000_000;
  if (typeof rawValue !== 'string' || !rawValue.trim()) {
    return fallback;
  }
  const parsed = Number(rawValue.trim());
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    return fallback;
  }
  if (parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

/**
 * Reads conservative SEC-01 Gemini rate-limit defaults from process.env.
 * Misconfigured/zero/non-integer values fall back safely to defaults so limits cannot be disabled.
 */
export function getDefaultGeminiRateLimiterConfig(
  env: Record<string, string | undefined> = process.env
): GeminiRateLimiterConfig {
  return {
    chat: {
      burstMax: parsePositiveIntEnv(env.GEMINI_CHAT_BURST_MAX, 8, { max: 500 }),
      burstWindowMs: parsePositiveIntEnv(env.GEMINI_CHAT_BURST_WINDOW_MS, BURST_WINDOW_1M_MS, {
        min: 1_000,
        max: ROLLING_WINDOW_24H_MS,
      }),
      rollingMax: parsePositiveIntEnv(env.GEMINI_CHAT_DAILY_MAX, 60, { max: 10_000 }),
      rollingWindowMs: parsePositiveIntEnv(env.GEMINI_CHAT_DAILY_WINDOW_MS, ROLLING_WINDOW_24H_MS, {
        min: 1_000,
        max: 7 * ROLLING_WINDOW_24H_MS,
      }),
      maxConcurrent: parsePositiveIntEnv(env.GEMINI_CHAT_MAX_CONCURRENT, 2, { max: 50 }),
    },
    'plan-week': {
      burstMax: parsePositiveIntEnv(env.GEMINI_PLAN_BURST_MAX, 3, { max: 500 }),
      burstWindowMs: parsePositiveIntEnv(env.GEMINI_PLAN_BURST_WINDOW_MS, BURST_WINDOW_1M_MS, {
        min: 1_000,
        max: ROLLING_WINDOW_24H_MS,
      }),
      rollingMax: parsePositiveIntEnv(env.GEMINI_PLAN_DAILY_MAX, 15, { max: 10_000 }),
      rollingWindowMs: parsePositiveIntEnv(env.GEMINI_PLAN_DAILY_WINDOW_MS, ROLLING_WINDOW_24H_MS, {
        min: 1_000,
        max: 7 * ROLLING_WINDOW_24H_MS,
      }),
      maxConcurrent: parsePositiveIntEnv(env.GEMINI_PLAN_MAX_CONCURRENT, 1, { max: 50 }),
    },
    cleanupIntervalMs: DEFAULT_CLEANUP_INTERVAL_MS,
    maxTrackedBuckets: DEFAULT_MAX_TRACKED_BUCKETS,
  };
}

function pruneTimestamps(timestamps: number[], windowStartMs: number): number[] {
  if (timestamps.length === 0) return timestamps;
  let firstValidIdx = 0;
  while (firstValidIdx < timestamps.length && timestamps[firstValidIdx] <= windowStartMs) {
    firstValidIdx += 1;
  }
  return firstValidIdx === 0 ? timestamps : timestamps.slice(firstValidIdx);
}

function computeRetryAfterSeconds(oldestTimestampMs: number, windowMs: number, nowMs: number): number {
  const remainingMs = oldestTimestampMs + windowMs - nowMs;
  return Math.max(1, Math.ceil(remainingMs / 1000));
}

export interface GeminiRateLimiter {
  readonly config: GeminiRateLimiterConfig;
  acquire: (endpoint: GeminiRateLimitEndpoint, uid: unknown) => RateLimitAcquireResult;
  cleanupExpired: (nowOverrideMs?: number) => number;
  getTrackedBucketCount: () => number;
  getActiveConcurrency: (endpoint: GeminiRateLimitEndpoint, uid: string) => number;
  dispose: () => void;
}

/**
 * Best-effort single-instance in-memory rate limiter + concurrency guard for Gemini endpoints.
 *
 * Security & deployment notes:
 * - Enforces per-UID burst, rolling 24-hour, and concurrency caps within this Node process only.
 * - On multi-instance or autoscaling runtimes (e.g. Cloud Run), counters are local to each
 *   instance and reset on instance restart or scale-in.
 */
export function createGeminiRateLimiter(
  partialConfig: Partial<GeminiRateLimiterConfig> = {}
): GeminiRateLimiter {
  const defaults = getDefaultGeminiRateLimiterConfig();
  const config: GeminiRateLimiterConfig = {
    chat: { ...defaults.chat, ...partialConfig.chat },
    'plan-week': { ...defaults['plan-week'], ...partialConfig['plan-week'] },
    cleanupIntervalMs: partialConfig.cleanupIntervalMs ?? defaults.cleanupIntervalMs,
    maxTrackedBuckets: partialConfig.maxTrackedBuckets ?? defaults.maxTrackedBuckets,
    now: partialConfig.now ?? Date.now,
  };

  const nowFn = config.now ?? Date.now;
  const cleanupIntervalMs = Math.max(1_000, config.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS);
  const rawMaxBuckets = config.maxTrackedBuckets ?? DEFAULT_MAX_TRACKED_BUCKETS;
  const maxTrackedBuckets =
    Number.isFinite(rawMaxBuckets) && rawMaxBuckets >= 1
      ? Math.floor(rawMaxBuckets)
      : DEFAULT_MAX_TRACKED_BUCKETS;

  const buckets = new Map<string, BucketState>();
  let lastCleanupAt = nowFn();

  const makeKey = (endpoint: GeminiRateLimitEndpoint, uid: string): string =>
    `${endpoint}:${uid}`;

  const endpointFromKey = (key: string): GeminiRateLimitEndpoint =>
    key.startsWith('plan-week:') ? 'plan-week' : 'chat';

  /**
   * Removes expired timestamps and deletes ONLY completely idle, fully expired buckets.
   * Never deletes a bucket with active concurrent requests or unexpired burst/rolling entries.
   */
  const cleanupExpired = (nowOverrideMs?: number): number => {
    const nowMs = nowOverrideMs ?? nowFn();
    let removedCount = 0;

    for (const [key, bucket] of buckets.entries()) {
      const policy = config[endpointFromKey(key)];
      bucket.burstTimestamps = pruneTimestamps(bucket.burstTimestamps, nowMs - policy.burstWindowMs);
      bucket.rollingTimestamps = pruneTimestamps(
        bucket.rollingTimestamps,
        nowMs - policy.rollingWindowMs
      );

      if (
        bucket.activeConcurrent === 0 &&
        bucket.burstTimestamps.length === 0 &&
        bucket.rollingTimestamps.length === 0
      ) {
        buckets.delete(key);
        removedCount += 1;
      }
    }

    lastCleanupAt = nowMs;
    return removedCount;
  };

  const cleanupTimer = setInterval(() => {
    cleanupExpired();
  }, cleanupIntervalMs);
  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  const acquire = (
    endpoint: GeminiRateLimitEndpoint,
    rawUid: unknown
  ): RateLimitAcquireResult => {
    const uid = typeof rawUid === 'string' ? rawUid.trim() : '';
    if (!uid) {
      return {
        allowed: false,
        endpoint,
        reason: 'invalid_identity',
        status: 401,
        code: 'unauthenticated',
        retryAfterSeconds: 1,
        message: 'Authentication required. Please sign in to use AI study features.',
      };
    }

    const nowMs = nowFn();
    if (nowMs - lastCleanupAt >= cleanupIntervalMs) {
      cleanupExpired(nowMs);
    }

    const policy = config[endpoint];
    const key = makeKey(endpoint, uid);
    let bucket = buckets.get(key);

    if (!bucket) {
      if (buckets.size >= maxTrackedBuckets) {
        cleanupExpired(nowMs);
      }
      if (buckets.size >= maxTrackedBuckets) {
        return {
          allowed: false,
          endpoint,
          reason: 'capacity_exceeded',
          status: 503,
          code: 'service_unavailable',
          retryAfterSeconds: CAPACITY_RETRY_AFTER_SECONDS,
          message:
            'The AI study service is temporarily at capacity. Please try again in a few moments.',
        };
      }
      bucket = {
        activeConcurrent: 0,
        burstTimestamps: [],
        rollingTimestamps: [],
        lastActivityAt: nowMs,
      };
      buckets.set(key, bucket);
    }

    bucket.burstTimestamps = pruneTimestamps(bucket.burstTimestamps, nowMs - policy.burstWindowMs);
    bucket.rollingTimestamps = pruneTimestamps(
      bucket.rollingTimestamps,
      nowMs - policy.rollingWindowMs
    );
    bucket.lastActivityAt = nowMs;

    if (bucket.activeConcurrent >= policy.maxConcurrent) {
      return {
        allowed: false,
        endpoint,
        reason: 'concurrency_limit',
        status: 429,
        code: 'rate_limited',
        retryAfterSeconds: CONCURRENCY_RETRY_AFTER_SECONDS,
        message:
          endpoint === 'plan-week'
            ? 'A study plan generation is already in progress. Please wait for it to finish before starting another.'
            : 'Too many simultaneous Study Coach messages. Please wait a moment and try again.',
      };
    }

    const burstExceeded = bucket.burstTimestamps.length >= policy.burstMax;
    const rollingExceeded = bucket.rollingTimestamps.length >= policy.rollingMax;

    if (burstExceeded || rollingExceeded) {
      const burstWait = burstExceeded
        ? computeRetryAfterSeconds(bucket.burstTimestamps[0], policy.burstWindowMs, nowMs)
        : 0;
      const rollingWait = rollingExceeded
        ? computeRetryAfterSeconds(bucket.rollingTimestamps[0], policy.rollingWindowMs, nowMs)
        : 0;
      const retryAfterSeconds = Math.max(1, burstWait, rollingWait);

      return {
        allowed: false,
        endpoint,
        reason: rollingExceeded ? 'rolling_limit' : 'burst_limit',
        status: 429,
        code: 'rate_limited',
        retryAfterSeconds,
        message:
          endpoint === 'plan-week'
            ? 'Too many study plan requests in a short period. Please wait a bit before generating again.'
            : 'You are sending Study Coach messages too quickly. Please wait a moment and try again.',
      };
    }

    bucket.activeConcurrent += 1;
    bucket.burstTimestamps.push(nowMs);
    bucket.rollingTimestamps.push(nowMs);

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const currentBucket = buckets.get(key);
      if (!currentBucket) return;
      currentBucket.activeConcurrent = Math.max(0, currentBucket.activeConcurrent - 1);
      currentBucket.lastActivityAt = nowFn();
    };

    return {
      allowed: true,
      endpoint,
      uid,
      release,
    };
  };

  const getActiveConcurrency = (endpoint: GeminiRateLimitEndpoint, uid: string): number => {
    const cleanUid = typeof uid === 'string' ? uid.trim() : '';
    if (!cleanUid) return 0;
    return buckets.get(makeKey(endpoint, cleanUid))?.activeConcurrent ?? 0;
  };

  const getTrackedBucketCount = (): number => buckets.size;

  const dispose = () => {
    clearInterval(cleanupTimer);
    buckets.clear();
  };

  return {
    config,
    acquire,
    cleanupExpired,
    getTrackedBucketCount,
    getActiveConcurrency,
    dispose,
  };
}
