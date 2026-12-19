const DEFAULT_FIRESTORE_ERROR_MESSAGE =
  'Cloud sync encountered an issue. Your changes remain saved on this device.';
const DEFAULT_UI_ERROR_MESSAGE =
  'An unexpected error occurred. Your changes remain saved on this device.';

const FIRESTORE_ERROR_MAP: Record<string, string> = {
  'permission-denied':
    'Cloud sync permission was denied. Your changes remain saved on this device.',
  unauthenticated:
    'Please sign in again to continue syncing your data.',
  unavailable:
    'Cloud sync is temporarily unavailable. Your changes remain saved on this device and will retry automatically.',
  'deadline-exceeded':
    'Cloud sync timed out. Your changes remain saved on this device and will retry automatically.',
  aborted:
    'Cloud sync was interrupted and timed out. Your changes remain saved on this device and will retry automatically.',
  'resource-exhausted':
    'Cloud sync rate limit was reached temporarily. Your changes remain saved on this device and will retry automatically.',
  'not-found':
    'The requested cloud record could not be found.',
  'already-exists':
    'A matching cloud record already exists.',
  'invalid-argument':
    'Some record data could not be synced to the cloud. Please check your entry and try again.',
  'failed-precondition':
    'Cloud sync preconditions were not met. Please refresh and try again.',
  'out-of-range':
    'A value exceeded the allowed range for cloud sync.',
  cancelled:
    'Cloud sync was cancelled. Your changes remain saved on this device.',
  'data-loss':
    'Cloud sync encountered a temporary data issue. Your local copy remains intact.',
  internal:
    'Cloud sync encountered a temporary server issue. Your changes remain saved on this device.',
  unknown: DEFAULT_FIRESTORE_ERROR_MESSAGE,
};

const SENSITIVE_OR_INTERNAL_PATTERNS: RegExp[] = [
  // Email addresses
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,
  // JSON / structured errInfo payloads
  /^\s*[\[{]/,
  /"(?:authInfo|providerInfo|operationType|emailVerified|isAnonymous|tenantId|userId|providerId|path)"\s*:/i,
  // Firestore collection/document paths & GCP resource paths
  /(?:^|[\s"'`(])\/?users\/[^\s"'`),]+/i,
  /(?:^|[\s"'`(])\/?(?:assignments|todos|studyPlans|pomodoro)\/[^\s"'`),]+/i,
  /\/projects\/[^\s"'`),]+\/databases\/[^\s"'`),]+/i,
  // Firebase SDK internals and raw error markers
  /FirebaseError|Firebase:\s*Error|Missing or insufficient permissions|\(auth\/[^)]+\)|@firebase\/|firestore\.googleapis\.com/i,
  // Explicit UID / identity key-value dumps
  /\b(?:uid|userId|tenantId|providerId|emailVerified|authInfo|providerInfo)\b\s*[:=]/i,
  // Secrets, Bearer tokens, JWTs, OOB/action tokens
  /AIza[0-9A-Za-z\-_]{10,}|Bearer\s+\S+|eyJ[A-Za-z0-9\-_]+\./i,
  /[?&](?:oobCode|apiKey|api_key|key|token)=[^\s&]+/i,
  /\boobCode\b\s*[:=]/i,
  // Stack traces or multiline dumps
  /\n\s*at\s+/,
  /[\r\n]/,
  // Control characters
  /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/,
];

const MAX_SAFE_UI_MESSAGE_LENGTH = 240;

export function extractErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const raw = (error as { code?: unknown }).code;
    if (typeof raw === 'string') {
      return raw.trim();
    }
    if (typeof raw === 'number') {
      return String(raw);
    }
  }
  return '';
}

function normalizeFirestoreCode(rawCode: string): string {
  const lower = rawCode.trim().toLowerCase();
  if (lower.startsWith('firestore/')) {
    return lower.slice('firestore/'.length);
  }
  return lower;
}

/**
 * Sanitizes any error message prior to UI rendering, Reducer storage, or LocalStorage persistence.
 * Strips/replaces messages containing emails, UIDs, Firestore paths, JSON error dumps,
 * Firebase SDK internals, tokens, or stack traces while preserving benign application copy.
 */
export function sanitizeUiErrorMessage(
  rawMessage: unknown,
  fallback: string = DEFAULT_UI_ERROR_MESSAGE
): string {
  if (typeof rawMessage !== 'string') {
    return fallback;
  }
  const trimmed = rawMessage.trim();
  if (!trimmed || trimmed.length > MAX_SAFE_UI_MESSAGE_LENGTH) {
    return fallback;
  }
  for (const pattern of SENSITIVE_OR_INTERNAL_PATTERNS) {
    if (pattern.test(trimmed)) {
      return fallback;
    }
  }
  return trimmed;
}

export interface SanitizedFirestoreError {
  code: string;
  message: string;
}

/**
 * Converts a Firestore / persistence error into a safe student-facing error without
 * leaking UID, email, providerData, Firestore paths, or raw Firebase SDK internals.
 * Preserves the Firebase error code and safe retryability semantics.
 */
export function sanitizeFirestoreError(error: unknown): SanitizedFirestoreError {
  const rawCode = extractErrorCode(error);
  const normalizedCode = normalizeFirestoreCode(rawCode);

  if (normalizedCode && normalizedCode in FIRESTORE_ERROR_MAP) {
    return {
      code: rawCode,
      message: FIRESTORE_ERROR_MAP[normalizedCode],
    };
  }

  const rawText =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : '';

  if (/the client is offline|client is offline/i.test(rawText)) {
    return {
      code: rawCode || 'unavailable',
      message:
        'Cloud sync is unavailable while offline. Your changes remain saved on this device and will sync when reconnected.',
    };
  }

  if (/missing or insufficient permissions|permission[-_ ]?denied/i.test(rawText)) {
    return {
      code: rawCode || 'permission-denied',
      message: FIRESTORE_ERROR_MAP['permission-denied'],
    };
  }

  if (/deadline[-_ ]?exceeded|timed out|timeout/i.test(rawText)) {
    return {
      code: rawCode || 'deadline-exceeded',
      message: FIRESTORE_ERROR_MAP['deadline-exceeded'],
    };
  }

  if (/unavailable|network/i.test(rawText) && !rawCode) {
    return {
      code: '',
      message: FIRESTORE_ERROR_MAP.unavailable,
    };
  }

  return {
    code: rawCode,
    message: sanitizeUiErrorMessage(rawText, DEFAULT_FIRESTORE_ERROR_MESSAGE),
  };
}
