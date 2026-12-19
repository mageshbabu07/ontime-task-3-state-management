import type {
  Assignment,
  AssignmentFilter,
  AssignmentFormErrors,
  AssignmentFormInput,
  AuthFormErrors,
  DeadlineStatus,
  Priority,
} from '../types';
import {
  validateEmailAddress,
  validatePasswordConfirmation,
  validateStrongPassword,
} from './auth';
import { generateSecureToken } from './random';

// Validation bounds synchronized with firebase-blueprint.json & firestore.rules
export const SUBJECT_MAX_LENGTH = 80;
export const TITLE_MAX_LENGTH = 120;
export const DESCRIPTION_MAX_LENGTH = 1000;
export const DUE_DATE_MAX_LENGTH = 40;
export const NAME_MAX_LENGTH = 80;
export const EMAIL_MAX_LENGTH = 160;
export const ID_MAX_LENGTH = 128;

export const VALID_ID_REGEX = /^[a-zA-Z0-9_\-]+$/;
export const VALID_DUE_DATE_REGEX =
  /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])(T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})?)?)?$/;

export function isValidFirestoreId(id: string): boolean {
  return (
    typeof id === 'string' &&
    id.length >= 1 &&
    id.length <= ID_MAX_LENGTH &&
    VALID_ID_REGEX.test(id)
  );
}

export function isValidIsoDueDate(dueDate: string): boolean {
  const trimmed = dueDate.trim();
  return (
    trimmed.length >= 10 &&
    trimmed.length <= DUE_DATE_MAX_LENGTH &&
    VALID_DUE_DATE_REGEX.test(trimmed)
  );
}

const TWO_DAYS_MS = 48 * 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

const PRIORITY_WEIGHT: Record<Priority, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

/**
 * Parses a date or datetime-local string into a Date object.
 * Date-only strings (YYYY-MM-DD) resolve to 23:59:59 local time.
 */
export function parseDueDate(dueDate: string): Date | null {
  const trimmed = dueDate.trim();
  if (!trimmed) return null;

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split('-').map(Number);
    const d = new Date(year, month - 1, day, 23, 59, 59, 999);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Computes deadline status for an assignment card:
 * - 'completed' (grey): assignment is marked done
 * - 'overdue' (red): due date is in the past
 * - 'due_soon' (yellow): due within 2 days (48 hours)
 * - 'safe' (green): due in more than 2 days
 */
export function getDeadlineStatus(
  assignment: Pick<Assignment, 'dueDate' | 'completed'>,
  now: Date = new Date()
): DeadlineStatus {
  if (assignment.completed) {
    return 'completed';
  }

  const due = parseDueDate(assignment.dueDate);
  if (!due) {
    return 'safe';
  }

  const diffMs = due.getTime() - now.getTime();
  if (diffMs < 0) {
    return 'overdue';
  }
  if (diffMs <= TWO_DAYS_MS) {
    return 'due_soon';
  }
  return 'safe';
}

/**
 * Returns true if a pending assignment is due within the next 24 hours.
 */
export function isDueWithin24Hours(
  assignment: Pick<Assignment, 'dueDate' | 'completed'>,
  now: Date = new Date()
): boolean {
  if (assignment.completed) {
    return false;
  }

  const due = parseDueDate(assignment.dueDate);
  if (!due) {
    return false;
  }

  const diffMs = due.getTime() - now.getTime();
  return diffMs >= 0 && diffMs <= TWENTY_FOUR_HOURS_MS;
}

/**
 * Sorts assignments chronologically by due date (earliest first).
 * Ties break by priority (high > medium > low), then title.
 */
export function sortAssignmentsByDueDate(assignments: Assignment[]): Assignment[] {
  return [...assignments].sort((a, b) => {
    const timeA = parseDueDate(a.dueDate)?.getTime() ?? Number.MAX_SAFE_INTEGER;
    const timeB = parseDueDate(b.dueDate)?.getTime() ?? Number.MAX_SAFE_INTEGER;
    if (timeA !== timeB) {
      return timeA - timeB;
    }

    const priorityDiff = PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority];
    if (priorityDiff !== 0) {
      return priorityDiff;
    }

    return a.title.localeCompare(b.title);
  });
}

/**
 * Filters assignments by status tab.
 */
export function filterAssignments(
  assignments: Assignment[],
  filter: AssignmentFilter
): Assignment[] {
  if (filter === 'pending') {
    return assignments.filter((item) => !item.completed);
  }
  if (filter === 'completed') {
    return assignments.filter((item) => item.completed);
  }
  return assignments;
}

/**
 * Validates the Add / Edit Assignment form.
 * Enforces required fields, max lengths, valid priority, and non-past due date.
 */
export function validateAssignmentForm(
  input: AssignmentFormInput,
  options: { now?: Date; allowPastDueDate?: boolean } = {}
): AssignmentFormErrors {
  const errors: AssignmentFormErrors = {};
  const now = options.now ?? new Date();

  const subject = input.subject.trim();
  if (!subject) {
    errors.subject = 'Subject is required.';
  } else if (subject.length > SUBJECT_MAX_LENGTH) {
    errors.subject = `Subject must be ${SUBJECT_MAX_LENGTH} characters or less.`;
  }

  const title = input.title.trim();
  if (!title) {
    errors.title = 'Assignment title is required.';
  } else if (title.length > TITLE_MAX_LENGTH) {
    errors.title = `Title must be ${TITLE_MAX_LENGTH} characters or less.`;
  }

  if (input.description.length > DESCRIPTION_MAX_LENGTH) {
    errors.description = `Description must be ${DESCRIPTION_MAX_LENGTH} characters or less.`;
  }

  const dueRaw = input.dueDate.trim();
  if (!dueRaw) {
    errors.dueDate = 'Due date is required.';
  } else if (!isValidIsoDueDate(dueRaw)) {
    errors.dueDate = 'Please enter a valid YYYY-MM-DD or date-time due date.';
  } else {
    const parsedDue = parseDueDate(dueRaw);
    if (!parsedDue) {
      errors.dueDate = 'Please enter a valid due date.';
    } else if (!options.allowPastDueDate && parsedDue.getTime() < now.getTime()) {
      errors.dueDate = 'Due date cannot be in the past.';
    }
  }

  if (!['low', 'medium', 'high'].includes(input.priority)) {
    errors.priority = 'Select low, medium, or high priority.';
  }

  return errors;
}

