import { describeError, type PluginsApi } from '@dirijen/web-sdk/client';
import { useAsyncResource } from '@dirijen/web-sdk/client/hooks';
import type { PluginAgentToolPluginDto, PluginAutoMode } from '@dirijen/web-sdk/contracts';
import { useCallback, useState } from 'react';

/** The slice of the plugin API the Agent access panel needs. */
export type AgentAccessApi = Pick<PluginsApi, 'agentToolsPlugins' | 'setAgentMode'>;

export interface AgentAccessState {
  readonly plugins: readonly PluginAgentToolPluginDto[];
  readonly loading: boolean;
  /** Load failure, or the reason the host refused the last mode change (for example a taken job). */
  readonly error: string | null;
  /** Plugin whose mode is being saved. */
  readonly busyId: string | null;
  setMode(pluginId: string, mode: PluginAutoMode): Promise<void>;
  reload(): void;
}

/** Loads agent-tool plugins and saves their Auto mode; a refused change keeps the old mode and shows why. */
export function useAgentAccess(api: AgentAccessApi): AgentAccessState {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const resource = useAsyncResource<readonly PluginAgentToolPluginDto[]>({
    load: async () => (await api.agentToolsPlugins?.())?.plugins ?? [],
    deps: [api],
    initialData: [],
    formatError: (caught) => describeError(caught),
  });
  const { retry } = resource;

  const setMode = useCallback(
    async (pluginId: string, mode: PluginAutoMode): Promise<void> => {
      if (api.setAgentMode === undefined) return;
      setBusyId(pluginId);
      setRefusal(null);
      try {
        await api.setAgentMode(pluginId, mode);
        retry();
      } catch (caught) {
        setRefusal(describeError(caught));
      } finally {
        setBusyId(null);
      }
    },
    [api, retry],
  );

  return {
    plugins: resource.data ?? [],
    loading: resource.loading,
    error: refusal ?? resource.error,
    busyId,
    setMode,
    reload: retry,
  };
}
