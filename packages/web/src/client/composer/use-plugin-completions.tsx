import type { Session } from '@dirijen/web-sdk';
import { completionProviderExtensionPoint } from '@dirijen/web-sdk/client';
import { renderWithPluginSdk, useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import { PluginErrorBoundary } from '@dirijen/web-sdk/ui';
import { useMemo } from 'react';
import type { CompletionProvider } from './completion-providers.tsx';

/**
 * Plugin-provided completion providers, translated into the palette sources
 * and the single custom provider consumed by the composer's autocomplete hook.
 */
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
  const customCompletionProvider = useMemo<CompletionProvider<unknown>>(() => {
    let activeIndex = 0;
    const findMatchOwner = (text: string, cursor: number) => {
      for (let index = 0; index < pluginEntries.length; index += 1) {
        const entry = pluginEntries[index];
        if (entry === undefined) continue;
        const matched = entry.provider.match(text, cursor);
        if (matched !== null) {
          activeIndex = index;
          return { ...entry, matched };
        }
      }
      return null;
    };
    const activeEntry = (): (typeof pluginEntries)[number] | undefined =>
      pluginEntries[activeIndex] ?? pluginEntries[0];
    return {
      id: pluginEntries[activeIndex]?.provider.id ?? 'plugin-completion',
      label: 'Suggestions',
      ariaLabel: 'Suggestions',
      shortcutHint: 'Tab · Enter',
      keyOf: (item) => {
        const entry = activeEntry();
        return entry ? `${entry.provider.id}:${entry.provider.keyOf(item)}` : String(item);
      },
      match: (text, cursor) => {
        if (pluginEntries.length === 0) return null;
        const owner = findMatchOwner(text, cursor);
        return owner?.matched ?? null;
      },
      loadItems: (match, signal) => activeEntry()?.provider.loadItems(match, signal) ?? [],
      emptyMessage: (loading) => activeEntry()?.provider.emptyMessage(loading) ?? '',
      ...(pluginEntries.some((entry) => entry.provider.shouldAcceptTabOrEnter !== undefined)
        ? {
            shouldAcceptTabOrEnter: (item: unknown, text: string) =>
              activeEntry()?.provider.shouldAcceptTabOrEnter?.(item, text) ?? true,
          }
        : {}),
      apply: (item, match, text) =>
        activeEntry()?.provider.apply(item, match, text) ?? { text, caret: match.end },
      renderItem: (item) => {
        const entry = activeEntry();
        if (!entry) return null;
        return (
          <PluginErrorBoundary
            pluginId={entry.contribution.pluginId}
            resetKey={`${entry.contribution.pluginId}:${entry.provider.id}`}
          >
            {renderWithPluginSdk(entry.contribution.sdk, entry.provider.renderItem(item))}
          </PluginErrorBoundary>
        );
      },
    };
  }, [pluginEntries]);

  return {
    pluginPaletteSources,
    customCompletionProvider,
    hasPluginCompletions: pluginCompletionContributions.length > 0,
  };
}
