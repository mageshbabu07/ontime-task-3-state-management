import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TODO_TEXT_MAX_LENGTH,
  createTodoItem,
  getTodoMetrics,
  sortTodos,
  validateTodoText,
} from './todos';
import type { TodoItem } from '../types';

test('validateTodoText rejects empty and oversized inputs and accepts valid text', () => {
  assert.equal(validateTodoText('   '), 'Enter a task to add to your To-Do list.');
  assert.equal(
    validateTodoText('a'.repeat(TODO_TEXT_MAX_LENGTH + 1)),
    `To-Do must be ${TODO_TEXT_MAX_LENGTH} characters or less.`
  );
  assert.equal(validateTodoText('Print lab worksheet'), null);
});

test('createTodoItem builds trimmed pending item owned by userId', () => {
  const now = new Date('2026-12-15T10:00:00Z');
  const todo = createTodoItem('user_1', '  Email TA about office hours  ', now);
  assert.equal(todo.userId, 'user_1');
  assert.equal(todo.text, 'Email TA about office hours');
  assert.equal(todo.completed, false);
  assert.equal(todo.createdAt, '2026-12-15T10:00:00.000Z');
  assert.ok(todo.id.startsWith('todo_'));
});

test('sortTodos places pending items before completed and orders newest first', () => {
  const todos: TodoItem[] = [
    {
      id: 't1',
      userId: 'u1',
      text: 'Done item',
      completed: true,
      createdAt: '2026-12-15T12:00:00Z',
      updatedAt: '2026-12-15T12:00:00Z',
    },
    {
      id: 't2',
      userId: 'u1',
      text: 'Older pending',
      completed: false,
      createdAt: '2026-12-15T08:00:00Z',
      updatedAt: '2026-12-15T08:00:00Z',
    },
    {
      id: 't3',
      userId: 'u1',
      text: 'Newer pending',
      completed: false,
      createdAt: '2026-12-15T11:00:00Z',
      updatedAt: '2026-12-15T11:00:00Z',
    },
  ];

  assert.deepEqual(
    sortTodos(todos).map((t) => t.id),
    ['t3', 't2', 't1']
  );

  assert.deepEqual(getTodoMetrics(todos), {
    total: 3,
    completed: 1,
    pending: 2,
  });
});
