import type { AgentEvent } from '../../types';

// `codex exec --json` prints one JSON event per line. Verified against codex-cli 0.146.0 for
// thread.started / turn.started / error / turn.failed (a real recording); the item.* and
// turn.completed shapes follow the documented format and still need a recorded success run.

const SUMMARY_LIMIT = 500;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const num = (value: unknown) => (typeof value === 'number' ? value : undefined);
const clip = (text: string) => {
  const trimmed = text.trim();
  return trimmed.length > SUMMARY_LIMIT ? `${trimmed.slice(0, SUMMARY_LIMIT)}…` : trimmed;
};

function itemEvents(phase: 'started' | 'completed', item: Json): AgentEvent[] {
  switch (item.type) {
    case 'agent_message':
      return phase === 'completed' && typeof item.text === 'string' ? [{ type: 'text', text: item.text }] : [];

    case 'command_execution':
      return phase === 'started'
        ? [{ type: 'tool_use', name: 'shell', input: { command: item.command } }]
        : [
            {
              type: 'tool_result',
              name: 'shell',
              ok: item.exit_code === 0,
              summary: clip(typeof item.aggregated_output === 'string' ? item.aggregated_output : ''),
            },
          ];

    case 'file_change': {
      if (phase !== 'completed') return [];
      const changes = Array.isArray(item.changes) ? item.changes.filter(isObject) : [];
      return [
        { type: 'tool_use', name: 'edit', input: { changes } },
        {
          type: 'tool_result',
          name: 'edit',
          ok: item.status === 'completed',
          summary: clip(changes.map((change) => `${String(change.kind)} ${String(change.path)}`).join('\n')),
        },
      ];
    }

    case 'mcp_tool_call': {
      // Same naming as the Claude adapter, so the rest of the system sees one convention.
      const name = `mcp__${String(item.server)}__${String(item.tool)}`;
      if (phase === 'started') return [{ type: 'tool_use', name, input: item.arguments }];
      const failure = isObject(item.error) && typeof item.error.message === 'string' ? item.error.message : '';
      return [{ type: 'tool_result', name, ok: item.status === 'completed', summary: clip(failure) }];
    }

    case 'error':
      return phase === 'completed' && typeof item.message === 'string'
        ? [{ type: 'error', message: item.message }]
        : [];

    default:
      return []; // reasoning, todo lists, web searches: not part of the normalized stream
  }
}

/** One parser per run: the final result carries the agent's last message. */
export function createCodexParser(): (line: string) => AgentEvent[] {
  let lastMessage: string | undefined;

  return (raw) => {
    const trimmed = raw.trim();
    if (trimmed === '') return [];
    let line: unknown;
    try {
      line = JSON.parse(trimmed);
    } catch {
      return [{ type: 'error', message: trimmed }];
    }
    if (!isObject(line)) return [];

    switch (line.type) {
      case 'thread.started':
        return typeof line.thread_id === 'string' ? [{ type: 'session', sessionId: line.thread_id }] : [];

      case 'item.started':
      case 'item.completed': {
        if (!isObject(line.item)) return [];
        const events = itemEvents(line.type === 'item.started' ? 'started' : 'completed', line.item);
        for (const event of events) if (event.type === 'text') lastMessage = event.text;
        return events;
      }

      case 'turn.completed': {
        const usage: AgentEvent = { type: 'usage' };
        if (isObject(line.usage)) {
          const input = num(line.usage.input_tokens);
          const output = num(line.usage.output_tokens);
          if (input !== undefined) usage.inputTokens = input; // already includes cached input
          if (output !== undefined) usage.outputTokens = output;
        }
        const result: AgentEvent = { type: 'result', ok: true };
        if (lastMessage !== undefined) result.text = lastMessage;
        return [usage, result];
      }

      case 'turn.failed': {
        const result: AgentEvent = { type: 'result', ok: false };
        if (isObject(line.error) && typeof line.error.message === 'string') result.text = line.error.message;
        return [{ type: 'usage' }, result];
      }

      case 'error':
        return typeof line.message === 'string' ? [{ type: 'error', message: line.message }] : [];

      default:
        return [];
    }
  };
}
