import type { AdapterInfo, McpServerConnectionState, McpServerStatus, Session } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import {
  Badge,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  defineSurface,
  EmptyState,
  IconButton,
  ListFrame,
  SearchInput,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowsClockwise, CaretRight } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { type Refusal, RefusalNotice, refusalOf } from './refusal.tsx';

export type McpClient = Pick<SessionApi, 'mcpServers'>;

interface StatusUiMeta {
  label: string;
  variant: 'success-subtle' | 'warning-subtle' | 'info-subtle' | 'destructive-subtle' | 'secondary';
  attention: boolean;
}

const MCP_STATUS_UI: Readonly<Record<McpServerConnectionState, StatusUiMeta>> = {
  connected: { label: 'Connected', variant: 'success-subtle', attention: false },
  connecting: { label: 'Connecting', variant: 'info-subtle', attention: false },
  needs_auth: { label: 'Needs auth', variant: 'warning-subtle', attention: true },
  failed: { label: 'Failed', variant: 'destructive-subtle', attention: true },
  disabled: { label: 'Disabled', variant: 'secondary', attention: false },
  configured: { label: 'Configured', variant: 'secondary', attention: false },
};

interface McpCacheEntry {
  value?: McpServerStatus[];
  inflight?: Promise<McpServerStatus[]>;
  listeners: Set<(servers: McpServerStatus[]) => void>;
}

const mcpCache = new WeakMap<McpClient, Map<string, McpCacheEntry>>();

function entryFor(client: McpClient, sessionId: string): McpCacheEntry {
  let bySession = mcpCache.get(client);
  if (bySession === undefined) {
    bySession = new Map();
    mcpCache.set(client, bySession);
  }
  let entry = bySession.get(sessionId);
  if (entry === undefined) {
    entry = { listeners: new Set() };
    bySession.set(sessionId, entry);
  }
  return entry;
}

function loadSessionMcp(client: McpClient, sessionId: string, refresh: boolean): Promise<McpServerStatus[]> {
  const entry = entryFor(client, sessionId);
  if (!refresh) {
    if (entry.value !== undefined) return Promise.resolve(entry.value);
    if (entry.inflight !== undefined) return entry.inflight;
  }

  const promise = client
    .mcpServers(sessionId, refresh ? { refresh: true } : undefined)
    .then((servers) => {
      entry.value = servers;
      delete entry.inflight;
      for (const listener of entry.listeners) listener(servers);
      return servers;
    })
    .catch((error: unknown) => {
      if (entry.inflight === promise) delete entry.inflight;
      throw error;
    });

  entry.inflight = promise;
  return promise;
}

/**
 * Deduplicated per-`(client, session.id)` MCP status hook. Reads live SSE-patched
 * `session.mcpStatus` whenever available and coalesces initial / refresh fetches.
 */
export function useSessionMcp(client: McpClient, session: Session | undefined) {
  const sessionId = session?.id;
  const cached = sessionId === undefined ? undefined : entryFor(client, sessionId).value;
  const [fetched, setFetched] = useState<McpServerStatus[] | undefined>(cached);
  const [loading, setLoading] = useState(
    sessionId !== undefined && session?.mcpStatus === undefined && cached === undefined,
  );
  const [refreshing, setRefreshing] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  useEffect(() => {
    if (sessionId === undefined) return;
    const entry = entryFor(client, sessionId);
    const onUpdate = (next: McpServerStatus[]) => {
      setFetched(next);
      setRefusal(null);
    };
    entry.listeners.add(onUpdate);
    setFetched(entry.value);

    if (session?.mcpStatus !== undefined || entry.value !== undefined) {
      setLoading(false);
      return () => {
        entry.listeners.delete(onUpdate);
      };
    }

    let live = true;
    setLoading(true);
    void loadSessionMcp(client, sessionId, false)
      .then((next) => {
        if (!live) return;
        setFetched(next);
        setRefusal(null);
      })
      .catch((error: unknown) => {
        if (live) setRefusal(refusalOf(error));
      })
      .finally(() => {
        if (live) setLoading(false);
      });

    return () => {
      live = false;
      entry.listeners.delete(onUpdate);
    };
  }, [client, sessionId, session?.mcpStatus]);

  const refresh = useCallback(() => {
    if (sessionId === undefined) return;
    setRefreshing(true);
    void loadSessionMcp(client, sessionId, true)
      .then((next) => {
        setFetched(next);
        setRefusal(null);
      })
      .catch((error: unknown) => {
        setRefusal(refusalOf(error));
      })
      .finally(() => {
        setRefreshing(false);
      });
  }, [client, sessionId]);

  const servers = session?.mcpStatus ?? fetched ?? [];
  return { servers, loading, refreshing, refusal, refresh };
}

