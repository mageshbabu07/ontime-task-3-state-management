import type { ActionCodeSettings } from 'firebase/auth';
import type { StudentUser } from '../types';
import { sanitizeUiErrorMessage } from './errorSanitization';

export const AUTH_NAME_MAX_LENGTH = 80;
export const AUTH_EMAIL_MAX_LENGTH = 160;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
export const VERIFY_EMAIL_PATH = '/verify-email';
export const RESET_PASSWORD_PATH = '/reset-password';

export type AuthErrorContext =
  | 'login'
  | 'register'
  | 'reset-password'
  | 'verify-email'
  | 'google';

export interface FirebaseUserLike {
  uid: string;
  displayName?: string | null;
  email?: string | null;
  emailVerified: boolean;
  providerData?: Array<{ providerId?: string | null }>;
}

export interface EmailActionParams {
  isVerifyRoute: boolean;
  isResetPasswordRoute: boolean;
  mode: string | null;
  oobCode: string | null;
  continueUrl: string | null;
}

export interface ActionCodeErrorInfo {
  kind: 'expired' | 'invalid' | 'generic';
  message: string;
}

export interface PasswordPolicyChecks {
  minLength: boolean;
  maxLength: boolean;
  hasUppercase: boolean;
  hasLowercase: boolean;
  hasNumber: boolean;
  hasSpecial: boolean;
}

export type PasswordStrengthLabel = 'Empty' | 'Weak' | 'Fair' | 'Good' | 'Strong';

export interface PasswordPolicyEvaluation {
  valid: boolean;
  checks: PasswordPolicyChecks;
  strengthScore: 0 | 1 | 2 | 3 | 4;
  strengthLabel: PasswordStrengthLabel;
  error?: string;
}

export type GoogleAuthOutcome =
  | { status: 'authenticated'; student: StudentUser }
  | { status: 'unverified'; student: StudentUser }
  | { status: 'redirecting' }
  | { status: 'cancelled'; message: string }
  | { status: 'none' }
  | { status: 'error'; message: string };

/**
 * Evaluates password complexity against ONTIME's client-side policy
 * (designed to mirror the target Firebase Console Password Policy).
 * Client validation improves UX and pre-validates input; server-side / Firebase Auth
 * enforcement remains required in Firebase Console.
 */
export function evaluatePasswordPolicy(password: string): PasswordPolicyEvaluation {
  const checks: PasswordPolicyChecks = {
    minLength: password.length >= PASSWORD_MIN_LENGTH,
    maxLength: password.length <= PASSWORD_MAX_LENGTH,
    hasUppercase: /[A-Z]/.test(password),
    hasLowercase: /[a-z]/.test(password),
    hasNumber: /[0-9]/.test(password),
    hasSpecial: /[^A-Za-z0-9]/.test(password),
  };

  if (!password) {
    return {
      valid: false,
      checks,
      strengthScore: 0,
      strengthLabel: 'Empty',
      error: 'Password is required.',
    };
  }

  if (!checks.maxLength) {
    return {
      valid: false,
      checks,
      strengthScore: 1,
      strengthLabel: 'Weak',
      error: `Password must be ${PASSWORD_MAX_LENGTH} characters or less.`,
    };
  }

  const passedCore = [
    checks.minLength,
    checks.hasUppercase,
    checks.hasLowercase,
    checks.hasNumber,
    checks.hasSpecial,
  ].filter(Boolean).length;

  const valid = passedCore === 5 && checks.maxLength;

  let strengthScore: 0 | 1 | 2 | 3 | 4 = 1;
  let strengthLabel: PasswordStrengthLabel = 'Weak';

  if (valid && password.length >= 10) {
    strengthScore = 4;
    strengthLabel = 'Strong';
  } else if (valid) {
    strengthScore = 3;
    strengthLabel = 'Good';
  } else if (checks.minLength && passedCore >= 3) {
    strengthScore = 2;
    strengthLabel = 'Fair';
  } else {
    strengthScore = 1;
    strengthLabel = 'Weak';
  }

  return {
    valid,
    checks,
    strengthScore,
    strengthLabel,
    error: valid
      ? undefined
      : `Password must be at least ${PASSWORD_MIN_LENGTH} characters and include uppercase, lowercase, a number, and a special character.`,
  };
}

