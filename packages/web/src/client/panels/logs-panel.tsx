import type { LogEntry, LogLevel, LogSource, StreamItem } from '@dirijen/web-sdk';
import { describeError } from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  defineSurface,
  EmptyState,
  LoadingState,
  SearchInput,
  SegmentedControl,
  Select,
  SelectItem,
  StatusDot,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight, PencilSimple, Sparkle, Terminal, Trash } from '@phosphor-icons/react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { useEventsApi, useLogsApi, useOptionalApp } from '../hooks/app-context.tsx';
import { type EventHub, useEventStatus } from '../hooks/event-hub.ts';
import {
  formatClock,
  formatEventSummary,
  stringifyWeakCached,
  useCappedStream,
} from '../lib/stream-helpers.ts';
import { InspectorSubNav } from './inspector-sub-nav.tsx';
import {
  formatRelativeAge,
  LOG_LEVEL_OPTIONS,
  LOG_SOURCE_OPTIONS,
  levelVariant,
  MAX_LOG_DISPLAY_ITEMS,
} from './logs-helpers.ts';
import { PanelErrorAlert } from './panel-error-alert.tsx';

export {
  formatClock,
  formatEventSummary,
  MAX_LOG_DISPLAY_ITEMS,
  stringifyWeakCached,
} from './logs-helpers.ts';

export interface LogsPanelProps {
  /** The open chat. Core events are limited to it until "All chats" is chosen. */
  readonly sessionId?: string | undefined;
  /** Stream live only while the Logs tab and Inspector pane are actually visible. */
  active: boolean;
  /** Injectable timestamp formatter for deterministic SSR/tests. */
  formatTimestamp?: ((ts: number) => string) | undefined;
}

const LEVEL_OPTIONS = LOG_LEVEL_OPTIONS;
const SOURCE_OPTIONS = LOG_SOURCE_OPTIONS;

const NOOP_EVENT_STATUS = { connected: true, error: null, lastSeq: 0 };
const NOOP_EVENT_HUB: EventHub = {
  subscribe: () => () => undefined,
  observeStatus: () => () => undefined,
  status: () => NOOP_EVENT_STATUS,
  recent: () => [],
  close: () => undefined,
};

const RuntimeLogRow = memo(function RuntimeLogRow({
  entry,
  formatTimestamp,
}: {
  entry: LogEntry;
  formatTimestamp: (ts: number) => string;
}) {
  const [expanded, setExpanded] = useState(false);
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
          // One line until asked: a wrapped payload per row reads like a raw console.
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="flex h-auto w-full flex-col items-stretch gap-0.5 rounded px-1.5 py-1 text-left font-normal whitespace-normal select-text hover:bg-accent/40 coarse:min-h-11"
          >
            <span className="flex flex-wrap items-center gap-1.5">
              <span className="shrink-0 text-ui-xs tabular-nums text-muted-foreground">
                {formatTimestamp(entry.ts)}
              </span>
              <Badge variant={levelVariant(entry.level)} size="xs" className="shrink-0">
                {entry.level}
              </Badge>
              <Badge variant="secondary" size="xs" mono className="shrink-0">
                {entry.source}
              </Badge>
            </span>
            <span className={expanded ? 'break-words text-foreground' : 'truncate text-foreground'}>
              {entry.message}
            </span>
            {entry.data === undefined ? null : (
              <span
                className={
                  expanded
                    ? 'break-words text-ui-xs text-muted-foreground'
                    : 'truncate text-ui-xs text-muted-foreground'
                }
              >
                {stringifyWeakCached(entry.data)}
              </span>
            )}
          </Button>
        }
      />
    </div>
  );
});

/** Picks the glyph for an activity row from what the event says it did. */
type ActivityIcon = typeof Terminal;

