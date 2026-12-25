import type { LogEntry, LogLevel, LogSource, StreamItem } from '@dirijen/web-sdk';
import {
  Badge,
  Button,
  CopyButton,
  SearchInput,
  SegmentedControl,
  Select,
  SelectItem,
  StatusDot,
} from '@dirijen/web-sdk/ui';
import { Trash } from '@phosphor-icons/react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { useEventsApi, useLogsApi } from '../hooks/app-context.tsx';
import {
  formatClock,
  formatEventSummary,
  stringifyWeakCached,
  useCappedStream,
} from '../lib/stream-helpers.ts';
import {
  LOG_LEVEL_OPTIONS,
  LOG_SOURCE_OPTIONS,
  levelVariant,
  MAX_LOG_DISPLAY_ITEMS,
} from './logs-helpers.ts';

export {
  formatClock,
  formatEventSummary,
  MAX_LOG_DISPLAY_ITEMS,
  stringifyWeakCached,
} from './logs-helpers.ts';

export interface LogsPanelProps {
  /** Stream live only while the Logs tab and Inspector pane are actually visible. */
  active: boolean;
  /** Injectable timestamp formatter for deterministic SSR/tests. */
  formatTimestamp?: ((ts: number) => string) | undefined;
}

const LEVEL_OPTIONS = LOG_LEVEL_OPTIONS;
const SOURCE_OPTIONS = LOG_SOURCE_OPTIONS;

const RuntimeLogRow = memo(function RuntimeLogRow({
  entry,
  formatTimestamp,
}: {
  entry: LogEntry;
  formatTimestamp: (ts: number) => string;
}) {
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
              <span className="shrink-0 text-ui-xs tabular-nums text-muted-foreground">
                {formatTimestamp(entry.ts)}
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
              <div className="break-words text-ui-xs text-muted-foreground">
                {stringifyWeakCached(entry.data)}
              </div>
            )}
          </div>
        }
      />
    </div>
  );
});

const EventLogRow = memo(function EventLogRow({
  item,
  formatTimestamp,
}: {
  item: StreamItem;
  formatTimestamp: (ts: number) => string;
}) {
  return (
    <div className="flex flex-col gap-0.5 rounded px-1.5 py-1 hover:bg-accent/40 [content-visibility:auto] [contain-intrinsic-size:auto_2.5rem]">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="shrink-0 text-ui-xs tabular-nums text-muted-foreground">#{item.seq}</span>
        <span className="shrink-0 text-ui-xs tabular-nums text-muted-foreground">
          {formatTimestamp(item.at)}
        </span>
        <Badge variant="secondary" size="xs" mono className="shrink-0">
          {item.stream}
        </Badge>
        {item.sessionId === undefined ? null : (
          <span className="truncate text-ui-xs text-muted-foreground">{item.sessionId}</span>
        )}
      </div>
      <div className="break-words text-foreground">{formatEventSummary(item)}</div>
    </div>
  );
});

/**
 * Live Web & Core log pane rendered inside the right-side Inspector panel.
 */
