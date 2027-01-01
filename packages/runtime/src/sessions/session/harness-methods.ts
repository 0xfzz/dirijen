/**
 * Adapter-facing session facade methods (commands, MCP, integrations, native history).
 */
import {
  type AgentAdapter,
  type Command,
  DirijenError,
  type IntegrationInspectOptions,
  type IntegrationInstallOptions,
  type IntegrationStatus,
  type McpServerStatus,
  type NativeHistoryPage,
  type NativeSessionInfo,
  type Session,
} from '@dirijen/protocol';
import type { Registry } from '../../registry.ts';
import { finalizeMessageToolCalls } from '../../transcript.ts';
import { withCompactCommand } from './commands.ts';
import { withoutInjectedContext } from './injected-context.ts';

export interface AdapterFacadeDeps {
  readonly registry: Registry;
  readonly resolve: (id: string) => { session: Session; adapter: AgentAdapter };
  readonly env?: Record<string, string>;
}

export interface AdapterFacade {
  adapterCommands(adapterId: string, opts?: { readonly cwd?: string }): Promise<Command[]>;
  adapterMcpServers(adapterId: string, opts?: { readonly cwd?: string }): Promise<McpServerStatus[]>;
  inspectIntegrations(adapterId: string, opts: IntegrationInspectOptions): Promise<IntegrationStatus[]>;
  installIntegration(adapterId: string, opts: IntegrationInstallOptions): Promise<IntegrationStatus>;
  nativeHistory(
    id: string,
    opts?: { readonly cursor?: string; readonly limit?: number },
  ): Promise<NativeHistoryPage>;
  listNative(adapterId: string, opts?: { readonly cwd?: string }): Promise<NativeSessionInfo[]>;
}

export function createAdapterFacade(deps: AdapterFacadeDeps): AdapterFacade {
  const { registry, resolve, env: baseEnv } = deps;
  return {
    async adapterCommands(adapterId: string, cmdOpts: { readonly cwd?: string } = {}) {
      const adapter = registry.get(adapterId);
      const listed = await adapter.listCommands?.({
        ...(cmdOpts.cwd !== undefined ? { cwd: cmdOpts.cwd } : {}),
        ...(baseEnv !== undefined ? { env: baseEnv } : {}),
      });
      return withCompactCommand(listed ?? [], adapter.capabilities.compact);
    },

    async adapterMcpServers(adapterId: string, mcpOpts: { readonly cwd?: string } = {}) {
      const adapter = registry.get(adapterId);
      if (!adapter.listMcpServers) return [];
      return adapter.listMcpServers({
        ...(mcpOpts.cwd !== undefined ? { cwd: mcpOpts.cwd } : {}),
        ...(baseEnv !== undefined ? { env: baseEnv } : {}),
      });
    },

    async inspectIntegrations(adapterId: string, inspectOpts: IntegrationInspectOptions) {
      const adapter = registry.get(adapterId);
      if (!adapter.inspectIntegrations) {
        return inspectOpts.targets.map((target) => ({
          id: target.id,
          kind: target.kind,
          installed: false,
          supported: false,
          detail: 'This harness does not support integration inspection.',
        }));
      }
      const env: Record<string, string> = { ...(baseEnv ?? {}), ...(inspectOpts.env ?? {}) };
      return adapter.inspectIntegrations({
        targets: inspectOpts.targets,
        ...(inspectOpts.cwd !== undefined ? { cwd: inspectOpts.cwd } : {}),
        ...(Object.keys(env).length > 0 ? { env } : {}),
      });
    },

    async installIntegration(adapterId: string, installOpts: IntegrationInstallOptions) {
      const adapter = registry.get(adapterId);
      if (!adapter.installIntegration) {
        throw new DirijenError(
          'INVALID_STATE',
          `adapter '${adapterId}' cannot install integrations`,
          'This harness does not support installing host integrations.',
        );
      }
      const env: Record<string, string> = { ...(baseEnv ?? {}), ...(installOpts.env ?? {}) };
      return adapter.installIntegration({
        target: installOpts.target,
        ...(installOpts.cwd !== undefined ? { cwd: installOpts.cwd } : {}),
        ...(Object.keys(env).length > 0 ? { env } : {}),
      });
    },

    async nativeHistory(id: string, pageOpts: { readonly cursor?: string; readonly limit?: number } = {}) {
      const { session, adapter } = resolve(id);
      if (!adapter.readNativeHistory) {
        throw new DirijenError(
          'INVALID_STATE',
          `adapter '${adapter.id}' cannot read its own history`,
          'session.history is false for this harness.',
        );
      }
      if (!session.nativeId) return { messages: [] };
      const page = await adapter.readNativeHistory({
        nativeId: session.nativeId,
        cwd: session.cwd,
        ...(pageOpts.cursor === undefined ? {} : { cursor: pageOpts.cursor }),
        ...(pageOpts.limit === undefined ? {} : { limit: pageOpts.limit }),
        ...(baseEnv !== undefined ? { env: baseEnv } : {}),
      });
      return {
        ...page,
        messages: page.messages.map((message) => {
          const finalized = finalizeMessageToolCalls(withoutInjectedContext(message));
          const normalize = adapter.normalizeToolBlock;
          if (!normalize) return finalized;
          let changed = false;
          const blocks = finalized.blocks.map((block) => {
            if (block.type !== 'tool_call') return block;
            const nextActivity = normalize(block);
            if (nextActivity === undefined) return block;
            changed = true;
            return { ...block, activity: nextActivity };
          });
          return changed ? { ...finalized, blocks } : finalized;
        }),
      };
    },

    async listNative(adapterId: string, listOpts: { readonly cwd?: string } = {}) {
      const adapter = registry.get(adapterId);
      if (!adapter.listNativeSessions) {
        throw new DirijenError(
          'INVALID_STATE',
          `adapter '${adapterId}' cannot list its sessions`,
          'session.importable is false for this harness.',
        );
      }
      return adapter.listNativeSessions({
        ...(listOpts.cwd !== undefined ? { cwd: listOpts.cwd } : {}),
        ...(baseEnv !== undefined ? { env: baseEnv } : {}),
      });
    },
  };
}
