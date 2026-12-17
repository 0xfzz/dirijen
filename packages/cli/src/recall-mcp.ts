/**
 * Read-only stdio MCP server exposing recall search/view tools. Uses a
 * newline-delimited JSON-RPC 2.0 transport; no network calls or writes.
 */

import { createInterface } from 'node:readline';
import type { Dirijen, RecallScope, SessionSearchQuery, SessionViewKind } from '@dirijen/protocol';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const TOOLS = [
  {
    name: 'recall_search',
    description:
      'Search past sessions (keyword FTS or safe regex grep) and return hits with snippets and full-view pointers.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        pattern: { type: 'string' },
        mode: { type: 'string', enum: ['keyword', 'regex'] },
        scope: { type: 'string', enum: ['cwd', 'workspace', 'repo', 'all'] },
        cwd: { type: 'string' },
        adapterId: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'recall_view',
    description:
      'Compile or read a session view (full/brief/adaptive/transposed) with stable full-view line pointers.',
    inputSchema: {
      type: 'object',
      required: ['sessionId'],
      properties: {
        sessionId: { type: 'string' },
        view: { type: 'string', enum: ['full', 'brief', 'adaptive', 'transposed'] },
        grep: { type: 'string' },
        query: { type: 'string' },
        lines: { type: 'string' },
        maxTokens: { type: 'number' },
      },
    },
  },
  {
    name: 'recall_sessions',
    description: 'List past sessions, optionally filtered by cwd, adapter, or a query.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string' },
        adapterId: { type: 'string' },
        query: { type: 'string' },
      },
    },
  },
] as const;

function parseLines(raw: unknown): { start: number; end: number } | undefined {
  if (typeof raw !== 'string') return undefined;
  const match = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(raw);
  if (!match) return undefined;
  const start = Number(match[1]);
  const end = match[2] !== undefined ? Number(match[2]) : start;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  return { start: Math.max(1, start), end: Math.max(start, end) };
}

function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function numberArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

async function callTool(dirijen: Dirijen, name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === 'recall_search') {
    const query = stringArg(args, 'query') ?? '';
    const pattern = stringArg(args, 'pattern');
    const mode = args['mode'] === 'regex' ? 'regex' : args['mode'] === 'keyword' ? 'keyword' : undefined;
    const scope = args['scope'];
    const cwdArg = stringArg(args, 'cwd');
    const adapterArg = stringArg(args, 'adapterId');
    const limitArg = numberArg(args, 'limit');
    const searchQuery: SessionSearchQuery = {
      q: query || pattern || '',
      ...(pattern !== undefined ? { pattern } : {}),
      ...(mode !== undefined ? { mode } : {}),
      ...(scope === 'cwd' || scope === 'workspace' || scope === 'repo' || scope === 'all'
        ? { scope: scope as RecallScope }
        : {}),
      ...(cwdArg !== undefined ? { cwd: cwdArg } : {}),
      ...(adapterArg !== undefined ? { adapterId: adapterArg } : {}),
      ...(limitArg !== undefined ? { limit: limitArg } : {}),
    };
    const hits = await dirijen.sessions.search(searchQuery);
    return { hits };
  }
  if (name === 'recall_view') {
    const sessionId = stringArg(args, 'sessionId');
    if (!sessionId) throw new Error("recall_view requires 'sessionId'");
    const viewName = args['view'];
    const view: SessionViewKind =
      viewName === 'full' || viewName === 'brief' || viewName === 'adaptive' || viewName === 'transposed'
        ? viewName
        : 'full';
    const lines = parseLines(args['lines']);
    const grepArg = stringArg(args, 'grep');
    const queryArg = stringArg(args, 'query');
    const maxTokensArg = numberArg(args, 'maxTokens');
    const result = await dirijen.sessions.view(sessionId, {
      view,
      ...(grepArg !== undefined ? { grep: grepArg } : {}),
      ...(queryArg !== undefined ? { query: queryArg } : {}),
      ...(lines !== undefined ? { lines } : {}),
      ...(maxTokensArg !== undefined ? { maxTokens: maxTokensArg } : {}),
    });
    return result;
  }
  if (name === 'recall_sessions') {
    const query = stringArg(args, 'query');
    const cwd = stringArg(args, 'cwd');
    const adapterId = stringArg(args, 'adapterId');
    if (query !== undefined) {
      const hits = await dirijen.sessions.search({
        q: query,
        ...(cwd !== undefined ? { cwd } : {}),
        ...(adapterId !== undefined ? { adapterId } : {}),
      });
      return { sessions: hits };
    }
    const sessions = await dirijen.sessions.list(adapterId !== undefined ? { adapterId } : undefined);
    return {
      sessions: sessions
        .filter((session) => cwd === undefined || session.cwd === cwd)
        .map((session) => ({
          sessionId: session.id,
          adapterId: session.adapterId,
          cwd: session.cwd,
          title: session.title ?? null,
          updatedAt: session.updatedAt,
          nativeId: session.nativeId,
        })),
    };
  }
  throw new Error(`unknown tool '${name}'`);
}

export async function handleMcpMessage(
  dirijen: Dirijen,
  raw: string,
): Promise<Record<string, unknown> | null> {
  let request: JsonRpcRequest;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) throw new Error('invalid request');
    request = parsed as JsonRpcRequest;
  } catch {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'parse error' },
    };
  }
  if (request.id === undefined) return null;
  const reply = (result: unknown): Record<string, unknown> => ({
    jsonrpc: '2.0',
    id: request.id ?? null,
    result,
  });
  const fail = (code: number, message: string): Record<string, unknown> => ({
    jsonrpc: '2.0',
    id: request.id ?? null,
    error: { code, message },
  });
  try {
    if (request.method === 'initialize') {
      return reply({
        protocolVersion:
          typeof request.params?.['protocolVersion'] === 'string'
            ? request.params['protocolVersion']
            : '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'dirijen-recall', version: '0.1.0' },
      });
    }
    if (request.method === 'ping') return reply({});
    if (request.method === 'tools/list') return reply({ tools: TOOLS });
    if (request.method === 'tools/call') {
      const params = request.params ?? {};
      const name = typeof params['name'] === 'string' ? params['name'] : '';
      const args =
        typeof params['arguments'] === 'object' && params['arguments'] !== null
          ? (params['arguments'] as Record<string, unknown>)
          : {};
      try {
        const value = await callTool(dirijen, name, args);
        return reply({
          content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        });
      } catch (error) {
        return reply({
          content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
          isError: true,
        });
      }
    }
    return fail(-32601, `method not found: ${request.method ?? ''}`);
  } catch (error) {
    return fail(-32603, error instanceof Error ? error.message : String(error));
  }
}

export async function runRecallMcpServer(
  dirijen: Dirijen,
  streams: { input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream } = {},
): Promise<void> {
  const input = streams.input ?? process.stdin;
  const output = streams.output ?? process.stdout;
  const rl = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
  for await (const line of rl) {
    if (line.trim() === '') continue;
    const response = await handleMcpMessage(dirijen, line);
    if (response !== null) output.write(`${JSON.stringify(response)}\n`);
  }
}