export function validateStrongPassword(password: string): string | undefined {
  return evaluatePasswordPolicy(password).error;
}

export function validatePasswordConfirmation(
  password: string,
  confirmPassword: string
): string | undefined {
  if (!confirmPassword) {
    return 'Please confirm your password.';
  }
  if (confirmPassword !== password) {
    return 'Passwords do not match.';
  }
  return undefined;
}

/**
 * Builds Firebase ActionCodeSettings targeting ONTIME's custom verification route.
 */
export function buildVerificationActionCodeSettings(origin?: string): ActionCodeSettings {
  const resolvedOrigin =
    (origin ?? (typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/+$/, '');
  const url = resolvedOrigin ? `${resolvedOrigin}${VERIFY_EMAIL_PATH}` : VERIFY_EMAIL_PATH;
  return {
    url,
    handleCodeInApp: true,
  };
}

/**
 * Builds Firebase ActionCodeSettings targeting ONTIME's custom in-app password reset route.
 */
export function buildPasswordResetActionCodeSettings(origin?: string): ActionCodeSettings {
  const resolvedOrigin =
    (origin ?? (typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/+$/, '');
  const url = resolvedOrigin ? `${resolvedOrigin}${RESET_PASSWORD_PATH}` : RESET_PASSWORD_PATH;
  return {
    url,
    handleCodeInApp: true,
  };
}

/**
 * Restricts an auth `continueUrl` parameter to safe same-origin HTTP(S) URLs
 * or relative app paths (blocking open redirects and javascript:/data: URIs).
 */
export function sanitizeSameOriginContinueUrl(
  raw: string | null | undefined,
  expectedOrigin?: string
): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\x00-\x1F\x7F]/.test(trimmed)) {
    return null;
  }
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
      return null;
    }
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const baseOrigin = (
    expectedOrigin ?? (typeof window !== 'undefined' ? window.location.origin : '')
  ).trim();
  if (!baseOrigin) {
    return null;
  }

  try {
    const resolvedBase = new URL(baseOrigin);
    if (parsed.origin !== resolvedBase.origin) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Detects whether the current URL is the email verification route, the in-app
 * password reset route (`mode=resetPassword` or `/reset-password`), or normal app entry.
 */
export function parseEmailActionParams(
  pathname: string,
  search: string,
  origin?: string
): EmailActionParams {
  const cleanPath = pathname.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(search);
  const mode = params.get('mode');
  const rawCode = params.get('oobCode');
  const oobCode = rawCode ? rawCode.trim() || null : null;
  const continueUrl = sanitizeSameOriginContinueUrl(
    params.get('continueUrl'),
    origin
  );

  const isResetPasswordRoute =
    cleanPath === RESET_PASSWORD_PATH || mode === 'resetPassword';

  const isVerifyRoute =
    !isResetPasswordRoute &&
    (cleanPath === VERIFY_EMAIL_PATH ||
      mode === 'verifyEmail' ||
      Boolean(oobCode && (!mode || mode === 'verifyEmail')));

  return {
    isVerifyRoute,
    isResetPasswordRoute,
    mode,
    oobCode,
    continueUrl,
  };
}

/**
 * Maps a Firebase Auth user snapshot to the application StudentUser shape.
 */
export function toStudentUser(fbUser: FirebaseUserLike): StudentUser {
  const email = (fbUser.email || '').trim().slice(0, AUTH_EMAIL_MAX_LENGTH);
  const fallbackName = email ? email.split('@')[0] : 'Student';
  const name =
    (fbUser.displayName || fallbackName || 'Student')
      .trim()
      .slice(0, AUTH_NAME_MAX_LENGTH) || 'Student';

  const hasGoogleProvider = Boolean(
    fbUser.providerData?.some((provider) => provider.providerId === 'google.com')
  );

  return {
    uid: fbUser.uid,
    name,
    email,
    emailVerified: Boolean(fbUser.emailVerified),
    authProvider: hasGoogleProvider ? 'google' : 'password',
  };
}

/**
 * Only verified Firebase Auth users are permitted into the student dashboard.
 */
export function canAccessDashboard(
  fbUser: Pick<FirebaseUserLike, 'emailVerified'> | null | undefined
): boolean {
  return Boolean(fbUser && fbUser.emailVerified);
}

/**
 * Validates an email address input for login, registration, and password reset.
 */
export function validateEmailAddress(
  email: string,
  requiredMessage = 'Email address is required.'
): string | undefined {
  const trimmed = email.trim();
  if (!trimmed) {
    return requiredMessage;
  }
  if (
    trimmed.length > AUTH_EMAIL_MAX_LENGTH ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)
  ) {
    return 'Enter a valid email address.';
  }
  return undefined;
}

