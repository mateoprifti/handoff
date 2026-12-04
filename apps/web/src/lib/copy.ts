import type { BoardColumn, TaskStatus } from '@handoff/shared';
import type { Task } from './api';

// Every word a requester reads lives here. No internal names: people see what is
// happening and what they can do, not how the system is built.

export const COLUMN_TITLE: Record<BoardColumn, string> = {
  backlog: 'To do',
  in_progress: 'In progress',
  needs_input: 'Needs you',
  review: 'Ready to check',
  done: 'Done',
};

export const COLUMN_EMPTY: Record<BoardColumn, string> = {
  backlog: 'Nothing waiting. Add a task to get started.',
  in_progress: 'Nothing is being worked on.',
  needs_input: 'No questions for you right now.',
  review: 'Nothing to check yet.',
  done: 'Finished tasks show up here.',
};

/** Whose move it is. This is the one thing colour is used for. */
export type Turn = 'you' | 'agent' | 'nobody';

export function turnOf(status: TaskStatus): Turn {
  switch (status) {
    case 'queued':
    case 'running':
      return 'agent';
    case 'needs_input':
    case 'plan_review':
    case 'review':
    case 'failed':
      return 'you';
    case 'backlog':
    case 'done':
      return 'nobody';
  }
}

/** The sentence at the top of an open task. */
export function headline(status: TaskStatus): string {
  switch (status) {
    case 'backlog':
      return 'Not started yet';
    case 'queued':
      return 'Waiting for its turn';
    case 'running':
      return 'Being worked on';
    case 'needs_input':
      return 'A question for you';
    case 'plan_review':
      return 'Here is the plan';
    case 'review':
      return 'Ready for you to check';
    case 'done':
      return 'Done';
    case 'failed':
      return 'This one stopped';
  }
}

/** The short line under a card's title, or null when the column says enough. */
export function statusLine(task: Pick<Task, 'status' | 'latestProgress'>): string | null {
  switch (task.status) {
    case 'queued':
      return 'Waiting for its turn';
    case 'running':
      return task.latestProgress ?? 'Working on it';
    case 'needs_input':
      return 'Open it to answer';
    case 'plan_review':
      return 'Open it to read the plan';
    case 'review':
      return task.latestProgress ?? 'Open it to check the result';
    case 'failed':
      return 'Open it to try again';
    case 'backlog':
    case 'done':
      return null;
  }
}

export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

/** A compact age for tight spots like cards: `now`, `4m`, `3h`, `2d`. */
export function shortAge(iso: string, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** The small coloured label on a card and at the top of a task. */
export function statusBadge(status: TaskStatus): { label: string; tone: 'gray' | 'amber' | 'green' | 'blue' | 'red' } {
  switch (status) {
    case 'backlog':
      return { label: 'Not started', tone: 'gray' };
    case 'queued':
      return { label: 'Waiting to start', tone: 'blue' };
    case 'running':
      return { label: 'Working', tone: 'green' };
    case 'needs_input':
      return { label: 'Question for you', tone: 'amber' };
    case 'plan_review':
      return { label: 'Plan to approve', tone: 'amber' };
    case 'review':
      return { label: 'Ready to check', tone: 'amber' };
    case 'failed':
      return { label: 'Stopped', tone: 'red' };
    case 'done':
      return { label: 'Done', tone: 'gray' };
  }
}

export function needsYouCount(tasks: { status: TaskStatus }[]): number {
  return tasks.filter((task) => turnOf(task.status) === 'you').length;
}

/** The login page's "are you a person" check (Cloudflare Turnstile), when it is turned on. */
export const HUMAN_CHECK = {
  waiting: 'One moment: we are checking that you are a person. Try again when the check above the button is done.',
  failed: 'The check that you are a person did not load. Reload the page and try again.',
};
