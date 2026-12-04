import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isPrepared, runSetup } from './setup';

let repo: string;
const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmpdir() };

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-setup-')));
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args]);
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('runSetup', () => {
  it('runs the script in the copy, with the project checkout in HANDOFF_REPO_PATH, and marks it done', async () => {
    writeFileSync(join(repo, 'source.env'), 'APP_KEY=dev\n');
    expect(await isPrepared(repo)).toBe(false);

    const result = await runSetup({
      worktreePath: repo,
      repoPath: repo,
      command: 'cp "$HANDOFF_REPO_PATH/source.env" .env\necho installed',
      env,
    });

    expect(result).toMatchObject({ ok: true });
    expect(result.output).toContain('installed');
    expect(readFileSync(join(repo, '.env'), 'utf8')).toBe('APP_KEY=dev\n');
    expect(await isPrepared(repo)).toBe(true);
    // The marker lives in git's folder, so the agent never sees or commits it.
    expect(execFileSync('git', ['-C', repo, 'status', '--porcelain']).toString()).not.toContain('handoff');
  });

  it('stops at the first failing line, says why, and does not mark the copy as done', async () => {
    const result = await runSetup({ worktreePath: repo, repoPath: repo, command: 'echo one\nfalse\necho never', env });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('it ended with exit code 1');
    expect(result.output).toContain('one');
    expect(result.output).not.toContain('never');
    expect(await isPrepared(repo)).toBe(false);
  });

  it('can be stopped, and gives up after its time limit', async () => {
    const controller = new AbortController();
    const stopped = runSetup({ worktreePath: repo, repoPath: repo, command: 'sleep 30', env, signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    expect(await stopped).toMatchObject({ ok: false, reason: 'it was stopped' });

    const slow = await runSetup({ worktreePath: repo, repoPath: repo, command: 'sleep 30', env, timeoutMs: 200 });
    expect(slow.ok).toBe(false);
    expect(slow.reason).toMatch(/longer than/);
  });
});