export function LogsPanel({ active, formatTimestamp = formatClock }: LogsPanelProps) {
  const logsApi = useLogsApi();
  const eventsApi = useEventsApi();

  const [sourceMode, setSourceMode] = useState<'runtime' | 'events'>('runtime');
  const [levelFilter, setLevelFilter] = useState<'all' | LogLevel>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | LogSource>('all');
  const [query, setQuery] = useState('');
  const [following, setFollowing] = useState(true);

  const listRef = useRef<HTMLDivElement>(null);

  const openLogStream = useCallback(
    (emit: (entry: LogEntry) => void) => logsApi.logStream({ limit: 400, onEntry: emit }),
    [logsApi],
  );
  const openEventStream = useCallback(
    (emit: (item: StreamItem) => void) => eventsApi.events({ backfill: true, onItem: emit }),
    [eventsApi],
  );

  const { items: entries, clear: clearEntries } = useCappedStream<LogEntry>({
    active,
    maxItems: MAX_LOG_DISPLAY_ITEMS,
    open: openLogStream,
    keyOf: (entry) => entry.id,
  });
  const { items: eventsLog, clear: clearEvents } = useCappedStream<StreamItem>({
    active: active && sourceMode === 'events',
    maxItems: MAX_LOG_DISPLAY_ITEMS,
    open: openEventStream,
    keyOf: (item) => item.seq,
  });

  const normalizedQuery = query.trim().toLowerCase();

  const filteredEntries = useMemo(
    () =>
      entries.filter((entry) => {
        if (levelFilter !== 'all' && entry.level !== levelFilter) return false;
        if (sourceFilter !== 'all' && entry.source !== sourceFilter) return false;
        if (normalizedQuery === '') return true;
        const hay =
          `${entry.level} ${entry.source} ${entry.message} ${entry.data === undefined ? '' : stringifyWeakCached(entry.data)}`.toLowerCase();
        return hay.includes(normalizedQuery);
      }),
    [entries, levelFilter, normalizedQuery, sourceFilter],
  );

  const filteredEvents = useMemo(
    () =>
      eventsLog.filter((item) => {
        if (normalizedQuery === '') return true;
        const hay = `${item.stream} ${item.sessionId ?? ''} ${stringifyWeakCached(item.event)}`.toLowerCase();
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
              `${formatTimestamp(entry.ts)} [${entry.source}:${entry.level}] ${entry.message}${entry.data === undefined ? '' : ` ${stringifyWeakCached(entry.data)}`}`,
          )
        : filteredEvents.map(
            (item) =>
              `#${item.seq} ${formatTimestamp(item.at)} [${item.stream}] ${item.sessionId ?? '-'} ${formatEventSummary(item)}`,
          ),
    [filteredEntries, filteredEvents, formatTimestamp, sourceMode],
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
            onClick={() => (sourceMode === 'runtime' ? clearEntries() : clearEvents())}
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

      <div className="flex items-center gap-1.5">
        <SearchInput
          aria-label="Search logs"
          value={query}
          onValueChange={setQuery}
          clearLabel="Clear log filter"
          placeholder={
            sourceMode === 'runtime' ? 'Filter logs or JSON…' : 'Filter event type, session, payload…'
          }
          spellCheck={false}
          autoComplete="off"
          className="h-7.5 min-w-0 flex-1 compact:text-ui-xs touch-or-compact:h-9 touch-or-compact:text-ui-xl"
        />
        {sourceMode === 'runtime' ? (
          <>
            <Select
              aria-label="Filter log level"
              value={levelFilter}
              onValueChange={(value) => setLevelFilter(value as typeof levelFilter)}
              className="h-7.5 w-22 shrink-0 touch-or-compact:h-9"
            >
              {LEVEL_OPTIONS.map((lvl) => (
                <SelectItem key={lvl} value={lvl}>
                  {lvl.charAt(0).toUpperCase() + lvl.slice(1)}
                </SelectItem>
              ))}
            </Select>
            <Select
              aria-label="Filter log origin"
              value={sourceFilter}
              onValueChange={(value) => setSourceFilter(value as typeof sourceFilter)}
              className="h-7.5 w-22 shrink-0 touch-or-compact:h-9"
            >
              {SOURCE_OPTIONS.map((src) => (
                <SelectItem key={src} value={src}>
                  {src.charAt(0).toUpperCase() + src.slice(1)}
                </SelectItem>
              ))}
            </Select>
          </>
        ) : null}
      </div>

      <div
        ref={listRef}
        role="log"
        aria-live="polite"
        aria-label={sourceMode === 'runtime' ? 'Runtime logs' : 'Core events'}
        data-no-swipe="true"
        onScroll={(event) => {
          if (!following) return;
          const element = event.currentTarget;
          if (element.scrollHeight - element.scrollTop - element.clientHeight > 32) {
            setFollowing(false);
          }
        }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-lg border border-border bg-background/60 p-1.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/40 type-code"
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
                <RuntimeLogRow key={entry.id} entry={entry} formatTimestamp={formatTimestamp} />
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
              <EventLogRow key={item.seq} item={item} formatTimestamp={formatTimestamp} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
