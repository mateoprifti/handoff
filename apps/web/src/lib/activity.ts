import type { TaskDetail } from './api';

// One chronological story of a task, in plain words: who did what, what the agent reported,
// what was asked and answered, what people wrote.

export interface ActivityItem {
  key: string;
  kind: 'event' | 'update' | 'answer' | 'comment';
  at: string;
  /** The line itself: a sentence, a progress update, a question, or a note. */
  text: string;
  /** Second line: the answer to a question, or who wrote a note. */
  detail?: string;
  tone?: 'red';
}

type History = TaskDetail['history'][number];

function sentence(entry: History): { text: string; tone?: 'red' } | null {
  const who = entry.actor ?? 'The agent';
  const detail = (entry.detail ?? {}) as { reason?: string };
  switch (entry.event) {
    case 'start':
      return { text: `${who} started this task` };
    case 'ask_user':
      return { text: 'The agent asked a question' };
    case 'plan_ready':
      return { text: 'The agent wrote a plan' };
    case 'finished':
      return { text: 'The agent finished and handed it back' };
    case 'approve':
      return { text: entry.fromStatus === 'plan_review' ? `${who} approved the plan` : `${who} approved the work` };
    case 'request_changes':
      return { text: `${who} asked for changes` };
    case 'retry':
      return { text: `${who} asked to try again` };
    case 'reopen':
      return { text: `${who} moved it back to To do` };
    case 'cancel':
      return { text: `${who} stopped it`, tone: 'red' };
    case 'error':
      return { text: `It stopped: ${detail.reason ?? 'something went wrong'}`, tone: 'red' };
    default:
      return null; // picked up by a worker, answered (shown as the answer itself): not worth a line
  }
}

export function buildActivity(detail: Pick<TaskDetail, 'history' | 'progress' | 'questions' | 'comments'>): ActivityItem[] {
  const items: ActivityItem[] = [];

  detail.history.forEach((entry, index) => {
    const line = sentence(entry);
    if (line) items.push({ key: `event-${index}`, kind: 'event', at: entry.createdAt, ...line });
  });
  for (const update of detail.progress) {
    items.push({ key: `update-${update.id}`, kind: 'update', at: update.createdAt, text: update.summary });
  }
  for (const question of detail.questions) {
    if (question.answer === null) continue;
    items.push({
      key: `answer-${question.id}`,
      kind: 'answer',
      at: question.answeredAt ?? question.createdAt,
      text: question.question,
      detail: question.answer,
    });
  }
  for (const comment of detail.comments) {
    items.push({ key: `comment-${comment.id}`, kind: 'comment', at: comment.createdAt, text: comment.body, detail: comment.author });
  }

  // Stable for equal timestamps: keep the order things were added in.
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => new Date(a.item.at).getTime() - new Date(b.item.at).getTime() || a.index - b.index)
    .map(({ item }) => item);
}
