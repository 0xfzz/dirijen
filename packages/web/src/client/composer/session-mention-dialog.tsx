import type { AdapterInfo, AdapterNativeResponse, Session } from '@dirijen/web-sdk';
import type { AdapterApi, SessionApi, WireClient } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import { useAsyncResource } from '@dirijen/web-sdk/client/hooks';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogHeader,
  DialogTitle,
  ListFrame,
  Overridable,
  SearchInput,
} from '@dirijen/web-sdk/ui';
import { formatRelativeTime, shortPath } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useRef, useState } from 'react';
import { HarnessGlyph } from '../lib/harness-meta.tsx';
import { sessionKnownTitle } from '../sidebar/session-title.ts';
import {
  buildSessionPromptReference,
  type SessionPromptReference,
  type SessionSearchHit,
  sessionToSessionSearchHit,
} from './completion-logic.ts';
import { createCallSessionSearch } from './session-mention-provider.tsx';

const EMPTY_SESSION_HITS: SessionSearchHit[] = [];

export type SessionMentionDialogClient = {
  readonly call?: WireClient['call'] | undefined;
  readonly sessions?: SessionApi['sessions'] | undefined;
  readonly adapters?: AdapterApi['adapters'] | undefined;
  readonly adapterNative?: AdapterApi['adapterNative'] | undefined;
};

interface SessionMentionDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly client: SessionMentionDialogClient;
  readonly activeSession: Session | undefined;
  readonly onSelectSession: (reference: SessionPromptReference) => void;
}

type SessionSearchKeyAction = 'home' | 'end' | 'next' | 'prev' | 'select' | null;

function sessionSearchKeyAction(key: string, count: number): SessionSearchKeyAction {
  if (key === 'Enter') return 'select';
  if (count === 0) return null;
  if (key === 'Home') return 'home';
  if (key === 'End') return 'end';
  if (key === 'ArrowDown') return 'next';
  if (key === 'ArrowUp') return 'prev';
  return null;
}

