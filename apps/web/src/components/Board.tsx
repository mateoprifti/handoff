import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { BOARD_COLUMNS, columnForStatus, type BoardColumn } from '@handoff/shared';
import { useMemo, useState } from 'react';
import type { Task } from '../lib/api';
import { groupByColumn } from '../lib/board';
import { COLUMN_EMPTY, COLUMN_TITLE, turnOf } from '../lib/copy';
import { Card, CardFace } from './Card';

const DOT: Record<BoardColumn, string> = {
  backlog: 'bg-ink-3',
  in_progress: 'bg-green',
  needs_input: 'bg-amber',
  review: 'bg-accent',
  done: 'bg-line-strong',
};
const waitsOnYou = (tasks: Task[]) => tasks.some((task) => turnOf(task.status) === 'you');

function Column({ column, tasks, shown, onOpen }: { column: BoardColumn; tasks: Task[]; shown: boolean; onOpen: (id: number) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: `column:${column}` });
  return (
    <section aria-label={COLUMN_TITLE[column]} className={`${shown ? 'flex' : 'hidden'} min-w-0 flex-1 flex-col lg:flex lg:min-w-[200px]`}>
      <h2 className="mb-2.5 hidden items-center gap-2 px-1 text-[13px] font-semibold text-ink lg:flex">
        <span className={`size-2 rounded-full ${DOT[column]}`} aria-hidden="true" />
        {COLUMN_TITLE[column]}
        <span className="rounded-full bg-sunken px-1.5 text-xs font-medium text-ink-3 tabular-nums">{tasks.length}</span>
      </h2>
      <SortableContext items={tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
        <ul
          ref={setNodeRef}
          className={`flex min-h-40 flex-1 flex-col gap-2 rounded-2xl p-1.5 transition-colors lg:border lg:border-dashed ${
            isOver ? 'border-accent/50 bg-accent-soft/60' : 'lg:border-transparent lg:bg-sunken/70'
          }`}
        >
          {tasks.map((task) => (
            <Card key={task.id} task={task} onOpen={onOpen} />
          ))}
          {tasks.length === 0 && <li className="px-3 py-8 text-center text-[13px] leading-relaxed text-ink-3">{COLUMN_EMPTY[column]}</li>}
        </ul>
      </SortableContext>
    </section>
  );
}

export function Board({
  tasks,
  onOpen,
  onMove,
}: {
  tasks: Task[];
  onOpen: (id: number) => void;
  onMove: (task: Task, column: BoardColumn, index: number) => void;
}) {
  const columns = useMemo(() => groupByColumn(tasks), [tasks]);
  // On a phone one column shows at a time. Open on whatever is waiting for the person.
  const [tab, setTab] = useState<BoardColumn>(
    () => (['needs_input', 'review'] as const).find((c) => columns[c].length > 0) ?? (columns.backlog.length ? 'backlog' : 'in_progress'),
  );
  const [dragging, setDragging] = useState<Task | null>(null);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // A press-and-hold starts a drag on touch screens, so a swipe still scrolls.
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function onDragEnd({ active, over }: DragEndEvent) {
    setDragging(null);
    const task = tasks.find((t) => t.id === active.id);
    if (!task || !over || over.id === active.id) return;

    const overId = String(over.id);
    if (overId.startsWith('column:')) {
      const column = overId.slice('column:'.length) as BoardColumn;
      if (column === columnForStatus(task.status)) return;
      onMove(task, column, columns[column].length);
      return;
    }
    const target = tasks.find((t) => t.id === over.id);
    if (!target) return;
    const column = columnForStatus(target.status);
    // Position among the column's cards as they are now; the server ignores the moved card itself.
    onMove(task, column, columns[column].findIndex((t) => t.id === target.id));
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <nav aria-label="Columns" className="flex gap-1.5 overflow-x-auto px-4 pb-3 [scrollbar-width:none] lg:hidden [&::-webkit-scrollbar]:hidden">
        {BOARD_COLUMNS.map((column) => {
          const count = columns[column].length;
          const active = tab === column;
          return (
            <button
              key={column}
              type="button"
              aria-pressed={active}
              onClick={() => setTab(column)}
              className={`flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-medium transition-colors ${
                active ? 'border-ink bg-ink text-white' : 'border-line-strong bg-surface text-ink-2'
              }`}
            >
              {!active && waitsOnYou(columns[column]) && <span className="size-1.5 rounded-full bg-amber" aria-label="needs you" />}
              {COLUMN_TITLE[column]}
              <span className={`tabular-nums ${active ? 'text-white/60' : 'text-ink-3'}`}>{count}</span>
            </button>
          );
        })}
      </nav>

      <DndContext
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragStart={({ active }) => setDragging(tasks.find((t) => t.id === active.id) ?? null)}
        onDragCancel={() => setDragging(null)}
        onDragEnd={onDragEnd}
      >
        <div className="flex flex-1 gap-3 overflow-x-auto px-4 pb-24 lg:px-8 lg:pb-8">
          {BOARD_COLUMNS.map((column) => (
            <Column key={column} column={column} tasks={columns[column]} shown={tab === column} onOpen={onOpen} />
          ))}
        </div>
        <DragOverlay>{dragging && <CardFace task={dragging} lifted />}</DragOverlay>
      </DndContext>
    </div>
  );
}

export function BoardSkeleton() {
  return (
    <div className="flex flex-1 gap-3 px-4 lg:px-8" aria-hidden="true">
      {[3, 2, 1, 2, 1].map((cards, i) => (
        <div key={i} className={`${i === 0 ? 'flex' : 'hidden'} min-w-0 flex-1 flex-col gap-2 lg:flex`}>
          <div className="skeleton mb-1 h-4 w-24" />
          {Array.from({ length: cards }, (_, j) => (
            <div key={j} className="skeleton h-24 rounded-xl" />
          ))}
        </div>
      ))}
    </div>
  );
}
