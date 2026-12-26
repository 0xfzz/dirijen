/**
 * Read-only recall MCP tools (`recall_search`, `recall_view`, `recall_sessions`).
 *
 * Opens `createDirijenReadOnly({ stateDir })` lazily on first recall call and
 * closes it when the server exits. Works without a host bridge while another
 * Dirijen host holds the state lock.
 */
import type {
  AgentAdapter,
  RecallScope,
  SessionFilter,
  SessionSearchQuery,
  SessionViewOptions,
} from '@dirijen/protocol';
import { errorMessage } from '@dirijen/protocol';
import { createDirijenReadOnly } from '@dirijen/runtime';
import { parseCount, parseViewRequest } from '../cli/parsing.ts';
import { requireToolSpec } from './operations.ts';
import { McpToolError, type McpToolHandler } from './protocol.ts';

export interface RecallSessionSummary {
  readonly id: string;
  readonly adapterId: string;
  readonly cwd: string;
  readonly title?: string;
  readonly updatedAt: number;
  readonly nativeId: string | null;
}

/** Narrow recall port so tests/embedding can inject a fake read-only store. */
export interface RecallDirijenPort {
  readonly sessions: {
    search(query: SessionSearchQuery): Promise<unknown>;
    view(id: string, options?: SessionViewOptions): Promise<unknown>;
    list(filter?: SessionFilter): Promise<readonly RecallSessionSummary[]>;
  };
  close?(): Promise<void>;
}

export interface RecallToolOptions {
  /** Injected read-only runtime (tests/embedding); closed only when requested. */
  readonly dirijen?: RecallDirijenPort;
  /** State directory used to lazily open a read-only runtime. */
  readonly stateDir?: string;
  /** Custom read-only runtime factory (tests/embedding). */
  readonly createRuntime?: () => Promise<RecallDirijenPort>;
  /**
   * Lazy adapter loader for native-history recall of imported/adopted sessions.
   * Failures fall back to a log-only read-only runtime.
   */
  readonly loadAdapters?: () => Promise<readonly AgentAdapter[]>;
  readonly closeInjectedRuntime?: boolean;
}

export interface RegisteredRecallTool {
  readonly spec: ReturnType<typeof requireToolSpec>;
  readonly handler: McpToolHandler;
}

export interface RecallToolset {
  readonly tools: readonly RegisteredRecallTool[];
  close(): Promise<void>;
}

function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new McpToolError('INVALID_PARAMS', `'${key}' must be a string`);
  }
  return value.trim() !== '' ? value.trim() : undefined;
}

function numberArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new McpToolError('INVALID_PARAMS', `'${key}' must be a finite number`);
  }
  return value;
}

function parseWith<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    throw new McpToolError('INVALID_PARAMS', errorMessage(error));
  }
}

async function searchRecall(dirijen: RecallDirijenPort, args: Record<string, unknown>): Promise<unknown> {
  const query = stringArg(args, 'query') ?? '';
  const pattern = stringArg(args, 'pattern');
  const mode = args['mode'] === 'regex' ? 'regex' : args['mode'] === 'keyword' ? 'keyword' : undefined;
  const scope = args['scope'];
  const cwdArg = stringArg(args, 'cwd');
  const adapterArg = stringArg(args, 'adapterId');
  const limitArg = parseWith(() => parseCount('limit', numberArg(args, 'limit')));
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

async function viewRecall(dirijen: RecallDirijenPort, args: Record<string, unknown>): Promise<unknown> {
  const sessionId = stringArg(args, 'sessionId');
  if (sessionId === undefined) {
    throw new McpToolError('INVALID_PARAMS', "recall_view requires 'sessionId'");
  }
  const viewArg = stringArg(args, 'view');
  const linesArg = stringArg(args, 'lines');
  const cursorArg = stringArg(args, 'cursor');
  const contextLines = numberArg(args, 'contextLines');
  const viewRequest = parseWith(() =>
    parseViewRequest(
      {
        view: viewArg,
        grep: stringArg(args, 'grep'),
        query: stringArg(args, 'query'),
        lines: linesArg,
        contextLines,
        cursor: cursorArg,
        maxTokens: numberArg(args, 'maxTokens'),
      },
      { fallbackView: 'full' },
    ),
  );
  return dirijen.sessions.view(sessionId, viewRequest.options);
}

async function readOnlyRuntimeOptions(
  stateDir: string,
  loadAdapters: RecallToolOptions['loadAdapters'],
): Promise<{ readonly stateDir: string; readonly adapters?: AgentAdapter[] }> {
  let adapters: readonly AgentAdapter[] = [];
  if (loadAdapters !== undefined) {
    try {
      adapters = await loadAdapters();
    } catch {
      adapters = [];
    }
  }
  return adapters.length > 0 ? { stateDir, adapters: [...adapters] } : { stateDir };
}

async function listSessions(dirijen: RecallDirijenPort, args: Record<string, unknown>): Promise<unknown> {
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

export function createRecallToolset(options: RecallToolOptions = {}): RecallToolset {
  let runtime: RecallDirijenPort | null = options.dirijen ?? null;
  let runtimePromise: Promise<RecallDirijenPort> | null = null;
  let ownsRuntime = options.dirijen === undefined;
  const closeInjected = options.closeInjectedRuntime === true;

  const getRuntime = async (): Promise<RecallDirijenPort> => {
    if (runtime !== null) return runtime;
    if (runtimePromise === null) {
      const open = async (): Promise<RecallDirijenPort> => {
        if (options.createRuntime !== undefined) {
          ownsRuntime = true;
          return options.createRuntime();
        }
        if (options.stateDir === undefined || options.stateDir.trim() === '') {
          throw new McpToolError(
            'RECALL_UNAVAILABLE',
            'recall requires DIRIJEN_STATE_DIR to open the read-only session store',
          );
        }
        ownsRuntime = true;
        return createDirijenReadOnly(await readOnlyRuntimeOptions(options.stateDir, options.loadAdapters));
      };
      runtimePromise = open()
        .then((opened) => {
          runtime = opened;
          return opened;
        })
        .catch((error: unknown) => {
          runtimePromise = null;
          if (error instanceof McpToolError) throw error;
          throw new McpToolError('RECALL_UNAVAILABLE', errorMessage(error));
        });
    }
    return runtimePromise;
  };

  const tools: RegisteredRecallTool[] = [
    {
      spec: requireToolSpec('recall_search'),
      handler: async (args) => searchRecall(await getRuntime(), args),
    },
    {
      spec: requireToolSpec('recall_view'),
      handler: async (args) => viewRecall(await getRuntime(), args),
    },
    {
      spec: requireToolSpec('recall_sessions'),
      handler: async (args) => listSessions(await getRuntime(), args),
    },
  ];

  return {
    tools,
    async close() {
      const pending = runtimePromise;
      runtimePromise = null;
      if (pending !== null) {
        try {
          await pending;
        } catch {
          // A failed lazy open has nothing to close.
        }
      }
      const active = runtime;
      runtime = null;
      if (active !== null && (ownsRuntime || closeInjected)) {
        await active.close?.();
      }
    },
  };
}
