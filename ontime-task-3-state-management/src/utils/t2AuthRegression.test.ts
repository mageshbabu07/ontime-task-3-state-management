import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildPasswordResetActionCodeSettings,
  evaluatePasswordPolicy,
  executeGooglePopupFlow,
  executeGoogleRedirectResultFlow,
  formatActionCodeError,
  formatFirebaseAuthError,
  parseEmailActionParams,
  RESET_PASSWORD_PATH,
  validatePasswordConfirmation,
  validateStrongPassword,
  type FirebaseUserLike,
} from './auth';
import { validateAuthForm, validateResetPasswordForm } from './assignments';

/* -------------------------------------------------------------------------- */
/*  1. Google Authentication & Redirect-Result Handling                       */
/* -------------------------------------------------------------------------- */

test('T2: GoogleAuthProvider is configured with prompt=select_account and testConnection denied probe is removed', () => {
  const firebaseSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/firebase.ts'),
    'utf8'
  );
  assert.match(
    firebaseSource,
    /googleProvider\.setCustomParameters\(\s*\{\s*prompt:\s*['"]select_account['"]\s*\}\s*\)/
  );
  assert.equal(firebaseSource.includes("doc(db, 'test', 'connection')"), false);
  assert.match(firebaseSource, /signInWithRedirect/);
  assert.match(firebaseSource, /getRedirectResult/);
});

test('T2: Google popup flow handles verified login, unverified gate, cancellation, and auth/popup-blocked redirect fallback', async () => {
  const verifiedUser: FirebaseUserLike = {
    uid: 'google_uid_1',
    displayName: 'Alex Rivera',
    email: 'alex@campus.edu',
    emailVerified: true,
    providerData: [{ providerId: 'google.com' }],
  };

  let ensuredCount = 0;
  let redirectCount = 0;
  const okOutcome = await executeGooglePopupFlow({
    signInWithPopup: async () => ({ user: verifiedUser }),
    signInWithRedirect: async () => {
      redirectCount += 1;
    },
    getCurrentUserUid: () => verifiedUser.uid,
    refreshIdToken: async () => {},
    ensureProfile: async () => {
      ensuredCount += 1;
    },
  });
  assert.equal(okOutcome.status, 'authenticated');
  if (okOutcome.status === 'authenticated') {
    assert.equal(okOutcome.student.uid, 'google_uid_1');
    assert.equal(okOutcome.student.authProvider, 'google');
  }
  assert.equal(ensuredCount, 1);
  assert.equal(redirectCount, 0);

  // Popup blocked triggers signInWithRedirect fallback cleanly
  const blockedOutcome = await executeGooglePopupFlow({
    signInWithPopup: async () => {
      const err = new Error('Popup blocked');
      (err as { code?: string }).code = 'auth/popup-blocked';
      throw err;
    },
    signInWithRedirect: async () => {
      redirectCount += 1;
    },
    getCurrentUserUid: () => null,
    refreshIdToken: async () => {},
    ensureProfile: async () => {},
  });
  assert.deepEqual(blockedOutcome, { status: 'redirecting' });
  assert.equal(redirectCount, 1);

  // Popup closed by user yields cancelled state without throwing
  const cancelOutcome = await executeGooglePopupFlow({
    signInWithPopup: async () => {
      const err = new Error('Closed');
      (err as { code?: string }).code = 'auth/popup-closed-by-user';
      throw err;
    },
    signInWithRedirect: async () => {},
    getCurrentUserUid: () => null,
    refreshIdToken: async () => {},
    ensureProfile: async () => {},
  });
  assert.equal(cancelOutcome.status, 'cancelled');
  if (cancelOutcome.status === 'cancelled') {
    assert.match(cancelOutcome.message, /cancelled/i);
  }

  // Unverified user never triggers ensureProfile
  let unverifiedEnsureCalls = 0;
  const unverifiedOutcome = await executeGooglePopupFlow({
    signInWithPopup: async () => ({
      user: { ...verifiedUser, uid: 'unverified_g', emailVerified: false },
    }),
    signInWithRedirect: async () => {},
    getCurrentUserUid: () => 'unverified_g',
    refreshIdToken: async () => {},
    ensureProfile: async () => {
      unverifiedEnsureCalls += 1;
    },
  });
  assert.equal(unverifiedOutcome.status, 'unverified');
  assert.equal(unverifiedEnsureCalls, 0);
});

test('T2: Google redirect-result handler enforces UID consistency, email verification gate, cancellation safety, and single-flight deduplication', async () => {
  const fbUser: FirebaseUserLike = {
    uid: 'redirect_uid_1',
    displayName: 'Sam Lee',
    email: 'sam.lee@campus.edu',
    emailVerified: true,
    providerData: [{ providerId: 'google.com' }],
  };

  let ensured = 0;
  const success = await executeGoogleRedirectResultFlow({
    getRedirectResult: async () => ({ user: fbUser }),
    getCurrentUserUid: () => 'redirect_uid_1',
    refreshIdToken: async () => {},
    ensureProfile: async () => {
      ensured += 1;
    },
  });
  assert.equal(success.status, 'authenticated');
  assert.equal(ensured, 1);

  // UID race mismatch rejects stale user cleanly
  const mismatch = await executeGoogleRedirectResultFlow({
    getRedirectResult: async () => ({ user: fbUser }),
    getCurrentUserUid: () => 'other_uid_99',
    refreshIdToken: async () => {},
    ensureProfile: async () => {},
  });
  assert.equal(mismatch.status, 'error');
  if (mismatch.status === 'error') {
    assert.match(mismatch.message, /session changed/i);
  }

  // No pending redirect returns none
  const empty = await executeGoogleRedirectResultFlow({
    getRedirectResult: async () => null,
    getCurrentUserUid: () => null,
    refreshIdToken: async () => {},
    ensureProfile: async () => {},
  });
  assert.deepEqual(empty, { status: 'none' });

  // Account-exists-with-different-credential returns clear sanitized error
  const conflict = await executeGoogleRedirectResultFlow({
    getRedirectResult: async () => {
      const err = new Error('Firebase: Error (auth/account-exists-with-different-credential).');
      (err as { code?: string }).code = 'auth/account-exists-with-different-credential';
      throw err;
    },
    getCurrentUserUid: () => null,
    refreshIdToken: async () => {},
    ensureProfile: async () => {},
  });
  assert.equal(conflict.status, 'error');
  if (conflict.status === 'error') {
    assert.match(conflict.message, /different sign-in method/i);
    assert.equal(conflict.message.includes('auth/'), false);
  }

  // Verify firebase.ts exposes single-flight deduplication for consumeGoogleRedirectResult
  const firebaseSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/firebase.ts'),
    'utf8'
  );
  assert.match(firebaseSource, /googleRedirectResultPromise/);
  assert.match(firebaseSource, /googleSignInInFlight/);
});

/* -------------------------------------------------------------------------- */
/*  2. Password Reset Route, Validation & Code Protection                     */
/* -------------------------------------------------------------------------- */

test('T2: Password reset routing supports mode=resetPassword and /reset-password while preserving verify-email behavior', () => {
  const settings = buildPasswordResetActionCodeSettings('https://ontime.campus.edu/');
  assert.equal(settings.url, `https://ontime.campus.edu${RESET_PASSWORD_PATH}`);
  assert.equal(settings.handleCodeInApp, true);

  const byMode = parseEmailActionParams(
    '/',
    '?mode=resetPassword&oobCode=RESET_SECRET_123&continueUrl=%2Flogin',
    'https://ontime.campus.edu'
  );
  assert.equal(byMode.isResetPasswordRoute, true);
  assert.equal(byMode.isVerifyRoute, false);
  assert.equal(byMode.oobCode, 'RESET_SECRET_123');
  assert.equal(byMode.continueUrl, '/login');

  const byPath = parseEmailActionParams('/reset-password', '?oobCode=PATH_RESET_99');
  assert.equal(byPath.isResetPasswordRoute, true);
  assert.equal(byPath.isVerifyRoute, false);
  assert.equal(byPath.oobCode, 'PATH_RESET_99');

  const resetErr = validateResetPasswordForm({
    password: 'weak',
    confirmPassword: 'other',
  });
  assert.match(resetErr.password || '', /at least 8 characters/i);
  assert.equal(resetErr.confirmPassword, 'Passwords do not match.');

  assert.deepEqual(
    validateResetPasswordForm({
      password: 'NewStudy2026!Pass',
      confirmPassword: 'NewStudy2026!Pass',
    }),
    {}
  );

  // Ensure firebase.ts and ResetPasswordPage never log reset oobCode or password
  const firebaseSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/firebase.ts'),
    'utf8'
  );
  const resetPageSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/ResetPasswordPage.tsx'),
    'utf8'
  );
  assert.match(firebaseSource, /verifyPasswordResetCode\(auth,\s*cleanCode\)/);
  assert.match(firebaseSource, /confirmPasswordReset\(auth,\s*cleanCode,\s*newPassword\)/);
  assert.equal(/console\.(log|info|warn|error)\([^)]*oobCode/i.test(firebaseSource), false);
  assert.equal(/console\.(log|info|warn|error)\([^)]*oobCode/i.test(resetPageSource), false);
});

