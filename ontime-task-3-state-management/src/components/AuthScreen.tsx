import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  GraduationCap,
  Lock,
  Mail,
  MailCheck,
  RefreshCw,
  ShieldCheck,
  User,
} from 'lucide-react';
import type { AuthFormErrors, StudentUser } from '../types';
import { generateCaptchaText, validateAuthForm } from '../utils/assignments';
import {
  extractAuthErrorCode,
  formatFirebaseAuthError,
  validateEmailAddress,
} from '../utils/auth';
import {
  auth,
  checkEmailVerificationStatus,
  registerWithEmail,
  resendVerificationEmail,
  sendPasswordReset,
  signInWithEmail,
  signInWithGoogle,
  signOutFirebase,
} from '../firebase';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { OfflineBanner, PWAInstallButton } from './PWAInstallButton';
import { PasswordStrengthIndicator } from './PasswordStrengthIndicator';
import leaningWavingImg from '../assets/images/student_leaning_waving_1797256309568.jpg';

interface AuthScreenProps {
  unverifiedEmail?: string | null;
  initialEmail?: string | null;
  externalError?: string | null;
  onAuthenticated: (user: StudentUser) => void;
}

type AuthMode = 'login' | 'register' | 'verify-email';

const REMEMBER_EMAIL_KEY = 'ontime_remembered_email';

const CAPTCHA_PALETTE = ['#312E81', '#4338CA', '#1E40AF', '#4F46E5', '#3730A3'];

/**
 * Subtle translucent background study doodles (notebook, paper planes, soft stars).
 */
const PastelBackdropDoodles: React.FC = () => (
  <div
    aria-hidden="true"
    className="pointer-events-none absolute inset-0 overflow-hidden select-none"
  >
    <div className="absolute -left-24 -top-24 h-[420px] w-[420px] rounded-full bg-[#C7E4FF]/55 blur-3xl" />
    <div className="absolute right-[-6%] top-[-10%] h-[380px] w-[380px] rounded-full bg-[#E6E4FF]/65 blur-3xl" />
    <div className="absolute -bottom-24 right-[-4%] h-[420px] w-[420px] rounded-full bg-[#FFECC8]/75 blur-3xl" />

    <svg
      viewBox="0 0 120 140"
      className="hidden sm:block absolute left-[4%] top-[14%] h-24 w-24 sm:h-32 sm:w-32 -rotate-12 text-[#A7CCF2]/60"
      fill="none"
    >
      <rect
        x="22"
        y="16"
        width="76"
        height="104"
        rx="10"
        stroke="currentColor"
        strokeWidth="3.5"
      />
      <rect
        x="42"
        y="36"
        width="38"
        height="18"
        rx="4"
        stroke="currentColor"
        strokeWidth="3"
      />
      {[30, 48, 66, 84, 102].map((y) => (
        <path
          key={y}
          d={`M12 ${y} C12 ${y - 5}, 26 ${y - 5}, 26 ${y}`}
          stroke="currentColor"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
      ))}
    </svg>

    <svg
      viewBox="0 0 180 220"
      className="hidden sm:block absolute right-[4%] top-[8%] h-48 w-40 text-[#B4B9EA]/75"
      fill="none"
    >
      <path
        d="M66 28 L142 52 L106 106 L94 74 Z"
        stroke="currentColor"
        strokeWidth="2.8"
        strokeLinejoin="round"
      />
      <path
        d="M142 52 L94 74"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M116 112 C136 146, 102 184, 72 172 C52 164, 62 140, 82 148 C100 156, 94 198, 56 212"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeDasharray="6 7"
        strokeLinecap="round"
      />
    </svg>

    <svg
      viewBox="0 0 110 90"
      className="hidden sm:block absolute right-[6%] bottom-[10%] h-20 w-24 text-[#E6CE9E]/75"
      fill="none"
    >
      <path
        d="M18 48 L88 18 L66 72 L50 54 Z"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinejoin="round"
      />
      <path
        d="M88 18 L50 54"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M12 68 L28 60 M22 76 L36 69"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>

    <svg
      viewBox="0 0 24 24"
      className="absolute left-[10%] bottom-[18%] h-4 w-4 sm:h-5 sm:w-5 text-white/80"
      fill="currentColor"
    >
      <path d="M12 2L14.2 9.8L22 12L14.2 14.2L12 22L9.8 14.2L2 12L9.8 9.8Z" />
    </svg>
    <div className="absolute right-[26%] top-[9%] h-2.5 w-2.5 rounded-full bg-white/80" />
    <div className="absolute left-[6%] bottom-[26%] h-3 w-3 rounded-full bg-white/60" />
  </div>
);

/**
 * Crisp educational icon badge in soft lavender matching the login card header.
 */
const PortalHeaderBadge: React.FC<{ isEmailVerify?: boolean }> = ({ isEmailVerify }) => (
  <div className="flex h-8 w-8 sm:h-11 sm:w-11 items-center justify-center rounded-lg sm:rounded-xl bg-[#ECEEFF] ring-1 ring-[#4F52E5]/10 shrink-0">
    {isEmailVerify ? (
      <MailCheck className="h-4 w-4 sm:h-5 sm:w-5 text-[#4F52E5]" aria-hidden="true" />
    ) : (
      <GraduationCap className="h-4 w-4 sm:h-5 sm:w-5 text-[#4F52E5]" aria-hidden="true" />
    )}
  </div>
);

/**
 * Mobile-only character view: upper half of the student peeking up from behind
 * the top edge of the solid opaque login card with his waving hand visible.
 */
