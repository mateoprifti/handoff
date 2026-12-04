import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentEvent, RunOptions } from '../../types';
import { buildCodexArgs } from './args';
import { CodexAdapter } from './index';
import { createCodexParser } from './parse';

function parseFixture(name: string): AgentEvent[] {
  const parse = createCodexParser();
  return readFileSync(new URL(`./fixtures/${name}.jsonl`, import.meta.url), 'utf8')
    .split('\n')
    .flatMap((line) => parse(line));
}

describe('codex --json parser, recorded run that failed (expired login)', () => {
  const events = parseFixture('failed-auth');

  it('reports the session, the error, and a failed result', () => {
    expect(events).toEqual([
      { type: 'session', sessionId: '01a21527-7a06-71c3-85b4-d366b3e2d70c' },
      { type: 'error', message: 'Your access token could not be refreshed. Please log out and sign in again.' },
      { type: 'usage' },
      { type: 'result', ok: false, text: 'Your access token could not be refreshed. Please log out and sign in again.' },
    ]);
  });
});

// Not a recording: written from the documented event format, because no successful run could
// be recorded on this machine. Re-record and replace once `codex login` works.
describe('codex --json parser, documented success format', () => {
  const events = parseFixture('success-documented');

  it('maps the documented events to the normalized sequence', () => {
    expect(events.map((e) => e.type)).toEqual([
      'session',
      'tool_use', 'tool_result',
      'tool_use', 'tool_result',
      'tool_use', 'tool_result',
      'tool_use', 'tool_result',
      'text',
      'usage',
      'result',
    ]);
  });

  it('maps shell commands and their outcome', () => {
    expect(events[1]).toEqual({ type: 'tool_use', name: 'shell', input: { command: "bash -lc 'printf hi > hello.txt && cat hello.txt'" } });
    expect(events[2]).toEqual({ type: 'tool_result', name: 'shell', ok: true, summary: 'hi' });
    expect(events[4]).toEqual({ type: 'tool_result', name: 'shell', ok: false, summary: 'cat: does-not-exist.txt: No such file or directory' });
  });

  it('maps file changes and MCP calls, naming MCP tools like the Claude adapter does', () => {
    expect(events[5]).toEqual({ type: 'tool_use', name: 'edit', input: { changes: [{ path: '/work/tree/notes.md', kind: 'add' }] } });
    expect(events[6]).toEqual({ type: 'tool_result', name: 'edit', ok: true, summary: 'add /work/tree/notes.md' });
    expect(events[7]).toEqual({ type: 'tool_use', name: 'mcp__handoff__report_progress', input: { summary: 'Created the file.' } });
    expect(events[8]).toMatchObject({ type: 'tool_result', name: 'mcp__handoff__report_progress', ok: true });
  });

  it('ends with usage and the last agent message as the result', () => {
    expect(events.at(-2)).toEqual({ type: 'usage', inputTokens: 24763, outputTokens: 122 });
    expect(events.at(-1)).toEqual({ type: 'result', ok: true, text: 'I created hello.txt containing hi.' });
  });
});

describe('codex --json parser, unusual lines', () => {
  it('ignores blanks and unknown event types, and reports non-JSON as an error', () => {
    const parse = createCodexParser();
    expect(parse('')).toEqual([]);
    expect(parse('{"type":"something.new"}')).toEqual([]);
    expect(parse('{"type":"item.completed","item":{"type":"todo_list","items":[]}}')).toEqual([]);
    expect(parse('42')).toEqual([]);
    expect(parse('panic: boom')).toEqual([{ type: 'error', message: 'panic: boom' }]);
  });
});

const base: RunOptions = { cwd: '/work/tree', prompt: 'do it', mode: 'build', mcpConfigPath: '/nonexistent/mcp.json', env: {} };
const overrides = (args: string[]) => args.flatMap((arg, i) => (args[i - 1] === '-c' ? [arg] : []));

