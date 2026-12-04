import { describe, expect, it } from 'vitest';
import { TASK_STATUSES, type TaskStatus } from './domain';
import {
  PLAN_APPROVED_MESSAGE,
  TASK_EVENT_TYPES,
  TransitionError,
  eventForMove,
  transition,
  type TaskEvent,
  type TaskEventType,
} from './taskMachine';

const task = (status: TaskStatus) => ({ status });

function sample(type: TaskEventType): TaskEvent {
  if (type === 'answer') return { type, message: 'use blue' };
  if (type === 'error') return { type, reason: 'boom' };
  return { type };
}

// SPEC §3, as a table: [from, event, to]
const ALLOWED: [TaskStatus, TaskEventType, TaskStatus][] = [
  ['backlog', 'start', 'queued'],
  ['queued', 'picked', 'running'],
  ['queued', 'cancel', 'failed'],
  ['queued', 'error', 'failed'],
  ['running', 'ask_user', 'needs_input'],
  ['running', 'finished', 'review'],
  ['running', 'plan_ready', 'plan_review'],
  ['running', 'error', 'failed'],
  ['running', 'cancel', 'failed'],
  ['needs_input', 'answer', 'queued'],
  ['needs_input', 'cancel', 'failed'],
  ['plan_review', 'approve', 'queued'],
  ['plan_review', 'request_changes', 'backlog'],
  ['plan_review', 'cancel', 'failed'],
  ['review', 'approve', 'done'],
  ['review', 'request_changes', 'backlog'],
  ['failed', 'retry', 'queued'],
  ['failed', 'reopen', 'backlog'],
];

describe('transition', () => {
  it.each(ALLOWED)('%s + %s → %s', (from, type, to) => {
    const result = transition(task(from), sample(type));
    expect(result).not.toBeInstanceOf(Error);
    expect(result).toMatchObject({ status: to });
  });

  it('rejects every combination that is not in the table', () => {
    const allowed = new Set(ALLOWED.map(([from, type]) => `${from}:${type}`));
    for (const from of TASK_STATUSES) {
      for (const type of TASK_EVENT_TYPES) {
        if (allowed.has(`${from}:${type}`)) continue;
        const result = transition(task(from), sample(type));
        expect(result, `${from} + ${type}`).toBeInstanceOf(TransitionError);
      }
    }
  });

  it('returns the error instead of throwing, and says what was refused', () => {
    const result = transition(task('done'), { type: 'start' });
    expect(result).toBeInstanceOf(TransitionError);
    expect((result as TransitionError).message).toBe('Cannot start a task that is done');
    expect(result).toMatchObject({ from: 'done', event: 'start' });
  });

  it('start asks for a start run', () => {
    expect(transition(task('backlog'), { type: 'start' })).toEqual({
      status: 'queued',
      sideEffects: [{ type: 'enqueue_run', kind: 'start' }],
    });
  });

  it('answer asks for a resume carrying the answer', () => {
    expect(transition(task('needs_input'), { type: 'answer', message: 'use blue' })).toEqual({
      status: 'queued',
      sideEffects: [{ type: 'enqueue_run', kind: 'resume', message: 'use blue' }],
    });
  });

  it('retry asks for a retry run', () => {
    expect(transition(task('failed'), { type: 'retry' })).toEqual({
      status: 'queued',
      sideEffects: [{ type: 'enqueue_run', kind: 'retry' }],
    });
  });

  it('approving a plan switches the task to build mode and resumes the session', () => {
    expect(transition(task('plan_review'), { type: 'approve' })).toEqual({
      status: 'queued',
      sideEffects: [
        { type: 'set_mode', mode: 'build' },
        { type: 'enqueue_run', kind: 'resume', message: PLAN_APPROVED_MESSAGE },
      ],
    });
  });

  it('the approval message lifts the planning restrictions in so many words', () => {
    expect(PLAN_APPROVED_MESSAGE).toMatch(/approved/i);
    expect(PLAN_APPROVED_MESSAGE).toMatch(/change files/i);
    expect(PLAN_APPROVED_MESSAGE).toMatch(/commit/i);
  });

  it('cancelling a running task asks to stop the run; cancelling a queued one does not', () => {
    expect(transition(task('running'), { type: 'cancel' })).toEqual({
      status: 'failed',
      sideEffects: [{ type: 'cancel_run' }],
    });
    expect(transition(task('queued'), { type: 'cancel' })).toEqual({
      status: 'failed',
      sideEffects: [],
    });
  });

  it('requesting changes with a note sends the work straight back to the agent', () => {
    expect(transition(task('review'), { type: 'request_changes', message: 'Make it blue' })).toEqual({
      status: 'queued',
      sideEffects: [{ type: 'enqueue_run', kind: 'resume', message: 'Make it blue' }],
    });
    expect(transition(task('plan_review'), { type: 'request_changes', message: 'Skip step 2' })).toEqual({
      status: 'queued',
      sideEffects: [{ type: 'enqueue_run', kind: 'resume', message: 'Skip step 2' }],
    });
  });

  it('requesting changes without a note parks the task in the backlog', () => {
    expect(transition(task('review'), { type: 'request_changes' })).toEqual({ status: 'backlog', sideEffects: [] });
    expect(transition(task('review'), { type: 'request_changes', message: '   ' })).toEqual({ status: 'backlog', sideEffects: [] });
  });

  it('approving finished work removes its copy of the code', () => {
    expect(transition(task('review'), { type: 'approve' })).toEqual({
      status: 'done',
      sideEffects: [{ type: 'remove_worktree' }],
    });
  });
});

describe('eventForMove', () => {
  it('dragging a backlog card to In progress starts it', () => {
    expect(eventForMove('backlog', 'in_progress')).toEqual({ type: 'start' });
  });

  it('dragging a reviewed card to Done approves it', () => {
    expect(eventForMove('review', 'done')).toEqual({ type: 'approve' });
  });

  it('dragging back to Backlog requests changes or reopens', () => {
    expect(eventForMove('review', 'backlog')).toEqual({ type: 'request_changes' });
    expect(eventForMove('plan_review', 'backlog')).toEqual({ type: 'request_changes' });
    expect(eventForMove('failed', 'backlog')).toEqual({ type: 'reopen' });
  });

  it('dragging a failed card within In progress does not retry it', () => {
    expect(eventForMove('failed', 'in_progress')).toBeNull();
  });

  it('a move inside the same column is a reorder, not an event', () => {
    expect(eventForMove('backlog', 'backlog')).toBeNull();
    expect(eventForMove('running', 'in_progress')).toBeNull();
  });

  it('moves that only the agent can cause are refused', () => {
    expect(eventForMove('backlog', 'done')).toBeInstanceOf(TransitionError);
    expect(eventForMove('running', 'review')).toBeInstanceOf(TransitionError);
    expect(eventForMove('backlog', 'needs_input')).toBeInstanceOf(TransitionError);
    expect(eventForMove('done', 'backlog')).toBeInstanceOf(TransitionError);
  });
});