function SessionMentionHitRow({
  hit,
  index,
  active,
  isActive,
  onActivate,
  onSelect,
}: {
  readonly hit: SessionSearchHit;
  readonly index: number;
  readonly active: boolean;
  readonly isActive: boolean;
  readonly onActivate: (index: number) => void;
  readonly onSelect: (reference: SessionPromptReference) => void;
}) {
  const isNative = hit.sessionId.startsWith('native:');
  const label = hit.title?.trim() || (isNative ? hit.nativeId?.trim() : undefined) || hit.sessionId;
  const displayId = isNative ? (hit.nativeId ?? hit.sessionId) : hit.sessionId;
  const subDetail = hit.snippets?.[0]?.excerpt.trim() || (hit.cwd ? shortPath(hit.cwd, 3) : '');
  const age = formatRelativeTime(hit.updatedAt);
  return (
    <div>
      <Button
        id={`session-mention-option-${hit.sessionId}`}
        type="button"
        variant="ghost"
        size="sm"
        role="option"
        aria-selected={active}
        data-active={active ? 'true' : undefined}
        data-ui="session-mention-option"
        data-session-id={hit.sessionId}
        onMouseMove={() => {
          if (!active) onActivate(index);
        }}
        onClick={() => {
          const reference = buildSessionPromptReference(hit);
          if (reference !== null) onSelect(reference);
        }}
        className={cn(
          'h-auto w-full items-center justify-between gap-2 rounded-none px-2.5 py-2 text-left font-normal whitespace-normal hover:bg-accent/50',
          active ? 'bg-accent/50' : '',
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <HarnessGlyph adapterId={hit.adapterId} size={15} className="shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-ui-xs font-medium text-foreground">{label}</span>
            <span className="block truncate type-identifier text-muted-foreground">
              {displayId}
              {subDetail !== '' ? ` · ${subDetail}` : ''}
            </span>
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-0.5">
          <span className="flex shrink-0 items-center gap-1">
            {isActive ? (
              <Badge variant="outline" size="sm" className="shrink-0 text-primary">
                Active
              </Badge>
            ) : null}
            {isNative ? (
              <Badge variant="outline" size="sm" className="shrink-0 text-muted-foreground">
                native
              </Badge>
            ) : null}
            {hit.adapterId !== '' ? (
              <Badge variant="outline" size="sm" className="shrink-0">
                {hit.adapterId}
              </Badge>
            ) : null}
          </span>
          {age !== '' ? <span className="text-ui-xs text-muted-foreground">{age}</span> : null}
        </span>
      </Button>
    </div>
  );
}

function nativeToHit(adapterId: string, item: AdapterNativeResponse[number]): SessionSearchHit {
  return {
    sessionId: `native:${adapterId}:${item.nativeId}`,
    adapterId,
    ...(item.title !== undefined && item.title.trim() !== '' ? { title: item.title.trim() } : {}),
    ...(item.cwd !== undefined ? { cwd: item.cwd } : {}),
    ...(item.updatedAt !== undefined ? { updatedAt: item.updatedAt } : {}),
    nativeId: item.nativeId,
    snippets: [
      {
        seq: 0,
        role: 'session',
        excerpt: `${adapterId} native session${item.cwd ? ` · ${shortPath(item.cwd, 3)}` : ''}`,
      },
    ],
  };
}

function filterLocalHits(hits: readonly SessionSearchHit[], query: string): SessionSearchHit[] {
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== '');
  if (terms.length === 0) return [...hits];
  return hits.filter((hit) => {
    const haystack = [hit.title ?? '', hit.sessionId, hit.nativeId ?? '', hit.adapterId, hit.cwd ?? '']
      .join(' ')
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

function SessionMentionPanel({
  client,
  activeSession,
  open,
  onSelect,
}: {
  readonly client: SessionMentionDialogClient;
  readonly activeSession: Session | undefined;
  readonly open: boolean;
  readonly onSelect: (reference: SessionPromptReference) => void;
}) {
  const [query, setQuery] = useState('');
  const [searchHits, setSearchHits] = useState<SessionSearchHit[] | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const resource = useAsyncResource<SessionSearchHit[]>({
    enabled: open,
    deps: [client],
    initialData: EMPTY_SESSION_HITS,
    onStart: () => {
      setQuery('');
      setSearchHits(null);
    },
    formatError: (err) => describeError(err, 'Could not load sessions.'),
    load: async ({ signal }) => {
      const dirijenSessions = (await client.sessions?.().catch(() => [] as Session[])) ?? [];
      if (signal.aborted) return EMPTY_SESSION_HITS;
      const sorted = [...dirijenSessions].sort((a, b) => b.updatedAt - a.updatedAt);
      const dirijenHits = sorted.map((s) => sessionToSessionSearchHit(s, sessionKnownTitle(s)));

      const importedKeys = new Set<string>();
      for (const s of sorted) {
        if (s.nativeId) importedKeys.add(`${s.adapterId}\0${s.nativeId}`);
      }

      const adapters = (await client.adapters?.().catch(() => [] as AdapterInfo[])) ?? [];
      if (signal.aborted) return EMPTY_SESSION_HITS;
      const importable = adapters.filter(
        (info) => info.session?.importable === true && info.capabilities?.resume === true,
      );
      if (importable.length === 0 || typeof client.adapterNative !== 'function') return dirijenHits;

      const nativeResults = await Promise.all(
        importable.map(async (info) => {
          const items =
            (await client.adapterNative?.(info.id).catch(() => [] as AdapterNativeResponse)) ?? [];
          return items
            .filter((item) => !importedKeys.has(`${info.id}\0${item.nativeId}`))
            .map((item) => nativeToHit(info.id, item));
        }),
      );
      if (signal.aborted) return EMPTY_SESSION_HITS;
      return [...dirijenHits, ...nativeResults.flat()].sort(
        (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
      );
    },
  });
  const baseHits = resource.data ?? EMPTY_SESSION_HITS;
  const loading = resource.loading;
  const error = resource.error;

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (trimmed === '') {
      setSearchHits(null);
      return;
    }
    if (typeof client.call !== 'function') {
      setSearchHits(filterLocalHits(baseHits, trimmed));
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      const search = createCallSessionSearch(client.call);
      void search(trimmed, { limit: 20 })
        .then((hits) => {
          if (!live) return;
          const local = filterLocalHits(baseHits, trimmed);
          const seen = new Set(hits.map((item) => item.sessionId));
          const merged = [...hits, ...local.filter((item) => !seen.has(item.sessionId))];
          setSearchHits(merged);
        })
        .catch(() => {
          if (live) setSearchHits(filterLocalHits(baseHits, trimmed));
        });
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [baseHits, client.call, open, query]);

  const displayedHits =
    query.trim() === '' ? baseHits : (searchHits ?? filterLocalHits(baseHits, query.trim()));

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset active option when the result set or query changes
  useEffect(() => {
    setActiveIndex(0);
  }, [displayedHits.length, query]);

  useEffect(() => {
    if (activeIndex >= displayedHits.length) setActiveIndex(Math.max(0, displayedHits.length - 1));
  }, [activeIndex, displayedHits.length]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll active option into view
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return;
    const count = displayedHits.length;
    const action = sessionSearchKeyAction(event.key, count);
    if (action === 'home') {
      event.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (action === 'end') {
      event.preventDefault();
      setActiveIndex(count - 1);
      return;
    }
    if (action === 'next') {
      event.preventDefault();
      setActiveIndex((prev) => Math.min(count - 1, prev + 1));
      return;
    }
    if (action === 'prev') {
      event.preventDefault();
      setActiveIndex((prev) => Math.max(0, prev - 1));
      return;
    }
    if (action === 'select') {
      const hit = displayedHits[activeIndex];
      const reference = hit === undefined ? null : buildSessionPromptReference(hit);
      if (reference !== null) {
        event.preventDefault();
        onSelect(reference);
      }
    }
  };

  return (
    <div className="space-y-2.5">
      <SearchInput
        autoFocus
        role="combobox"
        aria-expanded={open}
        value={query}
        onValueChange={setQuery}
        onKeyDown={handleSearchKeyDown}
        placeholder="Search sessions across harnesses…"
        aria-label="Search sessions to mention"
        aria-autocomplete="list"
        aria-controls="session-mention-listbox"
        aria-activedescendant={
          displayedHits[activeIndex] !== undefined
            ? `session-mention-option-${displayedHits[activeIndex].sessionId}`
            : undefined
        }
        clearLabel="Clear session search"
        className="h-8 text-ui-xs touch-or-compact:text-ui-xl"
      />

      <div
        ref={listRef}
        aria-live="polite"
        className="max-h-72 overflow-y-auto overscroll-contain rounded-lg border border-border bg-background/60"
      >
        {loading && displayedHits.length === 0 ? (
          <div className="px-3 py-4 text-center text-ui-xs text-muted-foreground">Loading sessions…</div>
        ) : error !== null ? (
          <Alert variant="destructive" className="py-2">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-ui-xs text-destructive">
              <span className="min-w-0 flex-1 break-words">{error}</span>
              <Button type="button" variant="outline" size="xs" onClick={resource.retry}>
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : displayedHits.length === 0 ? (
          <div className="px-3 py-4 text-center text-ui-xs text-muted-foreground">
            No matching sessions found.
          </div>
        ) : (
          <ListFrame
            variant="bare"
            id="session-mention-listbox"
            role="listbox"
            aria-label="Sessions to mention"
          >
            {displayedHits.map((hit, index) => (
              <SessionMentionHitRow
                key={hit.sessionId}
                hit={hit}
                index={index}
                active={index === activeIndex}
                isActive={activeSession !== undefined && hit.sessionId === activeSession.id}
                onActivate={setActiveIndex}
                onSelect={onSelect}
              />
            ))}
          </ListFrame>
        )}
      </div>
    </div>
  );
}

export function SessionMentionDialog({
  open,
  onOpenChange,
  client,
  activeSession,
  onSelectSession,
}: SessionMentionDialogProps) {
  return (
    <Overridable
      id="dialog.mentionSession"
      props={{ open, onOpenChange, client, activeSession, onSelectSession }}
      fallback={() => (
        <Dialog open={open} onOpenChange={onOpenChange} aria-label="Recall session">
          <DialogHeader>
            <DialogTitle className="flex-1">Recall session</DialogTitle>
            <DialogClose label="Close recall session" onClick={() => onOpenChange(false)} />
          </DialogHeader>
          <DialogBody>
            <SessionMentionPanel
              client={client}
              activeSession={activeSession}
              open={open}
              onSelect={(reference) => {
                onSelectSession(reference);
                onOpenChange(false);
              }}
            />
          </DialogBody>
        </Dialog>
      )}
    />
  );
}
