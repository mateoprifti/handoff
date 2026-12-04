// M1 spike: run one prompt end to end in a fresh worktree and print the normalized events.
//   pnpm runner:try --repo <path> --prompt "..." [--model m] [--mode build|plan] [--base main]
//                   [--task-id id] [--title "..."] [--worktrees-root dir] [--allow pnpm]...
//                   [--resume <sessionId>]   (with the same --task-id, continues that session)
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { taskModeSchema } from '@handoff/shared';
import { ClaudeAdapter } from './adapters/claude';
import { agentEnv } from './agentEnv';
import type { RunOptions } from './types';
import { branchSlug, ensureWorktree } from './worktree';

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

const { values } = parseArgs({
  options: {
    repo: { type: 'string' },
    prompt: { type: 'string' },
    model: { type: 'string' },
    mode: { type: 'string', default: 'build' },
    base: { type: 'string', default: 'main' },
    'task-id': { type: 'string' },
    title: { type: 'string' },
    'worktrees-root': { type: 'string' },
    allow: { type: 'string', multiple: true },
    resume: { type: 'string' },
  },
});

if (!values.repo || !values.prompt) {
  fail('Usage: pnpm runner:try --repo <path> --prompt "..."  (see the top of runner/try.ts)');
}
const mode = taskModeSchema.safeParse(values.mode);
if (!mode.success) fail('--mode must be "build" or "plan"');

// pnpm runs scripts from the package folder; resolve paths from where the user typed the command.
const invokedFrom = process.env.INIT_CWD ?? process.cwd();
const repoPath = resolve(invokedFrom, values.repo);
const taskId = values['task-id'] ?? `try-${Date.now()}`;

const worktree = await ensureWorktree({
  repoPath,
  worktreesRoot: values['worktrees-root']
    ? resolve(invokedFrom, values['worktrees-root'])
    : join(tmpdir(), 'handoff-worktrees'),
  projectSlug: branchSlug(basename(repoPath)),
  taskId,
  title: values.title ?? values.prompt,
  defaultBranch: values.base,
});
console.error(
  `worktree: ${worktree.path} (${worktree.created ? 'created' : 'reused'})\nbranch:   ${worktree.branch}\n`,
);

// No Handoff MCP server yet (M4): the run gets an empty MCP config.
const mcpConfigPath = join(mkdtempSync(join(tmpdir(), 'handoff-run-')), 'mcp.json');
writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers: {} }));

const opts: RunOptions = {
  cwd: worktree.path,
  prompt: values.prompt,
  model: values.model,
  mode: mode.data,
  mcpConfigPath,
  allowedCommands: values.allow,
  env: agentEnv(),
};

const adapter = new ClaudeAdapter();
const proc = values.resume
  ? adapter.resume(values.resume, values.prompt, opts)
  : adapter.start(opts);

process.on('SIGINT', () => proc.kill());

let sessionId: string | undefined;
for await (const event of proc.events) {
  if (event.type === 'session') sessionId = event.sessionId;
  console.log(JSON.stringify(event));
}
const { code } = await proc.exit;

console.error(`\nexit code: ${code}`);
if (sessionId) {
  console.error(`continue in a terminal: cd ${worktree.path} && claude --resume ${sessionId}`);
}
process.exit(code ?? 1);
