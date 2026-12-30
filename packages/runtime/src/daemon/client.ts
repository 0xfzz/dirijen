/**
 * Client for talking to a standalone headless Dirijen runtime daemon.
 */
import { newRpcId } from '@dirijen/platform';
import type { AttentionOutcome, AttentionRequest, Session } from '@dirijen/protocol';
import { isRuntimeDaemonAlive, readRuntimeDaemonDescriptor, readRuntimeDaemonToken } from './descriptor.ts';
import type {
  RuntimeDaemonClient,
  RuntimeDaemonDescriptor,
  RuntimeDaemonRpcResponse,
  RuntimeDaemonStatus,
} from './types.ts';

export const DEFAULT_DAEMON_RPC_TIMEOUT_MS = 10_000;

export interface CreateRuntimeDaemonClientOptions {
  readonly descriptor: RuntimeDaemonDescriptor;
  readonly token: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export function createRuntimeDaemonClient(options: CreateRuntimeDaemonClientOptions): RuntimeDaemonClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_DAEMON_RPC_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `${options.descriptor.endpoint.replace(/\/$/, '')}/rpc`;

  const call = async <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${options.token}`,
        },
        body: JSON.stringify({ id: newRpcId(), method, params }),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`runtime daemon HTTP ${response.status} on ${method}`);
      }
      const payload = (await response.json()) as RuntimeDaemonRpcResponse;
      if (!payload.ok) {
        throw new Error(`runtime daemon ${payload.error.code}: ${payload.error.message}`);
      }
      return payload.result as T;
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    descriptor: options.descriptor,
    ping: () => call('ping'),
    status: () => call<RuntimeDaemonStatus>('runtime.status'),
    listSessions: () => call<Session[]>('sessions.list'),
    getSession: (sessionId) => call<Session>('sessions.get', { sessionId }),
    createSession: (input) => call<Session>('sessions.create', { input }),
    promptSession: (sessionId, input) => call('sessions.prompt', { sessionId, input }),
    abortSession: (sessionId) => call('sessions.abort', { sessionId }),
    closeSession: (sessionId) => call('sessions.close', { sessionId }),
    pendingAttention: (sessionId) =>
      call<AttentionRequest[]>('attention.pending', sessionId !== undefined ? { sessionId } : {}),
    answerAttention: (sessionId, requestId, generation, outcome: AttentionOutcome) =>
      call('attention.answer', { sessionId, requestId, generation, outcome }),
    stop: () => call('daemon.stop'),
  };
}

/** Discover a live, reachable runtime daemon for `stateDir`, or return `null`. */
export async function discoverRuntimeDaemon(
  stateDir: string,
  options: { readonly timeoutMs?: number; readonly fetchImpl?: typeof fetch } = {},
): Promise<RuntimeDaemonClient | null> {
  const descriptor = await readRuntimeDaemonDescriptor(stateDir);
  const token = await readRuntimeDaemonToken(stateDir);
  if (descriptor === null || token === null) return null;
  if (!isRuntimeDaemonAlive(descriptor)) return null;
  const client = createRuntimeDaemonClient({
    descriptor,
    token,
    timeoutMs: options.timeoutMs ?? 750,
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
  });
  try {
    await client.ping();
    return client;
  } catch {
    return null;
  }
}
