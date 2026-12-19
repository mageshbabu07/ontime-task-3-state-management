import { initializeApp, type FirebaseApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaV3Provider } from 'firebase/app-check';
import {
  applyActionCode,
  checkActionCode,
  confirmPasswordReset,
  createUserWithEmailAndPassword,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updateProfile,
  verifyPasswordResetCode,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getFirestore,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import type {
  Assignment,
  Priority,
  StudentUser,
  StudyPlanResponse,
  TodoItem,
} from './types';
import { TODO_TEXT_MAX_LENGTH } from './utils/todos';
import {
  DESCRIPTION_MAX_LENGTH,
  DUE_DATE_MAX_LENGTH,
  isValidFirestoreId,
  isValidIsoDueDate,
  NAME_MAX_LENGTH,
  SUBJECT_MAX_LENGTH,
  TITLE_MAX_LENGTH,
} from './utils/assignments';
import {
  AUTH_EMAIL_MAX_LENGTH,
  buildPasswordResetActionCodeSettings,
  buildVerificationActionCodeSettings,
  executeGooglePopupFlow,
  executeGoogleRedirectResultFlow,
  formatActionCodeError,
  toStudentUser,
  validateStrongPassword,
  type GoogleAuthOutcome,
} from './utils/auth';
import {
  STUDY_PLAN_MAX_DAYS,
  STUDY_PLAN_MAX_TASKS_PER_DAY,
  StudyPlanConflictError,
  evaluateStudyPlanWrite,
  extractServerVersion,
  isStudyPlanConflictError,
} from './utils/studyPlanConcurrency';
import { sanitizeFirestoreError } from './utils/errorSanitization';

export {
  STUDY_PLAN_MAX_DAYS,
  STUDY_PLAN_MAX_TASKS_PER_DAY,
  StudyPlanConflictError,
  isStudyPlanConflictError,
  type GoogleAuthOutcome,
};

const app = initializeApp(firebaseConfig);

let appCheckInitialized = false;

// Initialize Firebase App Check immediately after app initialization and BEFORE Firestore / Auth
try {
  const cfg = firebaseConfig as { recaptchaSiteKey?: string; appCheckSiteKey?: string; appCheckDebugToken?: string };
  const recaptchaSiteKey = (cfg.recaptchaSiteKey ?? cfg.appCheckSiteKey ?? '').trim();

  if (typeof window !== 'undefined' && !appCheckInitialized) {
    const isDev = process.env.NODE_ENV === 'development' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    if (isDev) {
      try {
        (window as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean | string }).FIREBASE_APPCHECK_DEBUG_TOKEN =
          cfg.appCheckDebugToken ?? true;
      } catch {
        // Ignore debug token assignment errors
      }
    }

    if (recaptchaSiteKey) {
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(recaptchaSiteKey),
        isTokenAutoRefreshEnabled: true,
      });
      appCheckInitialized = true;
    }
  }
} catch (error) {
  if (error instanceof Error && !/missing|site key/i.test(error.message)) {
    console.warn('App Check initialization notice:', error.message);
  }
}

export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  code: string;
  operationType: OperationType;
  message: string;
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  _path: string | null,
  _expectedUserId?: string
): never {
  const sanitized = sanitizeFirestoreError(error);
  console.error(
    'Firestore Error:',
    JSON.stringify({
      operationType,
      code: sanitized.code || 'unknown',
    })
  );
  const err = new Error(sanitized.message);
  if (sanitized.code) {
    (err as { code?: string }).code = sanitized.code;
  }
  throw err;
}

// Startup probe removed: firestore.rules enforces default-deny on unauthenticated paths
// and verified sessions initialize connectivity via authenticated user profile reads.

const ensuredProfileUids = new Set<string>();
const inFlightProfileEnsure = new Map<string, Promise<void>>();
let authSessionEpoch = 0;

/**
 * Bumps the module-level auth session epoch whenever the active Firebase user
 * changes or signs out, invalidating in-flight listeners, profile ensures, and
 * authenticated request retries from previous sessions.
 */
export function notifyAuthSessionChanged(): number {
  authSessionEpoch += 1;
  ensuredProfileUids.clear();
  inFlightProfileEnsure.clear();
  return authSessionEpoch;
}

export function getAuthSessionEpoch(): number {
  return authSessionEpoch;
}

export function buildStudentUser(fbUser: User): StudentUser {
  return toStudentUser(fbUser);
}

function assertVerifiedCurrentUser(userId: string): User {
  const current = auth.currentUser;
  if (!current || current.uid !== userId) {
    throw new Error('Authentication mismatch: active user does not own this record.');
  }
  if (!current.emailVerified) {
    throw new Error('Email verification is required before syncing cloud data.');
  }
  if (!isValidFirestoreId(userId)) {
    throw new Error('Invalid student identifier.');
  }
  return current;
}

function getFirebaseErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code?: unknown }).code || '');
  }
  return '';
}

/**
 * Sends Firebase email verification configured with ONTIME ActionCodeSettings.
 * Falls back to default verification email only if the current preview domain is
 * not yet allowlisted in Firebase Console Authorized Domains.
 */
