import { TASK_STATUSES } from '@handoff/shared';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Task } from './api';
import { groupByColumn, upsertTask } from './board';
import { COLUMN_TITLE, headline, shortAge, statusLine, turnOf } from './copy';
import { Markdown } from './Markdown';

const task = (over: Partial<Task>): Task => ({
  id: 1,
  projectId: 'p',
  createdBy: 'u',
  title: 'T',
  description: '',
  acceptanceCriteria: '',
  status: 'backlog',
  priority: 0,
  position: 0,
  agentOverride: null,
  modelOverride: null,
  mode: 'build',
  branch: null,
  prUrl: null,
  previewUrl: null,
  latestProgress: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
});

describe('plain-language copy', () => {
  it('names every column without jargon', () => {
    expect(COLUMN_TITLE).toEqual({
      backlog: 'To do',
      in_progress: 'In progress',
      needs_input: 'Needs you',
      review: 'Ready to check',
      done: 'Done',
    });
  });

  it('says whose turn it is for every status', () => {
    expect(TASK_STATUSES.map((s) => [s, turnOf(s)])).toEqual([
      ['backlog', 'nobody'],
      ['queued', 'agent'],
      ['running', 'agent'],
      ['needs_input', 'you'],
      ['plan_review', 'you'],
      ['review', 'you'],
      ['done', 'nobody'],
      ['failed', 'you'],
    ]);
  });

  it('has a headline and a card line for every status, none mentioning internal names', () => {
    for (const status of TASK_STATUSES) {
      const text = `${headline(status)} ${statusLine(task({ status })) ?? ''}`;
      expect(headline(status).length).toBeGreaterThan(3);
      expect(text).not.toMatch(/queued|needs_input|plan_review|backlog|worktree|branch|session/i);
    }
  });

  it("a working card shows the agent's latest progress line instead of a generic one", () => {
    expect(statusLine(task({ status: 'running', latestProgress: 'Fixed the button.' }))).toBe('Fixed the button.');
    expect(statusLine(task({ status: 'running' }))).toBe('Working on it');
    expect(statusLine(task({ status: 'backlog', latestProgress: 'old' }))).toBeNull();
  });
});

describe('shortAge', () => {
  const now = Date.parse('2026-01-10T12:00:00Z');
  it.each([
    ['2026-01-10T11:59:40Z', 'now'],
    ['2026-01-10T11:56:00Z', '4m'],
    ['2026-01-10T09:00:00Z', '3h'],
    ['2026-01-08T12:00:00Z', '2d'],
    ['2026-01-10T12:05:00Z', 'now'],
  ])('%s → %s', (iso, expected) => expect(shortAge(iso, now)).toBe(expected));
});

describe('board', () => {
  it('groups tasks into the five columns, ordered by position', () => {
    const columns = groupByColumn([
      task({ id: 1, status: 'backlog', position: 2 }),
      task({ id: 2, status: 'backlog', position: 1 }),
      task({ id: 3, status: 'queued' }),
      task({ id: 4, status: 'failed', position: -1 }),
      task({ id: 5, status: 'plan_review' }),
      task({ id: 6, status: 'done' }),
    ]);
    expect(columns.backlog.map((t) => t.id)).toEqual([2, 1]);
    expect(columns.in_progress.map((t) => t.id)).toEqual([4, 3]);
    expect(columns.needs_input.map((t) => t.id)).toEqual([5]);
    expect(columns.review).toEqual([]);
    expect(columns.done.map((t) => t.id)).toEqual([6]);
  });

  it('upsert replaces a task by id or adds it, without mutating the list', () => {
    const list = [task({ id: 1, title: 'old' }), task({ id: 2 })];
    const replaced = upsertTask(list, task({ id: 1, title: 'new' }));
    expect(replaced.map((t) => t.title)).toEqual(['new', 'T']);
    expect(list[0]!.title).toBe('old');
    expect(upsertTask(list, task({ id: 3 }))).toHaveLength(3);
    expect(upsertTask(undefined, task({ id: 3 }))).toHaveLength(1);
  });

  it('upsert ignores a task from another project', () => {
    const list = [task({ id: 1 })];
    expect(upsertTask(list, task({ id: 9, projectId: 'other' }), 'p')).toEqual(list);
  });
});

describe('Markdown', () => {
  const html = (text: string) => render(<Markdown text={text} />).container.innerHTML;

  it('renders paragraphs, bold, inline code and bullet lists', () => {
    const out = html('I fixed **the button**.\n\n- Check `login`\n- Check signup');
    expect(out).toContain('<strong>the button</strong>');
    expect(out).toContain('<code');
    expect(out).toMatch(/<ul[^>]*><li[^>]*>Check <code[^>]*>login<\/code><\/li><li[^>]*>Check signup<\/li><\/ul>/);
  });

  it('renders numbered lists and headings', () => {
    const out = html('## Plan\n\n1. First\n2. Second');
    expect(out).toMatch(/<h3[^>]*>Plan<\/h3>/);
    expect(out).toMatch(/<ol[^>]*><li[^>]*>First<\/li><li[^>]*>Second<\/li><\/ol>/);
  });

  it('never turns text into markup', () => {
    const out = html('<img src=x onerror=alert(1)> **<script>alert(1)</script>**');
    expect(out).not.toMatch(/<img|<script/);
    expect(out).toContain('&lt;img');
  });

  it('links only http(s) addresses, opening in a new tab', () => {
    const out = html('See [the preview](https://x.example.com/a) and [bad](javascript:alert(1)).');
    expect(out).toMatch(/<a [^>]*href="https:\/\/x\.example\.com\/a"[^>]*>the preview<\/a>/);
    expect(out).toMatch(/rel="noopener noreferrer"/);
    expect(out).not.toMatch(/href="javascript/);
    expect(out.match(/<a /g)).toHaveLength(1);
  });

  it('keeps single line breaks inside a paragraph', () => {
    expect(html('one\ntwo')).toMatch(/one<br>two/);
  });

  it('renders nothing for empty text', () => {
    expect(html('  ')).toBe('');
  });
});
