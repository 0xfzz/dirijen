/**
 * Grouped `@` mention palette built on the declarative mention-source registry.
 *
 * The built-in `@` palette is workspace files and folders only. Plugin
 * completion providers that match the same `@` query render as additional
 * groups after the built-ins. Accepting a row only edits the draft and
 * registers a reference — it never spawns or attaches.
 */

import { errorMessage } from '@dirijen/protocol';
import type { PromptReference, Session } from '@dirijen/web-sdk';
import { sleep } from '@dirijen/web-sdk';
import { useAsyncResource } from '@dirijen/web-sdk/client/hooks';
import { Badge, Button, Kbd, renderFileGlyph } from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { At, CaretRight, ChatCircle, FolderSimple, SpinnerGap } from '@phosphor-icons/react';
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { HarnessGlyph } from '../lib/harness-meta.tsx';
import type { CompletionMatch } from './completion-providers.tsx';
import {
  BUILTIN_MENTION_SOURCES,
  findMentionPaletteMatch,
  type MentionItem,
  type MentionMatch,
  type MentionSourceContext,
  type MentionSourceSpec,
  type MentionSourcesClient,
  recallReferenceForSessionItem,
} from './mention-sources.ts';
import { createCallSessionSearch } from './session-mention-provider.tsx';

export interface MentionPluginProvider {
  readonly id: string;
  readonly label: string;
  readonly keyOf: (item: unknown) => string;
  readonly match: (text: string, cursor: number) => CompletionMatch | null;
  readonly loadItems: (
    match: CompletionMatch,
    signal?: AbortSignal,
  ) => Promise<readonly unknown[]> | readonly unknown[];
  readonly apply: (
    item: unknown,
    match: CompletionMatch,
    text: string,
  ) => { readonly text: string; readonly caret: number };
  readonly renderItem: (item: unknown) => ReactNode;
  readonly onAccept?: (item: unknown, match: CompletionMatch) => void;
}

export interface MentionPalettePluginSource {
  readonly id: string;
  readonly label: string;
  readonly provider: MentionPluginProvider;
  readonly renderItem?: ((item: unknown) => ReactNode) | undefined;
}

export interface MentionPaletteEntry {
  readonly key: string;
  readonly sourceId: string;
  readonly group: string;
  readonly hint: string;
  readonly footerHint?: string | undefined;
  readonly item: MentionItem;
  readonly disabled: boolean;
  readonly reason?: string | undefined;
  readonly reference: PromptReference | null;
  readonly plugin?: {
    readonly sourceId: string;
    readonly provider: MentionPluginProvider;
    readonly match: CompletionMatch;
    readonly raw: unknown;
  };
}

export interface MentionPaletteGroup {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly footerHint?: string | undefined;
  readonly entries: readonly MentionPaletteEntry[];
}

interface MentionPaletteError {
  readonly sourceId: string;
  readonly message: string;
}

interface MentionPaletteResourceData {
  readonly groups: readonly MentionPaletteGroup[];
  readonly errors: readonly MentionPaletteError[];
}

const EMPTY_MENTION_GROUPS: readonly MentionPaletteGroup[] = [];
const EMPTY_MENTION_ERRORS: readonly MentionPaletteError[] = [];
const EMPTY_PALETTE_RESOURCE: MentionPaletteResourceData = {
  groups: EMPTY_MENTION_GROUPS,
  errors: EMPTY_MENTION_ERRORS,
};

export interface MentionPaletteState {
  readonly open: boolean;
  readonly loading: boolean;
  readonly groups: readonly MentionPaletteGroup[];
  readonly entries: readonly MentionPaletteEntry[];
  readonly activeKey: string | null;
  readonly errors: readonly MentionPaletteError[];
  readonly match: MentionMatch | null;
  readonly query: string;
  setActiveKey: (key: string) => void;
  accept: (entry: MentionPaletteEntry, mode?: 'default' | 'recall') => void;
  drillIntoDirectory: (entry: MentionPaletteEntry) => void;
  retry: () => void;
  dismiss: () => void;
  reset: () => void;
  handleKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => boolean;
}

interface PaletteEntryInternal extends MentionPaletteEntry {
  readonly makeReference?: (() => PromptReference | null) | undefined;
  readonly recallReference?: (() => PromptReference | null) | undefined;
}

