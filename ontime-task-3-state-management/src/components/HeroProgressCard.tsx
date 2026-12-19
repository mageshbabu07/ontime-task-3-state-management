import React from 'react';
import { ArrowRight, Sparkles } from 'lucide-react';
import type { Assignment } from '../types';
import { getCompletionMetrics } from '../utils/schedule';

interface HeroProgressCardProps {
  assignments: Assignment[];
  dueWithin24hCount: number;
  onViewPending: () => void;
  onOpenPlan: () => void;
  onAddAssignment: () => void;
}

/**
 * Featured progress summary card with circular SVG completion ring,
 * real deadline completion percentage, and direct primary action.
 */
export const HeroProgressCard: React.FC<HeroProgressCardProps> = ({
  assignments,
  dueWithin24hCount,
  onViewPending,
  onOpenPlan,
  onAddAssignment,
}) => {
  const { total, completed, pending, percentage } =
    getCompletionMetrics(assignments);

  const radius = 34;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset =
    circumference - (percentage / 100) * circumference;

  const headline =
    total === 0
      ? 'Start your study plan by adding your first assignment.'
      : pending === 0
      ? `All ${total} assignments are completed. Great work.`
      : dueWithin24hCount > 0
      ? `${dueWithin24hCount} ${
          dueWithin24hCount === 1 ? 'task is' : 'tasks are'
        } due within 24 hours.`
      : `${completed} of ${total} tasks done. ${pending} pending ahead.`;

  return (
    <section
      aria-label="Assignment progress summary"
      className="relative overflow-hidden rounded-3xl bg-[#0C3B5E] p-6 text-white shadow-[0_12px_30px_-12px_rgba(12,59,94,0.45)]"
    >
      {/* Subtle geometric ring accents matching SaaS card motif */}
      <div
        aria-hidden="true"
        className="pointer-events-none -top-12 -left-10 absolute h-40 w-40 rounded-full border-[18px] border-white/[0.05]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none -bottom-16 right-8 absolute h-48 w-48 rounded-full border-[22px] border-sky-300/[0.07]"
      />

      <div className="relative flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="max-w-md">
          <p className="text-xs font-medium tracking-wide text-sky-200">
            Progress overview
          </p>
          <h2 className="mt-1.5 font-display text-lg font-semibold leading-snug text-white sm:text-xl text-balance">
            {headline}
          </h2>

          <div className="mt-4 flex flex-wrap items-center gap-2.5">
            {total === 0 ? (
              <button
                type="button"
                onClick={onAddAssignment}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-sky-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-300 transition-colors whitespace-nowrap shrink-0"
              >
                <span>Add assignment</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onViewPending}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-sky-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-300 transition-colors whitespace-nowrap shrink-0"
                >
                  <span>{pending > 0 ? 'View pending' : 'View all tasks'}</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={onOpenPlan}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-3.5 py-2 text-xs font-medium text-white hover:bg-white/15 transition-colors whitespace-nowrap shrink-0"
                >
                  <Sparkles className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
                  <span>Plan my week</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Circular SVG Completion Gauge */}
        <div className="flex items-center gap-4 self-start sm:self-center shrink-0">
          <div className="relative flex h-24 w-24 items-center justify-center">
            <svg
              className="h-24 w-24 -rotate-90"
              viewBox="0 0 88 88"
              role="img"
              aria-label={`${percentage}% assignments completed`}
            >
              <circle
                cx="44"
                cy="44"
                r={radius}
                fill="none"
                stroke="rgba(255,255,255,0.16)"
                strokeWidth="7"
              />
              <circle
                cx="44"
                cy="44"
                r={radius}
                fill="none"
                stroke="#38BDF8"
                strokeWidth="7"
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={strokeDashoffset}
                className="transition-[stroke-dashoffset] duration-300"
              />
            </svg>
            <span
              data-testid="completion-percentage"
              className="absolute font-mono text-base font-bold text-white tabular-nums"
            >
              {percentage}%
            </span>
          </div>
        </div>
      </div>
    </section>
  );
};