async function sendVerificationWithActionSettings(user: User): Promise<void> {
  const actionCodeSettings = buildVerificationActionCodeSettings();
  try {
    await sendEmailVerification(user, actionCodeSettings);
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code || '')
        : '';
    if (
      code === 'auth/unauthorized-continue-uri' ||
      code === 'auth/invalid-continue-uri' ||
      code === 'auth/missing-continue-uri'
    ) {
      await sendEmailVerification(user);
      return;
    }
    throw error;
  }
}

/**
 * Creates a Firebase email/password account, stores displayName, and dispatches
 * a real Firebase email verification link. Does NOT write /users/{uid} until verified.
 */
export async function registerWithEmail(input: {
  name: string;
  email: string;
  password: string;
}): Promise<StudentUser> {
  const cleanName = input.name.trim().slice(0, NAME_MAX_LENGTH);
  const cleanEmail = input.email.trim();
  const credential = await createUserWithEmailAndPassword(auth, cleanEmail, input.password);

  if (cleanName) {
    await updateProfile(credential.user, { displayName: cleanName });
    await reload(credential.user);
  }

  await sendVerificationWithActionSettings(credential.user);
  return buildStudentUser(credential.user);
}

/**
 * Signs in with Firebase email/password. Ensures Firestore profile only when
 * emailVerified is already true; otherwise returns an unverified StudentUser.
 */
export async function signInWithEmail(input: {
  email: string;
  password: string;
}): Promise<{ student: StudentUser; emailVerified: boolean }> {
  const credential = await signInWithEmailAndPassword(
    auth,
    input.email.trim(),
    input.password
  );
  const signedInUid = credential.user.uid;
  await reload(credential.user);
  if (auth.currentUser?.uid !== signedInUid) {
    throw new Error('Authentication session changed during sign-in. Please try again.');
  }

  if (credential.user.emailVerified) {
    await credential.user.getIdToken(true);
    if (auth.currentUser?.uid !== signedInUid) {
      throw new Error('Authentication session changed during sign-in. Please try again.');
    }
    const student = buildStudentUser(credential.user);
    await ensureUserProfileDoc(student);
    return { student, emailVerified: true };
  }

  return {
    student: buildStudentUser(credential.user),
    emailVerified: false,
  };
}

/**
 * Re-sends a Firebase verification email with ActionCodeSettings to the current user.
 */
export async function resendVerificationEmail(): Promise<void> {
  if (!auth.currentUser) {
    throw new Error('No active unverified session. Please sign in first.');
  }
  await sendVerificationWithActionSettings(auth.currentUser);
}

/**
 * Refreshes the Firebase Auth user and ID token, then creates /users/{uid} if verified.
 */
export async function checkEmailVerificationStatus(): Promise<{
  verified: boolean;
  student: StudentUser | null;
}> {
  const current = auth.currentUser;
  if (!current) {
    return { verified: false, student: null };
  }
  const targetUid = current.uid;

  await reload(current);
  if (auth.currentUser?.uid !== targetUid) {
    return { verified: false, student: null };
  }
  if (!current.emailVerified) {
    return { verified: false, student: buildStudentUser(current) };
  }

  // Force token refresh so Firestore security rules observe email_verified == true
  await current.getIdToken(true);
  if (auth.currentUser?.uid !== targetUid) {
    return { verified: false, student: null };
  }
  const verifiedStudent = buildStudentUser(current);
  await ensureUserProfileDoc(verifiedStudent);
  return { verified: true, student: verifiedStudent };
}

export interface EmailActionVerificationResult {
  status: 'verified' | 'already-verified' | 'expired' | 'invalid' | 'error';
  email: string | null;
  message: string;
  student: StudentUser | null;
}

/**
 * Processes a Firebase verification link `oobCode` via checkActionCode + applyActionCode.
 * Never marks an account verified unless Firebase confirms it.
 */
export async function processEmailVerificationCode(
  oobCode: string
): Promise<EmailActionVerificationResult> {
  const cleanCode = oobCode.trim();
  if (!cleanCode) {
    return {
      status: 'invalid',
      email: auth.currentUser?.email ?? null,
      message: 'Missing verification code. Please use the link from your email.',
      student: null,
    };
  }

  let targetEmail: string | null = auth.currentUser?.email ?? null;

  try {
    const info = await checkActionCode(auth, cleanCode);
    if (info.data.email) {
      targetEmail = info.data.email;
    }

    await applyActionCode(auth, cleanCode);

    if (auth.currentUser) {
      await reload(auth.currentUser);
      if (auth.currentUser.emailVerified) {
        await auth.currentUser.getIdToken(true);
        const student = buildStudentUser(auth.currentUser);
        await ensureUserProfileDoc(student).catch(() => {
          // Offline or transient sync tolerance; App.tsx also ensures on auth state
        });
        return {
          status: 'verified',
          email: student.email || targetEmail,
          message: 'Your ONTIME account is ready.',
          student,
        };
      }
    }

    return {
      status: 'verified',
      email: targetEmail,
      message: 'Your ONTIME account is ready.',
      student: null,
    };
  } catch (error) {
    const classified = formatActionCodeError(error);

    if (auth.currentUser) {
      try {
        await reload(auth.currentUser);
        if (auth.currentUser.emailVerified && classified.kind === 'invalid') {
          await auth.currentUser.getIdToken(true);
          const student = buildStudentUser(auth.currentUser);
          await ensureUserProfileDoc(student).catch(() => {});
          return {
            status: 'already-verified',
            email: student.email || targetEmail,
            message: 'Your email is already verified. Your ONTIME account is ready.',
            student,
          };
        }
      } catch {
        // Fall through to standard error result
      }
    }

    return {
      status: classified.kind === 'expired' ? 'expired' : classified.kind === 'invalid' ? 'invalid' : 'error',
      email: targetEmail,
      message: classified.message,
      student: null,
    };
  }
}

