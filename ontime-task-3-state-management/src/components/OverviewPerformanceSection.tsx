import React, { useMemo } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Clock,
  ShieldCheck,
} from 'lucide-react';
import type { AssignmentFilter } from '../types';
import { usePlanner } from '../context/PlannerContext';
import { getCompletionMetrics } from '../utils/schedule';

interface OverviewPerformanceSectionProps {
  onScrollToAssignments?: () => void;
}

/**
 * Recreates the Overview 4-card KPI strip and the wide royal-blue bar chart
 * analytics card ("Test Performance" layout) from the dashboard reference.
 */
export const OverviewPerformanceSection: React.FC<
  OverviewPerformanceSectionProps
> = ({ onScrollToAssignments }) => {
  const { assignments, stats, pomodoro, setFilter, setActiveTab } = usePlanner();
  const focusMinutesLogged = pomodoro.stats.totalFocusMinutes;
  const { total, completed, percentage } = getCompletionMetrics(assignments);

  // Build up to 4 real subject progress bars (or 4 status bars when <2 subjects)
  const chartBars = useMemo(() => {
    const bySubject = new Map<string, { total: number; done: number }>();
    for (const item of assignments) {
      const key = item.subject.trim() || 'General';
      const entry = bySubject.get(key) ?? { total: 0, done: 0 };
      entry.total += 1;
      if (item.completed) entry.done += 1;
      bySubject.set(key, entry);
    }

    if (bySubject.size >= 2) {
      return Array.from(bySubject.entries())
        .sort((a, b) => {
          const pctA = a[1].total > 0 ? a[1].done / a[1].total : 0;
          const pctB = b[1].total > 0 ? b[1].done / b[1].total : 0;
          if (pctB !== pctA) return pctB - pctA;
          return b[1].total - a[1].total;
        })
        .slice(0, 4)
        .map(([subject, data], idx) => {
          const pct =
            data.total > 0 ? Math.round((data.done / data.total) * 100) : 0;
          return {
            label:
              subject.length > 8 ? `${subject.slice(0, 7)}.` : subject,
            fullLabel: `${subject} (${data.done}/${data.total})`,
            percent: pct,
            actualPercent: pct,
            key: `${subject}-${idx}`,
          };
        });
    }

    const safePct = (count: number) =>
      total > 0 ? Math.round((count / total) * 100) : 0;

    return [
      {
        label: 'Overdue',
        fullLabel: `Overdue (${stats.overdue})`,
        percent: safePct(stats.overdue),
        actualPercent: safePct(stats.overdue),
        key: 'overdue',
      },
      {
        label: 'Due 2d',
        fullLabel: `Due in 2 days (${stats.dueSoon})`,
        percent: safePct(stats.dueSoon),
        actualPercent: safePct(stats.dueSoon),
        key: 'soon',
      },
      {
        label: 'Safe',
        fullLabel: `Safe (${stats.safe})`,
        percent: safePct(stats.safe),
        actualPercent: safePct(stats.safe),
        key: 'safe',
      },
      {
        label: 'Done',
        fullLabel: `Completed (${stats.completed})`,
        percent: safePct(stats.completed),
        actualPercent: safePct(stats.completed),
        key: 'done',
      },
    ];
  }, [assignments, stats, total]);

  const overviewCards: {
    label: string;
    value: number;
    filterTarget: AssignmentFilter;
    iconBg: string;
    iconColor: string;
    Icon: React.ComponentType<{ className?: string }>;
  }[] = [
    {
      label: 'Overdue',
      value: stats.overdue,
      filterTarget: 'pending',
      iconBg: 'bg-red-50',
      iconColor: 'text-red-500',
      Icon: AlertTriangle,
    },
    {
      label: 'Due in 2d',
      value: stats.dueSoon,
      filterTarget: 'pending',
      iconBg: 'bg-amber-50',
      iconColor: 'text-amber-500',
      Icon: Clock,
    },
    {
      label: 'Safe',
      value: stats.safe,
      filterTarget: 'pending',
      iconBg: 'bg-emerald-50',
      iconColor: 'text-emerald-600',
      Icon: ShieldCheck,
    },
    {
      label: 'Completed',
      value: stats.completed,
      filterTarget: 'completed',
      iconBg: 'bg-blue-50',
      iconColor: 'text-[#2456F5]',
      Icon: Award,
    },
  ];

  const standingLabel =
    total === 0
      ? 'Ready'
      : percentage >= 80
      ? 'A+'
      : percentage >= 60
      ? 'B+'
      : percentage >= 40
      ? 'On Track'
      : 'Focus';

  return (
    <div className="space-y-6">
      {/* Overview 4-Card KPI Strip */}
      <section aria-labelledby="overview-heading">
        <div className="flex items-center justify-between gap-3 mb-3.5">
          <h2
            id="overview-heading"
            className="font-display text-base font-bold text-[#111827]"
          >
            Overview
          </h2>
          <button
            type="button"
            onClick={() => {
              setFilter('all');
              onScrollToAssignments?.();
            }}
            className="text-xs font-medium text-[#6B7280] hover:text-[#111827] transition-colors whitespace-nowrap"
          >
            See all...
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-4">
          {overviewCards.map(({ label, value, filterTarget, iconBg, iconColor, Icon }) => (
            <button
              key={label}
              type="button"
              onClick={() => {
                setFilter(filterTarget);
                onScrollToAssignments?.();
              }}
              className="group flex flex-col items-center justify-center rounded-2xl bg-white px-3 py-5 text-center shadow-[0_4px_20px_rgba(15,23,42,0.04)] border border-slate-100/90 hover:border-slate-200 hover:shadow-[0_6px_24px_rgba(15,23,42,0.06)] transition-all"
            >
              <div
                className={`flex h-11 w-11 items-center justify-center rounded-2xl ${iconBg} ${iconColor} transition-transform duration-200 group-hover:scale-105`}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
              </div>
              <span className="mt-3 font-display text-2xl font-bold tracking-tight text-[#111827] tabular-nums">
                {value}
              </span>
              <span className="mt-0.5 text-xs font-medium text-[#6B7280]">
                {label}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* Study Progress / Performance Bar Chart Card */}
      <section aria-labelledby="performance-heading">
        <div className="flex items-center justify-between gap-3 mb-3.5">
          <h2
            id="performance-heading"
            className="font-display text-base font-bold text-[#111827]"
          >
            Study Progress
          </h2>
          <button
            type="button"
            onClick={() => setActiveTab('plan')}
            className="text-xs font-medium text-[#6B7280] hover:text-[#111827] transition-colors whitespace-nowrap"
          >
            Plan my week...
          </button>
        </div>

        <div className="rounded-2xl bg-white p-5 sm:p-6 shadow-[0_4px_20px_rgba(15,23,42,0.04)] border border-slate-100/90">
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-12 sm:items-center">
            {/* Left Metric Stack */}
            <div className="sm:col-span-4 space-y-4">
              <div>
                <p className="font-display text-lg font-bold text-[#111827] tabular-nums">
                  {completed}/{total}
                </p>
                <p className="text-xs text-[#6B7280]">Tasks Completed</p>
              </div>
              <div>
                <p className="font-display text-lg font-bold text-[#111827]">
                  {standingLabel}
                </p>
                <p className="text-xs text-[#6B7280]">
                  Standing · {focusMinutesLogged}m focused
                </p>
              </div>
              <div>
                <p
                  data-testid="completion-percentage"
                  className="font-display text-lg font-bold text-[#111827] tabular-nums"
                >
                  {percentage}%
                </p>
                <p className="text-xs text-[#6B7280]">Completion Rate</p>
              </div>
            </div>

            {/* Right Royal-Blue Vertical Bar Chart */}
            <div className="sm:col-span-8">
              <div className="relative h-44 flex flex-col justify-between">
                {/* Grid lines 100%, 60%, 40%, 0% */}
                {[100, 60, 40, 0].map((tick) => (
                  <div key={tick} className="flex items-center gap-2.5">
                    <span className="w-8 text-right font-mono text-[10px] text-[#9CA3AF] tabular-nums shrink-0">
                      {tick}%
                    </span>
                    <div className="h-px flex-1 bg-slate-100" />
                  </div>
                ))}

                {/* Bar overlay */}
                <div className="absolute inset-y-2 left-10 right-2 flex items-end justify-around gap-3 pt-1">
                  {chartBars.map((bar) => (
                    <div
                      key={bar.key}
                      title={`${bar.fullLabel}: ${bar.actualPercent}%`}
                      className="flex h-full flex-1 flex-col items-center justify-end"
                    >
                      <div className="flex h-full w-7 sm:w-8 items-end overflow-hidden rounded-t-md bg-[#F3F5FA]">
                        <div
                          className="w-full rounded-t-md bg-[#2456F5] transition-[height] duration-300"
                          style={{
                            height:
                              bar.percent > 0
                                ? `${Math.max(bar.percent, 10)}%`
                                : '5px',
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* X-axis Labels */}
              <div className="mt-2 ml-10 mr-2 flex items-center justify-around gap-3">
                {chartBars.map((bar) => (
                  <span
                    key={bar.key}
                    className="flex-1 truncate text-center text-[11px] font-medium text-[#374151]"
                  >
                    {bar.label}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Completed Quick Indicator if all done */}
      {total > 0 && completed === total && (
        <div className="flex items-center gap-2.5 rounded-2xl bg-white px-4 py-3 text-xs font-medium text-emerald-700 shadow-[0_2px_12px_rgba(15,23,42,0.03)] border border-emerald-100">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>All current assignments are completed.</span>
        </div>
      )}
    </div>
  );
};
