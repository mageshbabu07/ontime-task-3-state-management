import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPTCHA_CHARSET,
  filterAssignments,
  generateCaptchaText,
  getDeadlineStatus,
  isDueWithin24Hours,
  sortAssignmentsByDueDate,
  validateAssignmentForm,
  validateAuthForm,
  validateCaptchaInput,
} from './assignments';
import type { Assignment } from '../types';

const NOW = new Date('2026-12-12T10:00:00');

test('getDeadlineStatus returns overdue when due date is in the past and pending', () => {
  assert.equal(
    getDeadlineStatus({ dueDate: '2026-12-12T09:00', completed: false }, NOW),
    'overdue'
  );
});

test('getDeadlineStatus returns due_soon when due within 48 hours', () => {
  assert.equal(
    getDeadlineStatus({ dueDate: '2026-12-14T09:59', completed: false }, NOW),
    'due_soon'
  );
  assert.equal(
    getDeadlineStatus({ dueDate: '2026-12-12T10:00', completed: false }, NOW),
    'due_soon'
  );
});

test('getDeadlineStatus returns safe when due in more than 48 hours', () => {
  assert.equal(
    getDeadlineStatus({ dueDate: '2026-12-14T10:01', completed: false }, NOW),
    'safe'
  );
});

test('getDeadlineStatus returns completed regardless of due date when done', () => {
  assert.equal(
    getDeadlineStatus({ dueDate: '2026-12-01T10:00', completed: true }, NOW),
    'completed'
  );
});

test('isDueWithin24Hours detects pending assignments due within 24 hours only', () => {
  assert.equal(
    isDueWithin24Hours({ dueDate: '2026-12-13T09:00', completed: false }, NOW),
    true
  );
  assert.equal(
    isDueWithin24Hours({ dueDate: '2026-12-13T11:00', completed: false }, NOW),
    false
  );
  assert.equal(
    isDueWithin24Hours({ dueDate: '2026-12-12T09:00', completed: false }, NOW),
    false
  );
  assert.equal(
    isDueWithin24Hours({ dueDate: '2026-12-13T09:00', completed: true }, NOW),
    false
  );
});

test('validateAssignmentForm rejects missing required fields and past due dates', () => {
  const errors = validateAssignmentForm(
    {
      subject: '   ',
      title: '',
      description: '',
      dueDate: '2026-12-12T08:00',
      priority: 'medium',
    },
    { now: NOW }
  );

  assert.equal(errors.subject, 'Subject is required.');
  assert.equal(errors.title, 'Assignment title is required.');
  assert.equal(errors.dueDate, 'Due date cannot be in the past.');
});

test('validateAssignmentForm accepts valid future assignment and allows past due date only when explicitly permitted', () => {
  const validErrors = validateAssignmentForm(
    {
      subject: 'Calculus II',
      title: 'Problem Set 5',
      description: 'Complete odd exercises in Chapter 7.',
      dueDate: '2026-12-15T23:59',
      priority: 'high',
    },
    { now: NOW }
  );
  assert.deepEqual(validErrors, {});

  const editOverdueErrors = validateAssignmentForm(
    {
      subject: 'History 101',
      title: 'Primary Source Essay',
      description: '',
      dueDate: '2026-12-10T23:59',
      priority: 'medium',
    },
    { now: NOW, allowPastDueDate: true }
  );
  assert.deepEqual(editOverdueErrors, {});
});

test('validateAuthForm validates login (email + password + CAPTCHA) and signup (name + email + strong password + confirmation)', () => {
  const signupErrors = validateAuthForm('signup', {
    name: 'A',
    email: 'not-an-email',
    password: '123',
    confirmPassword: '',
  });
  assert.equal(signupErrors.name, 'Name must be at least 2 characters.');
  assert.equal(signupErrors.email, 'Enter a valid email address.');
  assert.match(signupErrors.password || '', /at least 8 characters/i);
  assert.equal(signupErrors.confirmPassword, 'Please confirm your password.');

  const weakSignup = validateAuthForm('signup', {
    name: 'Jordan Kim',
    email: 'jordan.kim@gmail.com',
    password: 'password123',
    confirmPassword: 'differentPassword1!',
  });
  assert.match(weakSignup.password || '', /uppercase, lowercase, a number, and a special character/i);
  assert.equal(weakSignup.confirmPassword, 'Passwords do not match.');

  const validSignup = validateAuthForm('signup', {
    name: 'Jordan Kim',
    email: 'jordan.kim@gmail.com',
    password: 'Study2026!Secure',
    confirmPassword: 'Study2026!Secure',
  });
  assert.deepEqual(validSignup, {});

  const loginMissingCaptcha = validateAuthForm(
    'login',
    {
      email: 'alex@campus.edu',
      password: 'password123',
      captcha: 'WRONG',
    },
    { expectedCaptcha: 'K7M9P' }
  );
  assert.equal(loginMissingCaptcha.captcha, 'CAPTCHA does not match. Please try again.');

  const loginErrors = validateAuthForm(
    'login',
    {
      email: 'alex@campus.edu',
      password: 'password123',
      captcha: 'k7m9p',
    },
    { expectedCaptcha: 'K7M9P' }
  );
  assert.deepEqual(loginErrors, {});

  const challenge = generateCaptchaText(5);
  assert.equal(challenge.length, 5);
  for (const ch of challenge) {
    assert.equal(CAPTCHA_CHARSET.includes(ch), true);
  }

  assert.equal(validateCaptchaInput('', 'K7M9P'), 'Enter the CAPTCHA characters shown above.');
  assert.equal(validateCaptchaInput('A1B2C', 'K7M9P'), 'CAPTCHA does not match. Please try again.');
  assert.equal(validateCaptchaInput(' k7m9p ', 'K7M9P'), undefined);
});

test('sortAssignmentsByDueDate and filterAssignments order and filter accurately', () => {
  const base: Omit<Assignment, 'id' | 'dueDate' | 'priority' | 'completed' | 'title'> = {
    userId: 'u1',
    subject: 'CS 101',
    description: '',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  };

  const items: Assignment[] = [
    { ...base, id: '1', title: 'Later', dueDate: '2026-12-18T12:00', priority: 'low', completed: false },
    { ...base, id: '2', title: 'Sooner Low', dueDate: '2026-12-13T12:00', priority: 'low', completed: true },
    { ...base, id: '3', title: 'Sooner High', dueDate: '2026-12-13T12:00', priority: 'high', completed: false },
  ];

  const sorted = sortAssignmentsByDueDate(items);
  assert.deepEqual(
    sorted.map((a) => a.id),
    ['3', '2', '1']
  );

  assert.equal(filterAssignments(sorted, 'pending').length, 2);
  assert.equal(filterAssignments(sorted, 'completed').length, 1);
  assert.equal(filterAssignments(sorted, 'all').length, 3);
});
