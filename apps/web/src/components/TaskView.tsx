import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bot,
  CheckCircle2,
  ExternalLink,
  FileText,
  MessageSquare,
  Paperclip,
  Pencil,
  Play,
  RotateCcw,
  Send,
  Square,
  Undo2,
  X,
} from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';
import { buildActivity, type ActivityItem } from '../lib/activity';
import { api, fieldErrors, type Me, type Question, type Task, type TaskDetail } from '../lib/api';
import { headline, timeAgo, turnOf } from '../lib/copy';
import { useLive } from '../lib/live';
import { Markdown } from '../lib/Markdown';
import { DevPanel } from './DevPanel';
import { StatusPill } from './StatusPill';
import { Avatar, Button, Field, IconButton, Input, Problem, SlideOver, Textarea, useToast } from './ui';

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section>
      <div className="mb-2.5 flex items-center justify-between">
        <h3 className="text-[13px] font-semibold tracking-wide text-ink-2">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** One question from the agent: tap an offered answer, or write your own. */
function Ask({ question, onAnswer, busy }: { question: Question; onAnswer: (answer: string) => void; busy: boolean }) {
  const [text, setText] = useState('');
  const hasOptions = (question.options?.length ?? 0) > 0;
  return (
    <div className="space-y-3">
      <p className="text-[15px] leading-snug font-medium [overflow-wrap:anywhere]">{question.question}</p>
      {hasOptions && (
        <div className="flex flex-col gap-2">
          {question.options!.map((option) => (
            <Button key={option} size="lg" disabled={busy} onClick={() => onAnswer(option)} className="justify-start text-left whitespace-normal">
              {option}
            </Button>
          ))}
        </div>
      )}
      <div className="flex items-end gap-2">
        <Textarea
          rows={hasOptions ? 1 : 3}
          aria-label="Your answer"
          value={text}
          placeholder={hasOptions ? 'Or type your own' : 'Your answer'}
          onChange={(e) => setText(e.target.value)}
        />
        <Button variant="primary" disabled={busy || !text.trim()} onClick={() => onAnswer(text)} icon={<Send className="size-4" aria-hidden="true" />}>
          Send answer
        </Button>
      </div>
    </div>
  );
}

/** A decision with a way out: say yes, or say what should change. */
function Decide({
  yes,
  onYes,
  noLabel,
  noPlaceholder,
  onNo,
  busy,
}: {
  yes: string;
  onYes: () => void;
  noLabel: string;
  noPlaceholder: string;
  onNo: (message: string) => void;
  busy: boolean;
}) {
  const [changing, setChanging] = useState(false);
  const [text, setText] = useState('');
  if (!changing) {
    return (
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button variant="primary" size="lg" className="sm:flex-1" disabled={busy} onClick={onYes} icon={<CheckCircle2 className="size-[18px]" aria-hidden="true" />}>
          {yes}
        </Button>
        <Button size="lg" className="sm:flex-1" disabled={busy} onClick={() => setChanging(true)}>
          {noLabel}
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <Field label="What should be different?" hint="Say it in your own words. The work continues with your note.">
        <Textarea autoFocus value={text} placeholder={noPlaceholder} onChange={(e) => setText(e.target.value)} />
      </Field>
      <div className="flex gap-2">
        <Button variant="primary" disabled={busy || !text.trim()} onClick={() => onNo(text)} icon={<Undo2 className="size-4" aria-hidden="true" />}>
          Send it back
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => setChanging(false)}>
          Never mind
        </Button>
      </div>
    </div>
  );
}

