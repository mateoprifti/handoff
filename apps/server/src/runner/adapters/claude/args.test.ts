import { describe, expect, it } from 'vitest';
import type { RunOptions } from '../../types';
import { buildClaudeArgs } from './args';

const base: RunOptions = {
  cwd: '/work/tree',
  prompt: 'do the thing',
  mode: 'build',
  mcpConfigPath: '/tmp/mcp.json',
  env: {},
};

function valueAfter(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
}

describe('buildClaudeArgs', () => {
  it('runs headless with stream-json and only the given MCP config', () => {
    const args = buildClaudeArgs(base);
    expect(args.slice(0, 4)).toEqual(['-p', '--output-format', 'stream-json', '--verbose']);
    expect(valueAfter(args, '--mcp-config')).toBe('/tmp/mcp.json');
    expect(args).toContain('--strict-mcp-config');
    expect(valueAfter(args, '--permission-prompts')).toBe('none');
  });

  it("does not load the server user's own Claude settings, hooks or plugins", () => {
    // Verified with the real CLI: login still works, and a run behaves the same on every machine.
    expect(valueAfter(buildClaudeArgs(base), '--setting-sources')).toBe('project');
  });

  it('never puts the prompt on the command line (it goes to stdin)', () => {
    expect(buildClaudeArgs(base)).not.toContain('do the thing');
  });

  it('build mode accepts edits and allows file tools, safe git and the handoff MCP tools', () => {
    const args = buildClaudeArgs(base);
    expect(valueAfter(args, '--permission-mode')).toBe('acceptEdits');
    expect(valueAfter(args, '--allowedTools')).toBe(
      'Edit,Write,Read,Glob,Grep,Bash(git status *),Bash(git diff *),Bash(git log *),Bash(git show *),Bash(git add *),Bash(git commit *),mcp__handoff__*',
    );
  });

  it("build mode allows the project's commands, with and without arguments", () => {
    const args = buildClaudeArgs({ ...base, allowedCommands: ['pnpm', 'npm test'] });
    expect(valueAfter(args, '--allowedTools')).toMatch(
      /,mcp__handoff__\*,Bash\(pnpm\),Bash\(pnpm \*\),Bash\(npm test\),Bash\(npm test \*\)$/,
    );
  });

  it('plan mode can read, look at git history and use the handoff tools, and nothing else', () => {
    const args = buildClaudeArgs({ ...base, mode: 'plan', allowedCommands: ['pnpm'] });
    // Not the CLI's own plan mode: that one also blocks the handoff tools.
    expect(valueAfter(args, '--permission-mode')).toBe('dontAsk');
    expect(valueAfter(args, '--allowedTools')).toBe(
      'Read,Glob,Grep,Bash(git status *),Bash(git diff *),Bash(git log *),Bash(git show *),mcp__handoff__*',
    );
  });

  it('passes model and effort only when set', () => {
    expect(buildClaudeArgs(base)).not.toContain('--model');
    expect(buildClaudeArgs(base)).not.toContain('--effort');
    const args = buildClaudeArgs({ ...base, model: 'sonnet', effort: 'high' });
    expect(valueAfter(args, '--model')).toBe('sonnet');
    expect(valueAfter(args, '--effort')).toBe('high');
  });

  it('lets the agent read extra folders such as the task attachments', () => {
    expect(buildClaudeArgs(base)).not.toContain('--add-dir');
    const args = buildClaudeArgs({ ...base, readDirs: ['/data/attachments/42'] });
    expect(valueAfter(args, '--add-dir')).toBe('/data/attachments/42');
  });

  it('adds --resume with the session id when resuming', () => {
    expect(buildClaudeArgs(base)).not.toContain('--resume');
    expect(valueAfter(buildClaudeArgs(base, 'abc-123'), '--resume')).toBe(
      'abc-123',
    );
  });
});
