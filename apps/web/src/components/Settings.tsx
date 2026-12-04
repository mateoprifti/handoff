import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, FolderGit2, GitBranch, Plus, Sparkles, Users } from 'lucide-react';
import { useState } from 'react';
import { api, fieldErrors, type Person, type Project } from '../lib/api';
import { AddProject, EditProject } from './ProjectForms';
import { Avatar, Button, EmptyState, Field, Input, Modal, Pill, Problem, Select, useToast } from './ui';

function strongPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((byte, i) => (i > 0 && i % 4 === 0 ? '-' : '') + alphabet[byte % alphabet.length]).join('');
}

function PersonModal({ person, onClose, onSaved }: { person: Person | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(person?.name ?? '');
  const [email, setEmail] = useState(person?.email ?? '');
  const [role, setRole] = useState(person?.role ?? 'requester');
  const [password, setPassword] = useState('');
  const [chat, setChat] = useState(person?.telegramChatId ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  async function save() {
    setBusy(true);
    setProblem(null);
    setErrors({});
    const base = { name, email, role, telegramChatId: chat.trim() || null };
    try {
      if (person) await api.updatePerson(person.id, { ...base, ...(password ? { password } : {}) });
      else await api.createPerson({ ...base, password });
      onSaved();
    } catch (error) {
      const byField = fieldErrors(error);
      setErrors(byField);
      if (Object.keys(byField).length === 0) setProblem((error as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal
      title={person ? `Edit ${person.name}` : 'Add a person'}
      description={person ? undefined : 'They log in with this email and password. Send both to them yourself.'}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} onClick={save}>
            {person ? 'Save changes' : 'Add person'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" error={errors.name}>
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Email" error={errors.email}>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
        </div>
        <Field label="What can they do?" error={errors.role}>
          <Select value={role} onChange={(e) => setRole(e.target.value as 'requester' | 'dev')}>
            <option value="requester">Write tasks and check the results</option>
            <option value="dev">Everything, including projects, people and technical detail</option>
          </Select>
        </Field>
        <Field label={person ? 'New password' : 'Password'} optional={!!person} error={errors.password} hint={person ? 'Leave empty to keep the current one.' : 'At least 10 characters.'}>
          <div className="flex gap-2">
            <Input type="text" autoComplete="off" className="font-mono text-[13px]" value={password} onChange={(e) => setPassword(e.target.value)} />
            <Button onClick={() => setPassword(strongPassword())} icon={<Sparkles className="size-4" aria-hidden="true" />}>
              Generate
            </Button>
            <Button
              disabled={!password}
              aria-label="Copy password"
              onClick={async () => {
                await navigator.clipboard.writeText(password);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
              icon={copied ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
            />
          </div>
        </Field>
        <Field label="Telegram chat id" optional error={errors.telegramChatId} hint="Where this person is told that a task needs them.">
          <Input inputMode="numeric" value={chat} onChange={(e) => setChat(e.target.value)} />
        </Field>
        <Problem>{problem}</Problem>
      </div>
    </Modal>
  );
}

type Editing = { kind: 'add-project' } | { kind: 'project'; project: Project } | { kind: 'add-person' } | { kind: 'person'; person: Person } | null;

export function Settings({ onProjectCreated }: { onProjectCreated: (project: Project) => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects });
  const people = useQuery({ queryKey: ['people'], queryFn: api.people });
  const [tab, setTab] = useState<'projects' | 'people'>('projects');
  const [editing, setEditing] = useState<Editing>(null);

  const done = (message: string) => {
    setEditing(null);
    toast('success', message);
    void queryClient.invalidateQueries();
  };

  return (
    <main className="mx-auto w-full max-w-3xl px-4 pt-2 pb-16 lg:px-8 lg:pt-8">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      <div role="tablist" className="mt-5 flex gap-6 border-b border-line">
        {(['projects', 'people'] as const).map((key) => (
          <button
            key={key}
            role="tab"
            type="button"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`-mb-px border-b-2 pb-2.5 text-sm font-medium capitalize transition-colors ${
              tab === key ? 'border-accent text-ink' : 'border-transparent text-ink-3 hover:text-ink-2'
            }`}
          >
            {key}
          </button>
        ))}
      </div>

      {tab === 'projects' && (
        <section className="mt-6">
          <div className="mb-4 flex items-center justify-between gap-3">
            <p className="text-sm text-ink-2">Each project is one codebase that tasks are done in.</p>
            <Button variant="primary" onClick={() => setEditing({ kind: 'add-project' })} icon={<Plus className="size-4" aria-hidden="true" />}>
              Add a project
            </Button>
          </div>
          {projects.data?.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
              <EmptyState icon={<FolderGit2 className="size-6" />} title="No projects yet">
                Add your first project by pointing Handoff at a folder or a Git link.
              </EmptyState>
            </div>
          ) : (
            <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface shadow-card">
              {projects.data?.map((project) => (
                <li key={project.id} className="flex items-center gap-3 px-4 py-3.5">
                  <Avatar name={project.name} square />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{project.name}</p>
                    <p className="flex items-center gap-2 truncate text-[13px] text-ink-3">
                      <span className="truncate font-mono text-xs">{project.repoPath}</span>
                      <span className="inline-flex shrink-0 items-center gap-1">
                        <GitBranch className="size-3" aria-hidden="true" />
                        {project.defaultBranch}
                      </span>
                    </p>
                  </div>
                  <Button size="sm" onClick={() => setEditing({ kind: 'project', project })}>
                    Edit
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {tab === 'people' && (
        <section className="mt-6">
          <div className="mb-4 flex items-center justify-between gap-3">
            <p className="text-sm text-ink-2">Everyone who can log in.</p>
            <Button variant="primary" onClick={() => setEditing({ kind: 'add-person' })} icon={<Plus className="size-4" aria-hidden="true" />}>
              Add a person
            </Button>
          </div>
          <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface shadow-card">
            {people.data?.map((person) => (
              <li key={person.id} className="flex items-center gap-3 px-4 py-3.5">
                <Avatar name={person.name} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{person.name}</p>
                  <p className="truncate text-[13px] text-ink-3">{person.email}</p>
                </div>
                <Pill tone={person.role === 'dev' ? 'accent' : 'gray'} icon={person.role === 'dev' ? undefined : <Users className="size-3" aria-hidden="true" />}>
                  {person.role === 'dev' ? 'Developer' : `${person.projectIds.length} project${person.projectIds.length === 1 ? '' : 's'}`}
                </Pill>
                <Button size="sm" onClick={() => setEditing({ kind: 'person', person })}>
                  Edit
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {editing?.kind === 'add-project' && (
        <AddProject
          people={people.data ?? []}
          onClose={() => setEditing(null)}
          onCreated={(project) => {
            done(`${project.name} is ready. Add your first task.`);
            onProjectCreated(project);
          }}
        />
      )}
      {editing?.kind === 'project' && (
        <EditProject project={editing.project} people={people.data ?? []} onClose={() => setEditing(null)} onSaved={() => done('Project saved.')} />
      )}
      {editing?.kind === 'add-person' && <PersonModal person={null} onClose={() => setEditing(null)} onSaved={() => done('Person added.')} />}
      {editing?.kind === 'person' && <PersonModal person={editing.person} onClose={() => setEditing(null)} onSaved={() => done('Saved.')} />}
    </main>
  );
}
