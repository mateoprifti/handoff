import type { RunOptions } from '../../types';

// Flags verified against `claude --help` v2.1.332 (SPEC §4.2).

const HANDOFF_MCP_TOOLS = 'mcp__handoff__*';

const READ_TOOLS = [
  'Read',
  'Glob',
  'Grep',
  'Bash(git status *)',
  'Bash(git diff *)',
  'Bash(git log *)',
  'Bash(git show *)',
];

// The agent commits its work; the runner (not the agent) pushes and opens the PR.
const BUILD_TOOLS = ['Edit', 'Write', ...READ_TOOLS, 'Bash(git add *)', 'Bash(git commit *)', HANDOFF_MCP_TOOLS];

// Planning: look, ask, report, change nothing. Deliberately not `--permission-mode plan`,
// which also blocks MCP tools, so a planning agent could neither ask a question nor report.
const PLAN_TOOLS = [...READ_TOOLS, HANDOFF_MCP_TOOLS];

/** The prompt is not part of the arguments: it is written to the child's stdin. */
export function buildClaudeArgs(opts: RunOptions, resumeSessionId?: string): string[] {
  const allowed =
    opts.mode === 'plan'
      ? PLAN_TOOLS
      : [
          ...BUILD_TOOLS,
          ...(opts.allowedCommands ?? []).flatMap((c) => [`Bash(${c})`, `Bash(${c} *)`]),
        ];

  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--mcp-config',
    opts.mcpConfigPath,
    '--strict-mcp-config',
    // Only the project's own Claude settings: whatever hooks, plugins or permission rules the
    // server's unix user has must not change how a run behaves.
    '--setting-sources',
    'project',
    '--permission-mode',
    // dontAsk: whatever is not on the allow-list is refused, including every edit.
    opts.mode === 'plan' ? 'dontAsk' : 'acceptEdits',
    '--permission-prompts',
    'none',
    '--allowedTools',
    allowed.join(','),
  ];
  if (opts.readDirs?.length) args.push('--add-dir', ...opts.readDirs);
  if (opts.model) args.push('--model', opts.model);
  if (opts.effort) args.push('--effort', opts.effort);
  if (resumeSessionId) args.push('--resume', resumeSessionId);
  return args;
}