const MobilePeekingStudentCharacter: React.FC = () => {
  const [imgFailed, setImgFailed] = useState(false);

  if (imgFailed) {
    return (
      <div className="flex h-20 w-24 items-center justify-center rounded-t-2xl border-2 border-white bg-[#EEF1FE] p-2">
        <img
          src="/ontime-mascot-logo.svg"
          alt="OnTime student mascot"
          className="h-12 w-12 object-contain"
        />
      </div>
    );
  }

  return (
    <div className="animate-character-float character-peek-mask h-[168px] w-[192px] overflow-hidden select-none">
      <img
        src={leaningWavingImg}
        alt="Animated student character waving above login card"
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        className="block w-[256px] max-w-none -ml-[20px] -mt-[8px] select-none"
      />
    </div>
  );
};

/**
 * Tablet & laptop character view: full 3D animated student leaning casually
 * against the left edge of the login card while waving cheerfully.
 */
const AnimatedStudentCharacter: React.FC = () => {
  const [imgFailed, setImgFailed] = useState(false);

  if (imgFailed) {
    return (
      <div className="flex md:h-[430px] md:w-[222px] lg:h-[500px] lg:w-[258px] items-center justify-center rounded-[28px] border-4 border-white bg-gradient-to-b from-[#EEF1FE] to-[#D9EEFF] p-6 text-center shadow-[0_24px_60px_rgba(79,82,229,0.16)]">
        <img
          src="/ontime-mascot-logo.svg"
          alt="OnTime student mascot"
          className="h-24 w-24 object-contain"
        />
      </div>
    );
  }

  return (
    <div className="animate-character-float character-lean-mask overflow-hidden">
      <img
        src={leaningWavingImg}
        alt="Animated student character leaning on login card and waving"
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        className="block md:h-[430px] md:w-[222px] lg:h-[500px] lg:w-[258px] object-cover object-left select-none"
      />
    </div>
  );
};

interface CaptchaFieldProps {
  inputId: string;
  challenge: string;
  value: string;
  error?: string;
  onChange: (value: string) => void;
  onRefresh: () => void;
}

/**
 * Interactive visual SVG CAPTCHA challenge with distortion strokes, per-character
 * rotation, a refresh control, and an accessible input field.
 */
const CaptchaField: React.FC<CaptchaFieldProps> = ({
  inputId,
  challenge,
  value,
  error,
  onChange,
  onRefresh,
}) => {
  const chars = challenge.split('');

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={inputId}
          className="block text-[11px] sm:text-[13px] font-semibold text-[#1F2937]"
        >
          Security CAPTCHA
        </label>
        <span className="text-[10px] sm:text-[11px] text-[#6B7280]">Case-insensitive</span>
      </div>

      <div className="mt-1 flex items-center gap-2">
        <div
          data-testid="captcha-challenge"
          className="flex h-11 flex-1 items-center justify-center overflow-hidden rounded-xl border border-[#D8DCF6] bg-gradient-to-r from-[#F4F6FF] via-[#FAF8FF] to-[#FFF7E8] select-none"
        >
          <svg
            viewBox="0 0 180 44"
            className="h-full w-full max-w-[180px]"
            role="img"
            aria-label="Visual CAPTCHA security challenge"
          >
            <path
              d="M6 12 Q48 3 92 16 T174 11"
              fill="none"
              stroke="#C7CCF4"
              strokeWidth="1.4"
            />
            <path
              d="M8 33 Q58 41 104 28 T172 34"
              fill="none"
              stroke="#D8C8F2"
              strokeWidth="1.3"
            />
            <line
              x1="16"
              y1="24"
              x2="164"
              y2="19"
              stroke="#C5CBEF"
              strokeWidth="1"
              strokeDasharray="4 4"
            />
            <circle cx="28" cy="9" r="1.4" fill="#9CA8EC" />
            <circle cx="94" cy="36" r="1.5" fill="#A5B4FC" />
            <circle cx="152" cy="11" r="1.3" fill="#C4B5FD" />

            {chars.map((char, idx) => {
              const charCode = char.charCodeAt(0);
              const angle = ((charCode + idx * 7) % 24) - 12;
              const yOffset = ((charCode + idx * 3) % 7) - 3;
              const x = 22 + idx * 33;
              const y = 29 + yOffset;
              const color = CAPTCHA_PALETTE[(charCode + idx) % CAPTCHA_PALETTE.length];

              return (
                <text
                  key={`${idx}-${char}`}
                  x={x}
                  y={y}
                  fill={color}
                  fontSize="22"
                  fontWeight="800"
                  fontFamily="var(--font-mono), ui-monospace, monospace"
                  textAnchor="middle"
                  transform={`rotate(${angle} ${x} ${y - 6})`}
                >
                  {char}
                </text>
              );
            })}
          </svg>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          aria-label="Refresh CAPTCHA"
          title="Refresh CAPTCHA"
          className="flex min-h-[44px] min-w-[44px] h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#E2E8F0] bg-white text-[#4F52E5] hover:border-[#C7D2FE] hover:bg-[#F5F7FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] transition-colors"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="relative mt-1.5">
        <ShieldCheck
          className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]"
          aria-hidden="true"
        />
        <input
          id={inputId}
          type="text"
          maxLength={5}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Type the 5 characters above"
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={Boolean(error)}
          className={`block min-h-[44px] h-11 w-full rounded-xl border bg-white pl-10 pr-3 text-sm font-medium uppercase tracking-[0.16em] text-[#111827] placeholder:normal-case placeholder:tracking-normal placeholder:font-normal placeholder:text-[#9CA3AF] transition-all duration-200 focus:outline-none focus:ring-4 ${
            error
              ? 'border-red-400 focus:border-red-500 focus:ring-red-500/10'
              : 'border-[#E2E8F0] hover:border-[#CBD5E1] focus:border-[#4F52E5] focus:ring-[#4F52E5]/12'
          }`}
        />
      </div>
      {error && (
        <p role="alert" className="mt-1 text-[11px] sm:text-xs font-medium text-red-600">
          {error}
        </p>
      )}
    </div>
  );
};