export function extractAuthErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code?: unknown }).code || '').trim();
  }
  return '';
}

export function shouldFallbackToGoogleRedirect(error: unknown): boolean {
  const code = extractAuthErrorCode(error);
  return code === 'auth/popup-blocked';
}

export function isGoogleSignInCancellation(error: unknown): boolean {
  const code = extractAuthErrorCode(error);
  return (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request' ||
    code === 'auth/user-cancelled'
  );
}

export interface GoogleAuthAdapter<TUser extends FirebaseUserLike> {
  signInWithPopup: () => Promise<{ user: TUser }>;
  signInWithRedirect: () => Promise<void>;
  getRedirectResult: () => Promise<{ user: TUser } | null>;
  getCurrentUserUid: () => string | null;
  refreshIdToken: (user: TUser) => Promise<void>;
  ensureProfile: (student: StudentUser) => Promise<void>;
}

/**
 * Executes Google popup sign-in with automatic redirect fallback on `auth/popup-blocked`,
 * strict UID race checks, token refresh, and email verification / error sanitization.
 */
export async function executeGooglePopupFlow<TUser extends FirebaseUserLike>(
  adapter: Pick<
    GoogleAuthAdapter<TUser>,
    'signInWithPopup' | 'signInWithRedirect' | 'getCurrentUserUid' | 'refreshIdToken' | 'ensureProfile'
  >
): Promise<GoogleAuthOutcome> {
  try {
    const result = await adapter.signInWithPopup();
    const user = result.user;
    const targetUid = user.uid;
    await adapter.refreshIdToken(user);
    if (adapter.getCurrentUserUid() !== targetUid) {
      return {
        status: 'error',
        message: 'Authentication session changed during sign-in. Please try again.',
      };
    }
    const student = toStudentUser(user);
    if (!user.emailVerified) {
      return { status: 'unverified', student };
    }
    await adapter.ensureProfile(student);
    return { status: 'authenticated', student };
  } catch (error) {
    if (shouldFallbackToGoogleRedirect(error)) {
      try {
        await adapter.signInWithRedirect();
        return { status: 'redirecting' };
      } catch (redirectError) {
        return {
          status: 'error',
          message: formatFirebaseAuthError(redirectError, 'google'),
        };
      }
    }
    if (isGoogleSignInCancellation(error)) {
      return {
        status: 'cancelled',
        message: formatFirebaseAuthError(error, 'google'),
      };
    }
    return {
      status: 'error',
      message: formatFirebaseAuthError(error, 'google'),
    };
  }
}

/**
 * Processes a pending Google redirect result cleanly with UID consistency checks
 * and safe error/cancellation handling.
 */
export async function executeGoogleRedirectResultFlow<TUser extends FirebaseUserLike>(
  adapter: Pick<
    GoogleAuthAdapter<TUser>,
    'getRedirectResult' | 'getCurrentUserUid' | 'refreshIdToken' | 'ensureProfile'
  >
): Promise<GoogleAuthOutcome> {
  try {
    const result = await adapter.getRedirectResult();
    if (!result || !result.user) {
      return { status: 'none' };
    }
    const user = result.user;
    const targetUid = user.uid;
    await adapter.refreshIdToken(user);
    if (adapter.getCurrentUserUid() !== targetUid) {
      return {
        status: 'error',
        message: 'Authentication session changed during sign-in. Please try again.',
      };
    }
    const student = toStudentUser(user);
    if (!user.emailVerified) {
      return { status: 'unverified', student };
    }
    await adapter.ensureProfile(student);
    return { status: 'authenticated', student };
  } catch (error) {
    if (isGoogleSignInCancellation(error)) {
      return {
        status: 'cancelled',
        message: formatFirebaseAuthError(error, 'google'),
      };
    }
    return {
      status: 'error',
      message: formatFirebaseAuthError(error, 'google'),
    };
  }
}