function activityIconFor(summary: string): ActivityIcon {
  if (/edit|write|patch|file/i.test(summary)) return PencilSimple;
  if (/bash|shell|run|command|exec|test|task/i.test(summary)) return Terminal;
  return Sparkle;
}

/** One session activity line: glyph, what happened, and how long ago. */
const EventLogRow = memo(function EventLogRow({ item, now }: { item: StreamItem; now: number }) {
  const summary = formatEventSummary(item);
  const Icon = activityIconFor(summary);
  return (
    <div
      title={`#${item.seq} · ${item.stream}${item.sessionId === undefined ? '' : ` · ${item.sessionId}`}`}
      className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent/40 [content-visibility:auto] [contain-intrinsic-size:auto_2rem]"
    >
      <Icon size={14} className="shrink-0 text-muted-foreground" aria-hidden={true} />
      <span className="min-w-0 flex-1 truncate text-ui-sm text-foreground">{summary}</span>
      <time
        dateTime={new Date(item.at).toISOString()}
        className="shrink-0 text-ui-xs tabular-nums text-muted-foreground"
      >
        {formatRelativeAge(item.at, now)}
      </time>
    </div>
  );
});

export const LogsPanel = defineSurface('inspector.logs', LogsPanelView);

/**
 * Live Web & Core log pane rendered inside the right-side Inspector panel.
 */
