import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type {
  AssignmentFormErrors,
  AssignmentFormInput,
  Priority,
} from '../types';
import { usePlanner } from '../context/PlannerContext';
import {
  DESCRIPTION_MAX_LENGTH,
  SUBJECT_MAX_LENGTH,
  TITLE_MAX_LENGTH,
  getDefaultDueDateInput,
  validateAssignmentForm,
} from '../utils/assignments';

const PRIORITIES: { value: Priority; label: string }[] = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

/**
 * Mobile-friendly bottom sheet / desktop modal for adding or editing an assignment.
 */
export const AssignmentFormModal: React.FC = () => {
  const {
    isAssignmentModalOpen: isOpen,
    editingAssignment,
    closeAssignmentModal: onClose,
    saveAssignment: onSave,
  } = usePlanner();

  const [subject, setSubject] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [priority, setPriority] = useState<Priority>('medium');
  const [errors, setErrors] = useState<AssignmentFormErrors>({});

  useEffect(() => {
    if (!isOpen) return;
    if (editingAssignment) {
      setSubject(editingAssignment.subject);
      setTitle(editingAssignment.title);
      setDescription(editingAssignment.description);
      setDueDate(editingAssignment.dueDate);
      setPriority(editingAssignment.priority);
    } else {
      setSubject('');
      setTitle('');
      setDescription('');
      setDueDate(getDefaultDueDateInput());
      setPriority('medium');
    }
    setErrors({});
  }, [isOpen, editingAssignment]);

  if (!isOpen) {
    return null;
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const input: AssignmentFormInput = {
      subject,
      title,
      description,
      dueDate,
      priority,
    };

    // When editing an already-overdue assignment without changing its due date, permit saving edits to title/notes.
    const unchangedExistingDueDate =
      Boolean(editingAssignment) && editingAssignment?.dueDate === dueDate;

    const validation = validateAssignmentForm(input, {
      allowPastDueDate: unchangedExistingDueDate,
    });
    setErrors(validation);

    if (Object.keys(validation).length > 0) {
      return;
    }

    onSave(
      {
        subject: subject.trim(),
        title: title.trim(),
        description: description.trim(),
        dueDate: dueDate.trim(),
        priority,
      },
      editingAssignment?.id
    );
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-sm sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="assignment-modal-title"
    >
      <div className="max-h-[92vh] w-full sm:max-w-lg overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-white p-5 sm:p-6 shadow-xl border border-sky-100">
        {/* Mobile grab handle */}
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-slate-300 sm:hidden" />

        <div className="flex items-center justify-between gap-4">
          <h2
            id="assignment-modal-title"
            className="font-display text-lg font-bold text-slate-900"
          >
            {editingAssignment ? 'Edit assignment' : 'Add assignment'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close assignment form"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="mt-4 space-y-4">
          <div>
            <label
              htmlFor="assignment-subject"
              className="block text-sm font-medium text-slate-800"
            >
              Subject <span className="text-red-600">*</span>
            </label>
            <input
              id="assignment-subject"
              type="text"
              maxLength={SUBJECT_MAX_LENGTH}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="e.g., Calculus II"
              aria-invalid={Boolean(errors.subject)}
              className="mt-1.5 block min-h-[44px] w-full rounded-2xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
            />
            {errors.subject && (
              <p role="alert" className="mt-1 text-xs font-medium text-red-600">
                {errors.subject}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="assignment-title"
              className="block text-sm font-medium text-slate-800"
            >
              Assignment title <span className="text-red-600">*</span>
            </label>
            <input
              id="assignment-title"
              type="text"
              maxLength={TITLE_MAX_LENGTH}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Problem Set 4"
              aria-invalid={Boolean(errors.title)}
              className="mt-1.5 block min-h-[44px] w-full rounded-2xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
            />
            {errors.title && (
              <p role="alert" className="mt-1 text-xs font-medium text-red-600">
                {errors.title}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="assignment-due"
              className="block text-sm font-medium text-slate-800"
            >
              Due date &amp; time <span className="text-red-600">*</span>
            </label>
            <input
              id="assignment-due"
              type="datetime-local"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              aria-invalid={Boolean(errors.dueDate)}
              className="mt-1.5 block min-h-[44px] w-full rounded-2xl border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
            />
            {errors.dueDate && (
              <p role="alert" className="mt-1 text-xs font-medium text-red-600">
                {errors.dueDate}
              </p>
            )}
          </div>

          <div>
            <span className="block text-sm font-medium text-slate-800">
              Priority
            </span>
            <div className="mt-1.5 grid grid-cols-3 gap-2" role="radiogroup" aria-label="Priority">
              {PRIORITIES.map((option) => {
                const active = priority === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setPriority(option.value)}
                    className={`min-h-[44px] rounded-xl border px-3 py-2 text-sm font-medium transition-colors ${
                      active
                        ? 'border-[#2456F5] bg-[#2456F5] text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            {errors.priority && (
              <p role="alert" className="mt-1 text-xs font-medium text-red-600">
                {errors.priority}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="assignment-description"
              className="block text-sm font-medium text-slate-800"
            >
              Description <span className="text-xs font-normal text-slate-500">(optional)</span>
            </label>
            <textarea
              id="assignment-description"
              rows={3}
              maxLength={DESCRIPTION_MAX_LENGTH}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Chapters, submission link, or rubric notes..."
              className="mt-1.5 block w-full rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
            />
            {errors.description && (
              <p role="alert" className="mt-1 text-xs font-medium text-red-600">
                {errors.description}
              </p>
            )}
          </div>

          <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-2xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="min-h-[44px] rounded-xl bg-[#2456F5] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#1D4ED8] transition-colors"
            >
              {editingAssignment ? 'Save changes' : 'Add assignment'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
