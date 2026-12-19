import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Loader2,
  MailCheck,
  RefreshCw,
} from 'lucide-react';
import type { StudentUser } from '../types';
import {
  auth,
  checkEmailVerificationStatus,
  processEmailVerificationCode,
  resendVerificationEmail,
} from '../firebase';
import { formatFirebaseAuthError } from '../utils/auth';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { OfflineBanner, PWAInstallButton } from './PWAInstallButton';

interface EmailVerificationPageProps {
  oobCode: string | null;
  onContinue: (verifiedStudent: StudentUser | null, prefillEmail?: string | null) => void;
  onBackToSignIn: (prefillEmail?: string | null) => void;
}

type VerificationViewState =
  | 'verifying'
  | 'verified'
  | 'already-verified'
  | 'pending'
  | 'expired'
  | 'invalid'
  | 'missing-session'
  | 'error';

export const EmailVerificationPage: React.FC<EmailVerificationPageProps> = ({
  oobCode,
  onContinue,
  onBackToSignIn,
}) => {
  const isOnline = useOnlineStatus();
  const mountedRef = useRef(true);
  const [viewState, setViewState] = useState<VerificationViewState>('verifying');
  const [verifiedEmail, setVerifiedEmail] = useState<string | null>(
    () => auth.currentUser?.email ?? null
  );
  const [verifiedStudent, setVerifiedStudent] = useState<StudentUser | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>(
    'Confirming your verification link with Firebase...'
  );
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [resendLoading, setResendLoading] = useState(false);
  const [checkLoading, setCheckLoading] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const runVerification = useCallback(async () => {
    setActionError(null);
    setActionNotice(null);

    if (oobCode) {
      setViewState('verifying');
      setStatusMessage('Confirming your verification link with Firebase...');
      const originUid = auth.currentUser?.uid ?? null;
      const result = await processEmailVerificationCode(oobCode);
      if (!mountedRef.current) return;
      if (originUid && auth.currentUser && auth.currentUser.uid !== originUid) {
        return;
      }
      setVerifiedEmail(result.email ?? auth.currentUser?.email ?? null);
      setVerifiedStudent(result.student);
      setStatusMessage(result.message);
      setViewState(result.status);
      return;
    }

    if (auth.currentUser) {
      const originUid = auth.currentUser.uid;
      setViewState('verifying');
      setStatusMessage('Checking your Firebase verification status...');
      try {
        const status = await checkEmailVerificationStatus();
        if (!mountedRef.current || auth.currentUser?.uid !== originUid) return;
        setVerifiedEmail(status.student?.email ?? auth.currentUser.email ?? null);
        if (status.verified && status.student && status.student.uid === originUid) {
          setVerifiedStudent(status.student);
          setStatusMessage('Your ONTIME account is ready.');
          setViewState('verified');
        } else {
          setStatusMessage(
            'Your email is not verified yet. Open the link in your inbox, then check your status.'
          );
          setViewState('pending');
        }
      } catch (err) {
        if (!mountedRef.current || auth.currentUser?.uid !== originUid) return;
        setStatusMessage(formatFirebaseAuthError(err));
        setViewState('error');
      }
      return;
    }

    setStatusMessage(
      'Open the verification link sent to your email address, or sign in to check your verification status.'
    );
    setViewState('missing-session');
  }, [oobCode]);

  useEffect(() => {
    void runVerification();
  }, [runVerification]);

  // Auto-check when user returns to this tab while verification is pending
  useEffect(() => {
    if (viewState !== 'pending' || !isOnline) return;

    let cancelled = false;
    const handleReturnCheck = async () => {
      const current = auth.currentUser;
      if (!current || checkLoading) return;
      const originUid = current.uid;
      try {
        const status = await checkEmailVerificationStatus();
        if (cancelled || !mountedRef.current || auth.currentUser?.uid !== originUid) return;
        if (status.verified && status.student && status.student.uid === originUid) {
          setVerifiedEmail(status.student.email);
          setVerifiedStudent(status.student);
          setStatusMessage('Your ONTIME account is ready.');
          setViewState('verified');
        }
      } catch {
        // Silently ignore transient auto-check errors
      }
    };

    const onFocus = () => {
      void handleReturnCheck();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void handleReturnCheck();
      }
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [viewState, isOnline, checkLoading]);

  const handleManualCheckStatus = async () => {
    setActionError(null);
    setActionNotice(null);
    if (!isOnline) {
      setActionError('Checking verification status requires an internet connection.');
      return;
    }

    const originUid = auth.currentUser?.uid ?? null;
    setCheckLoading(true);
    try {
      const status = await checkEmailVerificationStatus();
      if (!mountedRef.current) return;
      if (originUid && auth.currentUser?.uid !== originUid) return;
      if (status.verified && status.student && (!originUid || status.student.uid === originUid)) {
        setVerifiedEmail(status.student.email);
        setVerifiedStudent(status.student);
        setStatusMessage('Your ONTIME account is ready.');
        setViewState('verified');
        return;
      }
      setActionError(
        'Email is not verified yet. Please click the verification link in your inbox, then try again.'
      );
    } catch (error) {
      if (!mountedRef.current) return;
      setActionError(formatFirebaseAuthError(error));
    } finally {
      if (mountedRef.current) {
        setCheckLoading(false);
      }
    }
  };

  const handleResendEmail = async () => {
    setActionError(null);
    setActionNotice(null);
    if (!isOnline) {
      setActionError('Resending verification email requires an internet connection.');
      return;
    }

    setResendLoading(true);
    try {
      await resendVerificationEmail();
      setActionNotice(
        `A fresh verification email has been sent to ${
          verifiedEmail || auth.currentUser?.email || 'your email'
        }.`
      );
    } catch (error) {
      setActionError(formatFirebaseAuthError(error));
    } finally {
      setResendLoading(false);
    }
  };

  const isSuccess = viewState === 'verified' || viewState === 'already-verified';
  const canResend = Boolean(auth.currentUser) && (viewState === 'expired' || viewState === 'pending');

  return (
    <div className="bg-login-pastel relative min-h-screen flex flex-col overflow-x-hidden">
      <OfflineBanner />

      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden select-none">
        <div className="absolute -left-24 -top-24 h-[420px] w-[420px] rounded-full bg-[#C7E4FF]/55 blur-3xl" />
        <div className="absolute right-[-6%] top-[-10%] h-[380px] w-[380px] rounded-full bg-[#E6E4FF]/65 blur-3xl" />
        <div className="absolute -bottom-24 right-[-4%] h-[420px] w-[420px] rounded-full bg-[#FFECC8]/75 blur-3xl" />
      </div>

      {/* Top Left OnTime Brand Corner */}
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

      {/* Centered Verification Card */}
      <main className="relative z-10 mx-auto flex w-full max-w-xl flex-1 items-center justify-center px-4 pb-10 pt-2">
        <section
          aria-live="polite"
          className="w-full rounded-[26px] sm:rounded-[30px] bg-white px-6 py-8 sm:px-10 sm:py-10 text-center shadow-[0_24px_64px_rgba(79,82,229,0.12)] ring-1 ring-slate-900/[0.04] transition-all duration-300"
        >
          {/* ONTIME Mascot Logo + Status Badge */}
          <div className="mx-auto flex flex-col items-center">
            <div className="relative flex h-20 w-20 items-center justify-center rounded-2xl bg-[#EEF1FE] ring-1 ring-[#4F52E5]/15 shadow-xs">
              <img
                src="/ontime-mascot-logo.svg"
                alt="ONTIME logo"
                className="h-14 w-14 object-contain"
              />
              {viewState === 'verifying' ? (
                <span className="absolute -bottom-2 -right-2 flex h-8 w-8 items-center justify-center rounded-full bg-[#4F52E5] text-white shadow-md">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                </span>
              ) : isSuccess ? (
                <span
                  data-testid="verification-success-indicator"
                  className="absolute -bottom-2 -right-2 flex h-8 w-8 items-center justify-center rounded-full bg-emerald-500 text-white shadow-md ring-2 ring-white"
                >
                  <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
                </span>
              ) : viewState === 'expired' ? (
                <span className="absolute -bottom-2 -right-2 flex h-8 w-8 items-center justify-center rounded-full bg-amber-500 text-white shadow-md ring-2 ring-white">
                  <Clock className="h-4 w-4" aria-hidden="true" />
                </span>
              ) : viewState === 'pending' ? (
                <span className="absolute -bottom-2 -right-2 flex h-8 w-8 items-center justify-center rounded-full bg-[#4F52E5] text-white shadow-md ring-2 ring-white">
                  <MailCheck className="h-4 w-4" aria-hidden="true" />
                </span>
              ) : (
                <span className="absolute -bottom-2 -right-2 flex h-8 w-8 items-center justify-center rounded-full bg-red-500 text-white shadow-md ring-2 ring-white">
                  <AlertCircle className="h-4 w-4" aria-hidden="true" />
                </span>
              )}
            </div>

            {viewState === 'verifying' && (
              <>
                <h1 className="mt-6 font-display text-2xl sm:text-[28px] font-bold tracking-tight text-[#111827]">
                  Verifying Your Email
                </h1>
                <p className="mt-2 text-sm text-[#4B5563] max-w-sm leading-relaxed">
                  {statusMessage}
                </p>
              </>
            )}

            {isSuccess && (
              <>
                <span className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {viewState === 'already-verified'
                      ? 'Already Verified'
                      : 'Verification Confirmed'}
                  </span>
                </span>

                <h1 className="mt-3 font-display text-2xl sm:text-[28px] font-bold tracking-tight text-[#111827]">
                  Email Verified Successfully!
                </h1>

                <p className="mt-2 text-sm sm:text-base font-medium text-[#4B5563]">
                  Your ONTIME account is ready.
                </p>

                {verifiedEmail && (
                  <p className="mt-3 rounded-xl border border-[#DCE1FF] bg-[#F5F7FF] px-4 py-2 text-xs sm:text-sm font-semibold text-[#312E81] break-all">
                    {verifiedEmail}
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => onContinue(verifiedStudent, verifiedEmail)}
                  className="mt-6 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#4F52E5] px-5 text-sm sm:text-[15px] font-semibold text-white shadow-[0_10px_24px_rgba(79,82,229,0.28)] hover:bg-[#4346D9] active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] focus-visible:ring-offset-2 transition-all duration-200"
                >
                  <span>Continue to ONTIME</span>
                </button>
              </>
            )}

            {viewState === 'pending' && (
              <>
                <h1 className="mt-6 font-display text-2xl sm:text-[26px] font-bold tracking-tight text-[#111827]">
                  Confirm Your Email Address
                </h1>
                {verifiedEmail && (
                  <p className="mt-2 rounded-xl border border-[#DCE1FF] bg-[#F5F7FF] px-4 py-2 text-xs sm:text-sm font-semibold text-[#312E81] break-all">
                    {verifiedEmail}
                  </p>
                )}
                <p className="mt-3 text-xs sm:text-sm text-[#4B5563] leading-relaxed">
                  {statusMessage}
                </p>
              </>
            )}

            {viewState === 'expired' && (
              <>
                <h1 className="mt-6 font-display text-2xl sm:text-[26px] font-bold tracking-tight text-[#111827]">
                  Verification Link Expired
                </h1>
                <p className="mt-2 text-xs sm:text-sm text-[#4B5563] leading-relaxed">
                  {statusMessage}
                </p>
              </>
            )}

            {(viewState === 'invalid' || viewState === 'error') && (
              <>
                <h1 className="mt-6 font-display text-2xl sm:text-[26px] font-bold tracking-tight text-[#111827]">
                  Verification Link Invalid
                </h1>
                <p className="mt-2 text-xs sm:text-sm text-[#4B5563] leading-relaxed">
                  {statusMessage}
                </p>
              </>
            )}

            {viewState === 'missing-session' && (
              <>
                <h1 className="mt-6 font-display text-2xl sm:text-[26px] font-bold tracking-tight text-[#111827]">
                  Email Verification Needed
                </h1>
                <p className="mt-2 text-xs sm:text-sm text-[#4B5563] leading-relaxed">
                  {statusMessage}
                </p>
              </>
            )}
          </div>

          {actionError && (
            <div
              role="alert"
              className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-left text-xs font-medium text-red-800"
            >
              {actionError}
            </div>
          )}

          {actionNotice && (
            <div
              role="status"
              className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-left text-xs font-medium text-emerald-800"
            >
              {actionNotice}
            </div>
          )}

          {!isSuccess && viewState !== 'verifying' && (
            <div className="mt-6 space-y-2.5">
              {viewState === 'pending' && (
                <button
                  type="button"
                  onClick={() => {
                    void handleManualCheckStatus();
                  }}
                  disabled={checkLoading}
                  className="flex min-h-[44px] h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#4F52E5] px-4 text-sm font-semibold text-white shadow-[0_10px_24px_rgba(79,82,229,0.28)] hover:bg-[#4346D9] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] transition-colors"
                >
                  <RefreshCw
                    className={`h-4 w-4 ${checkLoading ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>
                    {checkLoading ? 'Checking Status...' : 'Check Registration Status'}
                  </span>
                </button>
              )}

              {canResend && (
                <button
                  type="button"
                  onClick={() => {
                    void handleResendEmail();
                  }}
                  disabled={resendLoading}
                  className="flex min-h-[44px] h-11 w-full items-center justify-center rounded-xl border border-[#DCE1FF] bg-[#F5F7FF] px-4 text-xs sm:text-sm font-semibold text-[#4346D9] hover:bg-[#ECEEFF] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] transition-colors"
                >
                  {resendLoading ? 'Resending Email...' : 'Resend Verification Email'}
                </button>
              )}

              <button
                type="button"
                onClick={() => onBackToSignIn(verifiedEmail)}
                className="flex min-h-[44px] h-11 w-full items-center justify-center gap-2 rounded-xl border border-[#E2E8F0] bg-white px-4 text-xs sm:text-sm font-semibold text-[#374151] hover:bg-[#F9FAFB] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] transition-colors"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                <span>Back to Sign In</span>
              </button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
};