/**
 * Attention count for the composer status dot. Reads the same deduplicated cache
 * as the MCP panel, so surfacing it costs no extra request.
 */
export function useMcpIssueCount(client: McpClient, session: Session | undefined): number {
  const { servers } = useSessionMcp(client, session);
  return countMcpIssues(servers);
}

function serverDetailsAvailable(server: McpServerStatus): boolean {
  return Boolean(server.error || (server.tools && server.tools.length > 0));
}

function mcpSubtitleParts(server: McpServerStatus): string[] {
  return [
    server.transport,
    server.scope,
    server.tools && server.tools.length > 0 ? `${server.tools.length} tools` : undefined,
  ].filter((part): part is string => Boolean(part));
}

function hasExpandableDetails(server: McpServerStatus, compact: boolean): boolean {
  return (
    serverDetailsAvailable(server) ||
    (compact && (mcpSubtitleParts(server).length > 0 || server.target !== undefined))
  );
}

function McpServerRow({
  server,
  compact = false,
  showCaretGutter = true,
}: {
  server: McpServerStatus;
  compact?: boolean | undefined;
  showCaretGutter?: boolean | undefined;
}) {
  const meta = MCP_STATUS_UI[server.status];
  const subtitleParts = mcpSubtitleParts(server);
  // In compact (popover) rows the subtitle/target lines move into the
  // expandable detail, so a server with only those facts still gets a toggle.
  const hasDetails = hasExpandableDetails(server, compact);
  const [open, setOpen] = useState(server.status === 'failed' || server.status === 'needs_auth');

  const summary = (
    <>
      {showCaretGutter ? (
        <span
          aria-hidden="true"
          className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground"
        >
          {hasDetails ? (
            <CaretRight size={11} className={cn('transition-transform', open && 'rotate-90')} />
          ) : null}
        </span>
      ) : null}
      <div className="min-w-0 flex-1">
        <div className="truncate type-identifier text-foreground">{server.name}</div>
        {compact ? null : subtitleParts.length > 0 ? (
          <div className="truncate text-ui-xs text-muted-foreground">{subtitleParts.join(' · ')}</div>
        ) : null}
        {compact || !server.target ? null : (
          <div className="truncate type-identifier text-muted-foreground" title={server.target}>
            {server.target}
          </div>
        )}
      </div>
    </>
  );

  return (
    <li
      className={compact ? 'min-w-0 px-2.5 py-1.5' : 'min-w-0 px-3 py-2'}
      data-mcp-server={server.name}
      data-mcp-status={server.status}
    >
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex items-start justify-between gap-2">
          {hasDetails ? (
            <CollapsibleTrigger
              aria-label={`Toggle details for ${server.name}`}
              className="flex min-w-0 flex-1 items-start gap-1.5 rounded-md text-left hover:bg-muted/30 touch-or-compact:min-h-11"
            >
              {summary}
            </CollapsibleTrigger>
          ) : (
            <div className="flex min-w-0 flex-1 items-start gap-1.5">{summary}</div>
          )}
          <Badge variant={meta.variant} size="sm" className="shrink-0">
            {meta.label}
          </Badge>
        </div>

        {hasDetails ? (
          <CollapsibleContent className="mt-1.5 space-y-1.5 pl-5">
            {compact && subtitleParts.length > 0 ? (
              <div className="break-words text-ui-xs text-muted-foreground">{subtitleParts.join(' · ')}</div>
            ) : null}
            {server.target ? (
              <div className="break-all type-identifier text-muted-foreground">{server.target}</div>
            ) : null}
            {server.error ? (
              <p className="whitespace-pre-wrap rounded bg-destructive-soft px-2 py-1 type-caption text-destructive wrap-anywhere">
                {server.error}
              </p>
            ) : null}
            {server.tools && server.tools.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {server.tools.map((tool) => (
                  <Badge
                    key={tool}
                    variant="outline"
                    size="sm"
                    className="max-w-full min-w-0 overflow-hidden font-normal"
                    mono
                  >
                    <span className="truncate">{tool}</span>
                  </Badge>
                ))}
              </div>
            ) : null}
          </CollapsibleContent>
        ) : null}
      </Collapsible>
    </li>
  );
}

function McpHeading({ count, hidden }: { readonly count: number; readonly hidden: boolean }) {
  if (hidden) return null;
  return (
    <>
      <span className="text-ui-xs font-medium text-muted-foreground">MCP servers</span>
      <Badge variant="secondary" size="sm" mono>
        {count}
      </Badge>
    </>
  );
}

export const McpServersList = defineSurface('session.mcpServers', McpServersListView);

