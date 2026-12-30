/**
 * Public contracts for the kernel-side plugin manager facade.
 */

import type { RecipeRegistry } from '@dirijen/coordination';
import type { Dirijen } from '@dirijen/protocol';
import type {
  AgentToolRegistry,
  PluginHostPorts,
  PluginLifecycleManager,
  PluginScopedDb,
  PluginSnapshot,
  ServerHookPipeline,
  SqlDatabase,
} from '@dirijen/web-sdk/server';
import type { Hono, MiddlewareHandler } from 'hono';
import type { PluginAgentToolDispatcher } from '../../agent-tools/plugin-dispatch.ts';
import type { AuthService } from '../../auth.ts';
import type { ClientState } from '../../client-state.ts';
import type { CodeTrust } from '../../code-trust.ts';
import type { AdapterHarnessManager } from '../../harnesses/manager.ts';
import type { LogBuffer } from '../../log-buffer.ts';
import type { AgentSessionRegistry } from '../agent-session.ts';
import type { PluginAutoModeStore } from '../auto-modes.ts';
import type { PluginSource } from '../discovery.ts';
import type { PluginEventBus } from '../events.ts';

export interface PluginManagerOptions {
  readonly db: SqlDatabase;
  readonly dirijen: Dirijen;
  readonly clientState: ClientState;
  readonly auth: AuthService;
  readonly logBuffer: LogBuffer;
  readonly version: string;
  readonly startedAt: number;
  readonly cwd: string;
  readonly defaultAttentionTimeoutMs: number;
  readonly sources: readonly PluginSource[];
  /** Approval gate checked before a plugin is loaded; omit only when `sources` are pre-vetted. */
  readonly trust?: CodeTrust;
  /** `--safe-mode`: only plugins discovered from the trusted `builtin` source tier boot. */
  readonly safeMode?: boolean;
  /** Provider ids the harness registry contributes (informational for plugins). */
  readonly harnessProviders?: readonly { id: string }[];
  /**
   * The harness control plane. When present, a `harness:provider` plugin's
   * adapters register with core IMMEDIATELY and unregister when the plugin is
   * disabled, reloaded or uninstalled — no server restart.
   */
  readonly harnesses?: AdapterHarnessManager;
  /** Share one hook pipeline with the harness manager (defaults to a fresh one). */
  readonly hooks?: ServerHookPipeline;
  /** CLI/config priority overrides for conflict resolution. */
  readonly priorityOverrides?: ReadonlyMap<string, number>;
  /** Optional instance-scoped plugin event bus (defaults to a fresh bus). */
  readonly pluginEvents?: PluginEventBus;
  /** Tier-aware coordination recipe registry backing `ctx.recipes`. */
  readonly recipeRegistry?: RecipeRegistry;
  /** Maximum time a plugin `onLoad`/`onStart` hook may run before quarantine. */
  readonly pluginHookTimeoutMs?: number;
  /** Host-owned Auto mode per plugin; absent means every plugin needs a mention. */
  readonly autoModes?: PluginAutoModeStore;
  /**
   * Host port implementation for process/fs/net/env/clock/scheduler/IDs.
   * Defaults to the Node/Bun composition root; tests can inject fakes.
   */
  readonly hostPorts?: PluginHostPorts;
}

export interface PluginRouteMountStage {
  readonly pluginId: string;
  readonly path: string;
  readonly override: boolean;
  readonly app: Hono;
}

export interface PluginMiddlewareStage {
  readonly pluginId: string;
  readonly path: string;
  readonly middleware: MiddlewareHandler;
}

export interface PluginManager {
  readonly hooks: ServerHookPipeline;
  readonly manager: PluginLifecycleManager;
  readonly sources: readonly PluginSource[];
  readonly safeMode: boolean;
  readonly events: PluginEventBus;
  /** Host working directory used to resolve relative local plugin installs. */
  readonly cwd: string;
  /** Pure generation-stamped registry behind `ctx.agentTools`. */
  readonly agentTools: AgentToolRegistry;
  /** Host `plugin_guide` / `plugin_execute` dispatcher (safe to inject as bridge pluginDispatch). */
  readonly agentToolDispatcher: PluginAgentToolDispatcher;
  /** Plugin MCP/env contributions to agent sessions, composed after core entries. */
  readonly agentSessions: AgentSessionRegistry;
  scopedDb(pluginId: string): PluginScopedDb;
  /** Delete every plugin's `plugin_kv` rows scoped to `session:<sessionId>`; returns removed row count. */
  pruneSessionState(sessionId: string): number;
  list(): PluginSnapshot[];
  bootstrap(): PluginSnapshot[];
  /** Mount active `wire:override` plugin sub-apps ahead of host routes. */
  mountOverrideRoutes(app: Hono): void;
  /** Mount active non-override plugin sub-apps behind control-plane routes. */
  mountRoutes(app: Hono): void;
  /** Mount staged plugin middleware before host routes. */
  mountMiddleware(app: Hono): void;
}