/**
 * Classifies Firebase email/password action code errors (expired, invalid/already-used, generic).
 */
export function formatActionCodeError(
  error: unknown,
  context: 'verify-email' | 'reset-password' = 'verify-email'
): ActionCodeErrorInfo {
  const code = extractAuthErrorCode(error);

  if (code === 'auth/expired-action-code') {
    return {
      kind: 'expired',
      message:
        context === 'reset-password'
          ? 'This password reset link has expired. Please request a new password reset email.'
          : 'This verification link has expired. Please request a new verification email to activate your ONTIME account.',
    };
  }

  if (code === 'auth/invalid-action-code') {
    return {
      kind: 'invalid',
      message:
        context === 'reset-password'
          ? 'This password reset link is invalid or has already been used. Please request a new reset email.'
          : 'This verification link is invalid or has already been used. If you already verified your email, sign in to continue.',
    };
  }

  return {
    kind: 'generic',
    message: formatFirebaseAuthError(error, context),
  };
}

/**
 * Converts Firebase Authentication error codes into clear, context-aware, student-friendly copy
 * without disclosing raw SDK internals or unnecessary account-enumeration information.
 */
export function formatFirebaseAuthError(
  error: unknown,
  context?: AuthErrorContext
): string {
  const code = extractAuthErrorCode(error);
  if (code) {
    switch (code) {
      case 'auth/invalid-email':
        return 'Please enter a valid email address.';
      case 'auth/missing-email':
        return 'Please enter your email address.';
      case 'auth/user-disabled':
        return 'This student account has been disabled.';
      case 'auth/user-not-found':
        if (context === 'reset-password') {
          return 'If an account matches that email, a password reset link has been sent.';
        }
        return 'Invalid email or password.';
      case 'auth/wrong-password':
      case 'auth/invalid-credential':
        return 'Invalid email or password.';
      case 'auth/email-already-in-use':
        return 'An account with this email already exists. Try signing in instead.';
      case 'auth/account-exists-with-different-credential':
        return 'An account already exists with this email using a different sign-in method. Sign in with your original method instead.';
      case 'auth/unauthorized-domain':
        return 'This domain is not authorized for sign-in yet. Please verify Firebase Authorized Domains.';
      case 'auth/app-check-token-error':
        return 'Security verification could not be completed. Refresh the page and try again.';
      case 'auth/weak-password':
        return `Password must be at least ${PASSWORD_MIN_LENGTH} characters and include uppercase, lowercase, a number, and a special character.`;
      case 'auth/too-many-requests':
        return 'Too many attempts. Please wait a few minutes and try again.';
      case 'auth/network-request-failed':
        return 'Network error. Please check your internet connection and try again.';
      case 'auth/popup-closed-by-user':
      case 'auth/cancelled-popup-request':
      case 'auth/user-cancelled':
        return 'Google sign-in was cancelled before completing.';
      case 'auth/popup-blocked':
        return 'Popup was blocked by your browser. Switching to Google redirect sign-in or allow popups to try again.';
      case 'auth/operation-not-allowed':
        if (context === 'google') {
          return 'Google sign-in is not enabled yet in Firebase Authentication Console.';
        }
        return 'Email/Password sign-in is not enabled yet in Firebase Authentication Console.';
      case 'auth/expired-action-code':
        return context === 'reset-password'
          ? 'This password reset link has expired. Please request a new reset email.'
          : 'This verification link has expired. Please request a new verification email.';
      case 'auth/invalid-action-code':
        return context === 'reset-password'
          ? 'This password reset link is invalid or has already been used.'
          : 'This verification link is invalid or has already been used.';
      case 'auth/requires-recent-login':
        return 'Please sign in again before performing this action.';
      default:
        break;
    }
  }

  if (error instanceof Error && error.message) {
    return sanitizeUiErrorMessage(
      error.message,
      'Authentication failed. Please try again.'
    );
  }
  return 'Authentication failed. Please try again.';
}
