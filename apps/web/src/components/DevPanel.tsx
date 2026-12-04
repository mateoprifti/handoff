import { useQuery } from '@tanstack/react-query';
import { Check, ChevronRight, Copy, GitBranch, GitPullRequest } from 'lucide-react';
import { useState } from 'react';
import { api, type RunEvent, type TaskDetail } from '../lib/api';
import { useLive } from '../lib/live';
import { Button, Field, Input, Problem, Select } from './ui';

function describe(event: Record<string, unknown>): string {
  switch (event.type) {
    case 'text':
      return String(event.text);
    case 'tool_use':
      return `→ ${String(event.name)} ${JSON.stringify(event.input)}`;
    case 'tool_result':
      return `${event.ok ? '✓' : '✗'} ${String(event.name)}: ${String(event.summary)}`;
    case 'usage':
      return `usage: ${event.inputTokens ?? '?'} in, ${event.outputTokens ?? '?'} out, $${event.costUsd ?? '?'}`;
    case 'result':
      return `result (${event.ok ? 'ok' : 'failed'})`;
    case 'session':
      return `session ${String(event.sessionId)}`;
    case 'error':
      return `error: ${String(event.message)}`;
    default:
      return JSON.stringify(event);
  }
}

/** SPEC §7 dev extras: agent settings, runs and usage, the raw log, the diff, and how to take over in a terminal. */
export function DevPanel({ detail, onChanged }: { detail: TaskDetail; onChanged: () => unknown }) {
  const { task } = detail;
  const runs = useQuery({ queryKey: ['runs', task.id, task.status], queryFn: () => api.runs(task.id) });
  const latest = runs.data?.at(-1);
  const [runId, setRunId] = useState<string | null>(null);
  const shownRun = runId ?? latest?.id ?? null;

  // Stored events come from the server; events of a run in progress are appended as they arrive.
  const stored = useQuery({
    queryKey: ['runEvents', shownRun],
    queryFn: () => api.runEvents(shownRun!),
    enabled: shownRun !== null,
  });
  const [arrived, setArrived] = useState<{ runId: string; event: RunEvent }[]>([]);
  useLive((type, data) => {
    if (type !== 'run.event') return;
    const live = data as { runId: string; seq: number; event: Record<string, unknown> };
    setArrived((list) => [
      ...list,
      { runId: live.runId, event: { seq: live.seq, type: String(live.event.type), payload: live.event } },
    ]);
  });
  const seen = new Set((stored.data ?? []).map((e) => e.seq));
  const events = [
    ...(stored.data ?? []),
    ...arrived.filter((a) => a.runId === shownRun && !seen.has(a.event.seq)).map((a) => a.event),
  ].sort((a, b) => a.seq - b.seq);

  const [diff, setDiff] = useState<string | null>(null);
  const [model, setModel] = useState(task.modelOverride ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function save(input: Parameters<typeof api.updateTask>[1]) {
    setProblem(null);
    try {
      await api.updateTask(task.id, input);
      await onChanged();
    } catch (error) {
      setProblem((error as Error).message);
    }
  }

  const lastSession = [...(runs.data ?? [])].reverse().find((r) => r.sessionId);
  const resume =
    lastSession && detail.dev
      ? `cd ${detail.dev.worktreePath} && ${lastSession.agent === 'codex' ? 'codex resume' : 'claude --resume'} ${lastSession.sessionId}`
      : null;

  return (
    <details className="group rounded-xl border border-line bg-surface shadow-card">
      <summary className="flex h-11 list-none items-center gap-2 px-4 text-sm font-semibold [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 text-ink-3 transition-transform group-open:rotate-90" aria-hidden="true" />
        Developer
      </summary>
      <div className="space-y-5 border-t border-line p-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Agent">
            <Select value={task.agentOverride ?? ''} onChange={(e) => save({ agentOverride: (e.target.value || null) as 'claude' | 'codex' | null })}>
              <option value="">Project default</option>
              <option value="claude">Claude</option>
              <option value="codex">Codex</option>
            </Select>
          </Field>
          <Field label="Model">
            <Input
              value={model}
              placeholder="Project default"
              onChange={(e) => setModel(e.target.value)}
              onBlur={() => model !== (task.modelOverride ?? '') && save({ modelOverride: model.trim() || null })}
            />
          </Field>
          <Field label="Mode">
            <Select value={task.mode} onChange={(e) => save({ mode: e.target.value as 'build' | 'plan' })}>
              <option value="build">Build</option>
              <option value="plan">Plan first</option>
            </Select>
          </Field>
        </div>
        <Problem>{problem}</Problem>

        {(task.branch || task.prUrl) && (
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] [overflow-wrap:anywhere]">
            {task.branch && (
              <span className="inline-flex items-center gap-1.5 text-ink-2">
                <GitBranch className="size-3.5" aria-hidden="true" />
                <code className="font-mono text-xs">{task.branch}</code>
              </span>
            )}
            {task.prUrl && (
              <a href={task.prUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 font-medium text-accent hover:underline">
                <GitPullRequest className="size-3.5" aria-hidden="true" />
                Pull request
              </a>
            )}
          </p>
        )}

        {resume && (
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-ink-2">Continue in a terminal</p>
            <div className="flex items-start gap-2">
              <code className="flex-1 rounded-lg bg-sunken px-3 py-2 font-mono text-xs leading-relaxed [overflow-wrap:anywhere]">{resume}</code>
              <Button
                size="sm"
                icon={copied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
                onClick={async () => {
                  await navigator.clipboard.writeText(resume);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }}
              >
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
          </div>
        )}

        {runs.data && runs.data.length > 0 && (
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-ink-2">Runs</p>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="text-ink-3">
                  <tr>
                    <th className="py-1 pr-3 font-normal">Kind</th>
                    <th className="py-1 pr-3 font-normal">Agent</th>
                    <th className="py-1 pr-3 font-normal">Result</th>
                    <th className="py-1 pr-3 font-normal">Tokens in / out</th>
                    <th className="py-1 pr-3 font-normal">Cost</th>
                    <th className="py-1 font-normal">Log</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.data.map((run) => (
                    <tr key={run.id} className="border-t border-line">
                      <td className="py-1.5 pr-3">{run.kind}</td>
                      <td className="py-1.5 pr-3">{run.agent}</td>
                      <td className="py-1.5 pr-3">
                        {run.status}
                        {run.exitCode !== null && run.exitCode !== 0 ? ` (${run.exitCode})` : ''}
                      </td>
                      <td className="py-1.5 pr-3 tabular-nums">
                        {run.inputTokens ?? '–'} / {run.outputTokens ?? '–'}
                      </td>
                      <td className="py-1.5 pr-3 tabular-nums">{run.costUsd ? `$${run.costUsd}` : '–'}</td>
                      <td className="py-1.5">
                        <button type="button" className={run.id === shownRun ? 'font-medium text-ink' : 'text-accent hover:underline'} onClick={() => setRunId(run.id)}>
                          {run.id === shownRun ? 'showing' : 'show'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {shownRun && (
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-ink-2">Raw log</p>
            <ol className="max-h-80 space-y-1 overflow-y-auto rounded-lg bg-ink p-3 font-mono text-xs leading-relaxed text-white/90">
              {events.map((event) => (
                <li key={event.seq} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {describe(event.payload)}
                </li>
              ))}
              {events.length === 0 && <li className="text-white/50">No events yet.</li>}
            </ol>
          </div>
        )}

        <div>
          <Button size="sm" onClick={async () => setDiff((await api.diff(task.id)).diff || 'No changes yet.')}>
            {diff === null ? 'Show the diff' : 'Refresh the diff'}
          </Button>
          {diff !== null && (
            <pre className="mt-2 max-h-96 overflow-auto rounded-lg bg-sunken p-3 font-mono text-xs leading-relaxed">
              {diff.split('\n').map((line, i) => (
                <span
                  key={i}
                  className={`block ${line.startsWith('+') && !line.startsWith('+++') ? 'text-green-ink' : line.startsWith('-') && !line.startsWith('---') ? 'text-red-ink' : ''}`}
                >
                  {line || ' '}
                </span>
              ))}
            </pre>
          )}
        </div>
      </div>
    </details>
  );
}