export type PasswordResetCodeCheckResult =
  | { status: 'ready'; email: string | null }
  | { status: 'expired' | 'invalid' | 'error'; message: string };

/**
 * Validates a Firebase password reset `oobCode` using verifyPasswordResetCode
 * before allowing the user to submit a new password. Never logs reset codes.
 */
export async function validatePasswordResetOobCode(
  oobCode: string
): Promise<PasswordResetCodeCheckResult> {
  const cleanCode = oobCode.trim();
  if (!cleanCode) {
    return {
      status: 'invalid',
      message: 'Missing password reset code. Please use the reset link from your email.',
    };
  }

  try {
    const email = await verifyPasswordResetCode(auth, cleanCode);
    return {
      status: 'ready',
      email: email || null,
    };
  } catch (error) {
    const classified = formatActionCodeError(error, 'reset-password');
    return {
      status:
        classified.kind === 'expired'
          ? 'expired'
          : classified.kind === 'invalid'
            ? 'invalid'
            : 'error',
      message: classified.message,
    };
  }
}

/**
 * Re-validates the reset code and applies the new password with confirmPasswordReset.
 * Never logs the reset code or password.
 */
export async function completePasswordReset(
  oobCode: string,
  newPassword: string
): Promise<void> {
  const cleanCode = oobCode.trim();
  if (!cleanCode) {
    throw new Error('Missing password reset code. Please request a new reset link.');
  }
  const policyError = validateStrongPassword(newPassword);
  if (policyError) {
    throw new Error(policyError);
  }

  await verifyPasswordResetCode(auth, cleanCode);
  await confirmPasswordReset(auth, cleanCode, newPassword);
}

/**
 * Sends a Firebase password reset email targeting ONTIME's in-app /reset-password route,
 * falling back to default reset email only if the current preview domain is not yet allowlisted.
 */
export async function sendPasswordReset(email: string): Promise<void> {
  const cleanEmail = email.trim();
  const actionCodeSettings = buildPasswordResetActionCodeSettings();
  try {
    await sendPasswordResetEmail(auth, cleanEmail, actionCodeSettings);
  } catch (error) {
    const code = getFirebaseErrorCode(error);
    if (
      code === 'auth/unauthorized-continue-uri' ||
      code === 'auth/invalid-continue-uri' ||
      code === 'auth/missing-continue-uri'
    ) {
      await sendPasswordResetEmail(auth, cleanEmail);
      return;
    }
    throw error;
  }
}

let googleRedirectResultPromise: Promise<GoogleAuthOutcome> | null = null;
let googleSignInInFlight = false;

/**
 * Consumes any pending Google sign-in redirect result at most once per page session,
 * preventing duplicate authentication processing on re-mounts.
 */
export function consumeGoogleRedirectResult(): Promise<GoogleAuthOutcome> {
  if (googleRedirectResultPromise) {
    return googleRedirectResultPromise;
  }
  googleRedirectResultPromise = executeGoogleRedirectResultFlow({
    getRedirectResult: () => getRedirectResult(auth),
    getCurrentUserUid: () => auth.currentUser?.uid ?? null,
    refreshIdToken: async (user) => {
      await user.getIdToken(true);
    },
    ensureProfile: async (student) => {
      await ensureUserProfileDoc(student).catch(() => {
        // Offline or transient failure tolerance; App.tsx also ensures on verified auth state
      });
    },
  });
  return googleRedirectResultPromise;
}

/**
 * Signs in with Google via popup (`prompt: select_account`), automatically falling back
 * to `signInWithRedirect` when popups are blocked by the browser.
 */
export async function signInWithGoogle(): Promise<GoogleAuthOutcome> {
  if (googleSignInInFlight) {
    return { status: 'redirecting' };
  }
  googleSignInInFlight = true;
  try {
    return await executeGooglePopupFlow({
      signInWithPopup: () => signInWithPopup(auth, googleProvider),
      signInWithRedirect: () => signInWithRedirect(auth, googleProvider),
      getCurrentUserUid: () => auth.currentUser?.uid ?? null,
      refreshIdToken: async (user) => {
        await user.getIdToken(true);
      },
      ensureProfile: async (student) => {
        await ensureUserProfileDoc(student);
      },
    });
  } finally {
    googleSignInInFlight = false;
  }
}