function replaceRangeWithToken(
  text: string,
  start: number,
  end: number,
  token: string,
): { text: string; caret: number } {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const insertion = after === '' || !/^\s/.test(after) ? `${token} ` : token;
  return {
    text: `${before}${insertion}${after}`,
    caret: before.length + insertion.length,
  };
}

export function useMentionPalette(options: {
  readonly text: string;
  readonly cursorPos: number;
  readonly client: MentionSourcesClient;
  readonly session?: Session | undefined;
  readonly activeSession?: Session | undefined;
  readonly disabled?: boolean;
  readonly pluginSources?: readonly MentionPalettePluginSource[] | undefined;
  readonly onApply: (text: string, caret: number) => void;
  readonly onRegisterReference?: ((reference: PromptReference) => PromptReference) | undefined;
}): MentionPaletteState {
  const {
    text,
    cursorPos,
    client,
    session,
    activeSession,
    disabled = false,
    pluginSources = [],
    onApply,
    onRegisterReference,
  } = options;
  const [dismissed, setDismissed] = useState(false);
  const [activeKey, setActiveKeyState] = useState<string | null>(null);

  const match = useMemo(() => {
    if (disabled) return null;
    return findMentionPaletteMatch(text, cursorPos);
  }, [cursorPos, disabled, text]);

  const search = useMemo(() => createCallSessionSearch(client.call), [client.call]);

  const sources = useMemo(() => {
    const sourceContext: MentionSourceContext | null =
      activeSession === undefined && session === undefined
        ? null
        : {
            client,
            ...(session !== undefined ? { session } : {}),
            ...(activeSession !== undefined ? { activeSession } : {}),
            search,
          };
    if (sourceContext === null) {
      return { sourceContext: null, specs: [] as MentionSourceSpec[] };
    }
    return { sourceContext, specs: [...BUILTIN_MENTION_SOURCES] };
  }, [activeSession, client, search, session]);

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
    formatError: (caught) => errorMessage(caught),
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
          const message = errorMessage(result.reason);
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
      const applied = replaceRangeWithToken(text, activeMatch.start, activeMatch.end, effective.token);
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
      const directoryPath = item.file.mentionPath.replace(/[\\/]+$/, '');
      const token = `@${directoryPath}/`;
      const before = text.slice(0, match.start);
      const after = text.slice(match.end);
      onApply(`${before}${token}${after}`, before.length + token.length);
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

function MentionRow({ entry }: { readonly entry: MentionPaletteEntry }) {
  const item = entry.item;
  if (item.kind === 'agent-profile') {
    const profile = item.profile;
    return (
      <>
        <span className="flex min-w-0 items-center gap-2">
          <HarnessGlyph adapterId={profile.adapterId} size={14} />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="truncate text-ui-xs font-medium text-foreground">{profile.id}</span>
              <span className="shrink-0 font-mono text-ui-2xs text-muted-foreground">
                {profile.adapterId}:{profile.model ?? 'fixed'}
              </span>
            </span>
            <span className="block truncate text-ui-xs text-muted-foreground">
              {entry.disabled
                ? (entry.reason ?? profile.unavailableReason ?? 'Unavailable')
                : profile.goodFor}
            </span>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {profile.capabilities.slice(0, 2).map((cap) => (
            <Badge key={cap} variant="outline" size="sm" className="hidden @[420px]/thread:inline-flex">
              {cap}
            </Badge>
          ))}
          {profile.costTier === 'frontier' ? (
            <Badge variant="outline" size="sm">
              frontier
            </Badge>
          ) : null}
          {entry.disabled ? (
            <Badge variant="outline" size="sm">
              Unavailable
            </Badge>
          ) : null}
        </span>
      </>
    );
  }
  if (item.kind === 'agent-session') {
    const title = item.title;
    const age = item.session.updatedAt ?? 0;
    const folder = item.session.cwd ? item.session.cwd.split(/[\\/]/).filter(Boolean).pop() : undefined;
    return (
      <>
        <span className="flex min-w-0 items-center gap-2">
          <HarnessGlyph adapterId={item.session.adapterId} size={14} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-ui-xs font-medium text-foreground">{title}</span>
            <span className="block truncate text-ui-xs text-muted-foreground">
              {[folder, age > 0 ? formatRelativeTime(age) : undefined].filter(Boolean).join(' · ')}
            </span>
            {entry.disabled && entry.reason !== undefined ? (
              <span className="block text-ui-xs text-warning">{entry.reason}</span>
            ) : null}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {item.attached ? (
            <Badge variant="outline" size="sm">
              Attached
            </Badge>
          ) : null}
          {item.otherRun ? (
            <Badge variant="outline" size="sm" className="text-warning">
              Other run
            </Badge>
          ) : null}
          {item.current ? (
            <Badge variant="outline" size="sm" className="text-muted-foreground">
              Current chat
            </Badge>
          ) : null}
          <Badge variant="outline" size="sm">
            Attach
          </Badge>
        </span>
      </>
    );
  }
  if (item.kind === 'file') {
    const isDirectory = item.file.kind === 'directory';
    const relPath = item.file.relPath.replace(/[\\/]+$/, '');
    const parent = relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : '';
    const name = isDirectory ? `${item.file.name.replace(/[\\/]+$/, '')}/` : item.file.name;
    return (
      <span className="flex min-w-0 items-center gap-2">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border-subtle bg-muted/60 text-muted-foreground">
          {isDirectory ? (
            <FolderSimple size={14} className="text-primary/80" aria-hidden="true" />
          ) : (
            renderFileGlyph({ name: item.file.name }, 14)
          )}
        </span>
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="shrink-0 text-ui-xs font-medium text-foreground">{name}</span>
          {parent !== '' ? (
            <span className="min-w-0 truncate font-mono text-ui-2xs text-muted-foreground">{parent}</span>
          ) : null}
        </span>
      </span>
    );
  }
  if (item.kind === 'recall-session') {
    return (
      <span className="flex min-w-0 items-center gap-2">
        <ChatCircle size={14} className="shrink-0 text-info" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-ui-xs font-medium text-foreground">
            {item.hit.title ?? item.hit.sessionId}
          </span>
          <span className="block truncate font-mono text-ui-2xs text-muted-foreground">
            {item.hit.sessionId}
          </span>
        </span>
        <Badge variant="outline" size="sm">
          Recall
        </Badge>
      </span>
    );
  }
  return <span className="min-w-0 truncate text-ui-xs">{String(entry.key)}</span>;
}

export function MentionPalette({
  palette,
  pluginSources = [],
  maxHeightPx,
}: {
  readonly palette: MentionPaletteState;
  readonly pluginSources?: readonly MentionPalettePluginSource[] | undefined;
  readonly maxHeightPx?: number | undefined;
}) {
  const optionRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  useEffect(() => {
    if (!palette.open || palette.activeKey === null) return;
    optionRefs.current.get(palette.activeKey)?.scrollIntoView({ block: 'nearest' });
  }, [palette.open, palette.activeKey]);

  if (!palette.open) return null;
  const sourceById = new Map(pluginSources.map((source) => [source.id, source]));
  const ariaLabel = 'Workspace files';
  const maxHeightStyle = {
    '--mention-max-h':
      maxHeightPx !== undefined
        ? `${maxHeightPx}px`
        : 'min(22rem, calc(var(--app-viewport-height, 100dvh) - 9rem))',
  } as CSSProperties;

  return (
    <div
      id="composer-mention-listbox"
      role="listbox"
      aria-label={ariaLabel}
      data-query={palette.query}
      data-ui="composer-mention-palette"
      style={maxHeightStyle}
      className="mb-2 max-h-(--mention-max-h) overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-elev-3"
    >
      <div className="flex items-center justify-between gap-2 px-2 py-1 text-ui-xs font-medium text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <At size={12} aria-hidden="true" />
          <span>Files & folders</span>
        </span>
        {palette.loading ? (
          <SpinnerGap size={12} className="shrink-0 animate-spin" aria-hidden="true" />
        ) : (
          <span className="flex items-center gap-1 text-ui-2xs touch-or-compact:hidden">
            <Kbd>↑↓</Kbd>
            <Kbd>Enter</Kbd>
            <Kbd>Esc</Kbd>
          </span>
        )}
      </div>

      {palette.errors.map((error) => (
        <div
          key={error.sourceId}
          className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-ui-xs"
        >
          <span className="truncate text-destructive">{error.message}</span>
          <Button type="button" size="xs" variant="outline" onClick={palette.retry}>
            Retry
          </Button>
        </div>
      ))}

      {palette.groups.map((group) => {
        const groupLabelId = `mention-group-${group.id}`;
        return (
          // biome-ignore lint/a11y/useSemanticElements: role="group" is required inside role="listbox" instead of <fieldset>
          <div key={group.id} role="group" aria-labelledby={groupLabelId} className="mb-1 min-w-0 last:mb-0">
            <div
              id={groupLabelId}
              className="flex items-center justify-between gap-2 px-2 py-1 text-ui-xs font-medium text-muted-foreground"
            >
              <span className="truncate">
                {group.label}
                <span className="ml-1.5 font-normal text-muted-foreground/80">{group.hint}</span>
              </span>
              {group.footerHint !== undefined ? (
                <span className="shrink-0 font-normal text-muted-foreground/75">{group.footerHint}</span>
              ) : null}
            </div>
            {group.entries.map((entry) => {
              const selected = entry.key === palette.activeKey;
              const plugin = entry.plugin;
              const pluginSource = plugin === undefined ? undefined : sourceById.get(plugin.sourceId);
              const isDirectoryEntry = entry.item.kind === 'file' && entry.item.file.kind === 'directory';
              const rowContent =
                plugin !== undefined && pluginSource !== undefined ? (
                  pluginSource.renderItem !== undefined ? (
                    pluginSource.renderItem(plugin.raw)
                  ) : (
                    plugin.provider.renderItem(plugin.raw)
                  )
                ) : (
                  <MentionRow entry={entry} />
                );
              const rowButton = (
                <Button
                  key={isDirectoryEntry ? undefined : entry.key}
                  ref={(el) => {
                    if (el !== null) optionRefs.current.set(entry.key, el);
                    else optionRefs.current.delete(entry.key);
                  }}
                  id={`mention-opt-${entry.key}`}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={selected}
                  aria-disabled={entry.disabled || undefined}
                  variant="ghost"
                  size="sm"
                  disabled={entry.disabled}
                  onPointerDown={(event) => {
                    event.preventDefault();
                  }}
                  onMouseDown={(event) => {
                    event.preventDefault();
                  }}
                  onClick={() => palette.accept(entry)}
                  onMouseMove={() => {
                    if (!selected) palette.setActiveKey(entry.key);
                  }}
                  data-mention-kind={isDirectoryEntry ? 'directory' : entry.item.kind}
                  data-mention-source={entry.sourceId}
                  className={cn(
                    'h-auto w-full items-center justify-between gap-2.5 rounded-lg px-2 py-1.5 text-left font-normal',
                    selected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                    entry.disabled ? 'opacity-55' : '',
                    isDirectoryEntry ? 'min-w-0 flex-1 bg-transparent hover:bg-transparent' : '',
                  )}
                >
                  {rowContent}
                </Button>
              );
              if (!isDirectoryEntry) {
                return rowButton;
              }
              return (
                <div
                  key={entry.key}
                  className={cn(
                    'group/dir flex items-center gap-0.5 rounded-lg pr-1',
                    selected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                  )}
                >
                  {rowButton}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Browse ${entry.item.kind === 'file' ? entry.item.file.name : 'folder'} folder`}
                    title="Open folder in @ mentions"
                    disabled={entry.disabled}
                    onPointerDown={(event) => {
                      event.preventDefault();
                    }}
                    onMouseDown={(event) => {
                      event.preventDefault();
                    }}
                    onClick={() => palette.drillIntoDirectory(entry)}
                    className="size-6 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/dir:opacity-100 group-focus-within/dir:opacity-100 focus-visible:opacity-100 touch-or-compact:size-9 touch-or-compact:opacity-100 hover:text-foreground"
                  >
                    <CaretRight size={12} aria-hidden="true" />
                  </Button>
                </div>
              );
            })}
          </div>
        );
      })}

      {!palette.loading && palette.entries.length === 0 && palette.errors.length === 0 ? (
        <div className="flex items-center justify-between gap-2 px-2.5 py-2 text-ui-xs text-muted-foreground">
          <span>No matching files or folders.</span>
        </div>
      ) : null}
    </div>
  );
}
