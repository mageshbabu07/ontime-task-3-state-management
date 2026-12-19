import type { StudyPlanConflictReason, StudyPlanResponse } from '../types';

export const STUDY_PLAN_CONFLICT_CODE = 'study-plan-conflict';
export const STUDY_PLAN_MAX_DAYS = 7;
export const STUDY_PLAN_MAX_TASKS_PER_DAY = 2;

export interface ExtractedServerVersion {
  token: string | null;
  status: 'valid' | 'missing' | 'invalid';
}

export interface StudyPlanWriteEvaluationInput {
  serverExists: boolean;
  serverUpdatedAt: unknown;
  serverPlan: StudyPlanResponse | null;
  incomingPlan: StudyPlanResponse;
  baseServerVersion?: string | null;
  basePlanExists?: boolean;
  allowLegacyTimestampOverwrite?: boolean;
  expectedLegacyServerPlan?: StudyPlanResponse | null;
}

export type StudyPlanWriteDecision =
  | { action: 'create' }
  | { action: 'update'; serverVersion: string }
  | { action: 'unchanged'; serverVersion: string | null }
  | {
      action: 'conflict';
      reason: StudyPlanConflictReason;
      message: string;
      serverPlan: StudyPlanResponse | null;
      serverVersion: string | null;
      baseServerVersion: string | null;
    };

export interface StudyPlanConflictPayload {
  reason: StudyPlanConflictReason;
  message: string;
  serverPlan: StudyPlanResponse | null;
  serverVersion: string | null;
  baseServerVersion: string | null;
}

export class StudyPlanConflictError extends Error {
  readonly code = STUDY_PLAN_CONFLICT_CODE;
  readonly reason: StudyPlanConflictReason;
  readonly serverPlan: StudyPlanResponse | null;
  readonly serverVersion: string | null;
  readonly baseServerVersion: string | null;

  constructor(payload: StudyPlanConflictPayload) {
    super(payload.message);
    this.name = 'StudyPlanConflictError';
    this.reason = payload.reason;
    this.serverPlan = payload.serverPlan;
    this.serverVersion = payload.serverVersion;
    this.baseServerVersion = payload.baseServerVersion;
  }
}

export function isStudyPlanConflictError(
  error: unknown
): error is StudyPlanConflictError {
  if (error instanceof StudyPlanConflictError) {
    return true;
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === STUDY_PLAN_CONFLICT_CODE
  );
}

const VERSION_TOKEN_PATTERN = /^\d+\.\d{9}$/;

export function isValidServerVersionToken(value: unknown): value is string {
  return typeof value === 'string' && VERSION_TOKEN_PATTERN.test(value);
}

function formatSecondsNanosToken(seconds: number, nanoseconds: number): string | null {
  if (
    !Number.isInteger(seconds) ||
    seconds < 0 ||
    !Number.isInteger(nanoseconds) ||
    nanoseconds < 0 ||
    nanoseconds >= 1_000_000_000
  ) {
    return null;
  }
  return `${seconds}.${String(nanoseconds).padStart(9, '0')}`;
}

/**
 * Extracts an authoritative server-controlled version token from Firestore's
 * server-assigned `updatedAt` Timestamp (`incoming().updatedAt == request.time`).
 * Never uses the local client clock.
 */
export function extractServerVersion(rawUpdatedAt: unknown): ExtractedServerVersion {
  if (rawUpdatedAt === undefined || rawUpdatedAt === null) {
    return { token: null, status: 'missing' };
  }

  if (typeof rawUpdatedAt === 'object') {
    const candidate = rawUpdatedAt as {
      seconds?: unknown;
      nanoseconds?: unknown;
      toDate?: unknown;
    };

    if (
      typeof candidate.seconds === 'number' &&
      typeof candidate.nanoseconds === 'number'
    ) {
      const token = formatSecondsNanosToken(
        candidate.seconds,
        candidate.nanoseconds
      );
      return token
        ? { token, status: 'valid' }
        : { token: null, status: 'invalid' };
    }

    if (typeof candidate.toDate === 'function') {
      try {
        const d = (candidate.toDate as () => unknown)();
        if (d instanceof Date && Number.isFinite(d.getTime()) && d.getTime() >= 0) {
          const ms = d.getTime();
          const token = formatSecondsNanosToken(
            Math.floor(ms / 1000),
            (ms % 1000) * 1_000_000
          );
          return token
            ? { token, status: 'valid' }
            : { token: null, status: 'invalid' };
        }
      } catch {
        return { token: null, status: 'invalid' };
      }
      return { token: null, status: 'invalid' };
    }
  }

  return { token: null, status: 'invalid' };
}

function normalizePlanForComparison(plan: StudyPlanResponse): string {
  const summary = String(plan.summary ?? '').trim();
  const days = (Array.isArray(plan.days) ? plan.days : []).map((d) => ({
    day: String(d?.day ?? '').trim(),
    dateLabel: String(d?.dateLabel ?? '').trim(),
    focus: String(d?.focus ?? '').trim(),
    tasks: (Array.isArray(d?.tasks) ? d.tasks : []).map((t) => ({
      assignmentTitle: String(t?.assignmentTitle ?? '').trim(),
      subject: String(t?.subject ?? '').trim(),
      duration: String(t?.duration ?? '').trim(),
      tip: String(t?.tip ?? '').trim(),
    })),
  }));
  return JSON.stringify({ summary, days });
}

