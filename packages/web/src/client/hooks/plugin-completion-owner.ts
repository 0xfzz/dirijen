import type { InputCompletionMatch, InputCompletionProvider } from '@dirijen/web-sdk/client';
import type { ReactNode } from 'react';

export interface PluginCompletionSource {
  readonly id: string;
  readonly pluginId: string;
  readonly provider: InputCompletionProvider<unknown>;
  readonly renderItem: (item: unknown) => ReactNode;
}

export interface OwnedPluginCompletionItem {
  readonly pluginId: string;
  readonly sourceId: string;
  readonly generation: number;
  readonly item: unknown;
}

interface MatchOwner {
  readonly source: PluginCompletionSource;
  readonly generation: number;
}

/** Bind every completion item to its owning plugin and exact match generation. */
export function createOwnedPluginCompletionProvider(
  sources: readonly PluginCompletionSource[],
): InputCompletionProvider<OwnedPluginCompletionItem> {
  const matchOwners = new WeakMap<InputCompletionMatch, MatchOwner>();
  const latestGenerations = new Map<string, number>();
  let activeSource: PluginCompletionSource | undefined;
  let activeGeneration = 0;
  let nextGeneration = 0;

  const sourceFor = (
    item: OwnedPluginCompletionItem,
    currentOnly: boolean,
  ): PluginCompletionSource | undefined => {
    if (
      currentOnly &&
      (activeGeneration !== item.generation || latestGenerations.get(item.sourceId) !== item.generation)
    ) {
      return undefined;
    }
    return sources.find((source) => source.pluginId === item.pluginId && source.id === item.sourceId);
  };
  const acceptOwner = (
    item: OwnedPluginCompletionItem,
    match: InputCompletionMatch,
  ): MatchOwner | undefined => {
    const owner = matchOwners.get(match);
    if (
      owner === undefined ||
      owner.source.id !== item.sourceId ||
      owner.generation !== item.generation ||
      activeGeneration !== item.generation ||
      latestGenerations.get(item.sourceId) !== item.generation
    ) {
      return undefined;
    }
    return owner;
  };

  return {
    id: 'plugin-completion',
    label: 'Suggestions',
    ariaLabel: 'Suggestions',
    shortcutHint: 'Tab · Enter',
    keyOf: (owned) => {
      const source = sourceFor(owned, false);
      return `${owned.pluginId}:${owned.sourceId}:${owned.generation}:${source?.provider.keyOf(owned.item) ?? String(owned.item)}`;
    },
    match: (text, cursor) => {
      nextGeneration += 1;
      activeGeneration = nextGeneration;
      for (const source of sources) {
        const matched = source.provider.match(text, cursor);
        if (matched === null) continue;
        activeSource = source;
        latestGenerations.set(source.id, activeGeneration);
        matchOwners.set(matched, { source, generation: activeGeneration });
        return matched;
      }
      activeSource = undefined;
      return null;
    },
    loadItems: (match, signal) => {
      const owner = matchOwners.get(match);
      if (owner === undefined) return [];
      const wrap = (items: readonly unknown[]): OwnedPluginCompletionItem[] =>
        items.map((item) => ({
          pluginId: owner.source.pluginId,
          sourceId: owner.source.id,
          generation: owner.generation,
          item,
        }));
      const result = owner.source.provider.loadItems(match, signal);
      return result instanceof Promise ? result.then(wrap) : wrap(result);
    },
    emptyMessage: (loading) => activeSource?.provider.emptyMessage(loading) ?? '',
    ...(sources.some((source) => source.provider.shouldAcceptTabOrEnter !== undefined)
      ? {
          shouldAcceptTabOrEnter: (owned: OwnedPluginCompletionItem, text: string) =>
            sourceFor(owned, true)?.provider.shouldAcceptTabOrEnter?.(owned.item, text) ?? false,
        }
      : {}),
    apply: (owned, match, text) => {
      const owner = acceptOwner(owned, match);
      return owner === undefined
        ? { text, caret: match.end }
        : owner.source.provider.apply(owned.item, match, text);
    },
    renderItem: (owned) => sourceFor(owned, false)?.renderItem(owned.item) ?? null,
  };
}
