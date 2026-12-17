import type { AdapterInfo, AdapterNativeResponse, Session } from '@dirijen/web-sdk';
import type { AdapterApi, SessionApi, WireClient } from '@dirijen/web-sdk/client';
import {
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogHeader,
  DialogTitle,
  Overridable,
  SearchInput,
} from '@dirijen/web-sdk/ui';
import { formatRelativeTime, shortPath } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { useEffect, useState } from 'react';
import { HarnessGlyph } from '../lib/harness-meta.tsx';
import { sessionKnownTitle } from '../sidebar/session-title.ts';
import {
  buildSessionPromptReference,
  type SessionPromptReference,
  type SessionSearchHit,
  sessionToSessionSearchHit,
} from './completion-logic.ts';
import { createCallSessionSearch } from './session-mention-provider.tsx';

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
  const [baseHits, setBaseHits] = useState<SessionSearchHit[]>([]);
  const [searchHits, setSearchHits] = useState<SessionSearchHit[] | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSearchHits(null);
    let live = true;
    setLoading(true);

    const loadAll = async (): Promise<void> => {
      const dirijenSessions = (await client.sessions?.().catch(() => [] as Session[])) ?? [];
      const sorted = [...dirijenSessions].sort((a, b) => b.updatedAt - a.updatedAt);
      const dirijenHits = sorted.map((s) => sessionToSessionSearchHit(s, sessionKnownTitle(s)));
      if (live) {
        setBaseHits(dirijenHits);
        setLoading(false);
      }

      const importedKeys = new Set<string>();
      for (const s of sorted) {
        if (s.nativeId) importedKeys.add(`${s.adapterId}\0${s.nativeId}`);
      }

      const adapters = (await client.adapters?.().catch(() => [] as AdapterInfo[])) ?? [];
      const importable = adapters.filter(
        (info) => info.session?.importable === true && info.capabilities?.resume === true,
      );
      if (importable.length === 0 || typeof client.adapterNative !== 'function') return;

      const nativeResults = await Promise.all(
        importable.map(async (info) => {
          const items =
            (await client.adapterNative?.(info.id).catch(() => [] as AdapterNativeResponse)) ?? [];
          return items
            .filter((item) => !importedKeys.has(`${info.id}\0${item.nativeId}`))
            .map((item) => nativeToHit(info.id, item));
        }),
      );
      if (!live) return;
      const merged = [...dirijenHits, ...nativeResults.flat()].sort(
        (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
      );
      setBaseHits(merged);
    };

    void loadAll();
    return () => {
      live = false;
    };
  }, [client, open]);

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

  return (
    <div className="space-y-2.5">
      <SearchInput
        value={query}
        onValueChange={setQuery}
        placeholder="Search sessions across harnesses…"
        aria-label="Search sessions to mention"
        clearLabel="Clear session search"
        className="h-8 text-ui-xs"
      />

      <div className="max-h-72 overflow-y-auto rounded-lg border border-border/60 bg-background/60">
        {loading && displayedHits.length === 0 ? (
          <div className="px-3 py-4 text-center text-ui-xs text-muted-foreground">Loading sessions…</div>
        ) : displayedHits.length === 0 ? (
          <div className="px-3 py-4 text-center text-ui-xs text-muted-foreground">
            No matching sessions found.
          </div>
        ) : (
          <ul className="divide-y divide-border/40">
            {displayedHits.map((hit) => {
              const isNative = hit.sessionId.startsWith('native:');
              const label =
                hit.title?.trim() || (isNative ? hit.nativeId?.trim() : undefined) || hit.sessionId;
              const displayId = isNative ? (hit.nativeId ?? hit.sessionId) : hit.sessionId;
              const subDetail = hit.snippets?.[0]?.excerpt.trim() || (hit.cwd ? shortPath(hit.cwd, 3) : '');
              const age = formatRelativeTime(hit.updatedAt);
              const isActive = activeSession !== undefined && hit.sessionId === activeSession.id;
              return (
                <li key={hit.sessionId}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-ui="session-mention-option"
                    data-session-id={hit.sessionId}
                    onClick={() => {
                      const reference = buildSessionPromptReference(hit);
                      if (reference !== null) onSelect(reference);
                    }}
                    className={cn(
                      'h-auto w-full items-center justify-between gap-2 rounded-none px-2.5 py-2 text-left font-normal whitespace-normal hover:bg-accent/50',
                    )}
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <HarnessGlyph
                        adapterId={hit.adapterId}
                        size={15}
                        className="shrink-0 text-muted-foreground"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-ui-xs font-medium text-foreground">{label}</span>
                        <span className="block truncate font-mono text-ui-2xs text-muted-foreground">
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
                      {age !== '' ? <span className="text-ui-2xs text-muted-foreground">{age}</span> : null}
                    </span>
                  </Button>
                </li>
              );
            })}
          </ul>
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
        <Dialog open={open} onOpenChange={onOpenChange} aria-label="Mention session">
          <DialogHeader>
            <DialogTitle className="flex-1">Mention session</DialogTitle>
            <DialogClose label="Close mention session" onClick={() => onOpenChange(false)} />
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
