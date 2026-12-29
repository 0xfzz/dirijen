import type { Session } from '@dirijen/web-sdk';
import { completionProviderExtensionPoint } from '@dirijen/web-sdk/client';
import { renderWithPluginSdk, useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import { PluginErrorBoundary } from '@dirijen/web-sdk/ui';
import { useMemo } from 'react';
import { createOwnedPluginCompletionProvider } from '../hooks/plugin-completion-owner.ts';

/** Plugin-provided completion providers rendered through their owning SDK. */
export function usePluginCompletions(session: Session | undefined) {
  const pluginCompletionContributions = useExtensionContributions(completionProviderExtensionPoint);
  const pluginEntries = useMemo(
    () =>
      pluginCompletionContributions.map((contribution) => ({
        contribution,
        provider: contribution.spec.createProvider({ session }),
      })),
    [pluginCompletionContributions, session],
  );
  const pluginPaletteSources = useMemo(
    () =>
      pluginEntries.map(({ contribution, provider }) => ({
        id: contribution.spec.id,
        label: provider.label,
        provider,
        renderItem: (item: unknown) => (
          <PluginErrorBoundary
            pluginId={contribution.pluginId}
            resetKey={`${contribution.pluginId}:${provider.id}`}
          >
            {renderWithPluginSdk(contribution.sdk, provider.renderItem(item))}
          </PluginErrorBoundary>
        ),
      })),
    [pluginEntries],
  );
  const customCompletionProvider = useMemo(
    () =>
      createOwnedPluginCompletionProvider(
        pluginEntries.map(({ contribution, provider }) => ({
          id: contribution.id,
          pluginId: contribution.pluginId,
          provider,
          renderItem: (item: unknown) => (
            <PluginErrorBoundary
              pluginId={contribution.pluginId}
              resetKey={`${contribution.pluginId}:${provider.id}`}
            >
              {renderWithPluginSdk(contribution.sdk, provider.renderItem(item))}
            </PluginErrorBoundary>
          ),
        })),
      ),
    [pluginEntries],
  );

  return {
    pluginPaletteSources,
    customCompletionProvider,
    hasPluginCompletions: pluginCompletionContributions.length > 0,
  };
}
