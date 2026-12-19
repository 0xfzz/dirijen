import type { LogEntry, LogLevel, LogSource, StreamItem } from '@dirijen/web-sdk';
import { Badge, Button, CopyButton, SearchInput, SegmentedControl, StatusDot } from '@dirijen/web-sdk/ui';
import { Trash } from '@phosphor-icons/react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { useEventsApi, useLogsApi } from '../hooks/app-context.tsx';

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

function levelVariant(level: LogLevel): 'outline' | 'secondary' | 'warning-subtle' | 'destructive-subtle' {
  switch (level) {
    case 'error':
      return 'destructive-subtle';
    case 'warn':
      return 'warning-subtle';
    case 'info':
      return 'secondary';
    case 'debug':
      return 'outline';
  }
}

const serializedObjectCache = new WeakMap<object, string>();
const eventSummaryCache = new WeakMap<object, string>();

function stringifyCached(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? '';
  const cached = serializedObjectCache.get(value);
  if (cached !== undefined) return cached;
  let text: string;
  try {
    text = JSON.stringify(value) ?? '';
  } catch {
    text = String(value);
  }
  serializedObjectCache.set(value, text);
  return text;
}

function formatEventSummary(item: StreamItem): string {
  const eventObject = item.event as object;
  const cached = eventSummaryCache.get(eventObject);
  if (cached !== undefined) return cached;
  const evt: Record<string, unknown> = { ...item.event };
  const type = typeof evt['type'] === 'string' ? evt['type'] : item.stream;
  const { type: _ignored, ...rest } = evt;
  const keys = Object.keys(rest);
  const summary = keys.length === 0 ? type : `${type} ${stringifyCached(rest)}`;
  eventSummaryCache.set(eventObject, summary);
  return summary;
}

const RuntimeLogRow = memo(function RuntimeLogRow({ entry }: { entry: LogEntry }) {
  return (
    <div className="[content-visibility:auto] [contain-intrinsic-size:auto_2.5rem]">
      <DisplayTarget
        input={{
          id: `log:${entry.id}`,
          domain: 'log.entry',
          kind: entry.level,
          surface: 'inspector',
          payload: entry,
          context: { compact: true },
        }}
        compact
        fallback={
          <div className="flex flex-col gap-0.5 rounded px-1.5 py-1 hover:bg-accent/40">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="shrink-0 text-ui-2xs tabular-nums text-muted-foreground">
                {formatClock(entry.ts)}
              </span>
              <Badge variant={levelVariant(entry.level)} size="xs" className="shrink-0">
                {entry.level}
              </Badge>
              <Badge variant="secondary" size="xs" mono className="shrink-0">
                {entry.source}
              </Badge>
            </div>
            <div className="break-words text-foreground">{entry.message}</div>
            {entry.data === undefined ? null : (
              <div className="break-words text-ui-2xs text-muted-foreground">
                {stringifyCached(entry.data)}
              </div>
            )}
          </div>
        }
      />
    </div>
  );
});

const EventLogRow = memo(function EventLogRow({ item }: { item: StreamItem }) {
  return (
    <div className="flex flex-col gap-0.5 rounded px-1.5 py-1 hover:bg-accent/40 [content-visibility:auto] [contain-intrinsic-size:auto_2.5rem]">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="shrink-0 text-ui-2xs tabular-nums text-muted-foreground">#{item.seq}</span>
        <span className="shrink-0 text-ui-2xs tabular-nums text-muted-foreground">
          {formatClock(item.at)}
        </span>
        <Badge variant="secondary" size="xs" mono className="shrink-0">
          {item.stream}
        </Badge>
        {item.sessionId === undefined ? null : (
          <span className="truncate text-ui-2xs text-muted-foreground">{item.sessionId}</span>
        )}
      </div>
      <div className="break-words text-foreground">{formatEventSummary(item)}</div>
    </div>
  );
});

/**
 * Live Web & Core log pane rendered inside the right-side Inspector panel.
 */
