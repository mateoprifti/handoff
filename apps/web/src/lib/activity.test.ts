import { describe, expect, it } from 'vitest';
import { buildActivity } from './activity';
import { ApiFailure, fieldErrors } from './api';
import { needsYouCount, statusBadge } from './copy';

const at = (minute: number) => `2026-01-01T10:${String(minute).padStart(2, '0')}:00Z`;

describe('buildActivity', () => {
  const feed = buildActivity({
    history: [
      { event: 'start', fromStatus: 'backlog', toStatus: 'queued', actor: 'Ana', detail: null, createdAt: at(1) },
      { event: 'picked', fromStatus: 'queued', toStatus: 'running', actor: null, detail: null, createdAt: at(2) },
      { event: 'ask_user', fromStatus: 'running', toStatus: 'needs_input', actor: null, detail: null, createdAt: at(4) },
      { event: 'answer', fromStatus: 'needs_input', toStatus: 'queued', actor: 'Ana', detail: null, createdAt: at(6) },
      { event: 'error', fromStatus: 'running', toStatus: 'failed', actor: null, detail: { reason: 'Not logged in' }, createdAt: at(8) },
      { event: 'cancel', fromStatus: 'running', toStatus: 'failed', actor: 'Ana', detail: { reason: 'cancelled' }, createdAt: at(9) },
    ],
    progress: [{ id: 1, summary: 'Found the button.', createdAt: at(3) }],
    questions: [
      { id: 'q1', question: 'Which colour?', options: null, answer: 'Blue', answeredAt: at(6), createdAt: at(4) },
      { id: 'q2', question: 'Open one?', options: null, answer: null, answeredAt: null, createdAt: at(5) },
    ],
    comments: [{ id: 'c1', body: 'Check tablets too', author: 'Ana', createdAt: at(7) }],
  });

  it('merges everything that happened into one list, oldest first', () => {
    expect(feed.map((item) => item.kind)).toEqual(['event', 'update', 'event', 'answer', 'comment', 'event', 'event']);
  });

  it('describes each step in plain words, naming who did it', () => {
    expect(feed.filter((item) => item.kind === 'event').map((item) => item.text)).toEqual([
      'Ana started this task',
      'The agent asked a question',
      'It stopped: Not logged in',
      'Ana stopped it',
    ]);
  });

  it('leaves out machine steps nobody needs to read', () => {
    expect(feed.some((item) => /picked|queued/.test(item.text))).toBe(false);
  });

  it('shows an answered question with its answer, and skips open ones (they are asked at the top)', () => {
    expect(feed.find((item) => item.kind === 'answer')).toMatchObject({ text: 'Which colour?', detail: 'Blue' });
    expect(feed.some((item) => item.text === 'Open one?')).toBe(false);
  });

  it('gives every item a stable unique key', () => {
    expect(new Set(feed.map((item) => item.key)).size).toBe(feed.length);
  });

  it('is empty for a task where nothing happened yet', () => {
    expect(buildActivity({ history: [], progress: [], questions: [], comments: [] })).toEqual([]);
  });
});

describe('fieldErrors', () => {
  it('maps server field problems to their fields', () => {
    const failure = new ApiFailure(400, 'invalid_input', 'x', [
      { path: 'source', message: 'That folder does not exist on the server.' },
      { path: 'slug', message: 'Use lowercase letters.' },
    ]);
    expect(fieldErrors(failure)).toEqual({ source: 'That folder does not exist on the server.', slug: 'Use lowercase letters.' });
  });

  it('is empty for errors that are not about fields', () => {
    expect(fieldErrors(new ApiFailure(409, 'conflict', 'Already there'))).toEqual({});
    expect(fieldErrors(new Error('boom'))).toEqual({});
    expect(fieldErrors(new ApiFailure(400, 'invalid_input', 'x', 'not a list'))).toEqual({});
  });
});

describe('status badges', () => {
  it('uses amber only for things waiting on a person, and never internal names', () => {
    expect(statusBadge('needs_input')).toEqual({ label: 'Question for you', tone: 'amber' });
    expect(statusBadge('plan_review')).toEqual({ label: 'Plan to approve', tone: 'amber' });
    expect(statusBadge('review')).toEqual({ label: 'Ready to check', tone: 'amber' });
    expect(statusBadge('running')).toEqual({ label: 'Working', tone: 'green' });
    expect(statusBadge('queued')).toEqual({ label: 'Waiting to start', tone: 'blue' });
    expect(statusBadge('failed')).toEqual({ label: 'Stopped', tone: 'red' });
    expect(statusBadge('backlog').tone).toBe('gray');
    expect(statusBadge('done').tone).toBe('gray');
  });

  it('counts the tasks that need the person', () => {
    expect(needsYouCount([{ status: 'review' }, { status: 'running' }, { status: 'failed' }, { status: 'needs_input' }, { status: 'done' }])).toBe(3);
  });
});
