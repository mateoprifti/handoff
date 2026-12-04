import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { deliver, previewUrlFor, type DeliverInput } from './delivery';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

let base: string;
let origin: string;
let repo: string;
let worktree: string;
let ghLog: string;

/** A stand-in `gh`: logs its arguments; `pr view` fails unless <base>/existing-pr exists. */
function fakeGh(): string {
  const file = join(base, 'gh');
  writeFileSync(
    file,
    `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(args) + '\\n');
if (args[0] === 'pr' && args[1] === 'view') {
  if (fs.existsSync(${JSON.stringify(join(base, 'existing-pr'))})) { console.log('https://github.com/acme/shop/pull/3'); process.exit(0); }
  console.error('no pull requests found'); process.exit(1);
}
if (args[0] === 'pr' && args[1] === 'create') {
  if (fs.existsSync(${JSON.stringify(join(base, 'gh-broken'))})) { console.error('HTTP 502'); process.exit(1); }
  console.log('Creating pull request...\\nhttps://github.com/acme/shop/pull/7');
  process.exit(0);
}
process.exit(1);
`,
  );
  chmodSync(file, 0o755);
  return file;
}

function input(overrides: Partial<DeliverInput> = {}): DeliverInput {
  return {
    worktreePath: worktree,
    branch: 'handoff/42-fix-login',
    defaultBranch: 'main',
    taskId: 42,
    title: 'Fix login',
    body: 'Button was dead on mobile.',
    previewUrlPattern: null,
    ghCommand: fakeGh(),
    ...overrides,
  };
}

function commitInWorktree(file = 'fix.txt') {
  writeFileSync(join(worktree, file), 'fixed\n');
  git(worktree, 'add', '.');
  git(worktree, 'commit', '-q', '-m', 'fix');
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-deliver-')));
  origin = join(base, 'origin.git');
  repo = join(base, 'repo');
  worktree = join(base, 'wt');
  ghLog = join(base, 'gh.log');
  git(base, 'init', '-q', '--bare', '-b', 'main', origin);
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.com');
  writeFileSync(join(repo, 'README.md'), 'hello\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'worktree', 'add', '-q', worktree, '-b', 'handoff/42-fix-login', 'main');
});

const ghCalls = () =>
  existsSync(ghLog) ? readFileSync(ghLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]) : [];

describe('deliver', () => {
  it('pushes the task branch and opens a pull request against the default branch', async () => {
    commitInWorktree();
    const result = await deliver(input());

    expect(result).toEqual({
      hasChanges: true,
      pushed: true,
      prUrl: 'https://github.com/acme/shop/pull/7',
      previewUrl: null,
      notes: [],
    });
    expect(git(origin, 'rev-parse', 'refs/heads/handoff/42-fix-login')).toBe(git(worktree, 'rev-parse', 'HEAD'));
    const create = ghCalls().find((args) => args[1] === 'create')!;
    expect(create).toEqual(
      expect.arrayContaining(['--head', 'handoff/42-fix-login', '--base', 'main', '--title', 'Fix login', '--body', 'Button was dead on mobile.']),
    );
  });

  it('never moves the default branch on the remote', async () => {
    const before = git(origin, 'rev-parse', 'refs/heads/main');
    commitInWorktree();
    await deliver(input());
    expect(git(origin, 'rev-parse', 'refs/heads/main')).toBe(before);
  });

  it('commits work the agent left uncommitted, so nothing is lost', async () => {
    writeFileSync(join(worktree, 'forgotten.txt'), 'not committed\n');
    const result = await deliver(input());
    expect(result.hasChanges).toBe(true);
    expect(git(worktree, 'status', '--porcelain')).toBe('');
    expect(git(worktree, 'log', '-1', '--format=%s')).toBe('Fix login');
    expect(git(origin, 'ls-tree', '--name-only', 'handoff/42-fix-login')).toContain('forgotten.txt');
  });

  it('when nothing changed: says so, pushes nothing, opens nothing', async () => {
    const result = await deliver(input());
    expect(result).toEqual({
      hasChanges: false,
      pushed: false,
      prUrl: null,
      previewUrl: null,
      notes: ['The agent did not change any files.'],
    });
    expect(() => git(origin, 'rev-parse', '--verify', 'refs/heads/handoff/42-fix-login')).toThrow();
    expect(ghCalls()).toEqual([]);
  });

  it('reuses the pull request that already exists for the branch', async () => {
    commitInWorktree();
    writeFileSync(join(base, 'existing-pr'), '');
    const result = await deliver(input());
    expect(result.prUrl).toBe('https://github.com/acme/shop/pull/3');
    expect(ghCalls().some((args) => args[1] === 'create')).toBe(false);
  });

  it('a repo with no remote is fine: the work stays local, with no warning', async () => {
    git(repo, 'remote', 'remove', 'origin');
    commitInWorktree();
    expect(await deliver(input())).toEqual({ hasChanges: true, pushed: false, prUrl: null, previewUrl: null, notes: [] });
  });

  it('a failed push is a plain-language note, not a failure', async () => {
    git(repo, 'remote', 'set-url', 'origin', join(base, 'does-not-exist.git'));
    commitInWorktree();
    const result = await deliver(input());
    expect(result).toMatchObject({ hasChanges: true, pushed: false, prUrl: null });
    expect(result.notes).toEqual(['The work is saved on the server but could not be uploaded for review.']);
  });

  it('a failing gh leaves the push in place and adds a note; a machine without gh stays quiet', async () => {
    commitInWorktree();
    writeFileSync(join(base, 'gh-broken'), '');
    const broken = await deliver(input());
    expect(broken).toMatchObject({ pushed: true, prUrl: null });
    expect(broken.notes).toEqual(['The work was uploaded, but the pull request could not be opened automatically.']);

    const missing = await deliver(input({ ghCommand: join(base, 'no-gh-here') }));
    expect(missing).toEqual({ hasChanges: true, pushed: true, prUrl: null, previewUrl: null, notes: [] });
  });

  it('builds the preview link from the project pattern once the branch is uploaded', async () => {
    commitInWorktree();
    const result = await deliver(input({ previewUrlPattern: 'https://{branch}.preview.example.com/t/{taskId}' }));
    expect(result.previewUrl).toBe('https://handoff-42-fix-login.preview.example.com/t/42');
  });

  it.each(['main', 'feature/x', 'handoff/'])('refuses to deliver branch %j', async (branch) => {
    commitInWorktree();
    await expect(deliver(input({ branch }))).rejects.toThrow(/refusing/i);
    expect(() => git(origin, 'rev-parse', '--verify', 'refs/heads/handoff/42-fix-login')).toThrow();
  });

  it('refuses when the worktree is not on the branch it was asked to deliver', async () => {
    commitInWorktree();
    await expect(deliver(input({ branch: 'handoff/43-other' }))).rejects.toThrow(/refusing/i);
  });
});

describe('previewUrlFor', () => {
  it('makes the branch safe for a hostname', () => {
    expect(previewUrlFor('https://{branch}.p.example.com', 'handoff/42-Fix_login', 42)).toBe(
      'https://handoff-42-fix-login.p.example.com',
    );
  });

  it('is null without a pattern', () => {
    expect(previewUrlFor(null, 'handoff/1-x', 1)).toBeNull();
    expect(previewUrlFor('  ', 'handoff/1-x', 1)).toBeNull();
  });
});
