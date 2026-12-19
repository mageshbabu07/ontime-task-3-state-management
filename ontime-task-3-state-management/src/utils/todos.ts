import type { TodoItem } from '../types';
import { generateSecureId } from './random';

export const TODO_TEXT_MAX_LENGTH = 160;

/**
 * Validates a lightweight To-Do text input.
 */
export function validateTodoText(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) {
    return 'Enter a task to add to your To-Do list.';
  }
  if (trimmed.length > TODO_TEXT_MAX_LENGTH) {
    return `To-Do must be ${TODO_TEXT_MAX_LENGTH} characters or less.`;
  }
  return null;
}

/**
 * Builds a new lightweight TodoItem owned by userId.
 */
export function createTodoItem(
  userId: string,
  text: string,
  now: Date = new Date()
): TodoItem {
  const timestamp = now.toISOString();
  return {
    id: generateSecureId('todo', now.getTime(), 8),
    userId,
    text: text.trim().slice(0, TODO_TEXT_MAX_LENGTH),
    completed: false,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

/**
 * Orders To-Dos with pending items first (newest created first),
 * followed by completed items (most recently updated/created first).
 */
export function sortTodos(todos: TodoItem[]): TodoItem[] {
  return [...todos].sort((a, b) => {
    if (a.completed !== b.completed) {
      return a.completed ? 1 : -1;
    }
    const timeA = Date.parse(a.createdAt) || 0;
    const timeB = Date.parse(b.createdAt) || 0;
    if (timeB !== timeA) {
      return timeB - timeA;
    }
    return a.text.localeCompare(b.text);
  });
}

/**
 * Computes completion counts for the To-Do checklist.
 */
export function getTodoMetrics(todos: Pick<TodoItem, 'completed'>[]): {
  total: number;
  completed: number;
  pending: number;
} {
  const total = todos.length;
  const completed = todos.filter((item) => item.completed).length;
  return {
    total,
    completed,
    pending: total - completed,
  };
}