export async function signOutFirebase(): Promise<void> {
  notifyAuthSessionChanged();
  if (auth.currentUser) {
    await signOut(auth);
  }
}

/**
 * Performs an authenticated fetch against protected ONTIME backend routes using
 * the active Firebase user's ID token (`Authorization: Bearer <token>`).
 * Refreshes the token once and retries if the server responds with HTTP 401,
 * strictly aborting if the active Firebase user or session epoch changed.
 */
export async function fetchWithFirebaseAuth(
  url: string,
  init: RequestInit = {}
): Promise<Response> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Please sign in to use AI study features.');
  }
  const originUid = currentUser.uid;
  const originEpoch = authSessionEpoch;

  const assertSameSession = () => {
    if (init.signal?.aborted) {
      const abortErr = new Error('Request cancelled.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    if (auth.currentUser?.uid !== originUid || authSessionEpoch !== originEpoch) {
      const sessionErr = new Error('Session changed while request was in progress.');
      sessionErr.name = 'AbortError';
      throw sessionErr;
    }
  };

  const sendWithToken = async (forceRefresh: boolean): Promise<Response> => {
    assertSameSession();
    const idToken = await currentUser.getIdToken(forceRefresh);
    assertSameSession();
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${idToken}`);
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return fetch(url, { ...init, headers });
  };

  const firstResponse = await sendWithToken(false);
  if (firstResponse.status === 401) {
    assertSameSession();
    return sendWithToken(true);
  }
  return firstResponse;
}

export async function ensureUserProfileDoc(user: StudentUser): Promise<void> {
  if (!auth.currentUser || auth.currentUser.uid !== user.uid) {
    return;
  }
  // Security rules enforce email_verified == true; never write /users/{uid} before verification
  if (!auth.currentUser.emailVerified) {
    return;
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return;
  }
  if (ensuredProfileUids.has(user.uid)) {
    return;
  }

  const existingPromise = inFlightProfileEnsure.get(user.uid);
  if (existingPromise) {
    return existingPromise;
  }

  const originEpoch = authSessionEpoch;
  const path = `users/${user.uid}`;
  const isStillActiveSession = () =>
    authSessionEpoch === originEpoch &&
    auth.currentUser?.uid === user.uid &&
    Boolean(auth.currentUser?.emailVerified);

  let run!: Promise<void>;
  run = (async () => {
    try {
      await auth.currentUser?.getIdToken();
      if (!isStillActiveSession()) return;

      const userRef = doc(db, 'users', user.uid);
      const existingSnap = await getDocFromServer(userRef);
      if (!isStillActiveSession()) return;

      const cleanName = user.name.trim().slice(0, NAME_MAX_LENGTH) || 'Student';
      const cleanEmail = (auth.currentUser?.email || user.email || '')
        .trim()
        .slice(0, AUTH_EMAIL_MAX_LENGTH);

      if (existingSnap.exists()) {
        await updateDoc(userRef, {
          name: cleanName,
          email: cleanEmail,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(userRef, {
          uid: user.uid,
          name: cleanName,
          email: cleanEmail,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      if (isStillActiveSession()) {
        ensuredProfileUids.add(user.uid);
      }
    } catch (error) {
      if (!isStillActiveSession()) return;
      handleFirestoreError(error, OperationType.WRITE, path, user.uid);
    } finally {
      if (inFlightProfileEnsure.get(user.uid) === run) {
        inFlightProfileEnsure.delete(user.uid);
      }
    }
  })();

  inFlightProfileEnsure.set(user.uid, run);
  return run;
}

function toIsoString(val: unknown): string {
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  if (typeof val === 'string') {
    return val;
  }
  return new Date().toISOString();
}

export function subscribeUserAssignments(
  userId: string,
  onData: (assignments: Assignment[]) => void,
  onError: (err: Error) => void
): () => void {
  const path = `users/${userId}/assignments`;
  try {
    assertVerifiedCurrentUser(userId);
  } catch (err) {
    onError(err instanceof Error ? err : new Error(String(err)));
    return () => {};
  }

  const originEpoch = authSessionEpoch;
  let active = true;
  const isListenerCurrent = () =>
    active &&
    authSessionEpoch === originEpoch &&
    auth.currentUser?.uid === userId &&
    Boolean(auth.currentUser?.emailVerified);

  const q = query(
    collection(db, path),
    where('userId', '==', userId),
    limit(100)
  );

  const unsubscribe = onSnapshot(
    q,
    (snapshot) => {
      if (!isListenerCurrent()) return;
      const items: Assignment[] = snapshot.docs
        .map((d) => {
          const data = d.data();
          const docUserId = typeof data.userId === 'string' ? data.userId : userId;
          if (docUserId !== userId) return null;
          return {
            id: String(data.id ?? d.id),
            userId: docUserId,
            subject: String(data.subject ?? ''),
            title: String(data.title ?? ''),
            description: String(data.description ?? ''),
            dueDate: String(data.dueDate ?? ''),
            priority: (['low', 'medium', 'high'].includes(String(data.priority))
              ? data.priority
              : 'medium') as Priority,
            completed: Boolean(data.completed),
            createdAt: toIsoString(data.createdAt),
            updatedAt: toIsoString(data.updatedAt),
          };
        })
        .filter((item): item is Assignment => item !== null);
      onData(items);
    },
    (error) => {
      if (!isListenerCurrent()) return;
      try {
        handleFirestoreError(error, OperationType.LIST, path, userId);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );

  return () => {
    active = false;
    unsubscribe();
  };
}

export async function saveAssignmentToFirestore(
  assignment: Assignment,
  isNew: boolean
): Promise<void> {
  const path = `users/${assignment.userId}/assignments/${assignment.id}`;
  const docRef = doc(db, `users/${assignment.userId}/assignments`, assignment.id);

  // Enforce blueprint volumetric and enum constraints prior to write
  const allowedPriority: Priority = ['low', 'medium', 'high'].includes(
    assignment.priority
  )
    ? assignment.priority
    : 'medium';
  const sanitized = {
    subject: assignment.subject.trim().slice(0, SUBJECT_MAX_LENGTH),
    title: assignment.title.trim().slice(0, TITLE_MAX_LENGTH),
    description: assignment.description.trim().slice(0, DESCRIPTION_MAX_LENGTH),
    dueDate: assignment.dueDate.trim().slice(0, DUE_DATE_MAX_LENGTH),
    priority: allowedPriority,
    completed: Boolean(assignment.completed),
  };

  try {
    const currentUser = assertVerifiedCurrentUser(assignment.userId);
    if (!isValidFirestoreId(assignment.id)) {
      throw new Error('Invalid assignment identifier.');
    }
    if (!sanitized.subject) {
      throw new Error('Assignment subject cannot be empty.');
    }
    if (!sanitized.title) {
      throw new Error('Assignment title cannot be empty.');
    }
    if (!isValidIsoDueDate(sanitized.dueDate)) {
      throw new Error('Assignment due date must use YYYY-MM-DD or ISO date-time format.');
    }

    if (isNew) {
      await ensureUserProfileDoc(buildStudentUser(currentUser));
      try {
        await setDoc(docRef, {
          id: assignment.id,
          userId: assignment.userId,
          ...sanitized,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (createErr) {
        const code = getFirebaseErrorCode(createErr);
        if (code === 'already-exists' || code === 'permission-denied') {
          const serverSnap = await getDocFromServer(docRef);
          if (serverSnap.exists()) {
            await updateDoc(docRef, {
              ...sanitized,
              updatedAt: serverTimestamp(),
            });
            return;
          }
        }
        throw createErr;
      }
    } else {
      try {
        await updateDoc(docRef, {
          ...sanitized,
          updatedAt: serverTimestamp(),
        });
      } catch (updateErr) {
        if (getFirebaseErrorCode(updateErr) === 'not-found') {
          const serverSnap = await getDocFromServer(docRef);
          if (!serverSnap.exists()) {
            await ensureUserProfileDoc(buildStudentUser(currentUser));
            await setDoc(docRef, {
              id: assignment.id,
              userId: assignment.userId,
              ...sanitized,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            return;
          }
        }
        throw updateErr;
      }
    }
  } catch (error) {
    handleFirestoreError(
      error,
      isNew ? OperationType.CREATE : OperationType.UPDATE,
      path
    );
  }
}

export async function toggleAssignmentInFirestore(
  userId: string,
  assignmentId: string,
  completed: boolean
): Promise<void> {
  const path = `users/${userId}/assignments/${assignmentId}`;
  const docRef = doc(db, `users/${userId}/assignments`, assignmentId);
  try {
    assertVerifiedCurrentUser(userId);
    if (!isValidFirestoreId(assignmentId)) {
      throw new Error('Invalid assignment identifier.');
    }
    await updateDoc(docRef, {
      completed: Boolean(completed),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteAssignmentFromFirestore(
  userId: string,
  assignmentId: string
): Promise<void> {
  const path = `users/${userId}/assignments/${assignmentId}`;
  const docRef = doc(db, `users/${userId}/assignments`, assignmentId);
  try {
    assertVerifiedCurrentUser(userId);
    if (!isValidFirestoreId(assignmentId)) {
      throw new Error('Invalid assignment identifier.');
    }
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/* -------------------------------------------------------------------------- */
/*  Lightweight Personal To-Do Checklist (independent of Assignments)         */
/* -------------------------------------------------------------------------- */

export function subscribeUserTodos(
  userId: string,
  onData: (todos: TodoItem[]) => void,
  onError: (err: Error) => void
): () => void {
  const path = `users/${userId}/todos`;
  try {
    assertVerifiedCurrentUser(userId);
  } catch (err) {
    onError(err instanceof Error ? err : new Error(String(err)));
    return () => {};
  }

  const originEpoch = authSessionEpoch;
  let active = true;
  const isListenerCurrent = () =>
    active &&
    authSessionEpoch === originEpoch &&
    auth.currentUser?.uid === userId &&
    Boolean(auth.currentUser?.emailVerified);

  const q = query(
    collection(db, path),
    where('userId', '==', userId),
    limit(200)
  );

  const unsubscribe = onSnapshot(
    q,
    (snapshot) => {
      if (!isListenerCurrent()) return;
      const items: TodoItem[] = snapshot.docs
        .map((d) => {
          const data = d.data();
          const docUserId = typeof data.userId === 'string' ? data.userId : userId;
          if (docUserId !== userId) return null;
          return {
            id: String(data.id ?? d.id),
            userId: docUserId,
            text: String(data.text ?? ''),
            completed: Boolean(data.completed),
            createdAt: toIsoString(data.createdAt),
            updatedAt: toIsoString(data.updatedAt),
          };
        })
        .filter((item): item is TodoItem => item !== null);
      onData(items);
    },
    (error) => {
      if (!isListenerCurrent()) return;
      try {
        handleFirestoreError(error, OperationType.LIST, path, userId);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );

  return () => {
    active = false;
    unsubscribe();
  };
}

export async function saveTodoToFirestore(
  todo: TodoItem,
  isNew: boolean
): Promise<void> {
  const path = `users/${todo.userId}/todos/${todo.id}`;
  const docRef = doc(db, `users/${todo.userId}/todos`, todo.id);
  const cleanText = todo.text.trim().slice(0, TODO_TEXT_MAX_LENGTH);

  try {
    const currentUser = assertVerifiedCurrentUser(todo.userId);
    if (!isValidFirestoreId(todo.id)) {
      throw new Error('Invalid to-do identifier.');
    }
    if (!cleanText) {
      throw new Error('To-do text cannot be empty.');
    }

    if (isNew) {
      await ensureUserProfileDoc(buildStudentUser(currentUser));
      try {
        await setDoc(docRef, {
          id: todo.id,
          userId: todo.userId,
          text: cleanText,
          completed: Boolean(todo.completed),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (createErr) {
        const code = getFirebaseErrorCode(createErr);
        if (code === 'already-exists' || code === 'permission-denied') {
          const serverSnap = await getDocFromServer(docRef);
          if (serverSnap.exists()) {
            await updateDoc(docRef, {
              text: cleanText,
              completed: Boolean(todo.completed),
              updatedAt: serverTimestamp(),
            });
            return;
          }
        }
        throw createErr;
      }
    } else {
      try {
        await updateDoc(docRef, {
          text: cleanText,
          completed: Boolean(todo.completed),
          updatedAt: serverTimestamp(),
        });
      } catch (updateErr) {
        if (getFirebaseErrorCode(updateErr) === 'not-found') {
          const serverSnap = await getDocFromServer(docRef);
          if (!serverSnap.exists()) {
            await ensureUserProfileDoc(buildStudentUser(currentUser));
            await setDoc(docRef, {
              id: todo.id,
              userId: todo.userId,
              text: cleanText,
              completed: Boolean(todo.completed),
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            return;
          }
        }
        throw updateErr;
      }
    }
  } catch (error) {
    handleFirestoreError(
      error,
      isNew ? OperationType.CREATE : OperationType.UPDATE,
      path
    );
  }
}

export async function toggleTodoInFirestore(
  userId: string,
  todoId: string,
  completed: boolean
): Promise<void> {
  const path = `users/${userId}/todos/${todoId}`;
  const docRef = doc(db, `users/${userId}/todos`, todoId);
  try {
    assertVerifiedCurrentUser(userId);
    if (!isValidFirestoreId(todoId)) {
      throw new Error('Invalid to-do identifier.');
    }
    await updateDoc(docRef, {
      completed: Boolean(completed),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteTodoFromFirestore(
  userId: string,
  todoId: string
): Promise<void> {
  const path = `users/${userId}/todos/${todoId}`;
  const docRef = doc(db, `users/${userId}/todos`, todoId);
  try {
    assertVerifiedCurrentUser(userId);
    if (!isValidFirestoreId(todoId)) {
      throw new Error('Invalid to-do identifier.');
    }
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/* -------------------------------------------------------------------------- */
/*  Pomodoro Focus Statistics (persisted per student in Firestore)            */
/* -------------------------------------------------------------------------- */

export interface PersistedPomodoroStats {
  completedSessions: number;
  totalFocusMinutes: number;
  lastSessionDate: string;
}

export function subscribePomodoroStats(
  userId: string,
  onData: (stats: PersistedPomodoroStats | null) => void,
  onError: (err: Error) => void
): () => void {
  const path = `users/${userId}/pomodoro/stats`;
  try {
    assertVerifiedCurrentUser(userId);
  } catch (err) {
    onError(err instanceof Error ? err : new Error(String(err)));
    return () => {};
  }

  const originEpoch = authSessionEpoch;
  let active = true;
  const isListenerCurrent = () =>
    active &&
    authSessionEpoch === originEpoch &&
    auth.currentUser?.uid === userId &&
    Boolean(auth.currentUser?.emailVerified);

  const docRef = doc(db, `users/${userId}/pomodoro`, 'stats');

  const unsubscribe = onSnapshot(
    docRef,
    (snapshot) => {
      if (!isListenerCurrent()) return;
      if (!snapshot.exists()) {
        onData(null);
        return;
      }
      const data = snapshot.data();
      if (typeof data.userId === 'string' && data.userId !== userId) {
        return;
      }
      onData({
        completedSessions: Math.max(0, Math.floor(Number(data.completedSessions) || 0)),
        totalFocusMinutes: Math.max(0, Math.floor(Number(data.totalFocusMinutes) || 0)),
        lastSessionDate: String(data.lastSessionDate ?? ''),
      });
    },
    (error) => {
      if (!isListenerCurrent()) return;
      try {
        handleFirestoreError(error, OperationType.GET, path, userId);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );

  return () => {
    active = false;
    unsubscribe();
  };
}

export async function savePomodoroStatsToFirestore(
  userId: string,
  stats: PersistedPomodoroStats
): Promise<void> {
  const path = `users/${userId}/pomodoro/stats`;
  const docRef = doc(db, `users/${userId}/pomodoro`, 'stats');

  const completedSessions = Math.min(
    100000,
    Math.max(0, Math.floor(Number(stats.completedSessions) || 0))
  );
  const rawMinutes = Math.min(
    1000000,
    Math.max(0, Math.floor(Number(stats.totalFocusMinutes) || 0))
  );
  const totalFocusMinutes =
    completedSessions === 0
      ? 0
      : Math.min(completedSessions * 180, Math.max(completedSessions, rawMinutes));
  const rawDate = String(stats.lastSessionDate ?? '').trim().slice(0, 20);
  const lastSessionDate = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(
    rawDate
  )
    ? rawDate
    : '';

  const sanitized = {
    completedSessions,
    totalFocusMinutes,
    lastSessionDate,
  };

  try {
    const currentUser = assertVerifiedCurrentUser(userId);
    await ensureUserProfileDoc(buildStudentUser(currentUser));

    await runTransaction(db, async (transaction) => {
      const existingSnap = await transaction.get(docRef);
      if (existingSnap.exists()) {
        const existingData = existingSnap.data();
        const serverSessions = Math.min(
          100000,
          Math.max(0, Math.floor(Number(existingData.completedSessions) || 0))
        );
        const serverMinutes = Math.min(
          1000000,
          Math.max(0, Math.floor(Number(existingData.totalFocusMinutes) || 0))
        );
        const serverDateRaw = String(existingData.lastSessionDate ?? '').trim();
        const serverDate = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(
          serverDateRaw
        )
          ? serverDateRaw
          : '';

        const rawMergedSessions = Math.max(sanitized.completedSessions, serverSessions);
        const mergedMinutes =
          rawMergedSessions === 0 && serverMinutes === 0
            ? 0
            : Math.min(
                1000000,
                Math.max(serverMinutes, sanitized.totalFocusMinutes, rawMergedSessions)
              );
        const mergedSessions = Math.min(
          100000,
          Math.max(
            rawMergedSessions,
            mergedMinutes > 0 ? Math.ceil(mergedMinutes / 180) : 0
          )
        );
        const mergedDate =
          sanitized.lastSessionDate && (!serverDate || sanitized.lastSessionDate >= serverDate)
            ? sanitized.lastSessionDate
            : serverDate;

        transaction.update(docRef, {
          completedSessions: mergedSessions,
          totalFocusMinutes: mergedMinutes,
          lastSessionDate: mergedDate,
          updatedAt: serverTimestamp(),
        });
      } else {
        transaction.set(docRef, {
          userId,
          ...sanitized,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

/* -------------------------------------------------------------------------- */
/*  Weekly Study Plan (persisted per student in Firestore)                    */
/* -------------------------------------------------------------------------- */

export function isLegacyStudyPlanExceedingLimits(plan: StudyPlanResponse): boolean {
  if (!plan || !Array.isArray(plan.days)) return false;
  if (plan.days.length > STUDY_PLAN_MAX_DAYS) return true;
  return plan.days.some(
    (d) => Array.isArray(d?.tasks) && d.tasks.length > STUDY_PLAN_MAX_TASKS_PER_DAY
  );
}

export function sanitizeStudyPlanForFirestore(
  plan: StudyPlanResponse
): StudyPlanResponse {
  return {
    summary: String(plan.summary ?? '').trim().slice(0, 1000),
    days: (Array.isArray(plan.days) ? plan.days : [])
      .slice(0, STUDY_PLAN_MAX_DAYS)
      .map((d, idx) => ({
        day: String(d?.day ?? '').trim().slice(0, 40) || `Day ${idx + 1}`,
        dateLabel: String(d?.dateLabel ?? '').trim().slice(0, 60),
        focus: String(d?.focus ?? '').trim().slice(0, 200),
        tasks: (Array.isArray(d?.tasks) ? d.tasks : [])
          .slice(0, STUDY_PLAN_MAX_TASKS_PER_DAY)
          .map((t) => ({
            assignmentTitle:
              String(t?.assignmentTitle ?? '').trim().slice(0, 120) ||
              'Study focus block',
            subject: String(t?.subject ?? '').trim().slice(0, 80) || 'General',
            duration: String(t?.duration ?? '').trim().slice(0, 40) || '30 min',
            tip: String(t?.tip ?? '').trim().slice(0, 300),
          })),
      })),
  };
}

export interface StudyPlanServerMeta {
  serverVersion: string | null;
  serverExists: boolean;
  hasPendingWrites: boolean;
}

export function subscribeStudyPlan(
  userId: string,
  onData: (plan: StudyPlanResponse | null, meta?: StudyPlanServerMeta) => void,
  onError: (err: Error) => void
): () => void {
  const path = `users/${userId}/studyPlans/current`;
  try {
    assertVerifiedCurrentUser(userId);
  } catch (err) {
    onError(err instanceof Error ? err : new Error(String(err)));
    return () => {};
  }

  const originEpoch = authSessionEpoch;
  let active = true;
  const isListenerCurrent = () =>
    active &&
    authSessionEpoch === originEpoch &&
    auth.currentUser?.uid === userId &&
    Boolean(auth.currentUser?.emailVerified);

  const docRef = doc(db, `users/${userId}/studyPlans`, 'current');

  const unsubscribe = onSnapshot(
    docRef,
    (snapshot) => {
      if (!isListenerCurrent()) return;
      const hasPendingWrites = Boolean(snapshot.metadata?.hasPendingWrites);
      if (!snapshot.exists()) {
        onData(null, {
          serverVersion: null,
          serverExists: false,
          hasPendingWrites,
        });
        return;
      }
      // Preserve existing legacy plans on read without truncation
      const data = snapshot.data();
      if (typeof data.userId === 'string' && data.userId !== userId) {
        return;
      }
      const extractedVersion = hasPendingWrites
        ? { token: null }
        : extractServerVersion(data.updatedAt);
      onData(
        {
          summary: String(data.summary ?? ''),
          days: Array.isArray(data.days) ? data.days : [],
        },
        {
          serverVersion: extractedVersion.token,
          serverExists: true,
          hasPendingWrites,
        }
      );
    },
    (error) => {
      if (!isListenerCurrent()) return;
      try {
        handleFirestoreError(error, OperationType.GET, path, userId);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );

  return () => {
    active = false;
    unsubscribe();
  };
}

export interface StudyPlanSaveConcurrencyOptions {
  baseServerVersion?: string | null;
  basePlanExists?: boolean;
  allowLegacyTimestampOverwrite?: boolean;
  expectedLegacyServerPlan?: StudyPlanResponse | null;
}

export async function saveStudyPlanToFirestore(
  userId: string,
  plan: StudyPlanResponse,
  concurrency?: StudyPlanSaveConcurrencyOptions | string
): Promise<{ status: 'saved' | 'unchanged'; serverVersion: string | null }> {
  const path = `users/${userId}/studyPlans/current`;
  const docRef = doc(db, `users/${userId}/studyPlans`, 'current');
  const options: StudyPlanSaveConcurrencyOptions =
    typeof concurrency === 'object' && concurrency !== null
      ? concurrency
      : {};

  try {
    const currentUser = assertVerifiedCurrentUser(userId);
    if (isLegacyStudyPlanExceedingLimits(plan)) {
      throw new Error(
        'This saved study plan uses an older layout (more than 7 days or 2 study blocks per day). Your saved tasks remain intact locally—tap "Plan my week" to sync an updated 7-day plan.'
      );
    }

    const sanitized = sanitizeStudyPlanForFirestore(plan);
    await ensureUserProfileDoc(buildStudentUser(currentUser));

    return await runTransaction(db, async (transaction) => {
      // Always re-read and re-evaluate against the authoritative server timestamp on every retry
      const existingSnap = await transaction.get(docRef);
      const serverExists = existingSnap.exists();
      const existingData = serverExists ? existingSnap.data() : undefined;
      const serverPlan: StudyPlanResponse | null = existingData
        ? {
            summary: String(existingData.summary ?? ''),
            days: Array.isArray(existingData.days) ? existingData.days : [],
          }
        : null;

      const decision = evaluateStudyPlanWrite({
        serverExists,
        serverUpdatedAt: existingData?.updatedAt,
        serverPlan,
        incomingPlan: sanitized,
        baseServerVersion: options.baseServerVersion,
        basePlanExists: options.basePlanExists,
        allowLegacyTimestampOverwrite: options.allowLegacyTimestampOverwrite,
        expectedLegacyServerPlan: options.expectedLegacyServerPlan,
      });

      if (decision.action === 'conflict') {
        throw new StudyPlanConflictError(decision);
      }

      if (decision.action === 'unchanged') {
        return {
          status: 'unchanged' as const,
          serverVersion: decision.serverVersion,
        };
      }

      if (decision.action === 'update') {
        transaction.update(docRef, {
          summary: sanitized.summary,
          days: sanitized.days,
          updatedAt: serverTimestamp(),
        });
      } else {
        transaction.set(docRef, {
          userId,
          summary: sanitized.summary,
          days: sanitized.days,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      return {
        status: 'saved' as const,
        serverVersion: null,
      };
    });
  } catch (error) {
    if (isStudyPlanConflictError(error)) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