function LogsPanelView({ active, sessionId, formatTimestamp = formatClock }: LogsPanelProps) {
  const logsApi = useLogsApi();
  const eventsApi = useEventsApi();
  const optionalApp = useOptionalApp();
  const hubStatus = useEventStatus(optionalApp?.events ?? NOOP_EVENT_HUB);

  const [sourceMode, setSourceMode] = useState<'runtime' | 'events'>('runtime');
  const [levelFilter, setLevelFilter] = useState<'all' | LogLevel>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | LogSource>('all');
  const [query, setQuery] = useState('');
  const [following, setFollowing] = useState(true);
  const [logStreamError, setLogStreamError] = useState<string | null>(null);
  const [eventStreamError, setEventStreamError] = useState<string | null>(null);

  const [logAttempt, setLogAttempt] = useState(0);
  const [eventAttempt, setEventAttempt] = useState(0);
  const [logOpened, setLogOpened] = useState(false);
  const [eventOpened, setEventOpened] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [allChats, setAllChats] = useState(false);
  const chatId = allChats ? undefined : sessionId;

  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (active) setLogStreamError(null);
  }, [active]);

  useEffect(() => {
    if (active && sourceMode === 'events') setEventStreamError(null);
  }, [active, sourceMode]);

  // A retry bumps its attempt counter, which re-opens the stream through the hook.
  const openLogStream = useCallback(
    (emit: (entry: LogEntry) => void) => {
      void logAttempt; // A retry must rebuild this callback so the stream reopens.
      setLogOpened(false);
      setLogStreamError(null);
      return logsApi.logStream({
        limit: 400,
        onEntry: emit,
        onOpen: () => {
          setLogStreamError(null);
          setLogOpened(true);
        },
        onError: (err) => setLogStreamError(describeError(err, 'Stream disconnected')),
      });
    },
    [logsApi, logAttempt],
  );
  const openEventStream = useCallback(
    (emit: (item: StreamItem) => void) => {
      void eventAttempt; // A retry must rebuild this callback so the stream reopens.
      setEventOpened(false);
      setEventStreamError(null);
      return eventsApi.events({
        backfill: true,
        onItem: emit,
        onOpen: () => {
          setEventStreamError(null);
          setEventOpened(true);
        },
        onError: (err) => setEventStreamError(describeError(err, 'Stream disconnected')),
      });
    },
    [eventsApi, eventAttempt],
  );

  const activeLogError = logStreamError;
  const activeEventError = eventStreamError ?? (optionalApp !== null ? hubStatus.error : null);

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
        // Events that belong to no chat are host-wide, so they stay visible.
        if (chatId !== undefined && item.sessionId !== undefined && item.sessionId !== chatId) return false;
        if (normalizedQuery === '') return true;
        const hay = `${item.stream} ${item.sessionId ?? ''} ${stringifyWeakCached(item.event)}`.toLowerCase();
        return hay.includes(normalizedQuery);
      }),
    [chatId, eventsLog, normalizedQuery],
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

  const isRuntime = sourceMode === 'runtime';
  const visibleCount = isRuntime ? filteredEntries.length : filteredEvents.length;
  const streamCount = isRuntime ? entries.length : eventsLog.length;
  const streamError = isRuntime ? activeLogError : activeEventError;
  const streamOpened = isRuntime ? logOpened : eventOpened;
  const retryStream = isRuntime
    ? () => setLogAttempt((attempt) => attempt + 1)
    : () => setEventAttempt((attempt) => attempt + 1);
  const resetFilters = () => {
    setLevelFilter('all');
    setSourceFilter('all');
    setQuery('');
  };
  const now = Date.now();

  const renderStreamState = () => {
    if (streamCount === 0) {
      if (streamError !== null) {
        return (
          <PanelErrorAlert
            title="Could not read logs"
            description="Retry to load the session log."
            onRetry={retryStream}
          />
        );
      }
      if (!streamOpened) {
        return <LoadingState size="list-tall" role="status" data-ui="panel-state" label="Loading activity" />;
      }
      return (
        <EmptyState
          size="compact"
          icon={<Terminal size={20} aria-hidden="true" />}
          title="No activity yet"
          hint="Logs appear here as the session runs."
        />
      );
    }
    if (visibleCount === 0) {
      return (
        <div
          data-ui={isRuntime ? 'logs-standby' : 'events-standby'}
          className="flex items-center gap-2 px-2 py-2 text-ui-xs text-muted-foreground"
        >
          <StatusDot tone="info" />
          <span>
            {isRuntime
              ? 'No log entries match the current filter.'
              : 'No core events match the current filter.'}
          </span>
          <Button type="button" variant="ghost" size="xs" onClick={resetFilters} className="min-h-8 px-2">
            Reset filters
          </Button>
        </div>
      );
    }
    if (isRuntime) {
      return (
        <div className="space-y-1">
          {filteredEntries.map((entry) => (
            <RuntimeLogRow key={entry.id} entry={entry} formatTimestamp={formatTimestamp} />
          ))}
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-0.5">
        {filteredEvents.map((item) => (
          <EventLogRow key={item.seq} item={item} now={now} />
        ))}
      </div>
    );
  };

  return (
    <div data-slot="inspector-logs" className="flex min-h-0 flex-1 flex-col">
      <InspectorSubNav>
        <SegmentedControl
          aria-label="Log source view"
          fullWidth
          size="sm"
          className="min-w-0 flex-1"
          value={sourceMode}
          onValueChange={setSourceMode}
          options={[
            { value: 'runtime', label: `Runtime (${filteredEntries.length})` },
            { value: 'events', label: `Core events (${filteredEvents.length})` },
          ]}
        />
      </InspectorSubNav>
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-3">
        <Collapsible open={toolsOpen} onOpenChange={setToolsOpen} className="flex flex-col gap-2">
          <CollapsibleTrigger className="flex h-8 w-full items-center justify-between gap-2 rounded-md px-1 text-ui-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none touch-or-compact:min-h-11">
            <span>Filters and tools</span>
            <CaretRight
              size={12}
              aria-hidden="true"
              className={cn('transition-transform', toolsOpen && 'rotate-90')}
            />
          </CollapsibleTrigger>
          <CollapsibleContent className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <SearchInput
                aria-label="Search logs"
                value={query}
                onValueChange={setQuery}
                clearLabel="Clear log filter"
                placeholder={isRuntime ? 'Filter logs…' : 'Filter events…'}
                spellCheck={false}
                autoComplete="off"
                wrapperClassName="min-w-30 flex-1"
                className="h-7.5 compact:text-ui-xs touch-or-compact:h-11 touch-or-compact:text-ui-xl"
              />
            </div>

            {isRuntime ? (
              <div className="grid grid-cols-2 gap-1.5">
                <Select
                  aria-label="Filter log level"
                  value={levelFilter}
                  onValueChange={(value) => setLevelFilter(value as typeof levelFilter)}
                  wrapperClassName="min-w-0 w-full"
                  className="h-7.5 w-full touch-or-compact:h-11"
                >
                  {LEVEL_OPTIONS.map((lvl) => (
                    <SelectItem key={lvl} value={lvl}>
                      {lvl === 'all' ? 'All levels' : lvl.charAt(0).toUpperCase() + lvl.slice(1)}
                    </SelectItem>
                  ))}
                </Select>
                <Select
                  aria-label="Filter log origin"
                  value={sourceFilter}
                  onValueChange={(value) => setSourceFilter(value as typeof sourceFilter)}
                  wrapperClassName="min-w-0 w-full"
                  className="h-7.5 w-full touch-or-compact:h-11"
                >
                  {SOURCE_OPTIONS.map((src) => (
                    <SelectItem key={src} value={src}>
                      {src === 'all' ? 'All sources' : src.charAt(0).toUpperCase() + src.slice(1)}
                    </SelectItem>
                  ))}
                </Select>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-1">
              {!isRuntime && sessionId !== undefined ? (
                <Button
                  type="button"
                  size="xs"
                  variant={allChats ? 'secondary' : 'outline'}
                  aria-pressed={allChats}
                  onClick={() => setAllChats((current) => !current)}
                  className="mr-auto h-7 touch-or-compact:h-11"
                >
                  All chats
                </Button>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant={following ? 'secondary' : 'outline'}
                onClick={() => setFollowing((current) => !current)}
                title={following ? 'Pause auto-scroll' : 'Resume auto-scroll'}
                className="h-7 gap-1.5 touch-or-compact:h-11"
              >
                <span>{following ? 'Live' : 'Paused'}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                aria-label="Clear view"
                title="Clear displayed logs"
                onClick={() => (isRuntime ? clearEntries() : clearEvents())}
                className="h-7 gap-1 text-muted-foreground hover:text-foreground touch-or-compact:h-11"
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
                className="touch-or-compact:h-11"
              />
            </div>
          </CollapsibleContent>
        </Collapsible>

        {isRuntime && activeLogError !== null && filteredEntries.length > 0 ? (
          <Alert variant="destructive" className="py-1.5">
            <AlertDescription className="text-ui-xs">{`Log stream disconnected: ${activeLogError}`}</AlertDescription>
          </Alert>
        ) : null}
        {!isRuntime && activeEventError !== null && filteredEvents.length > 0 ? (
          <Alert variant="destructive" className="py-1.5">
            <AlertDescription className="text-ui-xs">{`Event stream disconnected: ${activeEventError}`}</AlertDescription>
          </Alert>
        ) : null}

        <div
          ref={listRef}
          role="log"
          aria-live="polite"
          aria-label={isRuntime ? 'Runtime logs' : 'Core events'}
          data-no-swipe="true"
          onScroll={(event) => {
            if (!following) return;
            const element = event.currentTarget;
            if (element.scrollHeight - element.scrollTop - element.clientHeight > 32) {
              setFollowing(false);
            }
          }}
          className={cn(
            'min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none focus-visible:ring-3 focus-visible:ring-ring/40',
            // The log box frames rows only; state cards sit bare, as in the design.
            isRuntime && streamCount > 0 && visibleCount > 0
              ? 'rounded-lg border border-border bg-background/60 p-1.5 type-code'
              : 'px-0.5',
          )}
        >
          {renderStreamState()}
        </div>
      </div>
    </div>
  );
}