const GoogleIcon: React.FC = () => (
  <svg className="h-3.5 w-3.5 sm:h-4 sm:w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#4285F4"
      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
    />
    <path
      fill="#FBBC05"
      d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
    />
    <path
      fill="#EA4335"
      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
    />
  </svg>
);

export const AuthScreen: React.FC<AuthScreenProps> = ({
  unverifiedEmail,
  initialEmail,
  externalError,
  onAuthenticated,
}) => {
  const isOnline = useOnlineStatus();
  const [mode, setMode] = useState<AuthMode>(() =>
    unverifiedEmail ? 'verify-email' : 'login'
  );

  const [name, setName] = useState('');
  const [email, setEmail] = useState(() => {
    if (unverifiedEmail) return unverifiedEmail;
    if (initialEmail) return initialEmail;
    try {
      return localStorage.getItem(REMEMBER_EMAIL_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [rememberMe, setRememberMe] = useState(() => {
    try {
      return Boolean(localStorage.getItem(REMEMBER_EMAIL_KEY));
    } catch {
      return false;
    }
  });

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [showForgotPanel, setShowForgotPanel] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  const [resetNotice, setResetNotice] = useState<string | null>(null);
  const [resetLoading, setResetLoading] = useState(false);

  const [captchaChallenge, setCaptchaChallenge] = useState(() => generateCaptchaText(5));
  const [captchaInput, setCaptchaInput] = useState('');

  const [verifyNotice, setVerifyNotice] = useState<string | null>(null);
  const [justVerifiedStudent, setJustVerifiedStudent] = useState<StudentUser | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [googleRedirecting, setGoogleRedirecting] = useState(false);

  const [errors, setErrors] = useState<AuthFormErrors>({});
  const [formError, setFormError] = useState<string | null>(() => externalError ?? null);

  useEffect(() => {
    if (unverifiedEmail) {
      setEmail(unverifiedEmail);
      setJustVerifiedStudent(null);
      setMode('verify-email');
    }
  }, [unverifiedEmail]);

  useEffect(() => {
    if (!unverifiedEmail && initialEmail) {
      setEmail(initialEmail);
    }
  }, [initialEmail, unverifiedEmail]);

  useEffect(() => {
    if (externalError) {
      setFormError(externalError);
    }
  }, [externalError]);

  // Automatically check Firebase email verification status when user returns to the page
  useEffect(() => {
    if (mode !== 'verify-email' || justVerifiedStudent || !isOnline) {
      return;
    }

    let cancelled = false;
    const checkOnReturn = async () => {
      const current = auth.currentUser;
      if (!current || verifyLoading) return;
      const expectedUid = current.uid;
      try {
        const status = await checkEmailVerificationStatus();
        if (cancelled || auth.currentUser?.uid !== expectedUid) return;
        if (status.verified && status.student && status.student.uid === expectedUid) {
          setFormError(null);
          setJustVerifiedStudent(status.student);
        }
      } catch {
        // Tolerate transient errors on passive focus checks
      }
    };

    const onFocus = () => {
      void checkOnReturn();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkOnReturn();
      }
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [mode, justVerifiedStudent, isOnline, verifyLoading]);

  useEffect(() => {
    if (!rememberMe) {
      try {
        localStorage.removeItem(REMEMBER_EMAIL_KEY);
      } catch {
        // Ignore storage restrictions
      }
    }
  }, [rememberMe]);

  const regenerateCaptcha = () => {
    setCaptchaChallenge(generateCaptchaText(5));
    setCaptchaInput('');
    setErrors((prev) => ({ ...prev, captcha: undefined }));
  };

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setShowConfirmPassword(false);
    setErrors({});
    setFormError(null);
    setShowForgotPanel(false);
    setResetNotice(null);
    setVerifyNotice(null);
    setJustVerifiedStudent(null);
    setGoogleRedirecting(false);
    setCaptchaChallenge(generateCaptchaText(5));
    setCaptchaInput('');
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const validation = validateAuthForm(
      'login',
      { email, password, captcha: captchaInput },
      { expectedCaptcha: captchaChallenge }
    );
    setErrors(validation);
    if (Object.keys(validation).length > 0) {
      return;
    }

    if (!isOnline) {
      setFormError('Signing in requires an active internet connection.');
      return;
    }

    setAuthLoading(true);
    try {
      const result = await signInWithEmail({ email, password });

      try {
        if (rememberMe) {
          localStorage.setItem(REMEMBER_EMAIL_KEY, email.trim());
        } else {
          localStorage.removeItem(REMEMBER_EMAIL_KEY);
        }
      } catch {
        // Ignore storage restrictions
      }

      if (!result.emailVerified) {
        setEmail(result.student.email || email.trim());
        setVerifyNotice(
          `Your email ${result.student.email || email.trim()} is not verified yet. Open the link in your inbox or resend a verification email.`
        );
        setMode('verify-email');
        return;
      }

      onAuthenticated(result.student);
    } catch (error) {
      setFormError(formatFirebaseAuthError(error, 'login'));
      regenerateCaptcha();
    } finally {
      setAuthLoading(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const validation = validateAuthForm(
      'signup',
      { name, email, password, confirmPassword, captcha: captchaInput },
      { expectedCaptcha: captchaChallenge }
    );
    setErrors(validation);
    if (Object.keys(validation).length > 0) {
      return;
    }

    if (!isOnline) {
      setFormError('Creating an account requires an active internet connection.');
      return;
    }

    setAuthLoading(true);
    try {
      const registeredUser = await registerWithEmail({ name, email, password });
      setEmail(registeredUser.email || email.trim());
      setVerifyNotice(
        `Verification email sent to ${registeredUser.email || email.trim()}. Check your inbox (and spam folder), click the link, then check your status below.`
      );
      setMode('verify-email');
    } catch (error) {
      setFormError(formatFirebaseAuthError(error, 'register'));
      regenerateCaptcha();
    } finally {
      setAuthLoading(false);
    }
  };

  const handleForgotPasswordToggle = () => {
    setShowForgotPanel((prev) => {
      const next = !prev;
      if (next && !resetEmail.trim() && email.trim()) {
        setResetEmail(email.trim());
      }
      setResetNotice(null);
      setErrors((curr) => ({ ...curr, resetEmail: undefined }));
      return next;
    });
  };

  const handleSendPasswordReset = async () => {
    setFormError(null);
    setResetNotice(null);
    const emailErr = validateEmailAddress(
      resetEmail,
      'Enter your registered student email to reset your password.'
    );
    if (emailErr) {
      setErrors((prev) => ({ ...prev, resetEmail: emailErr }));
      return;
    }
    setErrors((prev) => ({ ...prev, resetEmail: undefined }));

    if (!isOnline) {
      setFormError('Password reset requires an internet connection.');
      return;
    }

    setResetLoading(true);
    try {
      await sendPasswordReset(resetEmail);
      setResetNotice(
        'If an account matches that email, a password reset link has been sent. Check your inbox to choose a new password.'
      );
    } catch (error) {
      if (extractAuthErrorCode(error) === 'auth/user-not-found') {
        setResetNotice(
          'If an account matches that email, a password reset link has been sent. Check your inbox to choose a new password.'
        );
      } else {
        setFormError(formatFirebaseAuthError(error, 'reset-password'));
      }
    } finally {
      setResetLoading(false);
    }
  };

  const handleCheckVerificationStatus = async () => {
    setFormError(null);
    setVerifyNotice(null);
    if (!isOnline) {
      setFormError('Checking registration status requires an active internet connection.');
      return;
    }

    const expectedUid = auth.currentUser?.uid ?? null;
    if (!expectedUid) {
      setFormError('Session expired. Please sign in again to check verification.');
      return;
    }

    setVerifyLoading(true);
    try {
      const status = await checkEmailVerificationStatus();
      if (auth.currentUser?.uid !== expectedUid) {
        return;
      }
      if (status.verified && status.student && status.student.uid === expectedUid) {
        setJustVerifiedStudent(status.student);
        return;
      }
      if (!status.student) {
        setFormError('Session expired. Please sign in again to check verification.');
        return;
      }
      setFormError(
        'Email is not verified yet. Please click the verification link in your inbox, then check again.'
      );
    } catch (error) {
      if (auth.currentUser?.uid === expectedUid) {
        setFormError(formatFirebaseAuthError(error));
      }
    } finally {
      setVerifyLoading(false);
    }
  };

  const handleResendVerification = async () => {
    setFormError(null);
    setVerifyNotice(null);
    if (!isOnline) {
      setFormError('Resending verification email requires an internet connection.');
      return;
    }

    const expectedUid = auth.currentUser?.uid ?? null;
    if (!expectedUid) {
      setFormError('No active unverified session. Please sign in first.');
      return;
    }

    setResendLoading(true);
    try {
      await resendVerificationEmail();
      if (auth.currentUser?.uid !== expectedUid) {
        return;
      }
      setVerifyNotice(
        `Verification email resent to ${targetEmail || 'your inbox'}.`
      );
    } catch (error) {
      if (auth.currentUser?.uid === expectedUid) {
        setFormError(formatFirebaseAuthError(error));
      }
    } finally {
      setResendLoading(false);
    }
  };

  const handleBackFromVerification = async () => {
    try {
      await signOutFirebase();
    } catch {
      // Ignore transient sign-out failure
    }
    switchMode('login');
  };

  const handleGoogleSignIn = async () => {
    if (googleLoading || googleRedirecting) return;
    setFormError(null);
    if (!isOnline) {
      setFormError('Google sign-in requires an internet connection.');
      return;
    }

    setGoogleLoading(true);
    let initiatingRedirect = false;
    try {
      const outcome = await signInWithGoogle();
      if (outcome.status === 'redirecting') {
        initiatingRedirect = true;
        setGoogleRedirecting(true);
        return;
      }
      if (outcome.status === 'cancelled' || outcome.status === 'error') {
        setFormError(outcome.message);
        return;
      }
      if (outcome.status === 'unverified') {
        setEmail(outcome.student.email);
        setVerifyNotice(
          `Please verify ${outcome.student.email || 'your email'} before entering the dashboard.`
        );
        setMode('verify-email');
        return;
      }
      if (outcome.status === 'authenticated') {
        onAuthenticated(outcome.student);
      }
    } catch (error) {
      setFormError(formatFirebaseAuthError(error, 'google'));
    } finally {
      if (!initiatingRedirect) {
        setGoogleLoading(false);
      }
    }
  };

  const headingTitle =
    mode === 'login'
      ? 'Student Login'
      : mode === 'register'
      ? 'Student Register'
      : 'Verify Email';

  const headingSubtitle =
    mode === 'login'
      ? 'Welcome back! Access your dashboard'
      : mode === 'register'
      ? 'Create & verify your student profile'
      : 'Confirm your email address to enter';

  const targetEmail =
    unverifiedEmail || auth.currentUser?.email || email.trim();

  return (
    <div className="bg-login-pastel relative min-h-screen flex flex-col overflow-x-hidden">
      <OfflineBanner />
      <PastelBackdropDoodles />

      {/* Top Left OnTime Mascot Brand Corner */}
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

      {/* Main Centered Stage */}
      <main className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 items-center justify-center px-3 sm:px-6 pb-6 sm:pb-10 pt-1 sm:pt-2">
        <div className="relative flex w-full max-w-[1040px] flex-col md:flex-row items-center justify-center">
          {/* Mobile-only peeking character sitting behind the top of the opaque card */}
          <div className="md:hidden relative z-0 -mb-6 flex justify-center pointer-events-none">
            <MobilePeekingStudentCharacter />
          </div>

          {/* Tablet & laptop character leaning flush on the left edge of the card */}
          <div className="hidden md:block relative z-20 -mr-1 shrink-0 pointer-events-none">
            <AnimatedStudentCharacter />
          </div>

          {/* Floating Solid Opaque White Login Card (100% opaque so character behind cannot show through) */}
          <section className="relative z-10 w-full max-w-[400px] sm:max-w-[450px] md:w-[460px] lg:w-[500px] lg:max-w-[500px] rounded-[24px] sm:rounded-[30px] bg-white opacity-100 px-5 py-5 sm:px-10 sm:py-9 shadow-[0_24px_64px_rgba(79,82,229,0.12)] ring-1 ring-slate-900/[0.04]">
            {/* Card Header Badge + Title */}
            <div className="flex items-center gap-2.5 sm:gap-3.5 mb-3.5 sm:mb-6">
              <PortalHeaderBadge isEmailVerify={mode === 'verify-email'} />
              <div className="min-w-0">
                <h1 className="font-display text-[19px] sm:text-[28px] font-bold tracking-tight text-[#111827] leading-tight">
                  {headingTitle}
                </h1>
                <p className="mt-0.5 text-[11px] sm:text-sm text-[#6B7280] leading-snug">
                  {headingSubtitle}
                </p>
              </div>
            </div>

            {mode === 'login' ? (
              <>
                {formError && (
                  <div
                    role="alert"
                    className="mb-2.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[11px] sm:text-xs font-medium text-red-800"
                  >
                    {formError}
                  </div>
                )}

                <form
                  onSubmit={(e) => {
                    void handleLoginSubmit(e);
                  }}
                  noValidate
                  className="space-y-2 sm:space-y-3.5"
                >
                  {/* Student Email */}
                  <div>
                    <label
                      htmlFor="login-email"
                      className="block text-[11px] sm:text-[13px] font-semibold text-[#1F2937]"
                    >
                      Student Email
                    </label>
                    <div className="relative mt-1">
                      <Mail
                        className="pointer-events-none absolute left-2.5 sm:left-3.5 top-1/2 h-3.5 w-3.5 sm:h-4 sm:w-4 -translate-y-1/2 text-[#9CA3AF]"
                        aria-hidden="true"
                      />
                      <input
                        id="login-email"
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="student@campus.edu"
                        autoComplete="email"
                        aria-invalid={Boolean(errors.email)}
                        className={`block min-h-[44px] h-11 w-full rounded-xl border bg-white pl-9 sm:pl-10 pr-3 text-sm text-[#111827] placeholder:text-[#9CA3AF] transition-all duration-200 focus:outline-none focus:ring-4 ${
                          errors.email
                            ? 'border-red-400 focus:border-red-500 focus:ring-red-500/10'
                            : 'border-[#E2E8F0] hover:border-[#CBD5E1] focus:border-[#4F52E5] focus:ring-[#4F52E5]/12'
                        }`}
                      />
                    </div>
                    {errors.email && (
                      <p role="alert" className="mt-1 text-xs font-medium text-red-600">
                        {errors.email}
                      </p>
                    )}
                  </div>

                  {/* Password */}
                  <div>
                    <label
                      htmlFor="login-password"
                      className="block text-[11px] sm:text-[13px] font-semibold text-[#1F2937]"
                    >
                      Password
                    </label>
                    <div className="relative mt-1">
                      <Lock
                        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]"
                        aria-hidden="true"
                      />
                      <input
                        id="login-password"
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••"
                        autoComplete="current-password"
                        aria-invalid={Boolean(errors.password)}
                        className={`block min-h-[44px] h-11 w-full rounded-xl border bg-white pl-9 sm:pl-10 pr-11 text-sm text-[#111827] placeholder:text-[#9CA3AF] transition-all duration-200 focus:outline-none focus:ring-4 ${
                          errors.password
                            ? 'border-red-400 focus:border-red-500 focus:ring-red-500/10'
                            : 'border-[#E2E8F0] hover:border-[#CBD5E1] focus:border-[#4F52E5] focus:ring-[#4F52E5]/12'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute inset-y-0 right-0 flex min-w-[44px] w-11 items-center justify-center rounded-r-xl text-[#6B7280] hover:text-[#4F52E5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] transition-colors"
                      >
                        {showPassword ? (
                          <Eye className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <EyeOff className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    {errors.password && (
                      <p role="alert" className="mt-1 text-xs font-medium text-red-600">
                        {errors.password}
                      </p>
                    )}
                  </div>

                  {/* Visual Security CAPTCHA */}
                  <CaptchaField
                    inputId="login-captcha"
                    challenge={captchaChallenge}
                    value={captchaInput}
                    error={errors.captcha}
                    onChange={(val) => {
                      setCaptchaInput(val);
                      if (errors.captcha) {
                        setErrors((prev) => ({ ...prev, captcha: undefined }));
                      }
                    }}
                    onRefresh={regenerateCaptcha}
                  />

                  {/* Remember me & Forgot password */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs sm:text-[13px]">
                    <label className="inline-flex min-h-[44px] items-center gap-2 cursor-pointer select-none text-[#4B5563] hover:text-[#111827] transition-colors">
                      <input
                        id="remember-me"
                        type="checkbox"
                        checked={rememberMe}
                        onChange={(e) => setRememberMe(e.target.checked)}
                        className="h-4 w-4 rounded border-[#CBD5E1] accent-[#4F52E5] focus:ring-[#4F52E5]"
                      />
                      <span>Remember me</span>
                    </label>

                    <button
                      type="button"
                      onClick={handleForgotPasswordToggle}
                      aria-expanded={showForgotPanel}
                      className="inline-flex min-h-[44px] items-center font-semibold text-[#4346D9] hover:text-[#3730A3] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] rounded px-2 whitespace-nowrap transition-colors"
                    >
                      Forgot password?
                    </button>
                  </div>

                  {showForgotPanel && (
                    <div className="rounded-xl border border-[#DDE0FF] bg-[#F5F6FF] p-3 text-xs text-[#374151] space-y-2.5">
                      <p className="font-semibold text-[#1E1B4B]">
                        Reset your password
                      </p>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <label htmlFor="reset-email" className="sr-only">
                          Reset email address
                        </label>
                        <input
                          id="reset-email"
                          type="email"
                          value={resetEmail}
                          onChange={(e) => {
                            setResetEmail(e.target.value);
                            if (errors.resetEmail) {
                              setErrors((prev) => ({ ...prev, resetEmail: undefined }));
                            }
                          }}
                          placeholder="Enter your email address"
                          className="min-h-[44px] h-11 flex-1 rounded-xl border border-[#CBD5E1] bg-white px-3 text-sm text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#4F52E5] focus:outline-none focus:ring-2 focus:ring-[#4F52E5]/15"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            void handleSendPasswordReset();
                          }}
                          disabled={resetLoading}
                          className="min-h-[44px] h-11 rounded-xl bg-[#4F52E5] px-4 text-xs sm:text-sm font-semibold text-white hover:bg-[#4346D9] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] transition-colors shrink-0 whitespace-nowrap"
                        >
                          {resetLoading ? 'Sending...' : 'Send Reset Email'}
                        </button>
                      </div>
                      {errors.resetEmail && (
                        <p role="alert" className="text-xs font-medium text-red-600">
                          {errors.resetEmail}
                        </p>
                      )}
                      {resetNotice && (
                        <p role="status" className="text-xs font-medium text-emerald-700">
                          {resetNotice}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Primary Sign In Button */}
                  <button
                    type="submit"
                    disabled={authLoading}
                    className="mt-1 min-h-[44px] h-11 w-full rounded-xl bg-[#4F52E5] px-4 text-[14px] sm:text-[15px] font-semibold text-white shadow-[0_10px_24px_rgba(79,82,229,0.28)] hover:bg-[#4346D9] active:scale-[0.99] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] focus-visible:ring-offset-2 transition-all duration-200"
                  >
                    {authLoading ? 'Signing In...' : 'Sign In'}
                  </button>
                </form>

                {/* Google Sign-In */}
                <div className="my-3 sm:my-3.5 flex items-center gap-2">
                  <div className="h-px flex-1 bg-[#E5E7EB]" />
                  <span className="text-[11px] text-[#6B7280]">or</span>
                  <div className="h-px flex-1 bg-[#E5E7EB]" />
                </div>

                <button
                  type="button"
                  onClick={() => {
                    void handleGoogleSignIn();
                  }}
                  disabled={googleLoading || googleRedirecting}
                  className="flex min-h-[44px] h-11 w-full items-center justify-center gap-2 rounded-xl border border-[#E5E7EB] bg-white px-3 text-xs sm:text-sm font-semibold text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] transition-colors"
                >
                  <GoogleIcon />
                  <span>
                    {googleRedirecting
                      ? 'Redirecting to Google...'
                      : googleLoading
                        ? 'Signing in with Google...'
                        : 'Continue with Google'}
                  </span>
                </button>

                {/* Bottom Register Now Link */}
                <p className="mt-2 sm:mt-3 text-center text-xs sm:text-[13px] text-[#4B5563]">
                  New student?{' '}
                  <button
                    type="button"
                    onClick={() => switchMode('register')}
                    className="inline-flex min-h-[44px] items-center font-semibold text-[#4346D9] hover:text-[#3730A3] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] rounded px-1.5 transition-colors"
                  >
                    Register Now
                  </button>
                </p>
              </>
            ) : mode === 'register' ? (
              <>
                {formError && (
                  <div
                    role="alert"
                    className="mb-2.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[11px] sm:text-xs font-medium text-red-800"
                  >
                    {formError}
                  </div>
                )}

                <form
                  onSubmit={(e) => {
                    void handleRegisterSubmit(e);
                  }}
                  noValidate
                  className="space-y-2 sm:space-y-2.5"
                >
                  <div>
                    <label
                      htmlFor="reg-name"
                      className="block text-[11px] sm:text-[13px] font-semibold text-[#111827]"
                    >
                      Full Name
                    </label>
                    <div className="relative mt-0.5 sm:mt-1">
                      <User
                        className="pointer-events-none absolute left-2.5 sm:left-3.5 top-1/2 h-3.5 w-3.5 sm:h-4 sm:w-4 -translate-y-1/2 text-[#9CA3AF]"
                        aria-hidden="true"
                      />
                      <input
                        id="reg-name"
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="Jordan Kim"
                        autoComplete="name"
                        aria-invalid={Boolean(errors.name)}
                        className={`block min-h-[44px] h-11 w-full rounded-xl border bg-white pl-9 sm:pl-10 pr-3 text-sm text-[#111827] placeholder:text-[#9CA3AF] transition-all duration-200 focus:outline-none focus:ring-4 ${
                          errors.name
                            ? 'border-red-400 focus:border-red-500 focus:ring-red-500/10'
                            : 'border-[#E2E8F0] hover:border-[#CBD5E1] focus:border-[#4F52E5] focus:ring-[#4F52E5]/12'
                        }`}
                      />
                    </div>
                    {errors.name && (
                      <p role="alert" className="mt-1 text-xs font-medium text-red-600">
                        {errors.name}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="reg-email"
                      className="block text-[11px] sm:text-[13px] font-semibold text-[#111827]"
                    >
                      Student Email
                    </label>
                    <div className="relative mt-1">
                      <Mail
                        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]"
                        aria-hidden="true"
                      />
                      <input
                        id="reg-email"
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="student@campus.edu"
                        autoComplete="email"
                        aria-invalid={Boolean(errors.email)}
                        className={`block min-h-[44px] h-11 w-full rounded-xl border bg-white pl-9 sm:pl-10 pr-3 text-sm text-[#111827] placeholder:text-[#9CA3AF] transition-all duration-200 focus:outline-none focus:ring-4 ${
                          errors.email
                            ? 'border-red-400 focus:border-red-500 focus:ring-red-500/10'
                            : 'border-[#E2E8F0] hover:border-[#CBD5E1] focus:border-[#4F52E5] focus:ring-[#4F52E5]/12'
                        }`}
                      />
                    </div>
                    {errors.email && (
                      <p role="alert" className="mt-1 text-xs font-medium text-red-600">
                        {errors.email}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="reg-password"
                      className="block text-[11px] sm:text-[13px] font-semibold text-[#111827]"
                    >
                      Password
                    </label>
                    <div className="relative mt-1">
                      <Lock
                        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]"
                        aria-hidden="true"
                      />
                      <input
                        id="reg-password"
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          if (errors.password) {
                            setErrors((prev) => ({ ...prev, password: undefined }));
                          }
                        }}
                        placeholder="8+ chars, upper, lower, number, symbol"
                        autoComplete="new-password"
                        aria-invalid={Boolean(errors.password)}
                        aria-describedby="reg-password-policy"
                        className={`block min-h-[44px] h-11 w-full rounded-xl border bg-white pl-9 sm:pl-10 pr-11 text-sm text-[#111827] placeholder:text-[#9CA3AF] transition-all duration-200 focus:outline-none focus:ring-4 ${
                          errors.password
                            ? 'border-red-400 focus:border-red-500 focus:ring-red-500/10'
                            : 'border-[#E2E8F0] hover:border-[#CBD5E1] focus:border-[#4F52E5] focus:ring-[#4F52E5]/12'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute inset-y-0 right-0 flex min-w-[44px] w-11 items-center justify-center rounded-r-xl text-[#6B7280] hover:text-[#4F52E5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] transition-colors"
                      >
                        {showPassword ? (
                          <Eye className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <EyeOff className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    {errors.password && (
                      <p role="alert" className="mt-1 text-xs font-medium text-red-600">
                        {errors.password}
                      </p>
                    )}
                    <PasswordStrengthIndicator
                      password={password}
                      id="reg-password-policy"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="reg-confirm-password"
                      className="block text-[11px] sm:text-[13px] font-semibold text-[#111827]"
                    >
                      Confirm Password
                    </label>
                    <div className="relative mt-1">
                      <Lock
                        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]"
                        aria-hidden="true"
                      />
                      <input
                        id="reg-confirm-password"
                        type={showConfirmPassword ? 'text' : 'password'}
                        value={confirmPassword}
                        onChange={(e) => {
                          setConfirmPassword(e.target.value);
                          if (errors.confirmPassword) {
                            setErrors((prev) => ({
                              ...prev,
                              confirmPassword: undefined,
                            }));
                          }
                        }}
                        placeholder="Re-enter your password"
                        autoComplete="new-password"
                        aria-invalid={Boolean(errors.confirmPassword)}
                        className={`block min-h-[44px] h-11 w-full rounded-xl border bg-white pl-9 sm:pl-10 pr-11 text-sm text-[#111827] placeholder:text-[#9CA3AF] transition-all duration-200 focus:outline-none focus:ring-4 ${
                          errors.confirmPassword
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
                        className="absolute inset-y-0 right-0 flex min-w-[44px] w-11 items-center justify-center rounded-r-xl text-[#6B7280] hover:text-[#4F52E5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] transition-colors"
                      >
                        {showConfirmPassword ? (
                          <Eye className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <EyeOff className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    {errors.confirmPassword && (
                      <p role="alert" className="mt-1 text-xs font-medium text-red-600">
                        {errors.confirmPassword}
                      </p>
                    )}
                  </div>

                  {/* Visual Security CAPTCHA */}
                  <CaptchaField
                    inputId="reg-captcha"
                    challenge={captchaChallenge}
                    value={captchaInput}
                    error={errors.captcha}
                    onChange={(val) => {
                      setCaptchaInput(val);
                      if (errors.captcha) {
                        setErrors((prev) => ({ ...prev, captcha: undefined }));
                      }
                    }}
                    onRefresh={regenerateCaptcha}
                  />

                  <button
                    type="submit"
                    disabled={authLoading}
                    className="mt-1 min-h-[44px] h-11 w-full rounded-xl bg-[#4F52E5] px-4 text-[14px] sm:text-[15px] font-semibold text-white shadow-[0_10px_24px_rgba(79,82,229,0.28)] hover:bg-[#4346D9] active:scale-[0.99] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] focus-visible:ring-offset-2 transition-all duration-200"
                  >
                    {authLoading ? 'Creating Account...' : 'Continue to Email Verification'}
                  </button>
                </form>

                <div className="my-3 flex items-center gap-2">
                  <div className="h-px flex-1 bg-[#E5E7EB]" />
                  <span className="text-[11px] text-[#6B7280]">or</span>
                  <div className="h-px flex-1 bg-[#E5E7EB]" />
                </div>

                <button
                  type="button"
                  onClick={() => {
                    void handleGoogleSignIn();
                  }}
                  disabled={googleLoading || googleRedirecting}
                  className="flex min-h-[44px] h-11 w-full items-center justify-center gap-2 rounded-xl border border-[#E5E7EB] bg-white px-3 text-xs sm:text-sm font-semibold text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] transition-colors"
                >
                  <GoogleIcon />
                  <span>
                    {googleRedirecting
                      ? 'Redirecting to Google...'
                      : googleLoading
                        ? 'Signing in with Google...'
                        : 'Continue with Google'}
                  </span>
                </button>

                <p className="mt-2 sm:mt-3 text-center text-xs sm:text-[13px] text-[#4B5563]">
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="inline-flex min-h-[44px] items-center font-semibold text-[#4346D9] hover:text-[#3730A3] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] rounded px-1.5 transition-colors"
                  >
                    Sign In
                  </button>
                </p>
              </>
            ) : justVerifiedStudent ? (
              /* ONTIME Branded Verification Success Screen */
              <div className="py-2 text-center transition-all duration-300">
                <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-emerald-50 ring-1 ring-emerald-200 relative">
                  <img
                    src="/ontime-mascot-logo.svg"
                    alt="ONTIME logo"
                    className="h-11 w-11 object-contain"
                  />
                  <span className="absolute -bottom-1.5 -right-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-emerald-500 text-white shadow ring-2 ring-white">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  </span>
                </div>

                <h2 className="mt-4 font-display text-xl sm:text-2xl font-bold text-[#111827]">
                  Email Verified Successfully!
                </h2>
                <p className="mt-1.5 text-xs sm:text-sm font-medium text-[#4B5563]">
                  Your ONTIME account is ready.
                </p>

                <p className="mt-3 rounded-xl border border-[#DCE1FF] bg-[#F5F7FF] px-3 py-2 text-xs sm:text-sm font-semibold text-[#312E81] break-all">
                  {justVerifiedStudent.email}
                </p>

                <button
                  type="button"
                  onClick={() => onAuthenticated(justVerifiedStudent)}
                  className="mt-5 flex min-h-[44px] h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#4F52E5] px-4 text-sm font-semibold text-white shadow-[0_10px_24px_rgba(79,82,229,0.28)] hover:bg-[#4346D9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] transition-colors"
                >
                  <span>Continue to ONTIME</span>
                </button>
              </div>
            ) : (
              /* Real Firebase Link-Based Email Verification Screen */
              <>
                <button
                  type="button"
                  onClick={() => {
                    void handleBackFromVerification();
                  }}
                  className="inline-flex min-h-[44px] items-center gap-1.5 text-xs font-medium text-[#6B7280] hover:text-[#111827] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] rounded px-1 transition-colors"
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Back to Sign In</span>
                </button>

                {formError && (
                  <div
                    role="alert"
                    className="mt-2.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800"
                  >
                    {formError}
                  </div>
                )}

                <div className="mt-2.5 rounded-xl border border-[#DCE1FF] bg-[#F5F7FF] p-3.5 sm:p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#4346D9]">
                      <Mail className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Email Verification</span>
                    </span>
                    <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                      Pending
                    </span>
                  </div>

                  <p className="text-xs sm:text-sm font-semibold text-[#111827] break-all">
                    {targetEmail || 'Pending student email'}
                  </p>

                  <p className="text-xs text-[#4B5563] leading-relaxed">
                    We sent a verification link to your inbox. Open the link to verify your email—we also check automatically when you return here.
                  </p>

                  {verifyNotice && (
                    <p
                      role="status"
                      className="rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-1.5 text-xs font-medium text-emerald-800"
                    >
                      {verifyNotice}
                    </p>
                  )}
                </div>

                <div className="mt-3 space-y-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      void handleCheckVerificationStatus();
                    }}
                    disabled={verifyLoading}
                    className="flex min-h-[44px] h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#4F52E5] px-4 text-sm font-semibold text-white shadow-[0_10px_24px_rgba(79,82,229,0.28)] hover:bg-[#4346D9] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] transition-colors"
                  >
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {verifyLoading ? 'Checking Status...' : 'Check Registration Status'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      void handleResendVerification();
                    }}
                    disabled={resendLoading}
                    className="flex min-h-[44px] h-11 w-full items-center justify-center rounded-xl border border-[#E2E8F0] bg-white px-3 text-xs sm:text-sm font-semibold text-[#374151] hover:bg-[#F9FAFB] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] transition-colors"
                  >
                    {resendLoading ? 'Resending Email...' : 'Resend Verification Email'}
                  </button>
                </div>

                <div className="my-3 flex items-center gap-2">
                  <div className="h-px flex-1 bg-[#E5E7EB]" />
                  <span className="text-[11px] text-[#6B7280]">
                    or sign in with Google
                  </span>
                  <div className="h-px flex-1 bg-[#E5E7EB]" />
                </div>

                <button
                  type="button"
                  onClick={() => {
                    void handleGoogleSignIn();
                  }}
                  disabled={googleLoading || googleRedirecting}
                  className="flex min-h-[44px] h-11 w-full items-center justify-center gap-2 rounded-xl border border-[#E5E7EB] bg-white px-3 text-xs sm:text-sm font-semibold text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F52E5] transition-colors"
                >
                  <GoogleIcon />
                  <span>
                    {googleRedirecting
                      ? 'Redirecting to Google...'
                      : googleLoading
                        ? 'Signing in with Google...'
                        : 'Continue with Google'}
                  </span>
                </button>
              </>
            )}
          </section>

          {/* Symmetric spacer on lg+ keeps the login card centered horizontally */}
          <div aria-hidden="true" className="hidden lg:block lg:w-[254px] shrink-0 pointer-events-none" />
        </div>
      </main>
    </div>
  );
};
