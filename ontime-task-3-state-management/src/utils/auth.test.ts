import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVerificationActionCodeSettings,
  canAccessDashboard,
  formatActionCodeError,
  formatFirebaseAuthError,
  parseEmailActionParams,
  toStudentUser,
  validateEmailAddress,
} from './auth';

test('toStudentUser maps Firebase password and Google users cleanly', () => {
  const passwordUser = toStudentUser({
    uid: 'uid_pw_1',
    displayName: 'Jordan Kim',
    email: 'jordan@campus.edu',
    emailVerified: true,
    providerData: [{ providerId: 'password' }],
  });
  assert.deepEqual(passwordUser, {
    uid: 'uid_pw_1',
    name: 'Jordan Kim',
    email: 'jordan@campus.edu',
    emailVerified: true,
    authProvider: 'password',
  });

  const googleUser = toStudentUser({
    uid: 'uid_g_1',
    displayName: null,
    email: 'alex.rivera@gmail.com',
    emailVerified: true,
    providerData: [{ providerId: 'google.com' }],
  });
  assert.equal(googleUser.name, 'alex.rivera');
  assert.equal(googleUser.authProvider, 'google');
});

test('canAccessDashboard strictly enforces Firebase emailVerified', () => {
  assert.equal(canAccessDashboard(null), false);
  assert.equal(canAccessDashboard(undefined), false);
  assert.equal(canAccessDashboard({ emailVerified: false }), false);
  assert.equal(canAccessDashboard({ emailVerified: true }), true);
});

test('buildVerificationActionCodeSettings targets /verify-email with handleCodeInApp', () => {
  const settings = buildVerificationActionCodeSettings('https://ontime.example.app/');
  assert.equal(settings.url, 'https://ontime.example.app/verify-email');
  assert.equal(settings.handleCodeInApp, true);
});

test('parseEmailActionParams handles /verify-email route, query oobCode, and normal routes', () => {
  const onVerifyPath = parseEmailActionParams(
    '/verify-email',
    '?mode=verifyEmail&oobCode=CODE_123'
  );
  assert.equal(onVerifyPath.isVerifyRoute, true);
  assert.equal(onVerifyPath.mode, 'verifyEmail');
  assert.equal(onVerifyPath.oobCode, 'CODE_123');

  const onRootWithParams = parseEmailActionParams(
    '/',
    '?mode=verifyEmail&oobCode=ROOT_456'
  );
  assert.equal(onRootWithParams.isVerifyRoute, true);
  assert.equal(onRootWithParams.oobCode, 'ROOT_456');

  const onPasswordReset = parseEmailActionParams(
    '/',
    '?mode=resetPassword&oobCode=RST_789'
  );
  assert.equal(onPasswordReset.isVerifyRoute, false);

  const onNormalHome = parseEmailActionParams('/', '');
  assert.equal(onNormalHome.isVerifyRoute, false);
  assert.equal(onNormalHome.oobCode, null);
});

test('validateEmailAddress validates empty, malformed, and valid emails', () => {
  assert.equal(validateEmailAddress('  '), 'Email address is required.');
  assert.equal(validateEmailAddress('not-an-email'), 'Enter a valid email address.');
  assert.equal(validateEmailAddress('student@campus.edu'), undefined);
});

test('formatActionCodeError and formatFirebaseAuthError classify expired, invalid, and auth errors', () => {
  const expired = formatActionCodeError({ code: 'auth/expired-action-code' });
  assert.equal(expired.kind, 'expired');
  assert.match(expired.message, /expired/i);

  const invalid = formatActionCodeError({ code: 'auth/invalid-action-code' });
  assert.equal(invalid.kind, 'invalid');
  assert.match(invalid.message, /invalid or has already been used/i);

  assert.equal(
    formatFirebaseAuthError({ code: 'auth/invalid-credential' }),
    'Invalid email or password.'
  );
  assert.equal(
    formatFirebaseAuthError({ code: 'auth/email-already-in-use' }),
    'An account with this email already exists. Try signing in instead.'
  );
  assert.equal(
    formatFirebaseAuthError({ code: 'auth/operation-not-allowed' }),
    'Email/Password sign-in is not enabled yet in Firebase Authentication Console.'
  );
  assert.equal(
    formatFirebaseAuthError(new Error('Custom auth issue')),
    'Custom auth issue'
  );
});
