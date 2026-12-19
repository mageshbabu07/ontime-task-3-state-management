import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  buildDayStrip,
  getAssignmentDateKey,
  getAssignmentsForDateKey,
  getCompletionMetrics,
  toDateKey,
} from './schedule';
import type { Assignment } from '../types';

const BASE_NOW = new Date('2026-12-14T09:00:00');

test('toDateKey and getAssignmentDateKey normalize local YYYY-MM-DD keys', () => {
  assert.equal(toDateKey(BASE_NOW), '2026-12-14');
  assert.equal(getAssignmentDateKey('2026-12-16T23:59'), '2026-12-16');
  assert.equal(getAssignmentDateKey('2026-12-18'), '2026-12-18');
  assert.equal(getAssignmentDateKey('invalid-date'), null);
});

test('buildDayStrip generates 5 consecutive days and flags today accurately', () => {
  const start = addDays(BASE_NOW, -1);
  const strip = buildDayStrip(start, BASE_NOW, 5);
  assert.equal(strip.length, 5);
  assert.deepEqual(
    strip.map((d) => d.dateKey),
    ['2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17']
  );
  assert.equal(strip[0].isToday, false);
  assert.equal(strip[1].isToday, true);
});

test('getAssignmentsForDateKey filters and sorts matching day assignments', () => {
  const base: Omit<Assignment, 'id' | 'dueDate' | 'priority' | 'completed' | 'title'> = {
    userId: 'u1',
    subject: 'Physics',
    description: '',
    createdAt: '2026-12-10T00:00:00Z',
    updatedAt: '2026-12-10T00:00:00Z',
  };

  const items: Assignment[] = [
    { ...base, id: 'a1', title: 'Evening Quiz', dueDate: '2026-12-14T20:00', priority: 'medium', completed: false },
    { ...base, id: 'a2', title: 'Morning Lab', dueDate: '2026-12-14T09:30', priority: 'high', completed: false },
    { ...base, id: 'a3', title: 'Next Day Essay', dueDate: '2026-12-15T14:00', priority: 'low', completed: false },
  ];

  const dec14 = getAssignmentsForDateKey(items, '2026-12-14');
  assert.deepEqual(
    dec14.map((a) => a.id),
    ['a2', 'a1']
  );
});

test('getCompletionMetrics computes accurate percentage and empty-state zero', () => {
  assert.deepEqual(getCompletionMetrics([]), {
    total: 0,
    completed: 0,
    pending: 0,
    percentage: 0,
  });

  assert.deepEqual(
    getCompletionMetrics([
      { completed: true },
      { completed: true },
      { completed: true },
      { completed: true },
      { completed: false },
    ]),
    {
      total: 5,
      completed: 4,
      pending: 1,
      percentage: 80,
    }
  );
});
