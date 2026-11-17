// POST /mcp: the two scheduling tools over MCP's Streamable HTTP transport.
// Stateless (no session id) and JSON-only (no SSE), so each request builds its
// own SDK server, answers once and is dropped. Only the bearer token may call
// it; a signed-in browser session is refused.
import type { Hono } from 'hono';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { Ctx } from '@cronbot/dispatch';
import { HttpError, route } from '../http.js';
import { callTool, MCP_INSTRUCTIONS, toolDefinitions } from '../mcp/tools.js';

function buildServer(ctx: Ctx, version: string): Server {
  const server = new Server(
    { name: 'cronbot', version },
    { capabilities: { tools: {} }, instructions: MCP_INSTRUCTIONS },
  );
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: toolDefinitions.map(({ name, description, inputSchema, annotations }) => ({
      name,
      description,
      inputSchema: inputSchema as { type: 'object' },
      annotations,
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, (request) => {
    const { name, arguments: args } = request.params;
    const result = callTool(ctx, name, args ?? {});
    if (result === null) {
      // A plain error carrying the code: McpError would put "MCP error -32602:"
      // in the wire message, and the client's own McpError adds it again.
      throw Object.assign(new Error(`unknown tool ${name}`), { code: ErrorCode.InvalidParams });
    }
    return { content: [{ type: 'text' as const, text: result.text }], isError: result.isError };
  });
  return server;
}

export function mcpRoutes(app: Hono, ctx: Ctx, version: string): void {
  route(app, '/mcp', {
    POST: async (c) => {
      if (c.get('auth').kind !== 'bearer') {
        throw new HttpError(401, 'unauthorized', 'a bearer token is required');
      }
      const server = buildServer(ctx, version);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await server.connect(transport);
      return transport.handleRequest(c.req.raw);
    },
  });
}
