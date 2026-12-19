import React from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Pencil,
  RotateCcw,
  ShieldCheck,
  Timer,
  Trash2,
} from 'lucide-react';
import type { Assignment, DeadlineStatus } from '../types';
import {
  formatDisplayDueDate,
  formatRelativeDeadline,
  getDeadlineStatus,
} from '../utils/assignments';

interface AssignmentCardProps {
  assignment: Assignment;
  now: Date;
  onToggleDone: (assignment: Assignment) => void;
  onEdit: (assignment: Assignment) => void;
  onDelete: (assignment: Assignment) => void;
  onFocus?: (assignment: Assignment) => void;
}

const STATUS_STYLES: Record<
  DeadlineStatus,
  {
    container: string;
    stripe: string;
    labelText: string;
    labelColor: string;
    Icon: React.ComponentType<{ className?: string }>;
  }
> = {
  overdue: {
    container: 'border-red-100 bg-white',
    stripe: 'bg-red-500',
    labelText: 'Overdue',
    labelColor: 'text-red-600',
    Icon: AlertCircle,
  },
  due_soon: {
    container: 'border-amber-100 bg-white',
    stripe: 'bg-amber-500',
    labelText: 'Due soon',
    labelColor: 'text-amber-700',
    Icon: Clock,
  },
  safe: {
    container: 'border-emerald-100 bg-white',
    stripe: 'bg-emerald-500',
    labelText: 'Safe',
    labelColor: 'text-emerald-700',
    Icon: ShieldCheck,
  },
  completed: {
    container: 'border-slate-100 bg-slate-50/90',
    stripe: 'bg-[#2456F5]',
    labelText: 'Completed',
    labelColor: 'text-[#6B7280]',
    Icon: CheckCircle2,
  },
};

const PRIORITY_LABELS = {
  low: 'Low priority',
  medium: 'Medium priority',
  high: 'High priority',
} as const;

/**
 * Reusable assignment card showing semantic status colors (red/yellow/green/grey),
 * accessible status labels, deadline metadata, and done/edit/delete actions.
 */
export const AssignmentCard: React.FC<AssignmentCardProps> = ({
  assignment,
  now,
  onToggleDone,
  onEdit,
  onDelete,
  onFocus,
}) => {
  const status = getDeadlineStatus(assignment, now);
  const style = STATUS_STYLES[status];
  const StatusIcon = style.Icon;
  const relativeText = formatRelativeDeadline(
    assignment.dueDate,
    assignment.completed,
    now
  );

  return (
    <article
      data-status={status}
      className={`rounded-2xl border p-4 sm:p-5 transition-all shadow-[0_4px_16px_rgba(15,23,42,0.04)] ${style.container}`}
    >
      {/* Top unboxed status & deadline line */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
        <div className={`flex items-center gap-2 ${style.labelColor}`}>
          <span aria-hidden="true" className={`h-4 w-[3px] rounded-full ${style.stripe}`} />
          <StatusIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{style.labelText}</span>
          {!assignment.completed && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{relativeText}</span>
            </>
          )}
        </div>

        <span className="font-mono text-xs text-slate-600 tabular-nums">
          {formatDisplayDueDate(assignment.dueDate)}
        </span>
      </div>

      {/* Title & unboxed metadata */}
      <div className="mt-2.5">
        <h3
          className={`font-display text-base font-semibold leading-snug ${
            assignment.completed
              ? 'text-slate-500 line-through'
              : 'text-slate-900'
          }`}
        >
          {assignment.title}
        </h3>

        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600">
          <span className="font-medium text-slate-800">{assignment.subject}</span>
          <span aria-hidden="true">·</span>
          <span>{PRIORITY_LABELS[assignment.priority]}</span>
        </p>

        {assignment.description && (
          <p
            className={`mt-2 text-sm leading-relaxed ${
              assignment.completed ? 'text-slate-500' : 'text-slate-700'
            }`}
          >
            {assignment.description}
          </p>
        )}
      </div>

      {/* Action row (>= 44px touch targets for mobile thumb ergonomics) */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-900/10 pt-3">
        <button
          type="button"
          onClick={() => onToggleDone(assignment)}
          aria-label={
            assignment.completed
              ? `Mark "${assignment.title}" as pending`
              : `Mark "${assignment.title}" as done`
          }
          className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
            assignment.completed
              ? 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
              : 'bg-[#2456F5] text-white hover:bg-[#1D4ED8]'
          }`}
        >
          {assignment.completed ? (
            <>
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reopen</span>
            </>
          ) : (
            <>
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Mark as done</span>
            </>
          )}
        </button>

        <div className="flex flex-wrap items-center gap-1.5">
          {!assignment.completed && onFocus && (
            <button
              type="button"
              onClick={() => onFocus(assignment)}
              aria-label={`Focus on "${assignment.title}"`}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs font-medium text-[#2456F5] hover:bg-blue-50 transition-colors whitespace-nowrap"
            >
              <Timer className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Focus</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onEdit(assignment)}
            aria-label={`Edit "${assignment.title}"`}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl border border-slate-300/80 bg-white/85 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-white transition-colors whitespace-nowrap"
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Edit</span>
          </button>

          <button
            type="button"
            onClick={() => onDelete(assignment)}
            aria-label={`Delete "${assignment.title}"`}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl border border-red-200 bg-white/85 px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-50 transition-colors whitespace-nowrap"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Delete</span>
          </button>
        </div>
      </div>
    </article>
  );
};
