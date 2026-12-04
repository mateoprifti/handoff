import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { WorktreeError, branchSlug, ensureWorktree, removeWorktree } from './worktree';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

let repo: string;
let root: string;

function input(overrides: Partial<Parameters<typeof ensureWorktree>[0]> = {}) {
  return {
    repoPath: repo,
    worktreesRoot: root,
    projectSlug: 'demo',
    taskId: 42,
    title: 'Fix login',
    defaultBranch: 'main',
    ...overrides,
  };
}

describe('branchSlug', () => {
  it('lowercases and dashes a title', () => {
    expect(branchSlug('Fix the Login page!')).toBe('fix-the-login-page');
  });

  it('strips characters git refuses in branch names', () => {
    expect(branchSlug('  ~weird^: name?* [x] .. \\ end.lock  ')).toBe('weird-name-x-end-lock');
  });

  it('keeps accented letters as their plain form', () => {
    expect(branchSlug('Rregullo çmimet në faqe')).toBe('rregullo-cmimet-ne-faqe');
  });

  it('keeps at most 40 characters and no trailing dash', () => {
    const slug = branchSlug(`${'a'.repeat(39)} bcdef`);
    expect(slug).toBe('a'.repeat(39));
  });

  it('falls back to "task" when nothing usable is left', () => {
    expect(branchSlug('🙂 !!!')).toBe('task');
    expect(branchSlug('')).toBe('task');
  });
});

describe('ensureWorktree', () => {
  beforeEach(() => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-wt-')));
    repo = join(base, 'repo');
    root = join(base, 'worktrees');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'config', 'user.email', 'test@example.com');
    writeFileSync(join(repo, 'README.md'), 'hello\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
  });

  it('creates a worktree on a new handoff branch cut from the default branch', async () => {
    const wt = await ensureWorktree(input());
    expect(wt).toEqual({
      path: join(root, 'demo', '42'),
      branch: 'handoff/42-fix-login',
      created: true,
    });
    expect(readFileSync(join(wt.path, 'README.md'), 'utf8')).toBe('hello\n');
    expect(git(wt.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('handoff/42-fix-login');
  });

  it('leaves the main checkout on its own branch and clean', async () => {
    await ensureWorktree(input());
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('cuts from the default branch even when the main checkout is on another branch', async () => {
    git(repo, 'checkout', '-q', '-b', 'side');
    writeFileSync(join(repo, 'side.txt'), 'side\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'side work');
    const wt = await ensureWorktree(input());
    expect(existsSync(join(wt.path, 'side.txt'))).toBe(false);
  });

  it('reuses an existing worktree with its uncommitted work, even if the title changed', async () => {
    const first = await ensureWorktree(input());
    writeFileSync(join(first.path, 'wip.txt'), 'wip\n');
    const second = await ensureWorktree(input({ title: 'Completely renamed' }));
    expect(second).toEqual({ ...first, created: false });
    expect(readFileSync(join(second.path, 'wip.txt'), 'utf8')).toBe('wip\n');
  });

  it("re-attaches the task's existing branch when the worktree folder was deleted", async () => {
    const first = await ensureWorktree(input());
    writeFileSync(join(first.path, 'done.txt'), 'done\n');
    git(first.path, 'add', '.');
    git(first.path, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'work');
    rmSync(first.path, { recursive: true });

    const second = await ensureWorktree(input({ title: 'Renamed since' }));
    expect(second).toEqual({ path: first.path, branch: 'handoff/42-fix-login', created: true });
    expect(readFileSync(join(second.path, 'done.txt'), 'utf8')).toBe('done\n');
  });

  it('gives two tasks separate worktrees and branches', async () => {
    const a = await ensureWorktree(input({ taskId: 1, title: 'One' }));
    const b = await ensureWorktree(input({ taskId: 2, title: 'Two' }));
    expect(a.path).not.toBe(b.path);
    expect(a.branch).toBe('handoff/1-one');
    expect(b.branch).toBe('handoff/2-two');
  });

  it("does not mistake task 4's branch for task 42's", async () => {
    await ensureWorktree(input({ taskId: 42, title: 'Other' }));
    const wt = await ensureWorktree(input({ taskId: 4, title: 'Mine' }));
    expect(wt.branch).toBe('handoff/4-mine');
  });

  it('refuses a target folder that exists but is not a worktree of this repo', async () => {
    mkdirSync(join(root, 'demo', '42'), { recursive: true });
    writeFileSync(join(root, 'demo', '42', 'stray.txt'), 'x');
    await expect(ensureWorktree(input())).rejects.toThrow(WorktreeError);
    await expect(ensureWorktree(input())).rejects.toThrow(/not a worktree of/);
  });

  it('refuses a target folder that is a different git repository', async () => {
    const other = join(root, 'demo', '42');
    mkdirSync(other, { recursive: true });
    git(other, 'init', '-q', '-b', 'main');
    await expect(ensureWorktree(input())).rejects.toThrow(/not a worktree of/);
  });

  it('fails clearly when the repo path is not a git repository', async () => {
    const notRepo = mkdtempSync(join(tmpdir(), 'handoff-notrepo-'));
    await expect(ensureWorktree(input({ repoPath: notRepo }))).rejects.toThrow(WorktreeError);
    await expect(ensureWorktree(input({ repoPath: notRepo }))).rejects.toThrow(
      /not a git repository/i,
    );
  });

  it('fails clearly when the default branch does not exist', async () => {
    await expect(ensureWorktree(input({ defaultBranch: 'trunk' }))).rejects.toThrow(
      /default branch "trunk"/,
    );
    expect(existsSync(join(root, 'demo', '42'))).toBe(false);
  });

  it('refuses a project slug that would escape the worktrees root', async () => {
    await expect(ensureWorktree(input({ projectSlug: '../outside' }))).rejects.toThrow(
      WorktreeError,
    );
  });
});

describe('removeWorktree', () => {
  beforeEach(() => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-wt-')));
    repo = join(base, 'repo');
    root = join(base, 'worktrees');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'config', 'user.email', 'test@example.com');
    writeFileSync(join(repo, 'README.md'), 'hello\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
  });

  it('deletes the folder, even with untracked files like installed packages, and keeps the branch', async () => {
    const wt = await ensureWorktree(input());
    mkdirSync(join(wt.path, 'vendor'));
    writeFileSync(join(wt.path, 'vendor', 'autoload.php'), '<?php');

    expect(await removeWorktree(input())).toBe(true);
    expect(existsSync(wt.path)).toBe(false);
    expect(git(repo, 'worktree', 'list')).not.toContain(wt.path);
    expect(git(repo, 'branch', '--list', wt.branch)).toContain(wt.branch);
    expect(await removeWorktree(input())).toBe(false); // nothing left to remove
  });

  it('never deletes a folder that is not a worktree of the project', async () => {
    const stranger = join(root, 'demo', '42');
    mkdirSync(stranger, { recursive: true });
    writeFileSync(join(stranger, 'keep.txt'), 'mine');
    await expect(removeWorktree(input())).rejects.toBeInstanceOf(WorktreeError);
    expect(readFileSync(join(stranger, 'keep.txt'), 'utf8')).toBe('mine');
  });
});
