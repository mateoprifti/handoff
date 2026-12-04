import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentProcess } from '../types';
import { spawnAgent } from './spawnAgent';

// Real child processes: `node -e <script>` stands in for an agent CLI.
const parseLine = (line: string): AgentEvent[] =>
  line.startsWith('S:')
    ? [{ type: 'session', sessionId: line.slice(2) }]
    : [{ type: 'text', text: line }];

function node(script: string, extra: Partial<Parameters<typeof spawnAgent>[0]> = {}) {
  return spawnAgent({
    command: process.execPath,
    args: ['-e', script],
    cwd: tmpdir(),
    env: {},
    parseLine,
    ...extra,
  });
}

async function collect(proc: AgentProcess): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of proc.events) events.push(event);
  return events;
}

describe('spawnAgent', () => {
  it('parses each stdout line, including a last line with no newline', async () => {
    const proc = node(`process.stdout.write('S:abc\\nhello\\nlast')`);
    expect(await collect(proc)).toEqual([
      { type: 'session', sessionId: 'abc' },
      { type: 'text', text: 'hello' },
      { type: 'text', text: 'last' },
    ]);
    expect(await proc.sessionId).toBe('abc');
    expect(await proc.exit).toEqual({ code: 0 });
  });

  it('writes the given text to stdin and closes it', async () => {
    const proc = node(`process.stdin.on('data', (d) => process.stdout.write('got ' + d))`, {
      stdin: '--prompt that starts with dashes',
    });
    expect(await collect(proc)).toEqual([
      { type: 'text', text: 'got --prompt that starts with dashes' },
    ]);
  });

  it('does not hang a child that reads stdin when no stdin text is given', async () => {
    const proc = node(`process.stdin.on('end', () => console.log('eof')).resume()`);
    expect(await collect(proc)).toEqual([{ type: 'text', text: 'eof' }]);
  });

  it('gives the child only the env it was passed, nothing inherited', async () => {
    process.env.HANDOFF_TEST_SECRET = 'leak';
    try {
      const proc = node(
        `console.log(String(process.env.HANDOFF_TEST_SECRET) + ' ' + process.env.GIVEN)`,
        { env: { GIVEN: 'yes' } },
      );
      expect(await collect(proc)).toEqual([{ type: 'text', text: 'undefined yes' }]);
    } finally {
      delete process.env.HANDOFF_TEST_SECRET;
    }
  });

  it('runs in the given cwd', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-spawn-')));
    const proc = node(`console.log(process.cwd())`, { cwd: dir });
    expect(await collect(proc)).toEqual([{ type: 'text', text: dir }]);
  });

  it('reports stderr as an error event when the process fails', async () => {
    const proc = node(`console.log('partial'); console.error('boom: no auth'); process.exit(3)`);
    expect(await collect(proc)).toEqual([
      { type: 'text', text: 'partial' },
      { type: 'error', message: 'boom: no auth' },
    ]);
    expect(await proc.exit).toEqual({ code: 3 });
  });

  it('stays quiet about stderr when the process succeeds', async () => {
    const proc = node(`console.error('just a warning'); console.log('fine')`);
    expect(await collect(proc)).toEqual([{ type: 'text', text: 'fine' }]);
  });

  it('rejects sessionId when the process ends without reporting one', async () => {
    const proc = node(`console.log('no session here')`);
    await collect(proc);
    await expect(proc.sessionId).rejects.toThrow(/without a session/);
  });

  it('reports a missing command as an error event and a null exit code', async () => {
    const proc = spawnAgent({
      command: 'handoff-no-such-binary',
      args: [],
      cwd: tmpdir(),
      env: { PATH: '/nonexistent' },
      parseLine,
    });
    const events = await collect(proc);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error' });
    expect(events[0]).toEqual({
      type: 'error',
      message: 'The "handoff-no-such-binary" program is not installed on this server.',
    });
    expect(await proc.exit).toEqual({ code: null });
  });

  it('kill() stops a running process', async () => {
    const proc = node(`console.log('up'); setInterval(() => {}, 1000)`);
    const events: AgentEvent[] = [];
    for await (const event of proc.events) {
      events.push(event);
      proc.kill();
    }
    expect(events).toEqual([{ type: 'text', text: 'up' }]);
    expect(await proc.exit).toEqual({ code: null });
  });

  it('kill() force-kills a process that ignores SIGTERM after the grace period', async () => {
    const proc = node(
      `process.on('SIGTERM', () => console.log('ignored')); console.log('up'); setInterval(() => {}, 1000)`,
      { killGraceMs: 150 },
    );
    const events: AgentEvent[] = [];
    for await (const event of proc.events) {
      events.push(event);
      if (events.length === 1) proc.kill();
    }
    expect(events).toEqual([
      { type: 'text', text: 'up' },
      { type: 'text', text: 'ignored' },
    ]);
    expect(await proc.exit).toEqual({ code: null });
  });

  it('kill() after the process has exited does nothing', async () => {
    const proc = node(`console.log('done')`);
    await collect(proc);
    await proc.exit;
    expect(() => proc.kill()).not.toThrow();
  });
});
