import type { AgentAdapter, AgentProcess, RunOptions } from '../../types';
import { spawnAgent } from '../spawnAgent';
import { buildClaudeArgs } from './args';
import { createClaudeParser } from './parse';

export interface ClaudeAdapterConfig {
  /** The CLI to spawn. Always the official `claude` binary outside tests. */
  command?: string;
}

export class ClaudeAdapter implements AgentAdapter {
  readonly id = 'claude';
  private readonly command: string;

  constructor(config: ClaudeAdapterConfig = {}) {
    this.command = config.command ?? 'claude';
  }

  start(opts: RunOptions): AgentProcess {
    return this.run(opts, opts.prompt);
  }

  resume(sessionId: string, message: string, opts: RunOptions): AgentProcess {
    return this.run(opts, message, sessionId);
  }

  private run(opts: RunOptions, stdin: string, resumeSessionId?: string): AgentProcess {
    return spawnAgent({
      command: this.command,
      args: buildClaudeArgs(opts, resumeSessionId),
      cwd: opts.cwd,
      env: opts.env,
      stdin,
      parseLine: createClaudeParser(),
    });
  }
}
