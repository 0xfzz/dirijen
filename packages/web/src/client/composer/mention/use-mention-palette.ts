import type { PromptReference } from '@dirijen/web-sdk';
import { sleep } from '@dirijen/web-sdk';
import { describeError } from '@dirijen/web-sdk/client';
import { useAsyncResource } from '@dirijen/web-sdk/client/hooks';
import { type KeyboardEvent as ReactKeyboardEvent, useCallback, useMemo, useState } from 'react';
import type { CompletionMatch } from '../completion-providers.tsx';
import {
  BUILTIN_MENTION_SOURCES,
  type MentionItem,
  type MentionMatch,
  type MentionSourceContext,
  type MentionSourceSpec,
  recallReferenceForSessionItem,
} from '../mention-sources.ts';
import { createCallSessionSearch } from '../session-mention-provider.tsx';
import { directoryMentionToken, findMentionPaletteMatch, replaceMentionRange } from './grammar.ts';
import type {
  MentionPaletteEntry,
  MentionPaletteError,
  MentionPaletteGroup,
  MentionPalettePluginSource,
  MentionPaletteResourceData,
  MentionPaletteState,
  UseMentionPaletteOptions,
} from './types.ts';

interface PaletteEntryInternal extends MentionPaletteEntry {
  readonly makeReference?: (() => PromptReference | null) | undefined;
  readonly recallReference?: (() => PromptReference | null) | undefined;
}

const EMPTY_MENTION_GROUPS: readonly MentionPaletteGroup[] = [];
const EMPTY_MENTION_ERRORS: readonly MentionPaletteError[] = [];
const EMPTY_PALETTE_RESOURCE: MentionPaletteResourceData = {
  groups: EMPTY_MENTION_GROUPS,
  errors: EMPTY_MENTION_ERRORS,
};

