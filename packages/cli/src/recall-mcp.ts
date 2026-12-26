/**
 * Deprecated alias: `dirijen recall mcp` (read-only recall-only MCP server).
 *
 * Kept for one release for compatibility with existing harness configs; new
 * sessions use the unified `dirijen mcp` server. The implementation now shares
 * the JSON-RPC/stdio core in `src/mcp/` and exposes only the read-only recall
 * tools (`recall_search`, `recall_view`, `recall_sessions`).
 */
import type { Dirijen } from '@dirijen/protocol';
import { createRecallToolset } from './mcp/recall.ts';
import { createMcpServer, runMcpStdio } from './mcp/server.ts';

export const RECALL_MCP_DEPRECATION =
  "dirijen: 'recall mcp' is deprecated; use 'dirijen mcp' (the unified agent/recall/plugin/skills server).\n";

function createRecallOnlyServer(dirijen: Dirijen): ReturnType<typeof createMcpServer> {
  const recall = createRecallToolset({ dirijen });
  return createMcpServer({
    serverName: 'dirijen-recall',
    capabilities: { tools: {} },
    tools: recall.tools,
  });
}

/**
 * Legacy stateless message handler used by recall-MCP regression tests.
 * Returns the JSON-RPC response object, or `null` for notifications.
 */
export async function handleMcpMessage(
  dirijen: Dirijen,
  raw: string,
): Promise<Record<string, unknown> | null> {
  return createRecallOnlyServer(dirijen).handleMessage(raw);
}

export async function runRecallMcpServer(
  dirijen: Dirijen,
  streams: {
    input?: NodeJS.ReadableStream;
    output?: NodeJS.WritableStream;
    stderr?: NodeJS.WritableStream | ((text: string) => void);
  } = {},
): Promise<void> {
  const writeStderr =
    streams.stderr === undefined
      ? (text: string) => process.stderr.write(text)
      : typeof streams.stderr === 'function'
        ? streams.stderr
        : (text: string) => {
            streams.stderr !== undefined &&
              typeof streams.stderr !== 'function' &&
              streams.stderr.write(text);
          };
  writeStderr(RECALL_MCP_DEPRECATION);
  const server = createRecallOnlyServer(dirijen);
  await runMcpStdio(server, {
    streams: {
      ...(streams.input !== undefined ? { input: streams.input } : {}),
      ...(streams.output !== undefined ? { output: streams.output } : {}),
    },
  });
}
