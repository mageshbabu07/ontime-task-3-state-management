import React, { useState } from 'react';
import { Check, ListChecks, Plus, Trash2 } from 'lucide-react';
import { usePlanner } from '../context/PlannerContext';
import { TODO_TEXT_MAX_LENGTH, validateTodoText } from '../utils/todos';

/**
 * Lightweight personal To-Do checklist card, completely independent from formal Assignments.
 */
export const QuickTodoCard: React.FC = () => {
  const {
    sortedTodos,
    todoMetrics,
    addTodo,
    toggleTodo,
    deleteTodo,
    clearCompletedTodos,
  } = usePlanner();

  const [text, setText] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const error = validateTodoText(text);
    if (error) {
      setErrorMsg(error);
      return;
    }
    addTodo(text);
    setText('');
    setErrorMsg(null);
  };

  return (
    <section
      aria-labelledby="quick-todo-heading"
      data-testid="quick-todo-card"
      className="rounded-2xl border border-slate-100 bg-white p-5 shadow-[0_4px_16px_rgba(15,23,42,0.04)]"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ListChecks
            className="h-4 w-4 text-[#2456F5] shrink-0"
            aria-hidden="true"
          />
          <h2
            id="quick-todo-heading"
            className="font-display text-base font-bold text-[#111827]"
          >
            Quick To-Do
          </h2>
        </div>

        <div className="flex items-center gap-2.5">
          <span className="text-xs text-[#6B7280] tabular-nums">
            {todoMetrics.pending} left
          </span>
          {todoMetrics.completed > 0 && (
            <button
              type="button"
              onClick={clearCompletedTodos}
              className="text-xs font-medium text-[#2456F5] hover:underline whitespace-nowrap"
            >
              Clear done
            </button>
          )}
        </div>
      </div>

      <form onSubmit={handleSubmit} noValidate className="mt-3.5">
        <div className="flex items-center gap-2">
          <label htmlFor="quick-todo-input" className="sr-only">
            Add a quick to-do
          </label>
          <input
            id="quick-todo-input"
            type="text"
            maxLength={TODO_TEXT_MAX_LENGTH}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (errorMsg) setErrorMsg(null);
            }}
            placeholder="Quick reminder or study check..."
            aria-invalid={Boolean(errorMsg)}
            className="min-h-[42px] flex-1 rounded-xl border border-slate-200 bg-[#F8F9FB] px-3 py-2 text-xs text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#2456F5] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2456F5]/15"
          />
          <button
            type="submit"
            aria-label="Add to-do"
            className="inline-flex min-h-[42px] min-w-[42px] items-center justify-center rounded-xl bg-[#2456F5] px-3 text-white hover:bg-[#1D4ED8] transition-colors shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {errorMsg && (
          <p role="alert" className="mt-1.5 text-xs font-medium text-red-600">
            {errorMsg}
          </p>
        )}
      </form>

      <div className="mt-3.5 space-y-2" data-testid="todo-list">
        {sortedTodos.length > 0 ? (
          sortedTodos.map((item) => (
            <div
              key={item.id}
              className={`flex items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 transition-colors ${
                item.completed
                  ? 'border-slate-100 bg-slate-50/70'
                  : 'border-slate-100 bg-[#F8F9FB]'
              }`}
            >
              <button
                type="button"
                role="checkbox"
                aria-checked={item.completed}
                aria-label={
                  item.completed
                    ? `Mark "${item.text}" as incomplete`
                    : `Mark "${item.text}" as completed`
                }
                onClick={() => toggleTodo(item)}
                className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
              >
                <span
                  aria-hidden="true"
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors ${
                    item.completed
                      ? 'border-[#2456F5] bg-[#2456F5] text-white'
                      : 'border-slate-300 bg-white text-transparent'
                  }`}
                >
                  <Check className="h-3 w-3" />
                </span>
                <span
                  className={`truncate text-xs font-medium ${
                    item.completed
                      ? 'text-slate-400 line-through'
                      : 'text-[#111827]'
                  }`}
                >
                  {item.text}
                </span>
              </button>

              <button
                type="button"
                onClick={() => deleteTodo(item.id)}
                aria-label={`Delete "${item.text}"`}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600 transition-colors"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          ))
        ) : (
          <p className="rounded-xl border border-dashed border-slate-200 bg-[#F8F9FB] px-3 py-4 text-center text-xs text-[#6B7280]">
            No quick to-dos yet. Track small study steps separately from deadlines.
          </p>
        )}
      </div>
    </section>
  );
};
