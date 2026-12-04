import { chmodSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentProcess, RunOptions } from '../../types';
import { ClaudeAdapter } from './index';

// A stand-in `claude` executable that speaks stream-json and reports how it was called.
function fakeClaude(): string {
  const dir = mkdtempSync(join(tmpdir(), 'handoff-fake-claude-'));
  const file = join(dir, 'claude');
  writeFileSync(
    file,
    `#!${process.execPath}
let stdin = '';
process.stdin.on('data', (d) => (stdin += d));
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-1' }));
  const report = JSON.stringify({ argv: process.argv.slice(2), stdin, cwd: process.cwd() });
  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: report }] } }));
  console.log(JSON.stringify({ type: 'result', is_error: false, result: 'ok' }));
});
`,
  );
  chmodSync(file, 0o755);
  return file;
}

const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-adapter-cwd-')));
const opts: RunOptions = {
  cwd,
  prompt: 'first prompt',
  mode: 'build',
  mcpConfigPath: '/tmp/mcp.json',
  env: {},
};

async function callReport(proc: AgentProcess) {
  const events: AgentEvent[] = [];
  for await (const event of proc.events) events.push(event);
  const text = events.find((e) => e.type === 'text');
  if (text?.type !== 'text') throw new Error('fake claude did not report');
  return {
    events,
    call: JSON.parse(text.text) as { argv: string[]; stdin: string; cwd: string },
  };
}

describe('ClaudeAdapter', () => {
  it('identifies as claude', () => {
    expect(new ClaudeAdapter().id).toBe('claude');
  });

  it('start runs the CLI in the worktree with the prompt on stdin and normalizes its output', async () => {
    const proc = new ClaudeAdapter({ command: fakeClaude() }).start(opts);
    const { events, call } = await callReport(proc);
    expect(call.stdin).toBe('first prompt');
    expect(call.cwd).toBe(cwd);
    expect(call.argv).toContain('stream-json');
    expect(call.argv).not.toContain('--resume');
    expect(events.map((e) => e.type)).toEqual(['session', 'text', 'usage', 'result']);
    expect(await proc.sessionId).toBe('sess-1');
    expect(await proc.exit).toEqual({ code: 0 });
  });

  it('resume passes the session id and sends the message, not the original prompt', async () => {
    const proc = new ClaudeAdapter({ command: fakeClaude() }).resume('sess-1', 'the answer', opts);
    const { call } = await callReport(proc);
    expect(call.stdin).toBe('the answer');
    expect(call.argv[call.argv.indexOf('--resume') + 1]).toBe('sess-1');
  });

  it("passes the run's project commands as allowed tools", async () => {
    const adapter = new ClaudeAdapter({ command: fakeClaude() });
    const { call } = await callReport(adapter.start({ ...opts, allowedCommands: ['pnpm'] }));
    expect(call.argv[call.argv.indexOf('--allowedTools') + 1]).toMatch(/Bash\(pnpm \*\)$/);
  });
});