describe('buildCodexArgs', () => {
  it('starts a JSON run that reads the prompt from stdin', () => {
    const args = buildCodexArgs(base, { writableRoots: [], mcpServers: {} });
    expect(args.slice(0, 2)).toEqual(['exec', '--json']);
    expect(args.at(-1)).toBe('-');
    expect(args).not.toContain('do it');
  });

  it('build mode may write in the workspace and the given extra roots, with no network for commands', () => {
    const o = overrides(buildCodexArgs(base, { writableRoots: ['/repo/.git'], mcpServers: {} }));
    expect(o).toContain('sandbox_mode="workspace-write"');
    expect(o).toContain('sandbox_workspace_write.writable_roots=["/repo/.git"]');
    expect(o).toContain('sandbox_workspace_write.network_access=false');
  });

  it('plan mode is read-only', () => {
    const o = overrides(buildCodexArgs({ ...base, mode: 'plan' }, { writableRoots: ['/repo/.git'], mcpServers: {} }));
    expect(o).toContain('sandbox_mode="read-only"');
    expect(o.some((x) => x.includes('writable_roots'))).toBe(false);
  });

  it('never bypasses the sandbox', () => {
    expect(buildCodexArgs(base, { writableRoots: [], mcpServers: {} }).join(' ')).not.toMatch(/dangerously|danger-full-access/);
  });

  it('passes the handoff MCP server, model and effort as overrides', () => {
    const args = buildCodexArgs(
      { ...base, model: 'gpt-5-codex', effort: 'high' },
      { writableRoots: [], mcpServers: { handoff: { url: 'http://127.0.0.1:3000/mcp/tok' } } },
    );
    expect(overrides(args)).toContain('mcp_servers.handoff.url="http://127.0.0.1:3000/mcp/tok"');
    expect(overrides(args)).toContain('model_reasoning_effort="high"');
    expect(args[args.indexOf('-m') + 1]).toBe('gpt-5-codex');
  });

  it('resume uses the resume subcommand with the session id before the stdin marker', () => {
    const args = buildCodexArgs(base, { writableRoots: [], mcpServers: {}, resumeSessionId: 'sess-1' });
    expect(args.slice(0, 3)).toEqual(['exec', 'resume', '--json']);
    expect(args.slice(-2)).toEqual(['sess-1', '-']);
  });

  it('quotes values so they cannot break out of the override', () => {
    const o = overrides(buildCodexArgs(base, { writableRoots: ['/we"ird\\path'], mcpServers: {} }));
    expect(o).toContain('sandbox_workspace_write.writable_roots=["/we\\"ird\\\\path"]');
  });
});

describe('CodexAdapter', () => {
  // A stand-in `codex` that reports how it was called, in codex's own event format.
  function fakeCodex(): string {
    const file = join(mkdtempSync(join(tmpdir(), 'handoff-fake-codex-')), 'codex');
    writeFileSync(
      file,
      `#!${process.execPath}
let stdin = '';
process.stdin.on('data', (d) => (stdin += d));
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'thread.started', thread_id: 'thread-1' }));
  const text = JSON.stringify({ argv: process.argv.slice(2), stdin, cwd: process.cwd() });
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 2 } }));
});
`,
    );
    chmodSync(file, 0o755);
    return file;
  }

  function worktree() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-codex-wt-')));
    const repo = join(root, 'repo');
    mkdirSync(repo);
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init');
    git(repo, 'worktree', 'add', '-q', join(root, 'wt'), '-b', 'handoff/1-x');
    const mcp = join(root, 'mcp.json');
    writeFileSync(mcp, JSON.stringify({ mcpServers: { handoff: { type: 'http', url: 'http://127.0.0.1:3000/mcp/tok' } } }));
    return { repo, wt: join(root, 'wt'), mcp };
  }

  async function run(proc: ReturnType<CodexAdapter['start']>) {
    const events: AgentEvent[] = [];
    for await (const event of proc.events) events.push(event);
    const text = events.find((e) => e.type === 'text');
    return { events, call: JSON.parse(text?.type === 'text' ? text.text : '{}') as { argv: string[]; stdin: string; cwd: string } };
  }

  it('identifies as codex', () => {
    expect(new CodexAdapter().id).toBe('codex');
  });

  it("start: runs in the worktree, prompt on stdin, the main repo's git folder writable so commits work", async () => {
    const { repo, wt, mcp } = worktree();
    const proc = new CodexAdapter({ command: fakeCodex() }).start({ ...base, cwd: wt, mcpConfigPath: mcp });
    const { events, call } = await run(proc);
    expect(call.stdin).toBe('do it');
    expect(call.cwd).toBe(wt);
    expect(overrides(call.argv)).toContain(`sandbox_workspace_write.writable_roots=["${join(repo, '.git')}"]`);
    expect(overrides(call.argv)).toContain('mcp_servers.handoff.url="http://127.0.0.1:3000/mcp/tok"');
    expect(events.map((e) => e.type)).toEqual(['session', 'text', 'usage', 'result']);
    expect(await proc.sessionId).toBe('thread-1');
  });

  it('resume: sends the message to the earlier session', async () => {
    const { wt, mcp } = worktree();
    const proc = new CodexAdapter({ command: fakeCodex() }).resume('thread-1', 'the answer', { ...base, cwd: wt, mcpConfigPath: mcp });
    const { call } = await run(proc);
    expect(call.stdin).toBe('the answer');
    expect(call.argv.slice(0, 2)).toEqual(['exec', 'resume']);
    expect(call.argv.slice(-2)).toEqual(['thread-1', '-']);
  });

  it('still runs when the MCP config is missing or the folder is not a git checkout', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-codex-plain-')));
    const { call } = await run(new CodexAdapter({ command: fakeCodex() }).start({ ...base, cwd: dir }));
    expect(overrides(call.argv).some((x) => x.startsWith('mcp_servers'))).toBe(false);
    expect(overrides(call.argv)).toContain('sandbox_workspace_write.writable_roots=[]');
  });
});
