import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { AgentEvent, AgentProcess } from '../types';

const STDERR_TAIL = 4000;

export interface SpawnAgentOptions {
  command: string;
  args: string[];
  cwd: string;
  /** The child's whole environment; nothing is inherited from this process. */
  env: Record<string, string>;
  /** Written to the child's stdin, which is then closed. Closed empty if omitted. */
  stdin?: string;
  /** Turns one stdout line into normalized events. */
  parseLine: (line: string) => AgentEvent[];
  /** How long kill() waits after SIGTERM before SIGKILL. SPEC §4.1: 10s. */
  killGraceMs?: number;
}

/** Runs an agent CLI as a child process and exposes it as an AgentProcess. Shared by all adapters. */
export function spawnAgent(opts: SpawnAgentOptions): AgentProcess {
  const child = spawn(opts.command, opts.args, {
    cwd: opts.cwd,
    env: opts.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let spawnError: Error | undefined;
  let exited = false;
  let killed = false;
  let killTimer: NodeJS.Timeout | undefined;
  let stderr = '';

  const exit = new Promise<{ code: number | null }>((resolve) => {
    const done = (code: number | null) => {
      exited = true;
      clearTimeout(killTimer);
      resolve({ code });
    };
    child.once('error', (error) => {
      spawnError = error;
      done(null);
    });
    child.once('close', (code) => done(code));
  });

  let resolveSession!: (id: string) => void;
  let rejectSession!: (error: Error) => void;
  const sessionId = new Promise<string>((resolve, reject) => {
    resolveSession = resolve;
    rejectSession = reject;
  });
  sessionId.catch(() => {}); // callers that never await it must not crash the process

  child.stdin.on('error', () => {}); // child may exit before reading its stdin
  child.stdin.end(opts.stdin ?? '');

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-STDERR_TAIL);
  });

  // Created now, not on first iteration, so no line is emitted before someone listens.
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();

  async function* events(): AsyncGenerator<AgentEvent> {
    try {
      for await (const line of { [Symbol.asyncIterator]: () => lines }) {
        for (const event of opts.parseLine(line)) {
          if (event.type === 'session') resolveSession(event.sessionId);
          yield event;
        }
      }
      const { code } = await exit;
      if (spawnError) {
        const missing = (spawnError as NodeJS.ErrnoException).code === 'ENOENT';
        yield {
          type: 'error',
          message: missing
            ? `The "${opts.command}" program is not installed on this server.`
            : `Could not start ${opts.command}: ${spawnError.message}`,
        };
      } else if (code !== 0 && !killed && stderr.trim() !== '') {
        yield { type: 'error', message: stderr.trim() };
      }
    } finally {
      rejectSession(new Error(`${opts.command} ended without a session id`));
    }
  }

  return {
    events: events(),
    sessionId,
    exit,
    kill() {
      if (exited || killed) return;
      killed = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), opts.killGraceMs ?? 10_000);
    },
  };
}
