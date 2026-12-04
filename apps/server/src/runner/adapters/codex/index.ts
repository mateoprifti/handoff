import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AgentAdapter, AgentProcess, RunOptions } from '../../types';
import { spawnAgent } from '../spawnAgent';
import { buildCodexArgs } from './args';
import { createCodexParser } from './parse';

export interface CodexAdapterConfig {
  /** The CLI to spawn. Always the official `codex` binary outside tests. */
  command?: string;
}

/**
 * A worktree keeps its git data in the main repository's .git folder, which is outside the
 * worktree. Codex's sandbox must be allowed to write there or the agent cannot commit.
 */
function gitCommonDir(cwd: string): string[] {
  try {
    const dir = execFileSync('git', ['-C', cwd, 'rev-parse', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return [resolve(cwd, dir)];
  } catch {
    return [];
  }
}

/** The runner writes the MCP config in Claude's JSON format; Codex takes the same servers as overrides. */
function httpMcpServers(configPath: string): Record<string, { url: string }> {
  try {
    const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
      mcpServers?: Record<string, { url?: unknown }>;
    };
    const servers: Record<string, { url: string }> = {};
    for (const [name, server] of Object.entries(config.mcpServers ?? {})) {
      if (/^[A-Za-z0-9_-]+$/.test(name) && typeof server.url === 'string') servers[name] = { url: server.url };
    }
    return servers;
  } catch {
    return {};
  }
}

export class CodexAdapter implements AgentAdapter {
  readonly id = 'codex';
  private readonly command: string;

  constructor(config: CodexAdapterConfig = {}) {
    this.command = config.command ?? 'codex';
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
      args: buildCodexArgs(opts, {
        resumeSessionId,
        writableRoots: gitCommonDir(opts.cwd),
        mcpServers: httpMcpServers(opts.mcpConfigPath),
      }),
      cwd: opts.cwd,
      env: opts.env,
      stdin,
      parseLine: createCodexParser(),
    });
  }
}
