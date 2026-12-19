import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
} from 'lucide-react';
import {
  completePasswordReset,
  sendPasswordReset,
  validatePasswordResetOobCode,
} from '../firebase';
import { validateResetPasswordForm } from '../utils/assignments';
import {
  extractAuthErrorCode,
  formatFirebaseAuthError,
  validateEmailAddress,
} from '../utils/auth';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { OfflineBanner, PWAInstallButton } from './PWAInstallButton';
import { PasswordStrengthIndicator } from './PasswordStrengthIndicator';

interface ResetPasswordPageProps {
  oobCode: string | null;
  onBackToSignIn: (prefillEmail?: string | null) => void;
}

type ResetViewState =
  | 'verifying'
  | 'ready'
  | 'submitting'
  | 'success'
  | 'expired'
  | 'invalid'
  | 'error';

export const ResetPasswordPage: React.FC<ResetPasswordPageProps> = ({
  oobCode,
  onBackToSignIn,
}) => {
  const isOnline = useOnlineStatus();
  const mountedRef = useRef(true);

  const [viewState, setViewState] = useState<ResetViewState>('verifying');
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>(
    'Validating your password reset link...'
  );

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{
    password?: string;
    confirmPassword?: string;
  }>({});
  const [formError, setFormError] = useState<string | null>(null);

  const [requestEmail, setRequestEmail] = useState('');
  const [requestError, setRequestError] = useState<string | null>(null);
  const [requestNotice, setRequestNotice] = useState<string | null>(null);
  const [requestLoading, setRequestLoading] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const verifyCode = useCallback(async () => {
    setFormError(null);
    if (!oobCode) {
      setStatusMessage(
        'Missing or incomplete password reset link. Request a new password reset email below.'
      );
      setViewState('invalid');
      return;
    }

    setViewState('verifying');
    setStatusMessage('Validating your password reset link...');
    const result = await validatePasswordResetOobCode(oobCode);
    if (!mountedRef.current) return;

    if (result.status === 'ready') {
      setAccountEmail(result.email);
      setViewState('ready');
      return;
    }

    setStatusMessage(result.message);
    setViewState(result.status);
  }, [oobCode]);

  useEffect(() => {
    void verifyCode();
  }, [verifyCode]);

  const handleSubmitNewPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!oobCode) {
      setFormError('Missing reset link code. Please request a new password reset email.');
      return;
    }

    const validation = validateResetPasswordForm({
      password: newPassword,
      confirmPassword,
    });
    setFieldErrors(validation);
    if (validation.password || validation.confirmPassword) {
      return;
    }

    if (!isOnline) {
      setFormError('Resetting your password requires an active internet connection.');
      return;
    }

    setViewState('submitting');
    try {
      await completePasswordReset(oobCode, newPassword);
      if (!mountedRef.current) return;
      setNewPassword('');
      setConfirmPassword('');
      setStatusMessage('Your ONTIME password has been updated. You can sign in now.');
      setViewState('success');
    } catch (error) {
      if (!mountedRef.current) return;
      const code = extractAuthErrorCode(error);
      const formatted = formatFirebaseAuthError(error, 'reset-password');
      if (code === 'auth/expired-action-code') {
        setStatusMessage(formatted);
        setViewState('expired');
        return;
      }
      if (code === 'auth/invalid-action-code') {
        setStatusMessage(formatted);
        setViewState('invalid');
        return;
      }
      setFormError(formatted);
      setViewState('ready');
    }
  };

  const handleRequestNewLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setRequestError(null);
    setRequestNotice(null);

    const emailErr = validateEmailAddress(
      requestEmail,
      'Enter your email address to receive a new reset link.'
    );
    if (emailErr) {
      setRequestError(emailErr);
      return;
    }

    if (!isOnline) {
      setRequestError('Sending a password reset email requires an internet connection.');
      return;
    }

    setRequestLoading(true);
    try {
      await sendPasswordReset(requestEmail);
      if (!mountedRef.current) return;
      setRequestNotice(
        'If an account matches that email, a password reset link has been sent.'
      );
    } catch (error) {
      if (!mountedRef.current) return;
      if (extractAuthErrorCode(error) === 'auth/user-not-found') {
        setRequestNotice(
          'If an account matches that email, a password reset link has been sent.'
        );
      } else {
        setRequestError(formatFirebaseAuthError(error, 'reset-password'));
      }
    } finally {
      if (mountedRef.current) {
        setRequestLoading(false);
      }
    }
  };

  const isFailureState =
    viewState === 'expired' || viewState === 'invalid' || viewState === 'error';

  return (
    <div className="bg-login-pastel relative min-h-screen flex flex-col overflow-x-hidden">
      <OfflineBanner />

      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden select-none">
        <div className="absolute -left-24 -top-24 h-[420px] w-[420px] rounded-full bg-[#C7E4FF]/55 blur-3xl" />
        <div className="absolute right-[-6%] top-[-10%] h-[380px] w-[380px] rounded-full bg-[#E6E4FF]/65 blur-3xl" />
        <div className="absolute -bottom-24 right-[-4%] h-[420px] w-[420px] rounded-full bg-[#FFECC8]/75 blur-3xl" />
      </div>

      <header className="relative z-20 mx-auto flex h-16 sm:h-20 w-full max-w-6xl items-center justify-between gap-3 px-4 sm:px-8">
        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
          <div className="flex h-10 w-10 sm:h-12 sm:w-12 items-center justify-center rounded-2xl bg-white shadow-sm ring-1 ring-slate-900/[0.06]">
            <img
              src="/ontime-mascot-logo.svg"
              alt="OnTime logo"
              className="h-8 w-8 sm:h-9 sm:w-9 object-contain"
            />
          </div>
          <span className="font-display text-lg sm:text-[22px] font-extrabold tracking-tight text-[#0F172A]">
            OnTime
          </span>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <PWAInstallButton />
        </div>
      </header>

      <main className="relative z-10 mx-auto flex w-full max-w-lg flex-1 items-center justify-center px-4 pb-10 pt-2">
        <section
          aria-live="polite"
          className="w-full rounded-[26px] sm:rounded-[30px] bg-white px-6 py-7 sm:px-9 sm:py-9 shadow-[0_24px_64px_rgba(79,82,229,0.12)] ring-1 ring-slate-900/[0.04]"
        >
          <div className="flex flex-col items-center text-center">
            <div className="relative flex h-18 w-18 items-center justify-center rounded-2xl bg-[#EEF1FE] ring-1 ring-[#4F52E5]/15">
              <img
                src="/ontime-mascot-logo.svg"
                alt="ONTIME logo"
                className="h-12 w-12 object-contain"
              />
              {viewState === 'verifying' || viewState === 'submitting' ? (
                <span className="absolute -bottom-2 -right-2 flex h-8 w-8 items-center justify-center rounded-full bg-[#4F52E5] text-white shadow-md ring-2 ring-white">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                </span>
              ) : viewState === 'success' ? (
                <span className="absolute -bottom-2 -right-2 flex h-8 w-8 items-center justify-center rounded-full bg-emerald-500 text-white shadow-md ring-2 ring-white">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                </span>
              ) : viewState === 'expired' ? (
                <span className="absolute -bottom-2 -right-2 flex h-8 w-8 items-center justify-center rounded-full bg-amber-500 text-white shadow-md ring-2 ring-white">
                  <Clock className="h-4 w-4" aria-hidden="true" />
                </span>
              ) : isFailureState ? (
                <span className="absolute -bottom-2 -right-2 flex h-8 w-8 items-center justify-center rounded-full bg-red-500 text-white shadow-md ring-2 ring-white">
                  <AlertCircle className="h-4 w-4" aria-hidden="true" />
                </span>
              ) : (
                <span className="absolute -bottom-2 -right-2 flex h-8 w-8 items-center justify-center rounded-full bg-[#4F52E5] text-white shadow-md ring-2 ring-white">
                  <KeyRound className="h-4 w-4" aria-hidden="true" />
                </span>
              )}
            </div>

            {viewState === 'verifying' && (
              <>
                <h1 className="mt-5 font-display text-2xl font-bold tracking-tight text-[#111827]">
                  Checking Reset Link
                </h1>
                <p className="mt-2 text-sm text-[#4B5563] leading-relaxed">
                  {statusMessage}
                </p>
              </>
            )}

            {(viewState === 'ready' || viewState === 'submitting') && (
              <>
                <h1 className="mt-5 font-display text-2xl font-bold tracking-tight text-[#111827]">
                  Set a New Password
                </h1>
                <p className="mt-1.5 text-xs sm:text-sm text-[#4B5563]">
                  {accountEmail
                    ? `Updating password for ${accountEmail}`
                    : 'Choose a strong password for your ONTIME student account.'}
                </p>
              </>
            )}

            {viewState === 'success' && (
              <>
                <h1 className="mt-5 font-display text-2xl font-bold tracking-tight text-[#111827]">
                  Password Updated
                </h1>
                <p className="mt-2 text-sm text-[#4B5563] leading-relaxed">
                  {statusMessage}
                </p>
                <button
                  type="button"
                  onClick={() => onBackToSignIn(accountEmail)}
                  className="mt-6 flex min-h-[44px] h-11 w-full items-center justify-center rounded-xl bg-[#4F52E5] px-5 text-sm font-semibold text-white shadow-[0_10px_24px_rgba(79,82,229,0.28)] hover:bg-[#4346D9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] focus-visible:ring-offset-2 transition-colors"
                >
                  Return to Sign In
                </button>
              </>
            )}

            {isFailureState && (
              <>
                <h1 className="mt-5 font-display text-2xl font-bold tracking-tight text-[#111827]">
                  {viewState === 'expired'
                    ? 'Reset Link Expired'
                    : 'Reset Link Invalid'}
                </h1>
                <p className="mt-2 text-xs sm:text-sm text-[#4B5563] leading-relaxed">
                  {statusMessage}
                </p>
              </>
            )}
          </div>

          {(viewState === 'ready' || viewState === 'submitting') && (
            <form
              onSubmit={(e) => {
                void handleSubmitNewPassword(e);
              }}
              noValidate
              className="mt-6 space-y-3.5 text-left"
            >
              {formError && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-medium text-red-800"
                >
                  {formError}
                </div>
              )}

              <div>
                <label
                  htmlFor="reset-new-password"
                  className="block text-xs sm:text-[13px] font-semibold text-[#111827]"
                >
                  New Password
                </label>
                <div className="relative mt-1">
                  <Lock
                    className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]"
                    aria-hidden="true"
                  />
                  <input
                    id="reset-new-password"
                    type={showNewPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => {
                      setNewPassword(e.target.value);
                      if (fieldErrors.password) {
                        setFieldErrors((prev) => ({ ...prev, password: undefined }));
                      }
                    }}
                    placeholder="Create a strong password"
                    autoComplete="new-password"
                    aria-invalid={Boolean(fieldErrors.password)}
                    aria-describedby="reset-password-policy"
                    className={`block min-h-[44px] h-11 w-full rounded-xl border bg-white pl-10 pr-11 text-sm text-[#111827] placeholder:text-[#9CA3AF] focus:outline-none focus:ring-4 ${
                      fieldErrors.password
                        ? 'border-red-400 focus:border-red-500 focus:ring-red-500/10'
                        : 'border-[#E2E8F0] hover:border-[#CBD5E1] focus:border-[#4F52E5] focus:ring-[#4F52E5]/12'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((prev) => !prev)}
                    aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                    className="absolute inset-y-0 right-0 flex min-w-[44px] w-11 items-center justify-center rounded-r-xl text-[#6B7280] hover:text-[#4F52E5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5]"
                  >
                    {showNewPassword ? (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
                {fieldErrors.password && (
                  <p role="alert" className="mt-1 text-xs font-medium text-red-600">
                    {fieldErrors.password}
                  </p>
                )}
                <PasswordStrengthIndicator
                  password={newPassword}
                  id="reset-password-policy"
                />
              </div>

              <div>
                <label
                  htmlFor="reset-confirm-password"
                  className="block text-xs sm:text-[13px] font-semibold text-[#111827]"
                >
                  Confirm New Password
                </label>
                <div className="relative mt-1">
                  <Lock
                    className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]"
                    aria-hidden="true"
                  />
                  <input
                    id="reset-confirm-password"
                    type={showConfirmPassword ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      if (fieldErrors.confirmPassword) {
                        setFieldErrors((prev) => ({
                          ...prev,
                          confirmPassword: undefined,
                        }));
                      }
                    }}
                    placeholder="Re-enter your new password"
                    autoComplete="new-password"
                    aria-invalid={Boolean(fieldErrors.confirmPassword)}
                    className={`block min-h-[44px] h-11 w-full rounded-xl border bg-white pl-10 pr-11 text-sm text-[#111827] placeholder:text-[#9CA3AF] focus:outline-none focus:ring-4 ${
                      fieldErrors.confirmPassword
                        ? 'border-red-400 focus:border-red-500 focus:ring-red-500/10'
                        : 'border-[#E2E8F0] hover:border-[#CBD5E1] focus:border-[#4F52E5] focus:ring-[#4F52E5]/12'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    aria-label={
                      showConfirmPassword
                        ? 'Hide confirmation password'
                        : 'Show confirmation password'
                    }
                    className="absolute inset-y-0 right-0 flex min-w-[44px] w-11 items-center justify-center rounded-r-xl text-[#6B7280] hover:text-[#4F52E5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5]"
                  >
                    {showConfirmPassword ? (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
                {fieldErrors.confirmPassword && (
                  <p role="alert" className="mt-1 text-xs font-medium text-red-600">
                    {fieldErrors.confirmPassword}
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={viewState === 'submitting'}
                className="flex min-h-[44px] h-11 w-full items-center justify-center rounded-xl bg-[#4F52E5] px-4 text-sm font-semibold text-white shadow-[0_10px_24px_rgba(79,82,229,0.28)] hover:bg-[#4346D9] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] focus-visible:ring-offset-2 transition-colors"
              >
                {viewState === 'submitting' ? 'Updating Password...' : 'Update Password'}
              </button>
            </form>
          )}

          {isFailureState && (
            <form
              onSubmit={(e) => {
                void handleRequestNewLink(e);
              }}
              noValidate
              className="mt-5 rounded-xl border border-[#DDE0FF] bg-[#F5F6FF] p-3.5 text-left space-y-2.5"
            >
              <label
                htmlFor="request-new-reset-email"
                className="block text-xs font-semibold text-[#1E1B4B]"
              >
                Request a new password reset link
              </label>
              <input
                id="request-new-reset-email"
                type="email"
                value={requestEmail}
                onChange={(e) => {
                  setRequestEmail(e.target.value);
                  if (requestError) setRequestError(null);
                }}
                placeholder="student@campus.edu"
                autoComplete="email"
                aria-invalid={Boolean(requestError)}
                className="block min-h-[44px] h-11 w-full rounded-xl border border-[#CBD5E1] bg-white px-3 text-sm text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#4F52E5] focus:outline-none focus:ring-2 focus:ring-[#4F52E5]/15"
              />
              {requestError && (
                <p role="alert" className="text-xs font-medium text-red-600">
                  {requestError}
                </p>
              )}
              {requestNotice && (
                <p role="status" className="text-xs font-medium text-emerald-700">
                  {requestNotice}
                </p>
              )}
              <button
                type="submit"
                disabled={requestLoading}
                className="flex min-h-[44px] h-11 w-full items-center justify-center rounded-xl bg-[#4F52E5] px-4 text-sm font-semibold text-white hover:bg-[#4346D9] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] transition-colors"
              >
                {requestLoading ? 'Sending Reset Email...' : 'Send New Reset Link'}
              </button>
            </form>
          )}

          {viewState !== 'success' && (
            <button
              type="button"
              onClick={() => onBackToSignIn(accountEmail)}
              className="mt-4 flex min-h-[44px] h-11 w-full items-center justify-center gap-2 rounded-xl border border-[#E2E8F0] bg-white px-4 text-sm font-semibold text-[#374151] hover:bg-[#F9FAFB] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] transition-colors"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>Back to Sign In</span>
            </button>
          )}
        </section>
      </main>
    </div>
  );
};