export function LogsPanel({ active }: LogsPanelProps) {
  const logsApi = useLogsApi();
  const eventsApi = useEventsApi();

  const [sourceMode, setSourceMode] = useState<'runtime' | 'events'>('runtime');
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [eventsLog, setEventsLog] = useState<StreamItem[]>([]);
  const [levelFilter, setLevelFilter] = useState<'all' | LogLevel>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | LogSource>('all');
  const [query, setQuery] = useState('');
  const [following, setFollowing] = useState(true);

  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active) return;

    const seen = new Set<number>();
    setEntries([]);
    const stream = logsApi.logStream({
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
  }, [active, logsApi]);

  useEffect(() => {
    if (!active || sourceMode !== 'events') return;

    const seen = new Set<number>();
    setEventsLog([]);
    const stream = eventsApi.events({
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
  }, [active, eventsApi, sourceMode]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredEntries = useMemo(
    () =>
      entries.filter((entry) => {
        if (levelFilter !== 'all' && entry.level !== levelFilter) return false;
        if (sourceFilter !== 'all' && entry.source !== sourceFilter) return false;
        if (normalizedQuery === '') return true;
        const hay =
          `${entry.level} ${entry.source} ${entry.message} ${entry.data === undefined ? '' : stringifyCached(entry.data)}`.toLowerCase();
        return hay.includes(normalizedQuery);
      }),
    [entries, levelFilter, normalizedQuery, sourceFilter],
  );

  const filteredEvents = useMemo(
    () =>
      eventsLog.filter((item) => {
        if (normalizedQuery === '') return true;
        const hay = `${item.stream} ${item.sessionId ?? ''} ${stringifyCached(item.event)}`.toLowerCase();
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

  const displayedLines = useMemo(
    () =>
      sourceMode === 'runtime'
        ? filteredEntries.map(
            (entry) =>
              `${formatClock(entry.ts)} [${entry.source}:${entry.level}] ${entry.message}${entry.data === undefined ? '' : ` ${stringifyCached(entry.data)}`}`,
          )
        : filteredEvents.map(
            (item) =>
              `#${item.seq} ${formatClock(item.at)} [${item.stream}] ${item.sessionId ?? '-'} ${formatEventSummary(item)}`,
          ),
    [filteredEntries, filteredEvents, sourceMode],
  );

  return (
    <div data-slot="inspector-logs" className="flex min-h-0 flex-1 flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <SegmentedControl
          aria-label="Log source view"
          value={sourceMode}
          onValueChange={setSourceMode}
          options={[
            { value: 'runtime', label: `Runtime (${filteredEntries.length})` },
            { value: 'events', label: `Core events (${filteredEvents.length})` },
          ]}
        />

        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant={following ? 'secondary' : 'outline'}
            onClick={() => setFollowing((current) => !current)}
            title={following ? 'Pause auto-scroll' : 'Resume auto-scroll'}
            className="h-7 gap-1.5 touch-or-compact:h-9"
          >
            <span>{following ? 'Live' : 'Paused'}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label="Clear view"
            title="Clear displayed logs"
            onClick={() => (sourceMode === 'runtime' ? setEntries([]) : setEventsLog([]))}
            className="h-7 gap-1 text-muted-foreground hover:text-foreground touch-or-compact:h-9"
          >
            <Trash size={12} aria-hidden="true" />
            <span>Clear</span>
          </Button>
          <CopyButton
            text={displayedLines.join('\n')}
            label="Copy logs"
            disabled={displayedLines.length === 0}
            toastMessage={`Copied ${displayedLines.length} log line${displayedLines.length === 1 ? '' : 's'}.`}
            iconSize={12}
          />
        </div>
      </div>

      <SearchInput
        aria-label="Search logs"
        value={query}
        onValueChange={setQuery}
        clearLabel="Clear log filter"
        placeholder={
          sourceMode === 'runtime' ? 'Filter log text or JSON…' : 'Filter event type, session, payload…'
        }
        spellCheck={false}
        autoComplete="off"
        className="h-7.5 compact:text-ui-xs touch-or-compact:h-9 touch-or-compact:text-ui-xl"
      />

      {sourceMode === 'runtime' ? (
        <div
          data-no-swipe="true"
          className="flex flex-nowrap items-center gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] touch-pan-x [&::-webkit-scrollbar]:hidden compact:flex-wrap compact:overflow-visible"
        >
          <SegmentedControl
            aria-label="Filter log level"
            value={levelFilter}
            onValueChange={setLevelFilter}
            options={LEVEL_OPTIONS.map((lvl) => ({
              value: lvl,
              label: lvl.charAt(0).toUpperCase() + lvl.slice(1),
            }))}
            className="shrink-0 flex-nowrap"
          />
          <SegmentedControl
            aria-label="Filter log origin"
            value={sourceFilter}
            onValueChange={setSourceFilter}
            options={SOURCE_OPTIONS.map((src) => ({
              value: src,
              label: src.charAt(0).toUpperCase() + src.slice(1),
            }))}
            className="shrink-0 flex-nowrap"
          />
        </div>
      ) : null}

      <div
        ref={listRef}
        data-no-swipe="true"
        onScroll={(event) => {
          if (!following) return;
          const element = event.currentTarget;
          if (element.scrollHeight - element.scrollTop - element.clientHeight > 32) {
            setFollowing(false);
          }
        }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-lg border border-border bg-background/60 p-1.5 font-mono text-ui-2xs"
      >
        {sourceMode === 'runtime' ? (
          filteredEntries.length === 0 ? (
            <div
              data-ui="logs-standby"
              className="flex items-center gap-2 px-2 py-2 text-ui-xs text-muted-foreground"
            >
              <StatusDot tone="info" pulse />
              <span>
                {entries.length === 0
                  ? 'Listening for runtime logs…'
                  : 'No log entries match the current filter.'}
              </span>
              {entries.length === 0 ? null : (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    setLevelFilter('all');
                    setSourceFilter('all');
                    setQuery('');
                  }}
                  className="min-h-8 px-2 touch-or-compact:min-h-10"
                >
                  Reset filters
                </Button>
              )}
            </div>
          ) : (
            <div className="space-y-1">
              {filteredEntries.map((entry) => (
                <RuntimeLogRow key={entry.id} entry={entry} />
              ))}
            </div>
          )
        ) : filteredEvents.length === 0 ? (
          <div
            data-ui="events-standby"
            className="flex items-center gap-2 px-2 py-2 text-ui-xs text-muted-foreground"
          >
            <StatusDot tone="info" pulse />
            <span>
              {eventsLog.length === 0
                ? 'Listening for core events…'
                : 'No core events match the current filter.'}
            </span>
            {eventsLog.length === 0 ? null : (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setQuery('')}
                className="min-h-8 px-2 touch-or-compact:min-h-10"
              >
                Reset filter
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-1">
            {filteredEvents.map((item) => (
              <EventLogRow key={item.seq} item={item} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