/**
 * Validates Sign In (email + password + CAPTCHA) and Register (full name + email + strong password + confirmation + CAPTCHA) forms.
 */
export function validateAuthForm(
  mode: 'login' | 'signup',
  input: {
    name?: string;
    email: string;
    password: string;
    confirmPassword?: string;
    captcha?: string;
  },
  options: { expectedCaptcha?: string } = {}
): AuthFormErrors {
  const errors: AuthFormErrors = {};

  if (mode === 'signup') {
    const trimmedName = (input.name ?? '').trim();
    if (!trimmedName) {
      errors.name = 'Full name is required.';
    } else if (trimmedName.length < 2) {
      errors.name = 'Name must be at least 2 characters.';
    } else if (trimmedName.length > NAME_MAX_LENGTH) {
      errors.name = `Name must be ${NAME_MAX_LENGTH} characters or less.`;
    }
  }

  const emailError = validateEmailAddress(input.email);
  if (emailError) {
    errors.email = emailError;
  }

  if (mode === 'signup') {
    const passwordError = validateStrongPassword(input.password);
    if (passwordError) {
      errors.password = passwordError;
    }
    const confirmError = validatePasswordConfirmation(
      input.password,
      input.confirmPassword ?? ''
    );
    if (confirmError) {
      errors.confirmPassword = confirmError;
    }
  } else {
    if (!input.password) {
      errors.password = 'Password is required.';
    } else if (input.password.length < 6) {
      errors.password = 'Password must be at least 6 characters.';
    }
  }

  if (options.expectedCaptcha !== undefined) {
    const captchaError = validateCaptchaInput(input.captcha ?? '', options.expectedCaptcha);
    if (captchaError) {
      errors.captcha = captchaError;
    }
  }

  return errors;
}

/**
 * Validates the in-app password reset completion form.
 */
export function validateResetPasswordForm(input: {
  password: string;
  confirmPassword: string;
}): Pick<AuthFormErrors, 'password' | 'confirmPassword'> {
  const errors: Pick<AuthFormErrors, 'password' | 'confirmPassword'> = {};
  const passwordError = validateStrongPassword(input.password);
  if (passwordError) {
    errors.password = passwordError;
  }
  const confirmError = validatePasswordConfirmation(
    input.password,
    input.confirmPassword
  );
  if (confirmError) {
    errors.confirmPassword = confirmError;
  }
  return errors;
}

export const CAPTCHA_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Generates an unambiguous alphanumeric CAPTCHA challenge (excludes 0, O, 1, I).
 */
export function generateCaptchaText(length = 5): string {
  return generateSecureToken(CAPTCHA_CHARSET, length);
}

/**
 * Validates user-entered CAPTCHA text against the displayed challenge (case-insensitive).
 */
export function validateCaptchaInput(
  enteredCaptcha: string,
  expectedCaptcha: string
): string | undefined {
  const clean = enteredCaptcha.trim();
  if (!clean) {
    return 'Enter the CAPTCHA characters shown above.';
  }
  if (clean.toUpperCase() !== expectedCaptcha.trim().toUpperCase()) {
    return 'CAPTCHA does not match. Please try again.';
  }
  return undefined;
}

/**
 * Formats a concise human-readable relative deadline label for assignment cards.
 */
export function formatRelativeDeadline(
  dueDate: string,
  completed: boolean,
  now: Date = new Date()
): string {
  if (completed) {
    return 'Completed';
  }

  const due = parseDueDate(dueDate);
  if (!due) {
    return 'No due date';
  }

  const diffMs = due.getTime() - now.getTime();
  const absHours = Math.round(Math.abs(diffMs) / (60 * 60 * 1000));
  const absDays = Math.ceil(Math.abs(diffMs) / (24 * 60 * 60 * 1000));

  if (diffMs < 0) {
    if (absHours < 24) {
      return `${Math.max(1, absHours)}h overdue`;
    }
    return `${absDays}d overdue`;
  }

  if (absHours < 1) {
    const mins = Math.max(1, Math.round(diffMs / 60000));
    return `Due in ${mins}m`;
  }
  if (absHours < 24) {
    return `Due in ${absHours}h`;
  }
  if (absDays === 1) {
    return 'Due in 1 day';
  }
  return `Due in ${absDays} days`;
}

/**
 * Returns a default datetime-local value (tomorrow at 23:59) for new assignments.
 */
export function getDefaultDueDateInput(now: Date = new Date()): string {
  const target = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const year = target.getFullYear();
  const month = String(target.getMonth() + 1).padStart(2, '0');
  const day = String(target.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}T23:59`;
}

/**
 * Formats a datetime-local string for compact card display.
 */
export function formatDisplayDueDate(dueDate: string): string {
  const parsed = parseDueDate(dueDate);
  if (!parsed) return dueDate;

  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(parsed);
}
