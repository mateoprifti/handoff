import type { AgentEvent } from '../../types';

const SUMMARY_LIMIT = 500;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function blocks(message: unknown): Json[] {
  if (!isObject(message) || !Array.isArray(message.content)) return [];
  return message.content.filter(isObject);
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

function summarize(content: unknown): string {
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .filter(isObject)
            .flatMap((part) => (typeof part.text === 'string' ? [part.text] : []))
            .join('\n')
        : '';
  return text.length > SUMMARY_LIMIT ? `${text.slice(0, SUMMARY_LIMIT)}…` : text;
}

function usageEvent(line: Json): AgentEvent {
  const event: AgentEvent = { type: 'usage' };
  if (isObject(line.usage)) {
    const u = line.usage;
    const input = num(u.input_tokens);
    if (input !== undefined) {
      // Cached input is still input the run consumed.
      event.inputTokens =
        input + (num(u.cache_creation_input_tokens) ?? 0) + (num(u.cache_read_input_tokens) ?? 0);
    }
    const output = num(u.output_tokens);
    if (output !== undefined) event.outputTokens = output;
  }
  const cost = num(line.total_cost_usd);
  if (cost !== undefined) event.costUsd = cost;
  return event;
}

/**
 * Returns a function that turns one stdout line of `claude --output-format stream-json`
 * into normalized events. Stateful (one parser per run): tool results only carry the id
 * of the tool call they answer, so the parser remembers id → tool name.
 */
export function createClaudeParser(): (line: string) => AgentEvent[] {
  const toolNames = new Map<string, string>();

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
      case 'system':
        return line.subtype === 'init' && typeof line.session_id === 'string'
          ? [{ type: 'session', sessionId: line.session_id }]
          : [];

      case 'assistant':
        return blocks(line.message).flatMap((block): AgentEvent[] => {
          if (block.type === 'text' && typeof block.text === 'string') {
            return [{ type: 'text', text: block.text }];
          }
          if (block.type === 'tool_use' && typeof block.name === 'string') {
            if (typeof block.id === 'string') toolNames.set(block.id, block.name);
            return [{ type: 'tool_use', name: block.name, input: block.input }];
          }
          return [];
        });

      case 'user':
        return blocks(line.message).flatMap((block): AgentEvent[] => {
          if (block.type !== 'tool_result') return [];
          const id = typeof block.tool_use_id === 'string' ? block.tool_use_id : '';
          return [
            {
              type: 'tool_result',
              name: toolNames.get(id) ?? 'unknown',
              ok: block.is_error !== true,
              summary: summarize(block.content),
            },
          ];
        });

      case 'result': {
        const result: AgentEvent = { type: 'result', ok: line.is_error !== true };
        if (typeof line.result === 'string') result.text = line.result;
        return [usageEvent(line), result];
      }

      default:
        return [];
    }
  };
}