/* -------------------------------------------------------------------------- */
/*  3. Authentication Error Mapping & Non-Enumeration                         */
/* -------------------------------------------------------------------------- */

test('T2: formatFirebaseAuthError & formatActionCodeError handle all required auth codes safely without leaks', () => {
  const cases: Array<{
    code: string;
    context?: Parameters<typeof formatFirebaseAuthError>[1];
    pattern: RegExp;
  }> = [
    {
      code: 'auth/account-exists-with-different-credential',
      pattern: /different sign-in method/i,
    },
    {
      code: 'auth/unauthorized-domain',
      pattern: /not authorized/i,
    },
    {
      code: 'auth/app-check-token-error',
      pattern: /security verification/i,
    },
    {
      code: 'auth/missing-email',
      pattern: /enter your email address/i,
    },
    {
      code: 'auth/popup-blocked',
      pattern: /popup was blocked/i,
    },
    {
      code: 'auth/popup-closed-by-user',
      pattern: /cancelled before completing/i,
    },
    {
      code: 'auth/user-not-found',
      context: 'reset-password',
      pattern: /if an account matches that email/i,
    },
    {
      code: 'auth/user-not-found',
      context: 'login',
      pattern: /^Invalid email or password\.$/,
    },
  ];

  for (const item of cases) {
    const formatted = formatFirebaseAuthError({ code: item.code }, item.context);
    assert.match(formatted, item.pattern);
    assert.equal(formatted.includes('auth/'), false);
    assert.equal(formatted.includes('FirebaseError'), false);
  }

  const resetExpired = formatActionCodeError(
    { code: 'auth/expired-action-code' },
    'reset-password'
  );
  assert.equal(resetExpired.kind, 'expired');
  assert.match(resetExpired.message, /password reset link has expired/i);

  const resetInvalid = formatActionCodeError(
    { code: 'auth/invalid-action-code' },
    'reset-password'
  );
  assert.equal(resetInvalid.kind, 'invalid');
  assert.match(resetInvalid.message, /password reset link is invalid/i);
});