function EditTask({ task, onSaved, onCancel }: { task: Task; onSaved: () => void; onCancel: () => void }) {
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description);
  const [criteria, setCriteria] = useState(task.acceptanceCriteria);
  const [problem, setProblem] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-4 rounded-xl border border-line bg-surface p-4 shadow-card">
      <Field label="What do you need?" error={fields.title}>
        <Input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label="Tell us more" optional error={fields.description}>
        <Textarea rows={6} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Field label="How will you know it is done?" optional error={fields.acceptanceCriteria}>
        <Textarea rows={2} value={criteria} onChange={(e) => setCriteria(e.target.value)} />
      </Field>
      <Problem>{problem}</Problem>
      <div className="flex gap-2">
        <Button
          variant="primary"
          busy={busy}
          onClick={async () => {
            setBusy(true);
            setFields({});
            setProblem(null);
            try {
              await api.updateTask(task.id, { title, description, acceptanceCriteria: criteria });
              onSaved();
            } catch (error) {
              const byField = fieldErrors(error);
              setFields(byField);
              if (Object.keys(byField).length === 0) setProblem((error as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          Save changes
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function ActivityRow({ item }: { item: ActivityItem }) {
  const icon =
    item.kind === 'update' ? (
      <span className="flex size-6 items-center justify-center rounded-full bg-green-soft text-green-ink">
        <Bot className="size-3.5" aria-hidden="true" />
      </span>
    ) : item.kind === 'comment' ? (
      <Avatar name={item.detail ?? '?'} size="sm" />
    ) : item.kind === 'answer' ? (
      <span className="flex size-6 items-center justify-center rounded-full bg-amber-soft text-amber-ink">
        <MessageSquare className="size-3.5" aria-hidden="true" />
      </span>
    ) : (
      <span className="flex size-6 items-center justify-center">
        <span className={`size-2 rounded-full ${item.tone === 'red' ? 'bg-red' : 'bg-line-strong'}`} />
      </span>
    );

  return (
    <li className="relative flex gap-3 pb-4 last:pb-0">
      <span aria-hidden="true" className="absolute top-6 bottom-0 left-3 w-px -translate-x-1/2 bg-line last:hidden" />
      <span className="relative z-10 shrink-0 bg-canvas">{icon}</span>
      <div className="min-w-0 flex-1 pt-0.5">
        {item.kind === 'event' && (
          <p className={`text-[13px] ${item.tone === 'red' ? 'text-red-ink' : 'text-ink-2'} [overflow-wrap:anywhere]`}>
            {item.text} <span className="text-ink-3">· {timeAgo(item.at)}</span>
          </p>
        )}
        {item.kind === 'update' && (
          <>
            <p className="text-sm [overflow-wrap:anywhere]">{item.text}</p>
            <p className="mt-0.5 text-xs text-ink-3">Agent update · {timeAgo(item.at)}</p>
          </>
        )}
        {item.kind === 'answer' && (
          <div className="rounded-lg border border-line bg-surface px-3 py-2">
            <p className="text-[13px] text-ink-2 [overflow-wrap:anywhere]">{item.text}</p>
            <p className="mt-0.5 text-sm font-medium [overflow-wrap:anywhere]">{item.detail}</p>
          </div>
        )}
        {item.kind === 'comment' && (
          <div className="rounded-lg border border-line bg-surface px-3 py-2">
            <p className="text-xs text-ink-3">
              <span className="font-medium text-ink-2">{item.detail}</span> · {timeAgo(item.at)}
            </p>
            <p className="mt-0.5 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</p>
          </div>
        )}
      </div>
    </li>
  );
}

export function TaskView({ taskId, me, onClose }: { taskId: number; me: Me; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { data, error } = useQuery({ queryKey: ['task', taskId], queryFn: () => api.task(taskId) });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  const refresh = useCallback(() => queryClient.invalidateQueries({ queryKey: ['task', taskId] }), [queryClient, taskId]);
  // Anything that happens to the task while it is open shows up without a reload.
  useLive((type) => type !== 'run.event' && void refresh());

  /** Runs an action, says what went wrong in plain words if it fails, and refreshes. */
  async function run(action: () => Promise<unknown>, done?: string) {
    setBusy(true);
    setProblem(null);
    try {
      await action();
      if (done) toast('success', done);
    } catch (failure) {
      setProblem((failure as Error).message);
    } finally {
      setBusy(false);
      void refresh();
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    }
  }

  return (
    <SlideOver title={data?.task.title ?? 'Task'} onClose={onClose} wide={me.role === 'dev'}>
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 sm:px-4">
        <IconButton label="Close" onClick={onClose}>
          <X className="size-5" />
        </IconButton>
        {data && (
          <>
            <span className="text-[13px] text-ink-3 tabular-nums">#{data.task.id}</span>
            <StatusPill status={data.task.status} />
          </>
        )}
        <div className="ml-auto">
          {data && !editing && (
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)} icon={<Pencil className="size-3.5" aria-hidden="true" />}>
              Edit
            </Button>
          )}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {error && (
          <div className="p-5">
            <Problem>{(error as Error).message}</Problem>
          </div>
        )}
        {!data && !error && (
          <div className="space-y-4 p-5" aria-hidden="true">
            <div className="skeleton h-8 w-3/4" />
            <div className="skeleton h-36" />
            <div className="skeleton h-24" />
          </div>
        )}
        {data && <Body detail={data} me={me} busy={busy} problem={problem} editing={editing} setEditing={setEditing} run={run} refresh={refresh} />}
      </div>
    </SlideOver>
  );
}

const PANEL = {
  you: 'border-amber/50 bg-amber-soft/60',
  agent: 'border-green/30 bg-green-soft/50',
  nobody: 'border-line bg-surface',
} as const;

function Body({
  detail,
  me,
  busy,
  problem,
  editing,
  setEditing,
  run,
  refresh,
}: {
  detail: TaskDetail;
  me: Me;
  busy: boolean;
  problem: string | null;
  editing: boolean;
  setEditing: (value: boolean) => void;
  run: (action: () => Promise<unknown>, done?: string) => Promise<void>;
  refresh: () => unknown;
}) {
  const { task } = detail;
  const [note, setNote] = useState('');
  const open = detail.questions.filter((q) => q.answer === null);
  const activity = buildActivity(detail);
  const turn = turnOf(task.status);
  const act = (action: 'start' | 'cancel' | 'retry' | 'approve', done?: string) => run(() => api.act(task.id, action), done);

  return (
    <div className="flex flex-col gap-7 px-4 pt-5 pb-12 sm:px-6">
      <h2 className="text-[22px] leading-tight font-semibold tracking-tight [overflow-wrap:anywhere]">{task.title}</h2>

      {/* What is happening, and the one thing to do about it. */}
      <div className={`space-y-4 rounded-2xl border p-4 shadow-card sm:p-5 ${task.status === 'failed' ? 'border-red/35 bg-red-soft/60' : PANEL[turn]}`}>
        <p className="text-base font-semibold">{headline(task.status)}</p>

        {task.status === 'backlog' && (
          <>
            <p className="text-sm text-ink-2">Press start when the description says everything you need.</p>
            <Button variant="primary" size="lg" className="w-full" busy={busy} onClick={() => act('start', 'Started. Updates will appear here.')} icon={<Play className="size-[18px]" aria-hidden="true" />}>
              Start now
            </Button>
          </>
        )}

        {task.status === 'queued' && (
          <>
            <p className="text-sm text-ink-2">It starts as soon as the task before it finishes.</p>
            <Button variant="danger" disabled={busy} onClick={() => act('cancel')}>
              Cancel
            </Button>
          </>
        )}

        {task.status === 'running' && (
          <>
            <p className="text-sm text-ink-2 [overflow-wrap:anywhere]">
              {task.latestProgress ?? 'Nothing to report yet. Updates appear here as the work moves along.'}
            </p>
            <Button variant="danger" disabled={busy} onClick={() => act('cancel')} icon={<Square className="size-3.5" aria-hidden="true" />}>
              Stop
            </Button>
          </>
        )}

        {task.status === 'needs_input' &&
          (open.length > 0 ? (
            open.map((question) => (
              <Ask key={question.id} question={question} busy={busy} onAnswer={(answer) => run(() => api.answer(question.id, answer), 'Answer sent. Work continues.')} />
            ))
          ) : (
            <p className="text-sm text-ink-2">Your answer is in. Work continues in a moment.</p>
          ))}

        {task.status === 'plan_review' && (
          <>
            <div className="rounded-xl border border-line bg-surface p-4 text-sm">
              {detail.summary ? <Markdown text={detail.summary} /> : <p className="text-ink-2">The plan is ready.</p>}
            </div>
            <Decide
              yes="Looks good, build it"
              noLabel="Change the plan"
              noPlaceholder="Leave out the newsletter part for now"
              busy={busy}
              onYes={() => act('approve', 'Plan approved. Building now.')}
              onNo={(message) => run(() => api.requestChanges(task.id, message), 'Sent back with your note.')}
            />
          </>
        )}

        {task.status === 'review' && (
          <>
            {detail.summary && (
              <div className="rounded-xl border border-line bg-surface p-4 text-sm">
                <Markdown text={detail.summary} />
              </div>
            )}
            {detail.notes.map((line) => (
              <p key={line} className="text-sm text-ink-2">
                {line}
              </p>
            ))}
            {task.previewUrl && (
              <a
                href={task.previewUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex h-12 items-center justify-center gap-2 rounded-xl border border-line-strong bg-surface px-5 text-[15px] font-medium shadow-card hover:bg-sunken"
              >
                <ExternalLink className="size-4" aria-hidden="true" />
                Open the preview
              </a>
            )}
            <Decide
              yes="Looks good"
              noLabel="Something is not right"
              noPlaceholder="The button is still grey on my phone"
              busy={busy}
              onYes={() => act('approve', 'Marked as done.')}
              onNo={(message) => run(() => api.requestChanges(task.id, message), 'Sent back with your note.')}
            />
          </>
        )}

        {task.status === 'failed' && (
          <>
            <p className="text-sm [overflow-wrap:anywhere]">
              {detail.failure === 'cancelled' ? 'It was stopped before it finished.' : (detail.failure ?? 'It ended before the work was finished.')}
            </p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button variant="primary" size="lg" className="sm:flex-1" busy={busy} onClick={() => act('retry', 'Trying again.')} icon={<RotateCcw className="size-4" aria-hidden="true" />}>
                Try again
              </Button>
              <Button size="lg" className="sm:flex-1" disabled={busy} onClick={() => run(() => api.moveTask(task.id, 'backlog', 0))}>
                Put it back in To do
              </Button>
            </div>
          </>
        )}

        {task.status === 'done' && (
          <>
            {detail.summary && (
              <div className="text-sm">
                <Markdown text={detail.summary} />
              </div>
            )}
            {task.previewUrl && (
              <a href={task.previewUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:underline">
                <ExternalLink className="size-3.5" aria-hidden="true" />
                Open the preview
              </a>
            )}
          </>
        )}

        <Problem>{problem}</Problem>
      </div>

      {editing ? (
        <EditTask
          task={task}
          onCancel={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void refresh();
          }}
        />
      ) : (
        <Section title="What was asked">
          <div className="space-y-3 text-[15px]">
            {task.description.trim() ? <Markdown text={task.description} /> : <p className="text-sm text-ink-3">No description.</p>}
            {task.acceptanceCriteria.trim() && (
              <div className="rounded-xl border border-line bg-surface p-3.5 text-sm">
                <p className="mb-1 text-[13px] font-medium text-ink-2">Done when</p>
                <Markdown text={task.acceptanceCriteria} />
              </div>
            )}
          </div>
        </Section>
      )}

      <Section
        title="Pictures and files"
        aside={
          <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-ink-2 hover:bg-sunken hover:text-ink">
            <Paperclip className="size-3.5" aria-hidden="true" />
            Add a picture or file
            <input
              type="file"
              multiple
              className="sr-only"
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = '';
                void run(async () => {
                  for (const file of files) await api.attach(task.id, file);
                }, 'Attached.');
              }}
            />
          </label>
        }
      >
        {detail.attachments.length === 0 ? (
          <p className="text-sm text-ink-3">Nothing attached.</p>
        ) : (
          <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {detail.attachments.map((file) => (
              <li key={file.id} className="group relative overflow-hidden rounded-xl border border-line bg-surface shadow-card">
                <a href={`/api${file.url}`} target="_blank" rel="noopener noreferrer" className="block">
                  {file.mime.startsWith('image/') && file.mime !== 'image/svg+xml' ? (
                    <img src={`/api${file.url}`} alt={file.name} className="aspect-video w-full object-cover" />
                  ) : (
                    <span className="flex aspect-video items-center justify-center bg-sunken text-ink-3">
                      <FileText className="size-6" aria-hidden="true" />
                    </span>
                  )}
                  <span className="block truncate px-2.5 py-1.5 text-[13px]">{file.name}</span>
                </a>
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  onClick={() => run(() => api.removeAttachment(file.id))}
                  className="absolute top-1.5 right-1.5 flex size-7 items-center justify-center rounded-full bg-ink/75 text-white hover:bg-ink"
                >
                  <X className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Activity">
        {activity.length === 0 ? (
          <p className="text-sm text-ink-3">Nothing has happened yet.</p>
        ) : (
          <ol>
            {activity.map((item) => (
              <ActivityRow key={item.key} item={item} />
            ))}
          </ol>
        )}
        <p className="mt-4 mb-1.5 text-[13px] text-ink-3">Notes are included the next time work starts on this task.</p>
        <div className="flex items-end gap-2">
          <Textarea
            rows={1}
            aria-label="Add a note"
            value={note}
            placeholder="Add a note"
            onChange={(e) => setNote(e.target.value)}
          />
          <Button
            disabled={busy || !note.trim()}
            onClick={() =>
              run(async () => {
                await api.comment(task.id, note);
                setNote('');
              })
            }
          >
            Add note
          </Button>
        </div>
      </Section>

      {me.role === 'dev' && <DevPanel detail={detail} onChanged={refresh} />}
    </div>
  );
}
