import { execFile, spawn } from 'node:child_process';
import { access, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

// A new task copy has only what git tracks. The project's setup command (install packages,
// create .env, ...) gets it working before the agent starts. It runs once per copy: a marker in
// git's own folder for that worktree records success, so retries and resumes skip it, a failed
// setup runs again next time, and removing the worktree removes the marker with it.

const MARKER = 'handoff-setup-done';
const OUTPUT_LIMIT = 8_000;

async function markerPath(worktreePath: string): Promise<string> {
  const { stdout } = await run('git', ['-C', worktreePath, 'rev-parse', '--absolute-git-dir']);
  return join(stdout.trim(), MARKER);
}

export async function isPrepared(worktreePath: string): Promise<boolean> {
  return access(await markerPath(worktreePath)).then(
    () => true,
    () => false,
  );
}

export interface SetupResult {
  ok: boolean;
  /** The end of what the command printed, stdout and stderr together. */
  output: string;
  /** Why it failed, in plain words, when it did. */
  reason?: string;
}

/**
 * Runs `command` with bash in the worktree, stopping at the first failing line. Never throws.
 * `env` is the complete environment, as for agents; HANDOFF_REPO_PATH is added.
 */
export function runSetup(opts: {
  worktreePath: string;
  repoPath: string;
  command: string;
  env: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<SetupResult> {
  const timeoutMs = opts.timeoutMs ?? 20 * 60 * 1000;
  return new Promise((resolve) => {
    let output = '';
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-OUTPUT_LIMIT);
    };
    const child = spawn('/bin/bash', ['-e', '-o', 'pipefail', '-c', opts.command], {
      cwd: opts.worktreePath,
      env: { ...opts.env, HANDOFF_REPO_PATH: opts.repoPath },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true, // its own process group, so stopping it also stops what it started
    });
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);

    let stoppedBecause: string | undefined;
    const stop = (reason: string) => {
      if (stoppedBecause || child.exitCode !== null) return;
      stoppedBecause = reason;
      try {
        process.kill(-child.pid!, 'SIGTERM');
      } catch {
        child.kill('SIGTERM');
      }
      setTimeout(() => {
        try {
          process.kill(-child.pid!, 'SIGKILL');
        } catch {
          // already gone
        }
      }, 5_000).unref();
    };
    const timer = setTimeout(() => stop(`it took longer than ${Math.round(timeoutMs / 60_000)} minutes`), timeoutMs);
    const onAbort = () => stop('it was stopped');
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    if (opts.signal?.aborted) onAbort();

    const finish = async (result: SetupResult) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      if (result.ok) {
        try {
          await writeFile(await markerPath(opts.worktreePath), new Date().toISOString());
        } catch {
          // without the marker the setup simply runs again next time
        }
      }
      resolve(result);
    };

    child.on('error', (error) => void finish({ ok: false, output, reason: `it could not start (${error.message})` }));
    child.on('close', (code, signal) => {
      if (!stoppedBecause && code === 0) return void finish({ ok: true, output });
      const reason = stoppedBecause ?? (signal ? `it was stopped by ${signal}` : `it ended with exit code ${code}`);
      void finish({ ok: false, output, reason });
    });
  });
}
