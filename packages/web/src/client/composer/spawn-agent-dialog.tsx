import type { CatalogProfileDto, PromptReference } from '@dirijen/web-sdk';
import type { CoordinationApi } from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Overridable,
  SearchInput,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Robot } from '@phosphor-icons/react';
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { HarnessGlyph } from '../lib/harness-meta.tsx';
import { buildAgentProfileReference } from './mention-sources.ts';

export type SpawnAgentDialogClient = {
  readonly coordinationCatalog?: CoordinationApi['coordinationCatalog'] | undefined;
};

export interface SpawnAgentDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly client: SpawnAgentDialogClient;
  readonly cwd?: string | undefined;
  readonly onAddReference: (reference: PromptReference) => void;
  readonly onOpenCatalog?: (() => void) | undefined;
}

/** Pure text filter used by the spawn picker and its tests. */
export function filterCatalogProfileEntries(
  entries: readonly CatalogProfileDto[],
  query: string,
): CatalogProfileDto[] {
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== '');
  if (terms.length === 0) return [...entries];
  return entries.filter((profile) => {
    const haystack = [
      profile.id,
      profile.title,
      profile.adapterId,
      profile.model ?? '',
      profile.goodFor,
      profile.avoidFor ?? '',
      ...profile.capabilities,
    ]
      .join(' ')
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

function SpawnAgentPanel({
  client,
  cwd,
  open,
  onOpenCatalog,
  onAddReference,
  onSelectDone,
}: {
  readonly client: SpawnAgentDialogClient;
  readonly cwd?: string | undefined;
  readonly open: boolean;
  readonly onOpenCatalog?: (() => void) | undefined;
  readonly onAddReference: (reference: PromptReference) => void;
  readonly onSelectDone: () => void;
}) {
  const [entries, setEntries] = useState<readonly CatalogProfileDto[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [retryNonce, setRetryNonce] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: retryNonce forces a refetch
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setError(null);
    setActiveIndex(0);
    const catalog = client.coordinationCatalog;
    if (catalog === undefined) {
      setEntries([]);
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    void catalog(cwd !== undefined && cwd.trim() !== '' ? { cwd } : undefined)
      .then((res) => {
        if (!live) return;
        setEntries(res.entries ?? []);
      })
      .catch((caught: unknown) => {
        if (live) setError(caught instanceof Error ? caught.message : 'Could not load the Agent Catalog.');
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [client, cwd, open, retryNonce]);

  const displayed = useMemo(() => filterCatalogProfileEntries(entries, query), [entries, query]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset active option when results change
  useEffect(() => {
    setActiveIndex(0);
  }, [displayed.length, query]);

  useEffect(() => {
    if (activeIndex >= displayed.length) setActiveIndex(Math.max(0, displayed.length - 1));
  }, [activeIndex, displayed.length]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll active option into view
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const choose = (profile: CatalogProfileDto | undefined): void => {
    if (profile === undefined || !profile.ready) return;
    const reference = buildAgentProfileReference(profile);
    if (reference === null) return;
    onAddReference(reference);
    onSelectDone();
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown' && displayed.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => Math.min(displayed.length - 1, prev + 1));
      return;
    }
    if (event.key === 'ArrowUp' && displayed.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => Math.max(0, prev - 1));
      return;
    }
    if (event.key === 'Enter') {
      const profile = displayed[activeIndex];
      if (profile !== undefined) {
        event.preventDefault();
        choose(profile);
      }
    }
  };

  return (
    <div className="space-y-2.5">
      <SearchInput
        value={query}
        onValueChange={setQuery}
        onKeyDown={handleSearchKeyDown}
        placeholder="Search catalog agents…"
        aria-label="Search agent catalog"
        aria-autocomplete="list"
        aria-controls="spawn-agent-listbox"
        aria-activedescendant={
          displayed[activeIndex] !== undefined ? `spawn-agent-option-${displayed[activeIndex].id}` : undefined
        }
        clearLabel="Clear agent search"
        className="h-8 text-ui-xs touch-or-compact:text-ui-xl"
      />

      <div
        ref={listRef}
        aria-live="polite"
        className="max-h-72 overflow-y-auto overscroll-contain rounded-lg border border-border/60 bg-background/60"
      >
        {loading && displayed.length === 0 ? (
          <div className="px-3 py-4 text-center text-ui-xs text-muted-foreground">Loading Agent Catalog…</div>
        ) : error !== null ? (
          <Alert variant="destructive" className="py-2">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-ui-xs text-destructive">
              <span className="min-w-0 flex-1 break-words">{error}</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setRetryNonce((value) => value + 1)}
              >
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : displayed.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-3 py-5 text-center text-ui-xs text-muted-foreground">
            <Robot size={18} aria-hidden="true" />
            <span>
              {entries.length === 0
                ? 'No catalog agents yet. Set up profiles to spawn agents from the composer.'
                : 'No matching catalog agents.'}
            </span>
            {onOpenCatalog !== undefined ? (
              <Button type="button" variant="outline" size="xs" onClick={onOpenCatalog}>
                Set up Agent Catalog
              </Button>
            ) : null}
          </div>
        ) : (
          <div
            id="spawn-agent-listbox"
            role="listbox"
            aria-label="Catalog agents to spawn"
            className="divide-y divide-border/40"
          >
            {displayed.map((profile, index) => {
              const active = index === activeIndex;
              const unavailable = !profile.ready;
              return (
                <Button
                  key={profile.id}
                  id={`spawn-agent-option-${profile.id}`}
                  type="button"
                  variant="ghost"
                  size="sm"
                  role="option"
                  aria-selected={active}
                  aria-disabled={unavailable || undefined}
                  disabled={unavailable}
                  data-active={active ? 'true' : undefined}
                  data-ui="spawn-agent-option"
                  onMouseMove={() => {
                    if (!active) setActiveIndex(index);
                  }}
                  onClick={() => choose(profile)}
                  className={cn(
                    'h-auto w-full items-center justify-between gap-2 rounded-none px-2.5 py-2 text-left font-normal whitespace-normal hover:bg-accent/50',
                    active ? 'bg-accent/50' : '',
                    unavailable ? 'opacity-60' : '',
                  )}
                >
                  <span className="flex min-w-0 flex-1 items-start gap-2">
                    <HarnessGlyph
                      adapterId={profile.adapterId}
                      size={15}
                      className="mt-0.5 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 flex-wrap items-baseline gap-1.5">
                        <span className="truncate text-ui-xs font-medium text-foreground">{profile.id}</span>
                        <span className="truncate font-mono text-ui-2xs text-muted-foreground">
                          {profile.adapterId}:{profile.model ?? 'fixed'}
                        </span>
                      </span>
                      <span className="mt-0.5 block truncate text-ui-2xs text-muted-foreground">
                        {unavailable ? (profile.unavailableReason ?? 'Unavailable') : profile.goodFor}
                      </span>
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <span className="flex shrink-0 items-center gap-1">
                      <Badge variant="outline" size="sm" className="text-ui-2xs">
                        {profile.costTier}
                      </Badge>
                      {unavailable ? (
                        <Badge variant="outline" size="sm" className="text-ui-2xs text-warning">
                          Unavailable
                        </Badge>
                      ) : null}
                    </span>
                    {profile.title.trim() !== '' && profile.title !== profile.id ? (
                      <span className="truncate text-ui-2xs text-muted-foreground">{profile.title}</span>
                    ) : null}
                  </span>
                </Button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Dedicated catalog-agent picker opened from the composer `+` menu. Selecting
 * a profile appends its agent-profile PromptReference directly instead of
 * inserting a raw `@spawn:` trigger into the prompt.
 */
export function SpawnAgentDialog({
  open,
  onOpenChange,
  client,
  cwd,
  onAddReference,
  onOpenCatalog,
}: SpawnAgentDialogProps) {
  return (
    <Overridable
      id="dialog.spawnAgent"
      props={{ open, onOpenChange, client, cwd, onAddReference, onOpenCatalog }}
      fallback={() => (
        <Dialog open={open} onOpenChange={onOpenChange} aria-label="Spawn agent">
          <DialogHeader>
            <DialogTitle className="flex-1">Spawn agent</DialogTitle>
            <DialogClose label="Close spawn agent" onClick={() => onOpenChange(false)} />
          </DialogHeader>
          <DialogDescription className="sr-only">
            Choose a catalog profile to add as a spawn target reference in the composer.
          </DialogDescription>
          <DialogBody className="space-y-2.5">
            <SpawnAgentPanel
              client={client}
              cwd={cwd}
              open={open}
              onOpenCatalog={onOpenCatalog}
              onAddReference={onAddReference}
              onSelectDone={() => onOpenChange(false)}
            />
          </DialogBody>
        </Dialog>
      )}
    />
  );
}
