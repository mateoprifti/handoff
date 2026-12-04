import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export class WorktreeError extends Error {
  override name = 'WorktreeError';
}

export interface EnsureWorktreeInput {
  repoPath: string;
  worktreesRoot: string;
  projectSlug: string;
  taskId: number | string;
  /** Used for the branch name only when the task has no branch yet. */
  title: string;
  defaultBranch: string;
}

export interface Worktree {
  path: string;
  branch: string;
  /** false when an existing worktree was reused as is */
  created: boolean;
}

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

async function git(cwd: string, ...args: string[]): Promise<string> {
  try {
    const { stdout } = await run('git', ['-C', cwd, ...args]);
    return stdout.trim();
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    throw new WorktreeError(`git ${args.join(' ')} failed: ${stderr || (error as Error).message}`);
  }
}

/** A title as a branch-name-safe slug: `Fix the Login page!` → `fix-the-login-page`. */
export function branchSlug(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return slug || 'task';
}

async function commonDir(dir: string): Promise<string> {
  return realpath(resolve(dir, await git(dir, 'rev-parse', '--git-common-dir')));
}

async function isWorktreeOf(path: string, repoCommonDir: string): Promise<boolean> {
  try {
    const [top, common] = await Promise.all([
      git(path, 'rev-parse', '--show-toplevel').then((p) => realpath(p)),
      commonDir(path),
    ]);
    return top === (await realpath(path)) && common === repoCommonDir;
  } catch {
    return false;
  }
}

/**
 * Makes sure the task has its own worktree at `<worktreesRoot>/<projectSlug>/<taskId>` on its own
 * branch `handoff/<taskId>-<slug>`, cut from the default branch (SPEC §4.1). Reuses what exists:
 * the worktree as is, or the task's branch if only the folder is gone. Never touches the main
 * checkout's working tree.
 */
export async function ensureWorktree(input: EnsureWorktreeInput): Promise<Worktree> {
  const taskId = String(input.taskId);
  if (!SAFE_SEGMENT.test(input.projectSlug) || !SAFE_SEGMENT.test(taskId)) {
    throw new WorktreeError(
      `Unsafe worktree location: project "${input.projectSlug}", task "${taskId}"`,
    );
  }

  let repoCommonDir: string;
  try {
    repoCommonDir = await commonDir(input.repoPath);
  } catch {
    throw new WorktreeError(`${input.repoPath} is not a git repository`);
  }

  const path = join(input.worktreesRoot, input.projectSlug, taskId);

  if (existsSync(path)) {
    if (!(await isWorktreeOf(path, repoCommonDir))) {
      throw new WorktreeError(`${path} exists but is not a worktree of ${input.repoPath}`);
    }
    return { path, branch: await git(path, 'rev-parse', '--abbrev-ref', 'HEAD'), created: false };
  }

  try {
    await git(input.repoPath, 'rev-parse', '--verify', '--quiet', `refs/heads/${input.defaultBranch}`);
  } catch {
    throw new WorktreeError(
      `default branch "${input.defaultBranch}" not found in ${input.repoPath}`,
    );
  }

  await mkdir(dirname(path), { recursive: true });
  await git(input.repoPath, 'worktree', 'prune'); // forget worktrees whose folder was deleted

  const existing = (
    await git(
      input.repoPath,
      'for-each-ref',
      '--format=%(refname:short)',
      `refs/heads/handoff/${taskId}-*`,
    )
  )
    .split('\n')
    .filter(Boolean)[0];

  if (existing) {
    await git(input.repoPath, 'worktree', 'add', path, existing);
    return { path, branch: existing, created: true };
  }

  const branch = `handoff/${taskId}-${branchSlug(input.title)}`;
  await git(input.repoPath, 'worktree', 'add', path, '-b', branch, input.defaultBranch);
  return { path, branch, created: true };
}

/**
 * Deletes the task's worktree folder, if there is one, and lets git forget it. The branch stays,
 * so nothing committed is lost. Returns whether a worktree was removed.
 */
export async function removeWorktree(input: {
  repoPath: string;
  worktreesRoot: string;
  projectSlug: string;
  taskId: number | string;
}): Promise<boolean> {
  const taskId = String(input.taskId);
  if (!SAFE_SEGMENT.test(input.projectSlug) || !SAFE_SEGMENT.test(taskId)) {
    throw new WorktreeError(`Unsafe worktree location: project "${input.projectSlug}", task "${taskId}"`);
  }
  const path = join(input.worktreesRoot, input.projectSlug, taskId);
  if (!existsSync(path)) return false;
  // Only ever a worktree of this project's repository: never some other folder that happens to be there.
  if (!(await isWorktreeOf(path, await commonDir(input.repoPath)))) {
    throw new WorktreeError(`${path} is not a worktree of ${input.repoPath}`);
  }
  await git(input.repoPath, 'worktree', 'remove', '--force', path);
  await git(input.repoPath, 'worktree', 'prune');
  return true;
}
