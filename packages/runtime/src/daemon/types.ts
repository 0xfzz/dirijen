/**
 * Versioned contract for the standalone headless Dirijen runtime daemon.
 *
 * Clients (web server, CLI, future relays) talk to the daemon over an
 * authenticated local HTTP JSON-RPC boundary so server upgrades and client
 * disconnects do not terminate live agent turns.
 */
import type { AttentionOutcome, AttentionRequest, Session } from '@dirijen/protocol';

export const RUNTIME_DAEMON_PROTOCOL_VERSION = 1;
export const RUNTIME_DAEMON_FILE = 'runtime-daemon.json';
export const RUNTIME_DAEMON_TOKEN_FILE = 'runtime-daemon.token';

export type RuntimeHostMode = 'embedded' | 'daemon';

export interface RuntimeDaemonDescriptor {
  readonly version: typeof RUNTIME_DAEMON_PROTOCOL_VERSION;
  readonly pid: number;
  readonly startId?: string;
  readonly endpoint: string;
  readonly transport: 'http';
  readonly stateDir: string;
  readonly startedAt: number;
  readonly cwd?: string;
}

export interface RuntimeDaemonStatus {
  readonly version: typeof RUNTIME_DAEMON_PROTOCOL_VERSION;
  readonly pid: number;
  readonly startedAt: number;
  readonly sessionCount: number;
  readonly pendingAttentionCount: number;
  readonly stateDir: string;
}

export interface RuntimeDaemonRpcRequest {
  readonly id: string;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export type RuntimeDaemonRpcResponse =
  | { readonly id: string; readonly ok: true; readonly result: unknown }
  | {
      readonly id: string;
      readonly ok: false;
      readonly error: { readonly code: string; readonly message: string };
    };

export interface RuntimeDaemonClient {
  readonly descriptor: RuntimeDaemonDescriptor;
  ping(): Promise<{ readonly ok: true; readonly version: number; readonly pid: number }>;
  status(): Promise<RuntimeDaemonStatus>;
  listSessions(): Promise<Session[]>;
  getSession(sessionId: string): Promise<Session>;
  createSession(input: Record<string, unknown>): Promise<Session>;
  promptSession(sessionId: string, input: Record<string, unknown>): Promise<unknown>;
  abortSession(sessionId: string): Promise<unknown>;
  closeSession(sessionId: string): Promise<unknown>;
  pendingAttention(sessionId?: string): Promise<AttentionRequest[]>;
  answerAttention(
    sessionId: string,
    requestId: string,
    generation: number,
    outcome: AttentionOutcome,
  ): Promise<unknown>;
  stop(): Promise<{ readonly stopping: true }>;
}

export interface RuntimeDaemonHandle {
  readonly descriptor: RuntimeDaemonDescriptor;
  readonly token: string;
  close(): Promise<void>;
}
