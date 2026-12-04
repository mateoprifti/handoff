import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { Task } from '../lib/api';
import { shortAge, statusLine, timeAgo, turnOf } from '../lib/copy';
import { StatusPill } from './StatusPill';

/** A task on the board: what it is, where it stands, and whether it is waiting on you. */
export function CardFace({ task, lifted = false }: { task: Task; lifted?: boolean }) {
  const yours = turnOf(task.status) === 'you';
  const line = statusLine(task);
  const showPill = task.status !== 'backlog' && task.status !== 'done';
  return (
    <div
      className={`group relative rounded-xl border bg-surface p-3.5 text-left transition-shadow ${
        lifted ? 'rotate-[1.5deg] shadow-overlay' : 'shadow-card hover:shadow-raised'
      } ${yours ? (task.status === 'failed' ? 'border-red/45' : 'border-amber/60') : 'border-line'}`}
    >
      {yours && (
        <span aria-hidden="true" className={`absolute inset-y-3 left-0 w-[3px] rounded-r-full ${task.status === 'failed' ? 'bg-red' : 'bg-amber'}`} />
      )}
      <p className="text-[14.5px] leading-snug font-medium text-ink [overflow-wrap:anywhere]">{task.title}</p>
      {line && <p className="mt-1.5 line-clamp-2 text-[13px] leading-snug text-ink-2">{line}</p>}
      <div className="mt-3 flex items-center gap-2">
        {showPill && <StatusPill status={task.status} />}
        <span className="ml-auto shrink-0 text-xs whitespace-nowrap text-ink-3 tabular-nums" title={`Updated ${timeAgo(task.updatedAt)}`}>
          #{task.id} · {shortAge(task.updatedAt)}
        </span>
      </div>
    </div>
  );
}

export function Card({ task, onOpen }: { task: Task; onOpen: (id: number) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={isDragging ? 'opacity-30' : ''}>
      <button type="button" {...attributes} {...listeners} onClick={() => onOpen(task.id)} className="block w-full touch-manipulation rounded-xl">
        <CardFace task={task} />
      </button>
    </li>
  );
}
