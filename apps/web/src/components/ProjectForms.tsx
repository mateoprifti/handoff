import type { AgentId } from '@handoff/shared';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, ChevronRight, FolderGit2, GitBranch, Link2, Loader2, Terminal } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, fieldErrors, type Inspected, type Person, type Project, type RepoInfo } from '../lib/api';
import { Button, Field, Input, Modal, Problem, Select, Textarea } from './ui';

const looksLikeLink = (text: string) => /^(https?:\/\/|ssh:\/\/|[\w.-]+@[\w.-]+:)/.test(text.trim());

function Advanced({ open, onToggle, children }: { open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-line">
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex h-11 w-full items-center gap-2 px-3.5 text-left text-sm font-medium text-ink-2 hover:text-ink">
        <ChevronRight className={`size-4 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
        Advanced settings
        <span className="ml-auto text-xs font-normal text-ink-3">Usually fine as they are</span>
      </button>
      {open && <div className="space-y-4 border-t border-line p-3.5">{children}</div>}
    </div>
  );
}

function Members({ people, value, onChange }: { people: Person[]; value: string[]; onChange: (ids: string[]) => void }) {
  const requesters = people.filter((person) => person.role === 'requester');
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">Who can use it</legend>
      {requesters.length === 0 ? (
        <p className="text-[13px] text-ink-3">Developers see every project. Add other people under People, then tick them here.</p>
      ) : (
        <div className="divide-y divide-line rounded-lg border border-line">
          {requesters.map((person) => (
            <label key={person.id} className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-canvas">
              <input
                type="checkbox"
                className="size-4 accent-accent"
                checked={value.includes(person.id)}
                onChange={(e) => onChange(e.target.checked ? [...value, person.id] : value.filter((id) => id !== person.id))}
              />
              <span className="text-sm font-medium">{person.name}</span>
              <span className="truncate text-[13px] text-ink-3">{person.email}</span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}

/** A path as it reads inside the repositories folder: `clients/bakery-site`. */
const inRoot = (path: string, root?: string) => (root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path);

const linesOf = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);

/** The handful of settings most people never touch. Shared by adding and editing. */
function AdvancedFields({
  values,
  set,
  errors,
  placeholders = {},
}: {
  values: { defaultBranch: string; defaultAgent: AgentId; defaultModel: string; commands: string; setupCommand: string; previewUrlPattern: string; worktreesRoot: string };
  set: (patch: Partial<Record<'defaultBranch' | 'defaultModel' | 'commands' | 'setupCommand' | 'previewUrlPattern' | 'worktreesRoot', string>> & { defaultAgent?: AgentId }) => void;
  errors: Record<string, string>;
  placeholders?: { defaultBranch?: string; commands?: string; setupCommand?: string };
}) {
  const commandError = Object.entries(errors).find(([path]) => path.startsWith('allowedCommands'))?.[1];
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Main branch" error={errors.defaultBranch} hint="New work starts from this branch.">
          <Input value={values.defaultBranch} placeholder={placeholders.defaultBranch ?? 'main'} onChange={(e) => set({ defaultBranch: e.target.value })} />
        </Field>
        <Field label="Agent" error={errors.defaultAgent}>
          <Select value={values.defaultAgent} onChange={(e) => set({ defaultAgent: e.target.value as AgentId })}>
            <option value="claude">Claude</option>
            <option value="codex">Codex</option>
          </Select>
        </Field>
        <Field label="Model" optional error={errors.defaultModel} hint="Empty uses the agent's own default.">
          <Input value={values.defaultModel} onChange={(e) => set({ defaultModel: e.target.value })} />
        </Field>
        <Field label="Preview link" optional error={errors.previewUrlPattern} hint="{branch} and {taskId} are filled in for each task.">
          <Input value={values.previewUrlPattern} placeholder="https://{branch}.preview.example.com" onChange={(e) => set({ previewUrlPattern: e.target.value })} />
        </Field>
      </div>
      <Field label="Commands the agent may run" optional error={commandError} hint="One per line, like pnpm or npm test. Editing files and saving work are always allowed.">
        <Textarea rows={3} className="font-mono text-[13px]" value={values.commands} placeholder={placeholders.commands} onChange={(e) => set({ commands: e.target.value })} />
      </Field>
      <Field
        label="Get each copy ready"
        optional
        error={errors.setupCommand}
        hint="Runs in each new copy of the code before the agent starts, line by line, stopping at the first error. For example: install packages, create .env. $HANDOFF_REPO_PATH is this project's own folder on the server."
      >
        <Textarea rows={4} className="font-mono text-[13px]" value={values.setupCommand} placeholder={placeholders.setupCommand} onChange={(e) => set({ setupCommand: e.target.value })} />
      </Field>
      <Field label="Folder for work in progress" optional error={errors.worktreesRoot} hint="Each task gets its own copy of the code here. Empty uses the server's default.">
        <Input value={values.worktreesRoot} onChange={(e) => set({ worktreesRoot: e.target.value })} />
      </Field>
    </>
  );
}

const FIELDS_IN_ADVANCED = ['slug', 'defaultBranch', 'defaultAgent', 'defaultModel', 'previewUrlPattern', 'worktreesRoot', 'allowedCommands', 'setupCommand', 'repoPath'];
const touchesAdvanced = (errors: Record<string, string>) => Object.keys(errors).some((path) => FIELDS_IN_ADVANCED.some((f) => path.startsWith(f)));

/**
 * Adding a project asks one thing: where the code is. The server looks at it and works out
 * the name, the main branch and the commands; the rest lives under Advanced.
 */
export function AddProject({ people, onClose, onCreated }: { people: Person[]; onClose: () => void; onCreated: (project: Project) => void }) {
  const suggestions = useQuery({ queryKey: ['project-suggestions'], queryFn: api.suggestions });
  const [source, setSource] = useState('');
  const [name, setName] = useState('');
  const nameTouched = useRef(false);
  const [found, setFound] = useState<Inspected | null>(null);
  const [checking, setChecking] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [members, setMembers] = useState<string[]>([]);
  const [instructions, setInstructions] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advanced, setAdvanced] = useState({ slug: '', defaultBranch: '', defaultAgent: 'claude' as AgentId, defaultModel: '', commands: '', setupCommand: '', previewUrlPattern: '', worktreesRoot: '' });
  const commandsTouched = useRef(false);
  const setupTouched = useRef(false);
  const [busy, setBusy] = useState(false);

  // Look at the location shortly after the person stops typing.
  useEffect(() => {
    const value = source.trim();
    if (!value) return;
    let current = true;
    const timer = setTimeout(async () => {
      setChecking(true);
      try {
        const result = await api.inspectSource(value);
        if (!current) return;
        setFound(result);
        setErrors((e) => ({ ...e, source: '' }));
        if (!nameTouched.current) setName(result.name);
      } catch (error) {
        if (!current) return;
        setFound(null);
        setErrors((e) => ({ ...e, source: fieldErrors(error).source ?? (error as Error).message }));
      } finally {
        if (current) setChecking(false);
      }
    }, 450);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [source]);

  function pick(repo: RepoInfo) {
    nameTouched.current = false;
    setSource(repo.path);
  }

  async function create() {
    setBusy(true);
    setProblem(null);
    try {
      const project = await api.createProject({
        source: source.trim(),
        name: name.trim() || undefined,
        agentInstructions: instructions,
        defaultAgent: advanced.defaultAgent,
        ...(advanced.slug.trim() ? { slug: advanced.slug.trim() } : {}),
        ...(advanced.defaultBranch.trim() ? { defaultBranch: advanced.defaultBranch.trim() } : {}),
        ...(advanced.defaultModel.trim() ? { defaultModel: advanced.defaultModel.trim() } : {}),
        ...(advanced.previewUrlPattern.trim() ? { previewUrlPattern: advanced.previewUrlPattern.trim() } : {}),
        ...(advanced.worktreesRoot.trim() ? { worktreesRoot: advanced.worktreesRoot.trim() } : {}),
        ...(commandsTouched.current ? { allowedCommands: linesOf(advanced.commands) } : {}),
        ...(setupTouched.current ? { setupCommand: advanced.setupCommand.trim() } : {}),
      });
      if (members.length) await api.setMembers(project.id, members);
      onCreated(project);
    } catch (error) {
      const byField = fieldErrors(error);
      setErrors(byField);
      if (touchesAdvanced(byField)) setAdvancedOpen(true);
      if (Object.keys(byField).length === 0) setProblem((error as Error).message);
      setBusy(false);
    }
  }

  const folder = found?.kind === 'folder' ? found : null;
  const others = (suggestions.data?.found ?? []).filter((repo) => repo.path !== source.trim());

  return (
    <Modal
      title="Add a project"
      description="Point Handoff at the code. It works out the rest."
      onClose={onClose}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} disabled={!source.trim() || checking} onClick={create}>
            Add project
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <Field
          label="Where is the code?"
          error={errors.source || undefined}
          hint={
            <>
              A folder on this server, or a Git link such as <code className="font-mono text-xs">https://github.com/you/shop.git</code> to copy it here.
            </>
          }
        >
          <div className="relative">
            <Input
              autoFocus
              value={source}
              placeholder="Paste a folder path or a Git link"
              className="pr-9 font-mono text-[13px]"
              onChange={(e) => {
                setSource(e.target.value);
                setFound(null);
              }}
            />
            <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-ink-3">
              {checking ? <Loader2 className="size-4 animate-spin" aria-label="Checking" /> : found && !errors.source ? <CheckCircle2 className="size-4 text-green" aria-label="Looks good" /> : null}
            </span>
          </div>
        </Field>

        {folder && !errors.source && (
          <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-green/30 bg-green-soft/50 px-3.5 py-2.5 text-[13px] text-green-ink">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <CheckCircle2 className="size-4" aria-hidden="true" />
              Found the repository
            </span>
            <span className="inline-flex items-center gap-1.5">
              <GitBranch className="size-3.5" aria-hidden="true" />
              Main branch: {folder.defaultBranch}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Terminal className="size-3.5" aria-hidden="true" />
              {folder.commands.length ? `The agent may run: ${folder.commands.join(', ')}` : 'No build tools detected'}
            </span>
          </div>
        )}
        {found?.kind === 'link' && !errors.source && (
          <p role="status" className="flex items-center gap-2 rounded-xl border border-accent/25 bg-accent-soft px-3.5 py-2.5 text-[13px] text-accent-strong">
            <Link2 className="size-4 shrink-0" aria-hidden="true" />
            This will be copied onto the server when you add the project. That can take a minute.
          </p>
        )}

        {!source.trim() && others.length > 0 && (
          <div>
            <p className="mb-1.5 text-sm font-medium">Found on this server</p>
            <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
              {others.map((repo) => (
                <li key={repo.path}>
                  <button type="button" onClick={() => pick(repo)} className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left hover:bg-canvas">
                    <FolderGit2 className="size-5 shrink-0 text-ink-3" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{repo.name}</span>
                      <span className="block truncate font-mono text-xs text-ink-3" title={repo.path}>
                        {inRoot(repo.path, suggestions.data?.reposRoot)}
                      </span>
                    </span>
                    <span className="text-[13px] font-medium text-accent">Use this</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {!source.trim() && suggestions.isSuccess && others.length === 0 && (
          <p className="text-[13px] text-ink-3">
            Tip: repositories placed in <code className="font-mono text-xs">{suggestions.data.reposRoot}</code> show up here to pick with one click.
          </p>
        )}

        <Field label="Project name" error={errors.name} hint="What people will see. You can change it later.">
          <Input
            value={name}
            placeholder={looksLikeLink(source) ? 'Taken from the link' : 'Taken from the folder'}
            onChange={(e) => {
              nameTouched.current = true;
              setName(e.target.value);
            }}
          />
        </Field>

        <Members people={people} value={members} onChange={setMembers} />

        <Field label="Anything the agent should always know?" optional error={errors.agentInstructions} hint="House rules for this project, in plain words. For example: “Write all text in Albanian.”">
          <Textarea rows={3} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
        </Field>

        <Advanced open={advancedOpen} onToggle={() => setAdvancedOpen((v) => !v)}>
          <Field label="Short name" optional error={errors.slug} hint="Used in folder names. Made from the project name if left empty.">
            <Input value={advanced.slug} placeholder={name ? name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : ''} onChange={(e) => setAdvanced((a) => ({ ...a, slug: e.target.value }))} />
          </Field>
          <AdvancedFields
            values={advanced}
            errors={errors}
            placeholders={{ defaultBranch: folder?.defaultBranch, commands: folder?.commands.join('\n'), setupCommand: folder?.setupCommand }}
            set={(patch) => {
              if ('commands' in patch) commandsTouched.current = true;
              if ('setupCommand' in patch) setupTouched.current = true;
              setAdvanced((a) => ({ ...a, ...patch }));
            }}
          />
        </Advanced>
        <Problem>{problem}</Problem>
      </div>
    </Modal>
  );
}

export function EditProject({ project, people, onClose, onSaved }: { project: Project; people: Person[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(project.name);
  const [instructions, setInstructions] = useState(project.agentInstructions);
  const [repoPath, setRepoPath] = useState(project.repoPath);
  const [advanced, setAdvanced] = useState({
    defaultBranch: project.defaultBranch,
    defaultAgent: project.defaultAgent,
    defaultModel: project.defaultModel ?? '',
    commands: project.allowedCommands.join('\n'),
    setupCommand: project.setupCommand,
    previewUrlPattern: project.previewUrlPattern ?? '',
    worktreesRoot: project.worktreesRoot,
  });
  const [members, setMembers] = useState<string[] | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const loaded = useQuery({ queryKey: ['members', project.id], queryFn: () => api.members(project.id) });
  const chosen = members ?? loaded.data?.userIds ?? [];

  async function save() {
    setBusy(true);
    setProblem(null);
    setErrors({});
    try {
      await api.updateProject(project.id, {
        name,
        agentInstructions: instructions,
        repoPath,
        defaultBranch: advanced.defaultBranch,
        defaultAgent: advanced.defaultAgent,
        defaultModel: advanced.defaultModel.trim() || null,
        allowedCommands: linesOf(advanced.commands),
        setupCommand: advanced.setupCommand.trim(),
        previewUrlPattern: advanced.previewUrlPattern.trim() || null,
        worktreesRoot: advanced.worktreesRoot,
      });
      await api.setMembers(project.id, chosen);
      onSaved();
    } catch (error) {
      const byField = fieldErrors(error);
      setErrors(byField);
      if (touchesAdvanced(byField)) setAdvancedOpen(true);
      if (Object.keys(byField).length === 0) setProblem((error as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`${project.name} settings`}
      onClose={onClose}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} onClick={save}>
            Save changes
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <Field label="Project name" error={errors.name}>
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Members people={people} value={chosen} onChange={setMembers} />
        <Field label="Anything the agent should always know?" optional error={errors.agentInstructions} hint="House rules for this project, in plain words.">
          <Textarea rows={4} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
        </Field>
        <Advanced open={advancedOpen} onToggle={() => setAdvancedOpen((v) => !v)}>
          <Field label="Where the code is" error={errors.repoPath} hint="The repository folder on this server.">
            <Input className="font-mono text-[13px]" value={repoPath} onChange={(e) => setRepoPath(e.target.value)} />
          </Field>
          <AdvancedFields values={advanced} errors={errors} set={(patch) => setAdvanced((a) => ({ ...a, ...patch }))} />
        </Advanced>
        <Problem>{problem}</Problem>
      </div>
    </Modal>
  );
}