/* -------------------------------------------------------------------------- */
/*  4. Password Policy & Strength Evaluation                                  */
/* -------------------------------------------------------------------------- */

test('T2: Client password policy validates length, character classes, confirmation, and accessible strength scores', () => {
  const empty = evaluatePasswordPolicy('');
  assert.equal(empty.valid, false);
  assert.equal(empty.strengthScore, 0);
  assert.equal(empty.strengthLabel, 'Empty');

  const short = evaluatePasswordPolicy('Ab1!');
  assert.equal(short.valid, false);
  assert.equal(short.checks.minLength, false);
  assert.equal(short.strengthLabel, 'Weak');

  const fair = evaluatePasswordPolicy('Study2026');
  assert.equal(fair.valid, false);
  assert.equal(fair.checks.hasSpecial, false);
  assert.equal(fair.strengthScore, 2);
  assert.equal(fair.strengthLabel, 'Fair');

  const good = evaluatePasswordPolicy('Study202!');
  assert.equal(good.valid, true);
  assert.equal(good.strengthScore, 3);
  assert.equal(good.strengthLabel, 'Good');

  const strong = evaluatePasswordPolicy('Study2026!Strong');
  assert.equal(strong.valid, true);
  assert.equal(strong.strengthScore, 4);
  assert.equal(strong.strengthLabel, 'Strong');

  assert.match(validateStrongPassword('x'.repeat(129)) || '', /128 characters or less/i);
  assert.equal(validatePasswordConfirmation('Study2026!', ''), 'Please confirm your password.');
  assert.equal(validatePasswordConfirmation('Study2026!', 'Study2026?'), 'Passwords do not match.');
  assert.equal(validatePasswordConfirmation('Study2026!', 'Study2026!'), undefined);

  const signupMismatch = validateAuthForm('signup', {
    name: 'Jordan Kim',
    email: 'jordan@campus.edu',
    password: 'Study2026!Strong',
    confirmPassword: 'Mismatch2026!Strong',
  });
  assert.equal(signupMismatch.confirmPassword, 'Passwords do not match.');
});

/* -------------------------------------------------------------------------- */
/*  5. Mobile Auth UI Touch Targets (>= 44px) & Accessibility                 */
/* -------------------------------------------------------------------------- */

test('T2: Auth UI components enforce >=44px touch targets, accessible password strength meter, and keyboard focus styles', () => {
  const authScreenSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/AuthScreen.tsx'),
    'utf8'
  );
  const resetPageSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/ResetPasswordPage.tsx'),
    'utf8'
  );
  const verifyPageSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/EmailVerificationPage.tsx'),
    'utf8'
  );
  const meterSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/PasswordStrengthIndicator.tsx'),
    'utf8'
  );

  // All interactive inputs and buttons in AuthScreen use >=44px touch targets (excluding decorative logos)
  const authMin44Matches = authScreenSource.match(/min-h-\[44px\]/g) ?? [];
  assert.ok(authMin44Matches.length >= 16);
  assert.equal(/<(?:input|button)\b[^>]*className=\{?`?[^}]*\bh-(?:8|9)\b/.test(authScreenSource), false);
  assert.match(authScreenSource, /id="reg-confirm-password"/);
  assert.match(authScreenSource, /PasswordStrengthIndicator/);

  assert.match(resetPageSource, /min-h-\[44px\]/);
  assert.match(resetPageSource, /id="reset-new-password"/);
  assert.match(resetPageSource, /id="reset-confirm-password"/);
  assert.match(resetPageSource, /PasswordStrengthIndicator/);

  assert.match(verifyPageSource, /min-h-\[44px\]/);

  // Accessible progressbar + live text indicator
  assert.match(meterSource, /role="progressbar"/);
  assert.match(meterSource, /aria-valuetext=/);
  assert.match(meterSource, /aria-live="polite"/);
});
