import { columnForStatus, type BoardColumn, type TaskStatus } from './domain';

// SPEC §3. The only place that decides which status follows which. Pure: callers apply the
// returned status and carry out the side effects.

export type TaskEvent =
  | { type: 'start' }
  | { type: 'picked' } // a worker took the queued run
  | { type: 'ask_user' } // the run ended after asking the requester something
  | { type: 'answer'; message: string }
  | { type: 'finished'; notes?: string[] } // notes: things the requester should know (e.g. nothing changed)
  | { type: 'plan_ready' }
  | { type: 'approve' }
  | { type: 'request_changes'; message?: string } // with a message the agent continues right away
  | { type: 'reopen' }
  | { type: 'retry' }
  | { type: 'cancel' }
  | { type: 'error'; reason: string };

export type TaskEventType = TaskEvent['type'];

export const TASK_EVENT_TYPES = [
  'start',
  'picked',
  'ask_user',
  'answer',
  'finished',
  'plan_ready',
  'approve',
  'request_changes',
  'reopen',
  'retry',
  'cancel',
  'error',
] as const satisfies readonly TaskEventType[];

export type SideEffect =
  | { type: 'enqueue_run'; kind: 'start' }
  | { type: 'enqueue_run'; kind: 'resume'; message: string }
  /** resume the last session if there is one, otherwise start fresh */
  | { type: 'enqueue_run'; kind: 'retry' }
  | { type: 'cancel_run' }
  /** the work is accepted: the task's copy of the code (worktree) can go; its branch stays */
  | { type: 'remove_worktree' }
  | { type: 'set_mode'; mode: 'build' };

export interface Transition {
  status: TaskStatus;
  sideEffects: SideEffect[];
}

const STATUS_PHRASE: Record<TaskStatus, string> = {
  backlog: 'not started yet',
  queued: 'queued',
  running: 'running',
  needs_input: 'waiting for an answer',
  plan_review: 'waiting for plan review',
  review: 'in review',
  done: 'done',
  failed: 'failed',
};

const EVENT_VERB: Record<TaskEventType, string> = {
  start: 'start',
  picked: 'pick up',
  ask_user: 'ask a question on',
  answer: 'answer',
  finished: 'finish',
  plan_ready: 'deliver a plan for',
  approve: 'approve',
  request_changes: 'request changes on',
  reopen: 'reopen',
  retry: 'retry',
  cancel: 'cancel',
  error: 'fail',
};

export class TransitionError extends Error {
  override name = 'TransitionError';
  constructor(
    readonly from: TaskStatus,
    readonly event: TaskEventType | `move:${BoardColumn}`,
    message: string,
  ) {
    super(message);
  }
}

export const PLAN_APPROVED_MESSAGE =
  'The plan is approved. Planning is over: you may now change files. Carry out the plan, commit your work, and finish with a short plain-language summary of what is different and what to check.';

/** Feedback sends the work back to the same agent session; without it the task is parked. */
function changesRequested(message: string | undefined): Transition {
  const feedback = message?.trim();
  return feedback
    ? to('queued', { type: 'enqueue_run', kind: 'resume', message: feedback })
    : to('backlog');
}

const to = (status: TaskStatus, ...sideEffects: SideEffect[]): Transition => ({
  status,
  sideEffects,
});

function next(status: TaskStatus, event: TaskEvent): Transition | undefined {
  switch (status) {
    case 'backlog':
      if (event.type === 'start') return to('queued', { type: 'enqueue_run', kind: 'start' });
      return;
    case 'queued':
      if (event.type === 'picked') return to('running');
      if (event.type === 'cancel' || event.type === 'error') return to('failed');
      return;
    case 'running':
      if (event.type === 'ask_user') return to('needs_input');
      if (event.type === 'finished') return to('review');
      if (event.type === 'plan_ready') return to('plan_review');
      if (event.type === 'error') return to('failed');
      if (event.type === 'cancel') return to('failed', { type: 'cancel_run' });
      return;
    case 'needs_input':
      if (event.type === 'answer') {
        return to('queued', { type: 'enqueue_run', kind: 'resume', message: event.message });
      }
      if (event.type === 'cancel') return to('failed');
      return;
    case 'plan_review':
      if (event.type === 'approve') {
        return to(
          'queued',
          { type: 'set_mode', mode: 'build' },
          { type: 'enqueue_run', kind: 'resume', message: PLAN_APPROVED_MESSAGE },
        );
      }
      if (event.type === 'request_changes') return changesRequested(event.message);
      if (event.type === 'cancel') return to('failed');
      return;
    case 'review':
      if (event.type === 'approve') return to('done', { type: 'remove_worktree' });
      if (event.type === 'request_changes') return changesRequested(event.message);
      return;
    case 'failed':
      if (event.type === 'retry') return to('queued', { type: 'enqueue_run', kind: 'retry' });
      if (event.type === 'reopen') return to('backlog');
      return;
    case 'done':
      return;
  }
}

export function transition(
  task: { status: TaskStatus },
  event: TaskEvent,
): Transition | TransitionError {
  return (
    next(task.status, event) ??
    new TransitionError(
      task.status,
      event.type,
      `Cannot ${EVENT_VERB[event.type]} a task that is ${STATUS_PHRASE[task.status]}`,
    )
  );
}

const COLUMN_NAME: Record<BoardColumn, string> = {
  backlog: 'Backlog',
  in_progress: 'In progress',
  needs_input: 'Needs input',
  review: 'Review',
  done: 'Done',
};

/**
 * What dragging a card to another column means. `null` = same column, just a reorder.
 * Only moves a person can legitimately cause map to an event; the rest are refused.
 */
export function eventForMove(
  status: TaskStatus,
  column: BoardColumn,
): TaskEvent | null | TransitionError {
  if (columnForStatus(status) === column) return null;

  if (status === 'backlog' && column === 'in_progress') return { type: 'start' };
  if (status === 'review' && column === 'done') return { type: 'approve' };
  if ((status === 'review' || status === 'plan_review') && column === 'backlog') {
    return { type: 'request_changes' };
  }
  if (status === 'failed' && column === 'backlog') return { type: 'reopen' };

  return new TransitionError(
    status,
    `move:${column}`,
    `A task that is ${STATUS_PHRASE[status]} cannot be moved to ${COLUMN_NAME[column]}`,
  );
}
