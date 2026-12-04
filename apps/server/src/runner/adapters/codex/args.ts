import type { RunOptions } from '../../types';

// Flags verified against `codex exec --help` and `codex exec resume --help`, codex-cli 0.146.0.
// `resume` accepts fewer flags than `exec` (no -s, -C or --add-dir), so everything that both
// need is passed as `-c key=value` config overrides, which both accept.

export interface CodexArgOptions {
  resumeSessionId?: string;
  /** Folders outside the workspace that commands may write to (the main repo's .git folder). */
  writableRoots: string[];
  /** MCP servers reachable over HTTP, by name. */
  mcpServers: Record<string, { url: string }>;
}

// Override values are parsed as TOML; a JSON string or array of strings is valid TOML too.
const toml = (value: unknown) => JSON.stringify(value);

/** The prompt is not part of the arguments: the trailing `-` makes codex read it from stdin. */
export function buildCodexArgs(opts: RunOptions, extra: CodexArgOptions): string[] {
  const overrides =
    opts.mode === 'plan'
      ? ['sandbox_mode="read-only"']
      : [
          // The sandbox is what confines a Codex run: writes only inside the worktree (plus the
          // roots below), and no network for the commands it runs, so it cannot push or deploy.
          'sandbox_mode="workspace-write"',
          `sandbox_workspace_write.writable_roots=${toml(extra.writableRoots)}`,
          'sandbox_workspace_write.network_access=false',
        ];
  for (const [name, server] of Object.entries(extra.mcpServers)) {
    overrides.push(`mcp_servers.${name}.url=${toml(server.url)}`);
  }
  if (opts.effort) overrides.push(`model_reasoning_effort=${toml(opts.effort)}`);

  return [
    'exec',
    ...(extra.resumeSessionId ? ['resume'] : []),
    '--json',
    ...overrides.flatMap((override) => ['-c', override]),
    ...(opts.model ? ['-m', opts.model] : []),
    ...(extra.resumeSessionId ? [extra.resumeSessionId] : []),
    '-',
  ];
}