export function useMentionPalette(options: UseMentionPaletteOptions): MentionPaletteState {
  const {
    text,
    cursorPos,
    client,
    session,
    disabled = false,
    pluginSources = [],
    references,
    onApply,
    onRegisterReference,
  } = options;
  const [dismissed, setDismissed] = useState(false);
  const [activeKey, setActiveKeyState] = useState<string | null>(null);

  const match = useMemo(() => {
    if (disabled) return null;
    return findMentionPaletteMatch(text, cursorPos, references);
  }, [cursorPos, disabled, references, text]);

  const search = useMemo(() => createCallSessionSearch(client.call), [client.call]);

  const sources = useMemo(() => {
    const sourceContext: MentionSourceContext | null =
      session === undefined
        ? null
        : {
            client,
            session,
            search,
          };
    if (sourceContext === null) {
      return { sourceContext: null, specs: [] as MentionSourceSpec[] };
    }
    return { sourceContext, specs: [...BUILTIN_MENTION_SOURCES] };
  }, [client, search, session]);

  const resource = useAsyncResource<MentionPaletteResourceData>({
    enabled: match !== null && !dismissed,
    deps: [match, dismissed, pluginSources, sources, text, cursorPos],
    initialData: EMPTY_PALETTE_RESOURCE,
    onSuccess: (result) => {
      setActiveKeyState((previous) => {
        const all = result.groups.flatMap((group) => group.entries);
        if (previous !== null && all.some((entry) => entry.key === previous && !entry.disabled)) {
          return previous;
        }
        return all.find((entry) => !entry.disabled)?.key ?? null;
      });
    },
    formatError: (caught) => describeError(caught),
    load: async ({ signal }) => {
      if (match === null) return EMPTY_PALETTE_RESOURCE;
      const { sourceContext, specs } = sources;
      const matchingSpecs = sourceContext === null ? [] : specs.filter((spec) => spec.match(match));
      const matchingPlugins: Array<{
        source: MentionPalettePluginSource;
        match: CompletionMatch;
      }> = [];
      for (const source of pluginSources) {
        const pluginMatch = source.provider.match(text, cursorPos);
        if (pluginMatch !== null) matchingPlugins.push({ source, match: pluginMatch });
      }
      if (matchingSpecs.length === 0 && matchingPlugins.length === 0) {
        return EMPTY_PALETTE_RESOURCE;
      }

      const debounceMs = match.prefix === 'plain' && match.term !== '' ? 75 : 0;
      if (debounceMs > 0) await sleep(debounceMs, signal);
      if (signal.aborted) return EMPTY_PALETTE_RESOURCE;

      const nextGroups: MentionPaletteGroup[] = [];
      const nextErrors: MentionPaletteError[] = [];
      const results = await Promise.allSettled(
        matchingSpecs.map(async (spec) => {
          const items = await spec.load(match, sourceContext as MentionSourceContext, signal);
          if (signal.aborted) {
            return { spec, items, entries: [] as PaletteEntryInternal[] } as const;
          }
          const entries: PaletteEntryInternal[] = [];
          items.forEach((item, index) => {
            const reference = itemDisabled(item) ? null : spec.itemToReference(item, match);
            entries.push({
              key: `${spec.id}:${entryKeyOf(item, index)}`,
              sourceId: spec.id,
              group: spec.group,
              hint: spec.hint,
              ...(spec.footerHint !== undefined ? { footerHint: spec.footerHint } : {}),
              item,
              disabled: itemDisabled(item),
              ...(itemDisabled(item) ? { reason: itemReason(item) } : {}),
              reference,
              ...(reference !== null ? { makeReference: () => spec.itemToReference(item, match) } : {}),
              ...(item.kind === 'agent-session'
                ? { recallReference: () => recallReferenceForSessionItem(item) }
                : {}),
            });
          });
          return { spec, items, entries } as const;
        }),
      );
      if (signal.aborted) return EMPTY_PALETTE_RESOURCE;

      // Built-in groups in source order, including empty groups with their
      // group metadata so the palette can show the catalog setup card.
      const entriesBySource = new Map<string, readonly PaletteEntryInternal[]>();
      results.forEach((result, index) => {
        const spec = matchingSpecs[index];
        if (spec === undefined) return;
        if (result.status === 'fulfilled') {
          entriesBySource.set(spec.id, result.value.entries);
        } else {
          entriesBySource.set(spec.id, []);
          const message = describeError(result.reason);
          nextErrors.push({ sourceId: spec.id, message });
        }
      });
      for (const spec of matchingSpecs) {
        const entries = entriesBySource.get(spec.id) ?? ([] as readonly PaletteEntryInternal[]);
        if (entries.length === 0) continue;
        nextGroups.push({
          id: spec.id,
          label: spec.group,
          hint: spec.hint,
          ...(spec.footerHint !== undefined ? { footerHint: spec.footerHint } : {}),
          entries,
        });
      }

      // Plugin completion providers matching the same @ trigger become their
      // own groups after built-ins.
      const pluginResults = await Promise.allSettled(
        matchingPlugins.map(async ({ source, match: pluginMatch }) => {
          let items: readonly unknown[];
          try {
            items = await source.provider.loadItems(pluginMatch, signal);
          } catch {
            items = [];
          }
          const entries: PaletteEntryInternal[] = items.map((raw, index) => ({
            key: `${source.id}:${source.provider.keyOf(raw)}:${index}`,
            sourceId: source.id,
            group: source.label,
            hint: source.provider.label,
            item: { kind: 'plugin', providerId: source.id, item: raw },
            disabled: false,
            reference: null,
            plugin: { sourceId: source.id, provider: source.provider, match: pluginMatch, raw },
          }));
          return { source, entries };
        }),
      );
      if (signal.aborted) return EMPTY_PALETTE_RESOURCE;
      for (const result of pluginResults) {
        if (result.status !== 'fulfilled' || result.value.entries.length === 0) continue;
        nextGroups.push({
          id: result.value.source.id,
          label: result.value.source.label,
          hint: result.value.source.provider.label,
          entries: result.value.entries,
        });
      }

      return { groups: nextGroups, errors: nextErrors };
    },
  });
  const groups = resource.data?.groups ?? EMPTY_MENTION_GROUPS;
  const errors = resource.data?.errors ?? EMPTY_MENTION_ERRORS;
  const loading = resource.loading;

  const entries = useMemo(() => groups.flatMap((group) => group.entries), [groups]);

  const setActiveKey = useCallback((key: string): void => {
    setActiveKeyState(key);
  }, []);

  const registerAndApply = useCallback(
    (reference: PromptReference, activeMatch: MentionMatch): boolean => {
      const effective = onRegisterReference?.(reference) ?? reference;
      const applied = replaceMentionRange(text, activeMatch.start, activeMatch.end, effective.token);
      onApply(applied.text, applied.caret);
      return true;
    },
    [onApply, onRegisterReference, text],
  );

  const accept = useCallback(
    (entry: MentionPaletteEntry, mode: 'default' | 'recall' = 'default'): void => {
      if (match === null || entry.disabled) return;
      const internal = entry as PaletteEntryInternal;
      if (entry.plugin !== undefined) {
        const applied = entry.plugin.provider.apply(entry.plugin.raw, entry.plugin.match, text);
        entry.plugin.provider.onAccept?.(entry.plugin.raw, entry.plugin.match);
        setDismissed(true);
        onApply(applied.text, applied.caret);
        return;
      }
      const reference =
        mode === 'recall' && internal.recallReference !== undefined
          ? internal.recallReference()
          : (internal.makeReference?.() ?? entry.reference);
      if (reference === null || reference === undefined) return;
      setDismissed(true);
      registerAndApply(reference, match);
    },
    [match, onApply, registerAndApply, text],
  );

  const drillIntoDirectory = useCallback(
    (entry: MentionPaletteEntry): void => {
      if (match === null) return;
      const item = entry.item;
      if (item.kind !== 'file' || item.file.kind !== 'directory') return;
      const token = directoryMentionToken(item.file.mentionPath);
      const applied = replaceMentionRange(text, match.start, match.end, token, {
        trailingSpace: false,
      });
      onApply(applied.text, applied.caret);
    },
    [match, onApply, text],
  );

  const moveActive = useCallback(
    (delta: -1 | 1): void => {
      const enabled = entries.filter((entry) => !entry.disabled);
      if (enabled.length === 0) return;
      const currentIndex = enabled.findIndex((entry) => entry.key === activeKey);
      const nextIndex =
        currentIndex < 0
          ? delta > 0
            ? 0
            : enabled.length - 1
          : (currentIndex + delta + enabled.length) % enabled.length;
      const next = enabled[nextIndex];
      if (next !== undefined) setActiveKeyState(next.key);
    },
    [activeKey, entries],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>): boolean => {
      if (match === null || dismissed) return false;
      const enabled = entries.filter((entry) => !entry.disabled);
      if (event.key === 'ArrowDown' && enabled.length > 0) {
        event.preventDefault();
        moveActive(1);
        return true;
      }
      if (event.key === 'ArrowUp' && enabled.length > 0) {
        event.preventDefault();
        moveActive(-1);
        return true;
      }
      if (enabled.length > 0 && (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey))) {
        event.preventDefault();
        const active = enabled.find((entry) => entry.key === activeKey) ?? enabled[0];
        if (active !== undefined) {
          accept(active, event.altKey && active.item.kind === 'agent-session' ? 'recall' : 'default');
        }
        return true;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setDismissed(true);
        return true;
      }
      return false;
    },
    [accept, activeKey, dismissed, entries, match, moveActive],
  );

  const open = match !== null && !dismissed;
  const query = match?.term ?? '';

  return {
    open,
    loading,
    groups,
    entries,
    activeKey,
    errors,
    match,
    query,
    setActiveKey,
    accept,
    drillIntoDirectory,
    retry: resource.retry,
    dismiss: () => setDismissed(true),
    reset: () => {
      setDismissed(false);
      setActiveKeyState(null);
    },
    handleKeyDown,
  };
}

function itemDisabled(item: MentionItem): boolean {
  if (item.kind === 'agent-profile' || item.kind === 'agent-session') return item.disabled;
  return false;
}

function itemReason(item: MentionItem): string | undefined {
  if (item.kind === 'agent-profile' || item.kind === 'agent-session') return item.reason;
  return undefined;
}

function entryKeyOf(item: MentionItem, index: number): string {
  switch (item.kind) {
    case 'agent-profile':
      return item.profile.id;
    case 'agent-session':
      return `${item.session.id}:${index}`;
    case 'file':
      return `${item.file.fullPath}:${index}`;
    case 'recall-session':
      return `${item.hit.sessionId}:${index}`;
    case 'plugin':
      return `${item.providerId}:${index}`;
  }
}
