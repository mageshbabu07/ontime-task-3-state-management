export const GEMINI_MAX_BODY_LIMIT = '256kb';
export const STUDENT_NAME_MAX_LENGTH = 80;
export const STUDENT_NAME_RAW_MAX_LENGTH = 160;
export const ASSIGNMENT_SUBJECT_MAX_LENGTH = 80;
export const ASSIGNMENT_TITLE_MAX_LENGTH = 120;
export const ASSIGNMENT_DESCRIPTION_MAX_LENGTH = 1000;
export const DUE_DATE_MAX_LENGTH = 40;
export const CURRENT_DATE_ISO_MAX_LENGTH = 40;
export const MAX_ASSIGNMENTS_COUNT = 50;
export const MAX_CHAT_MESSAGES = 40;
export const MAX_CHAT_MESSAGE_LENGTH = 2000;

export const ALLOWED_PRIORITIES = new Set(['low', 'medium', 'high'] as const);
export const ALLOWED_CHAT_ROLES = new Set(['user', 'model'] as const);

const ALLOWED_ASSIGNMENT_KEYS = new Set([
  'subject',
  'title',
  'description',
  'dueDate',
  'priority',
]);
const ALLOWED_CHAT_MESSAGE_KEYS = new Set(['role', 'text']);

const ISO_DATETIME_WITH_TZ_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|([+-])(\d{2}):(\d{2}))$/;

const ISO_DUE_DATE_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|([+-])(\d{2}):(\d{2}))?)?$/;

export type ValidatedPriority = 'low' | 'medium' | 'high';
export type ValidatedChatRole = 'user' | 'model';

export interface ValidatedAssignmentInput {
  subject: string;
  title: string;
  description: string;
  dueDate: string;
  priority: ValidatedPriority;
}

export interface ValidatedChatTurn {
  role: ValidatedChatRole;
  text: string;
}

export interface ValidatedPlanWeekPayload {
  studentName: string;
  currentDateIso: string;
  assignments: ValidatedAssignmentInput[];
}

export interface ValidatedChatPayload {
  studentName: string;
  currentDateIso: string;
  messages: ValidatedChatTurn[];
  assignments: ValidatedAssignmentInput[];
}

export class RequestValidationError extends Error {
  readonly status = 400;
  readonly code = 'invalid_request';

  constructor(message: string) {
    super(message);
    this.name = 'RequestValidationError';
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOnlyAllowedKeys(obj: Record<string, unknown>, allowed: Set<string>): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return false;
    }
  }
  return true;
}

function containsNullByte(value: string): boolean {
  return value.includes('\u0000');
}

function containsControlChars(value: string): boolean {
  return /[\u0000-\u001F\u007F]/.test(value);
}

/**
 * Validates calendar components explicitly via Date.UTC round-trip so JS Date
 * rollover (e.g., 2026-02-29, 2026-02-30, 2026-04-31) is always rejected.
 */
function isValidRealCalendarParts(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  tzSign?: string,
  tzHour?: number,
  tzMinute?: number
): boolean {
  if (year < 1970 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  if (hour < 0 || hour > 23) return false;
  if (minute < 0 || minute > 59) return false;
  if (second < 0 || second > 59) return false;

  if (tzSign !== undefined) {
    if (tzHour === undefined || tzMinute === undefined) return false;
    if (tzHour < 0 || tzHour > 23 || tzMinute < 0 || tzMinute > 59) return false;
  }

  const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    Number.isFinite(probe.getTime()) &&
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day &&
    probe.getUTCHours() === hour &&
    probe.getUTCMinutes() === minute &&
    probe.getUTCSeconds() === second
  );
}

export function isValidCurrentDateIso(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > CURRENT_DATE_ISO_MAX_LENGTH || containsControlChars(trimmed)) {
    return false;
  }
  const match = ISO_DATETIME_WITH_TZ_REGEX.exec(trimmed);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  const tzSign = match[9];
  const tzHour = match[10] ? Number(match[10]) : undefined;
  const tzMinute = match[11] ? Number(match[11]) : undefined;

  if (!isValidRealCalendarParts(year, month, day, hour, minute, second, tzSign, tzHour, tzMinute)) {
    return false;
  }

  return Number.isFinite(Date.parse(trimmed));
}

