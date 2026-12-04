import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '../../types';
import { createClaudeParser } from './parse';

function parseFixture(name: string): AgentEvent[] {
  const parse = createClaudeParser();
  return readFileSync(new URL(`./fixtures/${name}.jsonl`, import.meta.url), 'utf8')
    .split('\n')
    .flatMap((line) => parse(line));
}

describe('claude stream-json parser, recorded start run', () => {
  const events = parseFixture('start');

  it('produces exactly the normalized sequence, skipping hooks, thinking and rate-limit lines', () => {
    expect(events.map((e) => e.type)).toEqual([
      'session',
      'tool_use',
      'tool_use',
      'tool_result',
      'tool_result',
      'text',
      'usage',
      'result',
    ]);
  });

  it('reads the session id from system/init', () => {
    expect(events[0]).toEqual({
      type: 'session',
      sessionId: 'fcd4ce71-feb5-4aa9-adb3-2034e8fb0ae5',
    });
  });

  it('maps tool_use blocks with their input', () => {
    expect(events[1]).toEqual({
      type: 'tool_use',
      name: 'Bash',
      input: {
        command: "printf 'hi' > hello.txt && cat hello.txt",
        description: "Create hello.txt with 'hi' and print it",
      },
    });
  });

  it('names a tool_result after the tool_use it answers', () => {
    expect(events[3]).toEqual({ type: 'tool_result', name: 'Bash', ok: true, summary: 'hi' });
  });

  it('marks a failed tool call and keeps its whole output as the summary', () => {
    expect(events[4]).toEqual({
      type: 'tool_result',
      name: 'Bash',
      ok: false,
      summary: 'Exit code 1\ncat: does-not-exist.txt: No such file or directory',
    });
  });

  it('counts cached input as input and takes cost from the result line', () => {
    expect(events[6]).toEqual({
      type: 'usage',
      inputTokens: 4 + 17969 + 44302,
      outputTokens: 434,
      costUsd: 0.00425422,
    });
  });

  it('ends with the final answer', () => {
    const last = events.at(-1);
    expect(last).toMatchObject({ type: 'result', ok: true });
    expect(last?.type === 'result' && last.text).toMatch(/^I created `hello\.txt`/);
  });
});

describe('claude stream-json parser, recorded resume with a denied command', () => {
  const events = parseFixture('resume-denied');

  it('reports the same session id on resume', () => {
    expect(events[0]).toEqual({
      type: 'session',
      sessionId: 'fcd4ce71-feb5-4aa9-adb3-2034e8fb0ae5',
    });
  });

  it('reports the denied command as a failed tool_result', () => {
    const denied = events.find((e) => e.type === 'tool_result');
    expect(denied).toMatchObject({ name: 'Bash', ok: false });
    expect(denied?.type === 'tool_result' && denied.summary).toMatch(
      /^Permission for this tool use was denied/,
    );
  });
});

describe('claude stream-json parser, unusual lines', () => {
  it('ignores blank lines', () => {
    expect(createClaudeParser()('   ')).toEqual([]);
  });

  it('turns a non-JSON line into an error event instead of throwing', () => {
    expect(createClaudeParser()('Error: not logged in')).toEqual([
      { type: 'error', message: 'Error: not logged in' },
    ]);
  });

  it('ignores JSON that is not an object', () => {
    expect(createClaudeParser()('42')).toEqual([]);
    expect(createClaudeParser()('null')).toEqual([]);
  });

  it('ignores message types it does not know', () => {
    expect(createClaudeParser()('{"type":"something_new","x":1}')).toEqual([]);
  });

  it('truncates a very long tool output to 500 characters plus an ellipsis', () => {
    const parse = createClaudeParser();
    parse(
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }] },
      }),
    );
    const [event] = parse(
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(900) }] },
      }),
    );
    expect(event).toEqual({
      type: 'tool_result',
      name: 'Read',
      ok: true,
      summary: `${'x'.repeat(500)}…`,
    });
  });

  it('joins the text parts when tool output is a list of blocks', () => {
    const parse = createClaudeParser();
    const [event] = parse(
      JSON.stringify({
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'never-seen',
              content: [
                { type: 'text', text: 'one' },
                { type: 'image', source: {} },
                { type: 'text', text: 'two' },
              ],
            },
          ],
        },
      }),
    );
    expect(event).toEqual({ type: 'tool_result', name: 'unknown', ok: true, summary: 'one\ntwo' });
  });

  it('ignores a user line whose content is plain text', () => {
    expect(
      createClaudeParser()(JSON.stringify({ type: 'user', message: { content: 'hello' } })),
    ).toEqual([]);
  });

  it('reports a failed run as result ok:false', () => {
    const events = createClaudeParser()(
      JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true }),
    );
    expect(events).toEqual([{ type: 'usage' }, { type: 'result', ok: false }]);
  });
});
