import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { runs, type Run } from '../db/schema';
import { TOOLS, type ToolDeps } from './tools';

// SPEC §4.3: a minimal MCP server over Streamable HTTP at /mcp/:runToken. Stateless
// request/response JSON-RPC: no sessions and no server-initiated stream, which is all three
// simple tools need. The unguessable run token is the authentication.

const DEFAULT_PROTOCOL_VERSION = '2025-06-18';

interface RpcRequest {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: unknown;
}

const result = (id: RpcRequest['id'], value: unknown) => ({ jsonrpc: '2.0', id, result: value });
const rpcError = (id: RpcRequest['id'], code: number, message: string) => ({
  jsonrpc: '2.0',
  id: id ?? null,
  error: { code, message },
});
const toolText = (text: string, isError = false) => ({
  content: [{ type: 'text', text }],
  ...(isError ? { isError: true } : {}),
});

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function callTool(deps: ToolDeps, run: Run, params: unknown) {
  const name = isObject(params) ? params.name : undefined;
  const tool = TOOLS.find((candidate) => candidate.name === name);
  if (!tool) return toolText(`Unknown tool: ${String(name)}`, true);

  const input = tool.input.safeParse(isObject(params) ? (params.arguments ?? {}) : {});
  if (!input.success) {
    const problems = input.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`);
    return toolText(`Invalid input for ${tool.name}: ${problems.join('; ')}`, true);
  }
  try {
    return toolText(await tool.handler(deps, run, input.data as never));
  } catch (error) {
    console.error(`mcp tool ${tool.name} failed:`, error);
    return toolText(`${tool.name} failed: ${(error as Error).message}`, true);
  }
}

/** One JSON-RPC message → its response, or null for a notification. */
async function handle(deps: ToolDeps, run: Run, message: unknown) {
  if (!isObject(message) || typeof message.method !== 'string') {
    return rpcError(null, -32600, 'Invalid request');
  }
  const { id, method, params } = message as unknown as RpcRequest & { method: string };
  if (id === undefined) return null; // notifications get no response

  switch (method) {
    case 'initialize': {
      const requested = isObject(params) ? params.protocolVersion : undefined;
      return result(id, {
        protocolVersion: typeof requested === 'string' ? requested : DEFAULT_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'handoff', version: '0.1.0' },
      });
    }
    case 'ping':
      return result(id, {});
    case 'tools/list':
      return result(id, {
        tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      });
    case 'tools/call':
      return result(id, await callTool(deps, run, params));
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

export function mcpRoutes(deps: ToolDeps) {
  const app = new Hono();

  app.post('/mcp/:runToken', async (c) => {
    // Agents call this from the same machine. Anything that came through the tunnel or a
    // proxy is not an agent (SPEC §8: the MCP endpoint is for 127.0.0.1 only).
    if (c.req.header('x-forwarded-for') || c.req.header('cf-connecting-ip')) {
      return c.json(rpcError(null, -32001, 'Not found'), 404);
    }
    const [run] = await deps.db
      .select()
      .from(runs)
      .where(and(eq(runs.runToken, c.req.param('runToken')), eq(runs.status, 'running')));
    if (!run) return c.json(rpcError(null, -32001, 'Not found'), 404);

    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch {
      return c.json(rpcError(null, -32700, 'Parse error'), 400);
    }

    if (Array.isArray(payload)) {
      const responses = [];
      for (const message of payload) {
        const response = await handle(deps, run, message);
        if (response) responses.push(response);
      }
      return responses.length ? c.json(responses) : c.body(null, 202);
    }
    const response = await handle(deps, run, payload);
    return response ? c.json(response) : c.body(null, 202);
  });

  // No server-initiated stream and no sessions to end.
  app.on(['GET', 'DELETE'], '/mcp/:runToken', (c) => c.body(null, 405, { Allow: 'POST' }));

  return app;
}