/**
 * Parameterized MCP server list shared by the right-hand Details inspector (`panel`)
 * and composer toolbar popover (`popover`).
 */
function McpServersListView({
  client,
  session,
  adapter,
  variant = 'panel',
  bare = false,
}: {
  client: McpClient;
  session: Session;
  adapter: AdapterInfo | undefined;
  variant?: 'panel' | 'popover';
  /** The surrounding row already names the list. */
  bare?: boolean;
}) {
  const { servers, loading, refreshing, refusal, refresh } = useSessionMcp(client, session);
  const [filter, setFilter] = useState('');
  // In the popover the inventory starts folded to its summary row (name +
  // count; the refresh action stays beside it) and opens on demand — except
  // when a server needs attention, which opens it unasked: a failure the
  // user must act on is never hidden behind a fold.
  const isPopover = variant === 'popover';
  const [sectionOpen, setSectionOpen] = useState(false);
  const attentionCount = countMcpIssues(servers);
  useEffect(() => {
    if (isPopover && attentionCount > 0) setSectionOpen(true);
  }, [isPopover, attentionCount]);

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return servers;
    return servers.filter(
      (server) =>
        server.name.toLowerCase().includes(q) ||
        (server.target?.toLowerCase().includes(q) ?? false) ||
        (server.scope?.toLowerCase().includes(q) ?? false) ||
        (server.tools?.some((tool) => tool.toLowerCase().includes(q)) ?? false),
    );
  }, [filter, servers]);

  const listMaxHeight = variant === 'popover' ? 'max-h-48' : 'max-h-72';
  const showsUnsupportedHint = adapter !== undefined && !adapter.capabilities.mcp && servers.length === 0;

  return (
    <div className="space-y-2" data-ui="mcp-servers-list">
      <Collapsible
        open={isPopover ? sectionOpen : true}
        onOpenChange={isPopover ? setSectionOpen : undefined}
        className="space-y-2"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {isPopover ? (
              <CollapsibleTrigger
                aria-label="Toggle MCP servers list"
                className="flex items-center gap-1.5 rounded text-left text-muted-foreground hover:text-foreground"
              >
                <CaretRight
                  size={11}
                  aria-hidden="true"
                  className={cn('shrink-0 transition-transform', sectionOpen && 'rotate-90')}
                />
                <span className="text-ui-xs font-medium">MCP servers</span>
                <Badge variant="secondary" size="sm" mono>
                  {servers.length}
                </Badge>
              </CollapsibleTrigger>
            ) : (
              <McpHeading count={servers.length} hidden={bare} />
            )}
          </div>
          {showsUnsupportedHint ? null : (
            <IconButton
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={refresh}
              loading={refreshing || loading}
              label="Refresh MCP servers"
              className="size-7 text-muted-foreground touch-or-compact:size-9 hover:text-foreground"
            >
              <ArrowsClockwise size={13} aria-hidden="true" />
            </IconButton>
          )}
        </div>

        {/* The refusal sits OUTSIDE the fold: a failed refresh is exactly the
            state a collapsed section must not hide. */}
        {refusal ? <RefusalNotice refusal={refusal} /> : null}

        <CollapsibleContent className="space-y-2">
          {servers.length > 6 ? (
            <SearchInput
              value={filter}
              onValueChange={setFilter}
              placeholder="Filter MCP servers…"
              aria-label="Filter MCP servers"
              clearLabel="Clear MCP filter"
              className="h-7 compact:text-ui-xs touch-or-compact:h-9 touch-or-compact:text-ui-xl"
            />
          ) : null}

          {loading && servers.length === 0 ? (
            <p className="type-caption text-muted-foreground">Discovering MCP servers…</p>
          ) : servers.length === 0 ? (
            <p className="type-caption text-muted-foreground">
              {showsUnsupportedHint
                ? 'This harness does not advertise runtime MCP support.'
                : 'No MCP servers configured or reported.'}
            </p>
          ) : visible.length === 0 ? (
            <EmptyState variant="list" title="No matching MCP servers." />
          ) : (
            (() => {
              const showCaretGutter = visible.some((server) =>
                hasExpandableDetails(server, variant === 'popover'),
              );
              return (
                <ListFrame as="ul" className={cn(listMaxHeight, 'overflow-y-auto bg-background/50')}>
                  {visible.map((server) => (
                    <McpServerRow
                      key={server.name}
                      server={server}
                      compact={variant === 'popover'}
                      showCaretGutter={showCaretGutter}
                    />
                  ))}
                </ListFrame>
              );
            })()
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

export function countMcpIssues(servers: readonly McpServerStatus[]): number {
  return servers.filter((s) => MCP_STATUS_UI[s.status].attention).length;
}