export function isValidAssignmentDueDate(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > DUE_DATE_MAX_LENGTH || containsControlChars(trimmed)) {
    return false;
  }
  const match = ISO_DUE_DATE_REGEX.exec(trimmed);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = match[4] ? Number(match[4]) : 0;
  const minute = match[5] ? Number(match[5]) : 0;
  const second = match[6] ? Number(match[6]) : 0;
  const tzSign = match[9];
  const tzHour = match[10] ? Number(match[10]) : undefined;
  const tzMinute = match[11] ? Number(match[11]) : undefined;

  return isValidRealCalendarParts(year, month, day, hour, minute, second, tzSign, tzHour, tzMinute);
}

function validateStudentName(raw: unknown): string {
  if (typeof raw !== 'string' || containsControlChars(raw)) {
    throw new RequestValidationError('A valid studentName is required.');
  }
  if (raw.length > STUDENT_NAME_RAW_MAX_LENGTH) {
    throw new RequestValidationError(
      `studentName must be ${STUDENT_NAME_MAX_LENGTH} characters or less.`
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new RequestValidationError('studentName cannot be empty.');
  }
  if (trimmed.length > STUDENT_NAME_MAX_LENGTH) {
    throw new RequestValidationError(
      `studentName must be ${STUDENT_NAME_MAX_LENGTH} characters or less.`
    );
  }
  return trimmed;
}

function validateAssignmentEntry(entry: unknown, index: number): ValidatedAssignmentInput {
  if (!isPlainObject(entry)) {
    throw new RequestValidationError(
      `Assignment at index ${index} must be a valid object.`
    );
  }
  if (!hasOnlyAllowedKeys(entry, ALLOWED_ASSIGNMENT_KEYS)) {
    throw new RequestValidationError(
      `Assignment at index ${index} contains unsupported fields.`
    );
  }

  const { subject, title, description, dueDate, priority } = entry;

  if (typeof subject !== 'string' || containsNullByte(subject)) {
    throw new RequestValidationError(
      `Assignment at index ${index} must include a valid subject string.`
    );
  }
  const trimmedSubject = subject.trim();
  if (!trimmedSubject || trimmedSubject.length > ASSIGNMENT_SUBJECT_MAX_LENGTH) {
    throw new RequestValidationError(
      `Assignment subject at index ${index} must be between 1 and ${ASSIGNMENT_SUBJECT_MAX_LENGTH} characters.`
    );
  }

  if (typeof title !== 'string' || containsNullByte(title)) {
    throw new RequestValidationError(
      `Assignment at index ${index} must include a valid title string.`
    );
  }
  const trimmedTitle = title.trim();
  if (!trimmedTitle || trimmedTitle.length > ASSIGNMENT_TITLE_MAX_LENGTH) {
    throw new RequestValidationError(
      `Assignment title at index ${index} must be between 1 and ${ASSIGNMENT_TITLE_MAX_LENGTH} characters.`
    );
  }

  let normalizedDescription = '';
  if (description !== undefined) {
    if (typeof description !== 'string' || containsNullByte(description)) {
      throw new RequestValidationError(
        `Assignment description at index ${index} must be a string.`
      );
    }
    const trimmedDescription = description.trim();
    if (trimmedDescription.length > ASSIGNMENT_DESCRIPTION_MAX_LENGTH) {
      throw new RequestValidationError(
        `Assignment description at index ${index} must be ${ASSIGNMENT_DESCRIPTION_MAX_LENGTH} characters or less.`
      );
    }
    normalizedDescription = trimmedDescription;
  }

  if (!isValidAssignmentDueDate(dueDate)) {
    throw new RequestValidationError(
      `Assignment dueDate at index ${index} must be a valid ISO date.`
    );
  }

  if (typeof priority !== 'string' || !ALLOWED_PRIORITIES.has(priority as ValidatedPriority)) {
    throw new RequestValidationError(
      `Assignment priority at index ${index} must be low, medium, or high.`
    );
  }

  return {
    subject: trimmedSubject,
    title: trimmedTitle,
    description: normalizedDescription,
    dueDate: dueDate.trim(),
    priority: priority as ValidatedPriority,
  };
}

function validateAssignmentsArray(
  raw: unknown,
  options: { required: boolean; minLength: number }
): ValidatedAssignmentInput[] {
  if (raw === undefined) {
    if (options.required) {
      throw new RequestValidationError('assignments array is required.');
    }
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new RequestValidationError('assignments must be an array.');
  }
  if (raw.length < options.minLength) {
    throw new RequestValidationError(
      'Add at least one pending assignment to generate a study plan.'
    );
  }
  if (raw.length > MAX_ASSIGNMENTS_COUNT) {
    throw new RequestValidationError(
      `assignments cannot exceed ${MAX_ASSIGNMENTS_COUNT} items.`
    );
  }

  return raw.map((entry, idx) => validateAssignmentEntry(entry, idx));
}

function validateChatMessageEntry(entry: unknown, index: number): ValidatedChatTurn {
  if (!isPlainObject(entry)) {
    throw new RequestValidationError(
      `Message at index ${index} must be a valid object.`
    );
  }
  if (!hasOnlyAllowedKeys(entry, ALLOWED_CHAT_MESSAGE_KEYS)) {
    throw new RequestValidationError(
      `Message at index ${index} contains unsupported fields.`
    );
  }

  const { role, text } = entry;
  if (typeof role !== 'string' || !ALLOWED_CHAT_ROLES.has(role as ValidatedChatRole)) {
    throw new RequestValidationError(
      `Message role at index ${index} must be user or model.`
    );
  }

  if (typeof text !== 'string' || containsNullByte(text)) {
    throw new RequestValidationError(
      `Message at index ${index} must include a valid text string.`
    );
  }
  const trimmedText = text.trim();
  if (!trimmedText) {
    throw new RequestValidationError(
      `Message text at index ${index} cannot be empty.`
    );
  }
  if (trimmedText.length > MAX_CHAT_MESSAGE_LENGTH) {
    throw new RequestValidationError(
      `Message text at index ${index} must be ${MAX_CHAT_MESSAGE_LENGTH} characters or less.`
    );
  }

  return {
    role: role as ValidatedChatRole,
    text: trimmedText,
  };
}

export function validatePlanWeekRequestBody(body: unknown): ValidatedPlanWeekPayload {
  if (!isPlainObject(body)) {
    throw new RequestValidationError('Request body must be a JSON object.');
  }

  const studentName = validateStudentName(body.studentName);

  if (!isValidCurrentDateIso(body.currentDateIso)) {
    throw new RequestValidationError(
      'currentDateIso must be a valid ISO-8601 date-time string.'
    );
  }

  const assignments = validateAssignmentsArray(body.assignments, {
    required: true,
    minLength: 1,
  });

  return {
    studentName,
    currentDateIso: body.currentDateIso.trim(),
    assignments,
  };
}

export function validateChatRequestBody(body: unknown): ValidatedChatPayload {
  if (!isPlainObject(body)) {
    throw new RequestValidationError('Request body must be a JSON object.');
  }

  const studentName = validateStudentName(body.studentName);

  let currentDateIso: string;
  if (body.currentDateIso === undefined) {
    currentDateIso = new Date().toISOString();
  } else if (!isValidCurrentDateIso(body.currentDateIso)) {
    throw new RequestValidationError(
      'currentDateIso must be a valid ISO-8601 date-time string.'
    );
  } else {
    currentDateIso = body.currentDateIso.trim();
  }

  if (!Array.isArray(body.messages)) {
    throw new RequestValidationError('messages must be a non-empty array.');
  }
  if (body.messages.length === 0) {
    throw new RequestValidationError('Message history is required.');
  }
  if (body.messages.length > MAX_CHAT_MESSAGES) {
    throw new RequestValidationError(
      `messages cannot exceed ${MAX_CHAT_MESSAGES} entries.`
    );
  }

  const messages = body.messages.map((entry, idx) => validateChatMessageEntry(entry, idx));
  const latestMessage = messages[messages.length - 1];
  if (!latestMessage || latestMessage.role !== 'user') {
    throw new RequestValidationError('Latest message must be a user turn.');
  }

  const assignments = validateAssignmentsArray(body.assignments, {
    required: false,
    minLength: 0,
  });

  return {
    studentName,
    currentDateIso,
    messages,
    assignments,
  };
}

/**
 * Serializes untrusted structured user data safely for inclusion inside delimiter tags.
 * Escapes closing-tag sequences (`</`) as `<\/` in valid JSON so literals cannot break out
 * of XML-style data delimiters. Note: delimiters provide structural separation as
 * defense-in-depth and do not completely eliminate prompt injection risk.
 */
export function serializeUntrustedJsonForPrompt(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(/<\//g, '<\\/');
}
