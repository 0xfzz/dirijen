import { Check, Copy, MagnifyingGlass, Pause, Play, Trash } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { IconButton } from '@/components/icon-button.tsx';
import { useToast } from '@/components/toast-provider.tsx';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { cn } from '@/lib/utils.ts';
import type { LogEntry, LogLevel, LogSource, StreamItem } from '../../shared/api.ts';
import { useApp } from '../hooks/app-context.tsx';
import { copyToClipboard } from '../lib/format.ts';

export interface LogsPanelProps {
  /** Stream live only while the Logs tab and Inspector pane are actually visible. */
  active: boolean;
}

const MAX_DISPLAY_ITEMS = 500;

const LEVEL_OPTIONS = ['all', 'debug', 'info', 'warn', 'error'] as const satisfies readonly (
  | 'all'
  | LogLevel
)[];
const SOURCE_OPTIONS = ['all', 'core', 'web'] as const satisfies readonly ('all' | LogSource)[];

function formatClock(ts: number): string {
  const date = new Date(ts);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function levelVariant(level: LogLevel): 'default' | 'secondary' | 'warning-subtle' | 'destructive-subtle' {
  switch (level) {
    case 'error':
      return 'destructive-subtle';
    case 'warn':
      return 'warning-subtle';
    case 'info':
      return 'secondary';
    case 'debug':
      return 'default';
  }
}

function formatEventSummary(item: StreamItem): string {
  const evt = item.event as unknown as Record<string, unknown>;
  const type = typeof evt.type === 'string' ? evt.type : item.stream;
  const { type: _ignored, ...rest } = evt;
  const keys = Object.keys(rest);
  if (keys.length === 0) return type;
  return `${type} ${JSON.stringify(rest)}`;
}

/**
 * Live Web & Core log pane rendered inside the right-side Inspector panel.
 */
export function LogsPanel({ active }: LogsPanelProps) {
  const { client } = useApp();
  const toast = useToast();

  const [sourceMode, setSourceMode] = useState<'runtime' | 'events'>('runtime');
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [eventsLog, setEventsLog] = useState<StreamItem[]>([]);
  const [levelFilter, setLevelFilter] = useState<'all' | LogLevel>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | LogSource>('all');
  const [query, setQuery] = useState('');
  const [following, setFollowing] = useState(true);
  const [copied, setCopied] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active) return;

    const seen = new Set<number>();
    setEntries([]);
    const stream = client.logStream({
      limit: 400,
      onEntry: (entry) => {
        if (seen.has(entry.id)) return;
        seen.add(entry.id);
        setEntries((current) => {
          const next = [...current, entry];
          return next.length > MAX_DISPLAY_ITEMS ? next.slice(next.length - MAX_DISPLAY_ITEMS) : next;
        });
      },
    });

    return () => {
      stream.close();
    };
  }, [active, client]);

  useEffect(() => {
    if (!active || sourceMode !== 'events') return;

    const seen = new Set<number>();
    setEventsLog([]);
    const stream = client.events({
      backfill: true,
      onItem: (item) => {
        if (seen.has(item.seq)) return;
        seen.add(item.seq);
        setEventsLog((current) => {
          const next = [...current, item];
          return next.length > MAX_DISPLAY_ITEMS ? next.slice(next.length - MAX_DISPLAY_ITEMS) : next;
        });
      },
    });

    return () => {
      stream.close();
    };
  }, [active, client, sourceMode]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredEntries = useMemo(
    () =>
      entries.filter((entry) => {
        if (levelFilter !== 'all' && entry.level !== levelFilter) return false;
        if (sourceFilter !== 'all' && entry.source !== sourceFilter) return false;
        if (normalizedQuery === '') return true;
        const hay =
          `${entry.level} ${entry.source} ${entry.message} ${entry.data ? JSON.stringify(entry.data) : ''}`.toLowerCase();
        return hay.includes(normalizedQuery);
      }),
    [entries, levelFilter, normalizedQuery, sourceFilter],
  );

  const filteredEvents = useMemo(
    () =>
      eventsLog.filter((item) => {
        if (normalizedQuery === '') return true;
        const hay = `${item.stream} ${item.sessionId ?? ''} ${JSON.stringify(item.event)}`.toLowerCase();
        return hay.includes(normalizedQuery);
      }),
    [eventsLog, normalizedQuery],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: auto-scroll whenever new filtered lines arrive while following
  useEffect(() => {
    if (!active || !following) return;
    const el = listRef.current;
    if (el !== null) el.scrollTop = el.scrollHeight;
  }, [active, filteredEntries, filteredEvents, following, sourceMode]);

  const copyDisplayed = (): void => {
    const lines =
      sourceMode === 'runtime'
        ? filteredEntries.map(
            (entry) =>
              `${formatClock(entry.ts)} [${entry.source}:${entry.level}] ${entry.message}${entry.data ? ` ${JSON.stringify(entry.data)}` : ''}`,
          )
        : filteredEvents.map(
            (item) =>
              `#${item.seq} ${formatClock(item.at)} [${item.stream}] ${item.sessionId ?? '-'} ${formatEventSummary(item)}`,
          );

    if (lines.length === 0) return;
    void copyToClipboard(lines.join('\n')).then((ok) => {
      if (!ok) return;
      setCopied(true);
      toast.push(`Copied ${lines.length} log line${lines.length === 1 ? '' : 's'}.`, 'info');
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div data-slot="inspector-logs" className="flex min-h-0 flex-1 flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-ui-2xs">
          <button
            type="button"
            onClick={() => setSourceMode('runtime')}
            className={cn(
              'rounded px-2 py-0.5 font-medium transition-colors',
              sourceMode === 'runtime'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            Runtime ({filteredEntries.length})
          </button>
          <button
            type="button"
            onClick={() => setSourceMode('events')}
            className={cn(
              'rounded px-2 py-0.5 font-medium transition-colors',
              sourceMode === 'events'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            Core events ({filteredEvents.length})
          </button>
        </div>

        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            size="xs"
            variant={following ? 'secondary' : 'outline'}
            onClick={() => setFollowing((current) => !current)}
            title={following ? 'Pause auto-scroll' : 'Resume auto-scroll'}
          >
            {following ? <Pause size={11} aria-hidden="true" /> : <Play size={11} aria-hidden="true" />}
            {following ? 'Live' : 'Paused'}
          </Button>
          <IconButton
            label="Clear view"
            size="icon-sm"
            onClick={() => (sourceMode === 'runtime' ? setEntries([]) : setEventsLog([]))}
          >
            <Trash size={13} aria-hidden="true" />
          </IconButton>
          <IconButton label="Copy logs" size="icon-sm" onClick={copyDisplayed}>
            {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          </IconButton>
        </div>
      </div>

      <div className="relative">
        <MagnifyingGlass
          size={13}
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          aria-label="Search logs"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={
            sourceMode === 'runtime' ? 'Filter log text or JSON…' : 'Filter event type, session, payload…'
          }
          spellCheck={false}
          autoComplete="off"
          className="h-7.5 pl-8 text-ui-xs"
        />
      </div>

      {sourceMode === 'runtime' ? (
        <div className="flex flex-wrap items-center gap-1">
          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-[11px]">
            {LEVEL_OPTIONS.map((lvl) => (
              <button
                key={lvl}
                type="button"
                onClick={() => setLevelFilter(lvl)}
                className={cn(
                  'rounded px-1.5 py-0.5 font-medium capitalize transition-colors',
                  levelFilter === lvl
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {lvl}
              </button>
            ))}
          </div>
          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-[11px]">
            {SOURCE_OPTIONS.map((src) => (
              <button
                key={src}
                type="button"
                onClick={() => setSourceFilter(src)}
                className={cn(
                  'rounded px-1.5 py-0.5 font-medium capitalize transition-colors',
                  sourceFilter === src
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {src}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div
        ref={listRef}
        className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border bg-background/60 p-1.5 font-mono text-[11px]"
      >
        {sourceMode === 'runtime' ? (
          filteredEntries.length === 0 ? (
            <div className="flex h-full min-h-32 items-center justify-center px-2 text-center text-muted-foreground">
              {entries.length === 0
                ? 'Waiting for core or server logs…'
                : 'No log entries match your filter.'}
            </div>
          ) : (
            <div className="space-y-1">
              {filteredEntries.map((entry) => (
                <div key={entry.id} className="flex flex-col gap-0.5 rounded px-1.5 py-1 hover:bg-accent/40">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="shrink-0 text-[10px] text-muted-foreground">
                      {formatClock(entry.ts)}
                    </span>
                    <Badge variant={levelVariant(entry.level)} className="shrink-0 px-1 py-0 text-[10px]">
                      {entry.level}
                    </Badge>
                    <span className="shrink-0 rounded bg-muted px-1 py-0 text-[10px] text-muted-foreground">
                      {entry.source}
                    </span>
                  </div>
                  <div className="break-all text-foreground">{entry.message}</div>
                  {entry.data === undefined ? null : (
                    <div className="break-all text-[10px] text-muted-foreground">
                      {JSON.stringify(entry.data)}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )
        ) : filteredEvents.length === 0 ? (
          <div className="flex h-full min-h-32 items-center justify-center px-2 text-center text-muted-foreground">
            {eventsLog.length === 0 ? 'No core events recorded yet.' : 'No core events match your filter.'}
          </div>
        ) : (
          <div className="space-y-1">
            {filteredEvents.map((item) => (
              <div key={item.seq} className="flex flex-col gap-0.5 rounded px-1.5 py-1 hover:bg-accent/40">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="shrink-0 text-[10px] text-muted-foreground">#{item.seq}</span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">{formatClock(item.at)}</span>
                  <span className="shrink-0 rounded bg-muted px-1 py-0 text-[10px] text-muted-foreground">
                    {item.stream}
                  </span>
                  {item.sessionId === undefined ? null : (
                    <span className="truncate text-[10px] text-muted-foreground">{item.sessionId}</span>
                  )}
                </div>
                <div className="break-all text-foreground">{formatEventSummary(item)}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
