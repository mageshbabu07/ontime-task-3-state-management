import React from 'react';
import { Check, Circle } from 'lucide-react';
import { evaluatePasswordPolicy } from '../utils/auth';

interface PasswordStrengthIndicatorProps {
  password: string;
  id?: string;
}

const STRENGTH_BAR_COLORS: Record<number, string> = {
  0: 'bg-slate-200',
  1: 'bg-red-500',
  2: 'bg-amber-500',
  3: 'bg-blue-600',
  4: 'bg-emerald-600',
};

const STRENGTH_TEXT_COLORS: Record<number, string> = {
  0: 'text-[#6B7280]',
  1: 'text-red-700',
  2: 'text-amber-700',
  3: 'text-blue-700',
  4: 'text-emerald-700',
};

export const PasswordStrengthIndicator: React.FC<PasswordStrengthIndicatorProps> = ({
  password,
  id = 'password-policy-requirements',
}) => {
  const evaluation = evaluatePasswordPolicy(password);
  const { checks, strengthScore, strengthLabel } = evaluation;

  const requirements = [
    { key: 'minLength', label: '8+ characters', met: checks.minLength },
    { key: 'hasUppercase', label: 'Uppercase (A–Z)', met: checks.hasUppercase },
    { key: 'hasLowercase', label: 'Lowercase (a–z)', met: checks.hasLowercase },
    { key: 'hasNumber', label: 'Number (0–9)', met: checks.hasNumber },
    { key: 'hasSpecial', label: 'Special (!@#$...)', met: checks.hasSpecial },
  ] as const;

  return (
    <div id={id} className="mt-2 rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] px-3 py-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-[#374151]">Password strength</span>
        <span
          aria-live="polite"
          className={`font-semibold ${STRENGTH_TEXT_COLORS[strengthScore]}`}
        >
          {strengthScore === 0 ? 'Not set' : strengthLabel}
        </span>
      </div>

      <div
        role="progressbar"
        aria-label="Password strength"
        aria-valuemin={0}
        aria-valuemax={4}
        aria-valuenow={strengthScore}
        aria-valuetext={
          strengthScore === 0
            ? 'Not set'
            : `${strengthLabel} (${strengthScore} out of 4)`
        }
        className="grid grid-cols-4 gap-1.5"
      >
        {[1, 2, 3, 4].map((segment) => (
          <div
            key={segment}
            className={`h-1.5 rounded-full transition-colors duration-200 ${
              strengthScore >= segment
                ? STRENGTH_BAR_COLORS[strengthScore]
                : 'bg-slate-200'
            }`}
          />
        ))}
      </div>

      <ul
        aria-label="Password requirements"
        className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] sm:text-xs"
      >
        {requirements.map((req) => (
          <li
            key={req.key}
            className={`flex items-center gap-1.5 ${
              req.met ? 'font-medium text-emerald-700' : 'text-[#4B5563]'
            }`}
          >
            {req.met ? (
              <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" />
            ) : (
              <Circle className="h-3 w-3 shrink-0 text-[#9CA3AF]" aria-hidden="true" />
            )}
            <span>{req.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};
