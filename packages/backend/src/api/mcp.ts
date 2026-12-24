import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { MCP_INSTRUCTIONS } from '@erp/shared/mcp-connection';
import { hasReadToken } from '../auth/middleware';
import { ForbiddenError, UnauthenticatedError } from '../shared/errors';
import { descriptionOf, operationIdOf, readsWithToken } from './openapi';
import { API_OPERATIONS, type ApiOperation } from './operations';

// The remote MCP endpoint for Claude (D-180): `POST /api/mcp`, Streamable HTTP, stateless, only with the read token.
// A tool is a read of `operations.ts`: a GET, or since D-421 a read sent as a POST (`readOnly`, D-246), whose body
// fields join the tool's input beside the query. Its call goes back through this server's own HTTP API with the same
// token, so the rights, the paging and the errors are those of the API and this file decides nothing about data.

const HIDDEN_TAGS = new Set(['auth', 'orgs', 'users']);

export const MCP_OPERATIONS: readonly ApiOperation[] = API_OPERATIONS.filter(
  (op) => (op.method === 'get' || op.readOnly === true) && readsWithToken(op) && !HIDDEN_TAGS.has(op.tag),
);

export const mcpToolName = (op: ApiOperation): string => operationIdOf(op).replace(/_/g, '-');

const pathParams = (op: ApiOperation): string[] => [...op.path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1] as string);

type JsonObject = { properties?: Record<string, unknown>; required?: string[] };

/** The body of a read sent as a POST (D-246, D-421) as JSON Schema; none for a GET. */
const bodySchema = (op: ApiOperation): JsonObject =>
  op.readOnly && op.body ? (z.toJSONSchema(op.body, { unrepresentable: 'any', io: 'input' }) as JsonObject) : {};

/** The names of the body fields of a read sent as a POST: in a call they go into the body, not the query. */
export const mcpBodyFields = (op: ApiOperation): string[] => Object.keys(bodySchema(op).properties ?? {});

/** The input of a tool: the path parameters, the query and, on a read sent as a POST, the body, as JSON Schema. */
export function mcpInputSchema(op: ApiOperation) {
  const query = op.query ? (z.toJSONSchema(op.query, { unrepresentable: 'any' }) as JsonObject) : {};
  const body = bodySchema(op);
  const params = pathParams(op);
  const shape = (op.query?.shape ?? {}) as Record<string, z.ZodType>;
  const required = [
    ...params,
    ...Object.entries(shape).filter(([, field]) => !field.safeParse(undefined).success).map(([name]) => name),
    ...(body.required ?? []),
  ];
  return {
    type: 'object' as const,
    properties: { ...Object.fromEntries(params.map((p) => [p, { type: 'string' }])), ...query.properties, ...body.properties },
    ...(required.length ? { required } : {}),
  };
}

/** The path and query of a call: the path parameters go into the path, the body fields stay out, the rest is the query. */
export function mcpRequestPath(op: ApiOperation, args: Record<string, unknown>): string {
  const params = new Set(pathParams(op));
  const inBody = new Set(mcpBodyFields(op));
  const path = op.path.replace(/:([A-Za-z]+)/g, (_m, name: string) => encodeURIComponent(String(args[name] as string)));
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(args))
    if (!params.has(name) && !inBody.has(name) && value !== undefined && value !== null) query.set(name, String(value as string));
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

/** The body of a call of a read sent as a POST: only its body fields, as given; undefined for a GET. */
export function mcpRequestBody(op: ApiOperation, args: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!op.readOnly) return undefined;
  const inBody = new Set(mcpBodyFields(op));
  return Object.fromEntries(Object.entries(args).filter(([name, value]) => inBody.has(name) && value !== undefined));
}

function mcpServer(base: string, authorization: string): Server {
  const server = new Server({ name: 'erp', version: '1.0.0' }, { capabilities: { tools: {} }, instructions: MCP_INSTRUCTIONS });
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: MCP_OPERATIONS.map((op) => ({ name: mcpToolName(op), description: descriptionOf(op), inputSchema: mcpInputSchema(op) })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const op = MCP_OPERATIONS.find((o) => mcpToolName(o) === request.params.name);
    if (!op) return { content: [{ type: 'text' as const, text: `Unknown tool ${request.params.name}` }], isError: true };
    const args = request.params.arguments ?? {};
    const body = mcpRequestBody(op, args);
    const res = await fetch(`${base}${mcpRequestPath(op, args)}`, {
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      headers: { authorization, ...(body ? { 'content-type': 'application/json' } : {}) },
    });
    return { content: [{ type: 'text' as const, text: await res.text() }], isError: !res.ok };
  });
  return server;
}

const ownBase = (req: Request): string => `http://127.0.0.1:${req.socket.localPort}/api/v1`;

/** Mount on `/api/mcp`, after the authentication: only the read token, whatever `AUTH_MODE` is. */
export function mcpEndpoint(): RequestHandler {
  return async (req, res) => {
    if (!hasReadToken(res)) throw new UnauthenticatedError();
    if (req.method !== 'POST') {
      if (req.method === 'GET' || req.method === 'DELETE') {
        res.status(405).set('Allow', 'POST').json({ error: { code: 'method_not_allowed', message: 'Stateless MCP: POST only', statusCode: 405 } });
        return;
      }
      throw new ForbiddenError('POST only');
    }
    const server = mcpServer(ownBase(req), req.header('authorization') as string);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };
}
