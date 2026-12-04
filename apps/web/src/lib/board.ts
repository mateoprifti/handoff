import { BOARD_COLUMNS, columnForStatus, type BoardColumn } from '@handoff/shared';
import type { Task } from './api';

export type Columns = Record<BoardColumn, Task[]>;

export function groupByColumn(tasks: Task[]): Columns {
  const columns = Object.fromEntries(BOARD_COLUMNS.map((column) => [column, [] as Task[]])) as Columns;
  for (const task of [...tasks].sort((a, b) => a.position - b.position || a.id - b.id)) {
    columns[columnForStatus(task.status)].push(task);
  }
  return columns;
}

/** Applies a task that arrived from the server (a response or a live update) to a cached list. */
export function upsertTask(list: Task[] | undefined, task: Task, projectId?: string): Task[] {
  const current = list ?? [];
  if (projectId !== undefined && task.projectId !== projectId) return current;
  return current.some((t) => t.id === task.id)
    ? current.map((t) => (t.id === task.id ? task : t))
    : [...current, task];
}