export function areStudyPlansEqual(
  a: StudyPlanResponse | null | undefined,
  b: StudyPlanResponse | null | undefined
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return normalizePlanForComparison(a) === normalizePlanForComparison(b);
}

/**
 * Pure optimistic concurrency evaluator executed inside the Firestore transaction
 * (and therefore automatically re-evaluated on every transaction retry).
 *
 * Strictly compares server-assigned version tokens — never client-generated
 * `queuedAt` timestamps — so device clock skew cannot allow older offline writes
 * to overwrite newer server data.
 */
export function evaluateStudyPlanWrite(
  input: StudyPlanWriteEvaluationInput
): StudyPlanWriteDecision {
  const baseVersion = isValidServerVersionToken(input.baseServerVersion)
    ? input.baseServerVersion
    : null;

  if (!input.serverExists) {
    if (input.basePlanExists === true) {
      return {
        action: 'conflict',
        reason: 'deleted-on-server',
        message:
          'Your saved study plan was removed on another device while you were editing. Both versions have been preserved so you can choose which to keep.',
        serverPlan: null,
        serverVersion: null,
        baseServerVersion: baseVersion,
      };
    }
    return { action: 'create' };
  }

  const serverVersion = extractServerVersion(input.serverUpdatedAt);

  if (
    input.serverPlan &&
    areStudyPlansEqual(input.serverPlan, input.incomingPlan)
  ) {
    return {
      action: 'unchanged',
      serverVersion: serverVersion.token,
    };
  }

  if (serverVersion.status === 'missing' || serverVersion.status === 'invalid' || !serverVersion.token) {
    const legacyReason =
      serverVersion.status === 'missing'
        ? 'missing-server-timestamp'
        : 'invalid-server-timestamp';

    // Legacy explicit resolution must NEVER bypass cloud content verification.
    if (input.allowLegacyTimestampOverwrite === true) {
      if (
        input.expectedLegacyServerPlan !== undefined &&
        input.expectedLegacyServerPlan !== null &&
        input.serverPlan !== null &&
        areStudyPlansEqual(input.serverPlan, input.expectedLegacyServerPlan)
      ) {
        return {
          action: 'update',
          serverVersion: '',
        };
      }

      if (
        input.expectedLegacyServerPlan !== undefined &&
        input.expectedLegacyServerPlan !== null
      ) {
        return {
          action: 'conflict',
          reason: legacyReason,
          message:
            'The cloud study plan changed after you reviewed the conflict. Both versions have been preserved—please review the latest cloud version before overwriting.',
          serverPlan: input.serverPlan,
          serverVersion: null,
          baseServerVersion: baseVersion,
        };
      }

      return {
        action: 'conflict',
        reason: legacyReason,
        message:
          'This legacy cloud update cannot be applied without the reviewed cloud snapshot. Both versions are preserved—please review the conflict again.',
        serverPlan: input.serverPlan,
        serverVersion: null,
        baseServerVersion: baseVersion,
      };
    }

    return {
      action: 'conflict',
      reason: legacyReason,
      message:
        serverVersion.status === 'missing'
          ? 'The cloud study plan is missing its server timestamp, so ONTIME paused automatic overwriting to protect your work. Choose which version to keep.'
          : 'The cloud study plan has an unrecognized server timestamp, so ONTIME paused automatic overwriting to protect your work. Choose which version to keep.',
      serverPlan: input.serverPlan,
      serverVersion: null,
      baseServerVersion: baseVersion,
    };
  }

  if (input.basePlanExists === false) {
    return {
      action: 'conflict',
      reason: 'created-on-server',
      message:
        'A study plan was created on another device while you were offline. Both versions are saved so you can choose which to keep.',
      serverPlan: input.serverPlan,
      serverVersion: serverVersion.token,
      baseServerVersion: null,
    };
  }

  // If the doc gained a valid server timestamp after a legacy review, require fresh review.
  if (input.allowLegacyTimestampOverwrite === true && !baseVersion) {
    return {
      action: 'conflict',
      reason: 'version-mismatch',
      message:
        'The cloud study plan was updated with a new server version after you reviewed the conflict. Both versions are preserved for review.',
      serverPlan: input.serverPlan,
      serverVersion: serverVersion.token,
      baseServerVersion: null,
    };
  }

  if (!baseVersion) {
    return {
      action: 'conflict',
      reason: 'missing-base-version',
      message:
        'This offline study plan update does not match a known cloud version. Both versions are saved so newer work is not overwritten.',
      serverPlan: input.serverPlan,
      serverVersion: serverVersion.token,
      baseServerVersion: null,
    };
  }

  if (baseVersion !== serverVersion.token) {
    return {
      action: 'conflict',
      reason: 'version-mismatch',
      message:
        'Your study plan changed on another device after this update was created. Both versions are saved so you can choose which to keep.',
      serverPlan: input.serverPlan,
      serverVersion: serverVersion.token,
      baseServerVersion: baseVersion,
    };
  }

  return {
    action: 'update',
    serverVersion: serverVersion.token,
  };
}
