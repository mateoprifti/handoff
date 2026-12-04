import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

// SPEC §4.1 step 6 / M7: after a successful build run, hand the work over for review.
// Done by the runner with the server's own git/gh credentials; the agent never pushes.

export interface DeliverInput {
  worktreePath: string;
  branch: string;
  defaultBranch: string;
  taskId: number;
  title: string;
  /** Pull request description. */
  body: string;
  /** e.g. `https://{branch}.preview.example.com` */
  previewUrlPattern: string | null;
  ghCommand?: string;
}

export interface Delivery {
  hasChanges: boolean;
  pushed: boolean;
  prUrl: string | null;
  previewUrl: string | null;
  /** Plain-language remarks for the requester. Technical detail goes to the server log. */
  notes: string[];
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-C', cwd, ...args]);
  return stdout.trim();
}

const succeeds = (promise: Promise<unknown>) =>
  promise.then(
    () => true,
    () => false,
  );

/** `https://{branch}.preview.example.com` → the link for this task's branch. */
export function previewUrlFor(pattern: string | null, branch: string, taskId: number): string | null {
  if (!pattern?.trim()) return null;
  const host = branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return pattern.trim().replaceAll('{branch}', host).replaceAll('{taskId}', String(taskId));
}

export async function deliver(input: DeliverInput): Promise<Delivery> {
  const { worktreePath: cwd, branch, defaultBranch } = input;

  // Hard rule: only ever a task branch, never the default branch.
  const current = await git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
  if (!/^handoff\/.+/.test(branch) || branch === defaultBranch || current !== branch) {
    throw new Error(`Refusing to deliver branch "${branch}" (worktree is on "${current}")`);
  }

  const delivery: Delivery = { hasChanges: false, pushed: false, prUrl: null, previewUrl: null, notes: [] };

  // Agents sometimes forget the last commit. Keep the work.
  if ((await git(cwd, 'status', '--porcelain')) !== '') {
    const hasIdentity = await succeeds(git(cwd, 'config', 'user.email'));
    await git(cwd, 'add', '-A');
    await git(
      cwd,
      ...(hasIdentity ? [] : ['-c', 'user.name=Handoff', '-c', 'user.email=handoff@localhost']),
      'commit',
      '-q',
      '-m',
      input.title,
    );
  }

  const ahead = Number(await git(cwd, 'rev-list', '--count', `${defaultBranch}..HEAD`));
  if (ahead === 0) {
    delivery.notes.push('The agent did not change any files.');
    return delivery;
  }
  delivery.hasChanges = true;

  if (!(await succeeds(git(cwd, 'remote', 'get-url', 'origin')))) return delivery; // local-only project

  try {
    await git(cwd, 'push', '-q', '-u', 'origin', `HEAD:refs/heads/${branch}`);
    delivery.pushed = true;
  } catch (error) {
    console.error(`push of ${branch} failed:`, (error as { stderr?: string }).stderr ?? error);
    delivery.notes.push('The work is saved on the server but could not be uploaded for review.');
    return delivery;
  }
  delivery.previewUrl = previewUrlFor(input.previewUrlPattern, branch, input.taskId);

  const gh = input.ghCommand ?? 'gh';
  const firstUrl = (text: string) => text.match(/https?:\/\/\S+/)?.[0] ?? null;
  try {
    const existing = await run(gh, ['pr', 'view', branch, '--json', 'url', '--jq', '.url'], { cwd }).catch(() => null);
    delivery.prUrl = existing ? firstUrl(existing.stdout) : null;
    if (!delivery.prUrl) {
      const created = await run(
        gh,
        ['pr', 'create', '--head', branch, '--base', defaultBranch, '--title', input.title, '--body', input.body],
        { cwd },
      );
      delivery.prUrl = firstUrl(created.stdout);
    }
  } catch (error) {
    // No gh on this machine: pull requests are simply not part of this setup.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return delivery;
    // Not logged in, or not a GitHub remote: the pushed branch is still there.
    console.error(`could not open a pull request for ${branch}:`, (error as { stderr?: string }).stderr ?? error);
    delivery.notes.push('The work was uploaded, but the pull request could not be opened automatically.');
  }
  return delivery;
}
