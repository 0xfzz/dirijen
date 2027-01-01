/**
 * Activity tab: live, filterable, humanized coordination journal with
 * correlated trace rows, expandable raw details, auto-follow, and history.
 */

import type { CoordJournalEventDto, CoordMessageDto, CoordParticipantDto } from '@dirijen/web-sdk/client';
import { coordinationEventFormatterExtensionPoint } from '@dirijen/web-sdk/client';
import { useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  defineSurface,
  EmptyState,
  ListFrame,
  PanelHeaderBar,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SearchInput,
  StatusDot,
} from '@dirijen/web-sdk/ui';
import { ArrowDown, CaretRight, Clock, FunnelSimple, WarningCircle } from '@phosphor-icons/react';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { coordinationErrorCopy } from '../lib/coordination-target-errors.ts';
import { buildParticipantIndex, correlateActivityItems, eventMatchesParticipant } from './activity-model.ts';
import {
  ActivityFilterSelects,
  DayHeader,
  GroupedActivityRow,
  groupEntriesByDay,
  RawActivityRow,
  stringifyActivityData,
  timestampRowOnDemand,
} from './activity-view-parts.tsx';
import {
  COORDINATION_EVENT_CATEGORIES,
  type CoordinationEventCategory,
  type CoordinationEventFormatter,
  coordinationEventFormatterFor,
} from './registry.ts';

export const ActivityView = defineSurface('agents.activity', ActivityViewView);

function ActivityViewView({
  events,
  participants,
  messages = [],
  truncated,
  onSelectParticipant,
  onOpenInbox,
  onOpenWorkspace,
  onLoadOlder,
}: {
  readonly events: readonly CoordJournalEventDto[];
  readonly participants: readonly CoordParticipantDto[];
  readonly messages?: readonly CoordMessageDto[];
  readonly truncated: boolean;
  readonly onSelectParticipant?: ((participantId: string) => void) | undefined;
  readonly onOpenInbox?: (() => void) | undefined;
  readonly onOpenWorkspace?: ((participantId: string) => void) | undefined;
  readonly onLoadOlder?: (() => Promise<number>) | undefined;
}) {
  const contributions = useExtensionContributions(coordinationEventFormatterExtensionPoint);
  const extraFormatters = useMemo<CoordinationEventFormatter[]>(
    () =>
      contributions.map((contribution) => {
        const spec = contribution.spec;
        const category = spec.category;
        const icon = category === 'workspace' ? Clock : category === 'attention' ? WarningCircle : CaretRight;
        return {
          ...spec,
          icon,
          tone: 'neutral' as const,
        };
      }),
    [contributions],
  );
  const formatterFor = useMemo(
    () => (type: string) => coordinationEventFormatterFor(type, extraFormatters),
    [extraFormatters],
  );
  const messageById = useMemo(() => new Map(messages.map((message) => [message.id, message])), [messages]);
  const index = useMemo(() => buildParticipantIndex(participants), [participants]);

  const [category, setCategory] = useState<CoordinationEventCategory>('all');
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'grouped' | 'raw'>('grouped');
  const [follow, setFollow] = useState(true);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [newCount, setNewCount] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exhausted, setExhausted] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastLengthRef = useRef(events.length);
  const didInitialScrollRef = useRef(false);

  useLayoutEffect(() => {
    if (didInitialScrollRef.current) return;
    didInitialScrollRef.current = true;
    if (!follow) return;
    const element = scrollRef.current;
    if (element !== null) element.scrollTop = element.scrollHeight;
  }, [follow]);

  useEffect(() => {
    const previous = lastLengthRef.current;
    lastLengthRef.current = events.length;
    if (events.length <= previous) return;
    const added = events.length - previous;
    if (added > 0) setExhausted(false);
    if (follow) {
      const element = scrollRef.current;
      if (element !== null) element.scrollTop = element.scrollHeight;
      setNewCount(0);
    } else {
      setNewCount((count) => count + added);
    }
  }, [events.length, follow]);

  const correlatedItems = useMemo(
    () => correlateActivityItems(events, participants, messages, { formatterFor, messageById }),
    [events, formatterFor, messageById, messages, participants],
  );
  const selectedParticipant = subjectFilter !== 'all' ? index.resolve(subjectFilter) : undefined;

  const filteredItems = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return correlatedItems.filter((item) => {
      if (category !== 'all' && item.category !== category) {
        const matchesCategory = item.events.some((event) => formatterFor(event.type).category === category);
        if (!matchesCategory) return false;
      }
      if (selectedParticipant !== undefined) {
        const matchesAgent =
          item.participantIds.includes(selectedParticipant.id) ||
          item.events.some((event) => eventMatchesParticipant(event, selectedParticipant, index));
        if (!matchesAgent) return false;
      }
      if (normalizedQuery !== '') {
        const parts: string[] = [item.title, item.summary ?? ''];
        for (const event of item.events) {
          const formatter = formatterFor(event.type);
          const context = { type: event.type, data: event.data, messageById };
          parts.push(
            event.type,
            formatter.title(context),
            formatter.summary?.(context) ?? '',
            stringifyActivityData(event.data),
          );
        }
        if (!parts.join(' ').toLowerCase().includes(normalizedQuery)) return false;
      }
      return true;
    });
  }, [category, correlatedItems, formatterFor, index, messageById, query, selectedParticipant]);

  const filteredEvents = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return events.filter((event) => {
      const formatter = formatterFor(event.type);
      if (category !== 'all' && formatter.category !== category) return false;
      if (selectedParticipant !== undefined && !eventMatchesParticipant(event, selectedParticipant, index)) {
        return false;
      }
      if (normalizedQuery !== '') {
        const context = { type: event.type, data: event.data, messageById };
        const haystack =
          `${event.type} ${formatter.title(context)} ${formatter.summary?.(context) ?? ''} ${stringifyActivityData(event.data)}`.toLowerCase();
        if (!haystack.includes(normalizedQuery)) return false;
      }
      return true;
    });
  }, [category, events, formatterFor, index, messageById, query, selectedParticipant]);

  const groupedItemsByDay = useMemo(
    () => groupEntriesByDay(filteredItems, (item) => item.at),
    [filteredItems],
  );
  const groupedEventsByDay = useMemo(
    () => groupEntriesByDay(filteredEvents, (event) => event.ts),
    [filteredEvents],
  );

  const scrollToLatest = (): void => {
    const element = scrollRef.current;
    if (element !== null) element.scrollTop = element.scrollHeight;
    setFollow(true);
    setNewCount(0);
  };

  const loadOlder = async (): Promise<void> => {
    if (onLoadOlder === undefined) return;
    setLoadingOlder(true);
    setLoadError(null);
    try {
      const loaded = await onLoadOlder();
      if (loaded === 0) setExhausted(true);
      setLoadError(null);
    } catch (caught) {
      setLoadError(coordinationErrorCopy(caught).message);
    } finally {
      setLoadingOlder(false);
    }
  };

  const filtersActive = category !== 'all' || subjectFilter !== 'all' || query.trim() !== '';
  const activeFilterCount = (category !== 'all' ? 1 : 0) + (subjectFilter !== 'all' ? 1 : 0);
  const activeCategoryLabel =
    COORDINATION_EVENT_CATEGORIES.find((entry) => entry.id === category)?.label ?? category;
  const selectedSubjectLabel =
    selectedParticipant?.name?.trim() || selectedParticipant?.role || subjectFilter;
  const showLoadOlder = truncated && !exhausted;
  const visibleCount = mode === 'grouped' ? filteredItems.length : filteredEvents.length;

  let list: ReactNode;
  if (visibleCount === 0) {
    list = (
      <div className="p-3">
        <EmptyState
          variant="list"
          title={events.length === 0 ? 'No journal events recorded yet.' : 'No events match these filters.'}
          {...(events.length === 0 ? {} : { hint: 'Adjust the category, agent, or search filter.' })}
          action={
            events.length > 0 && filtersActive ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="touch-or-compact:min-h-11"
                onClick={() => {
                  setCategory('all');
                  setSubjectFilter('all');
                  setQuery('');
                }}
              >
                Reset filters
              </Button>
            ) : undefined
          }
        />
      </div>
    );
  } else if (mode === 'grouped') {
    list = (
      <>
        {timestampRowOnDemand(showLoadOlder, loadingOlder, onLoadOlder, loadOlder, loadError)}
        {groupedItemsByDay.map((group) => (
          <div key={`${group.day}:${group.entries[0]?.firstSeq ?? 0}`}>
            <DayHeader day={group.day} ts={group.latestTs} />
            <ListFrame variant="bare">
              {group.entries.map((item) => (
                <div
                  key={item.id}
                  className="[content-visibility:auto] [contain-intrinsic-size:auto_2.75rem]"
                >
                  <GroupedActivityRow
                    item={item}
                    index={index}
                    formatterFor={formatterFor}
                    onSelectParticipant={onSelectParticipant}
                    onOpenInbox={onOpenInbox}
                    onOpenWorkspace={onOpenWorkspace}
                  />
                </div>
              ))}
            </ListFrame>
          </div>
        ))}
      </>
    );
  } else {
    list = (
      <>
        {timestampRowOnDemand(showLoadOlder, loadingOlder, onLoadOlder, loadOlder, loadError)}
        {groupedEventsByDay.map((group) => (
          <div key={`${group.day}:${group.entries[0]?.seq ?? 0}`}>
            <DayHeader day={group.day} ts={group.latestTs} />
            <ListFrame variant="bare">
              {group.entries.map((event) => (
                <div
                  key={event.seq}
                  className="[content-visibility:auto] [contain-intrinsic-size:auto_2.75rem]"
                >
                  <RawActivityRow
                    event={event}
                    index={index}
                    formatter={formatterFor(event.type)}
                    messageById={messageById}
                    onSelectParticipant={onSelectParticipant}
                    onOpenInbox={onOpenInbox}
                    onOpenWorkspace={onOpenWorkspace}
                  />
                </div>
              ))}
            </ListFrame>
          </div>
        ))}
      </>
    );
  }

  return (
    <div data-ui="coordination-activity-view" className="flex min-h-0 flex-1 flex-col">
      <PanelHeaderBar>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <SearchInput
              aria-label="Search activity"
              value={query}
              onValueChange={setQuery}
              placeholder="Filter events…"
              wrapperClassName="min-w-0 flex-1"
              className="h-7 text-ui-xs touch-or-compact:h-9 touch-or-compact:text-ui-xl"
            />
            <ActivityFilterSelects
              inline
              category={category}
              onCategoryChange={setCategory}
              subjectFilter={subjectFilter}
              onSubjectFilterChange={setSubjectFilter}
              participants={participants}
            />
            <div className="shrink-0 @[33.75rem]/inspector:hidden">
              <Popover open={filtersOpen} onOpenChange={setFiltersOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Filter activity"
                    title="Filter activity"
                    className="relative size-7 shrink-0 text-muted-foreground hover:text-foreground touch-or-compact:size-9"
                  >
                    <FunnelSimple size={14} aria-hidden="true" />
                    {activeFilterCount > 0 ? (
                      <Badge
                        variant="warning"
                        size="count"
                        className="absolute -top-0.5 -right-0.5 h-4 min-w-4 px-1 text-ui-xs"
                      >
                        {activeFilterCount}
                      </Badge>
                    ) : null}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" variant="compact" className="w-64">
                  <ActivityFilterSelects
                    category={category}
                    onCategoryChange={setCategory}
                    subjectFilter={subjectFilter}
                    onSubjectFilterChange={setSubjectFilter}
                    participants={participants}
                  />
                </PopoverContent>
              </Popover>
            </div>
            <Button
              type="button"
              size="xs"
              variant={mode === 'raw' ? 'secondary' : 'ghost'}
              aria-pressed={mode === 'raw'}
              title={mode === 'raw' ? 'Show grouped activity' : 'Show raw events'}
              className="h-7 shrink-0 px-1.5 touch-or-compact:min-h-11"
              onClick={() => setMode((previous) => (previous === 'grouped' ? 'raw' : 'grouped'))}
            >
              <span>Raw</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant={follow ? 'secondary' : 'outline'}
              onClick={() => {
                if (follow) {
                  setFollow(false);
                } else {
                  scrollToLatest();
                }
              }}
              aria-pressed={follow}
              title={
                follow ? 'Following newest events — click to pause' : 'Paused — click to follow newest events'
              }
              className="h-7 shrink-0 gap-1.5 px-1.5 touch-or-compact:min-h-11"
            >
              <StatusDot tone={follow ? 'success' : 'neutral'} pulse={follow} />
              <span>{follow ? 'Live' : 'Paused'}</span>
            </Button>
          </div>
          {activeFilterCount > 0 ? (
            <div className="flex flex-wrap items-center gap-1" data-ui="coordination-activity-filter-chips">
              {category !== 'all' ? (
                <Badge
                  variant="outline"
                  size="sm"
                  shape="pill"
                  className="h-6 gap-0.5 pr-0.5 pl-1.5 text-ui-xs text-foreground"
                  onRemove={() => setCategory('all')}
                  removeLabel={`Remove ${activeCategoryLabel} filter`}
                >
                  {activeCategoryLabel}
                </Badge>
              ) : null}
              {subjectFilter !== 'all' ? (
                <Badge
                  variant="outline"
                  size="sm"
                  shape="pill"
                  className="h-6 gap-0.5 pr-0.5 pl-1.5 text-ui-xs text-foreground"
                  onRemove={() => setSubjectFilter('all')}
                  removeLabel={`Remove ${selectedSubjectLabel} filter`}
                >
                  {selectedSubjectLabel}
                </Badge>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="h-6 px-1.5 text-ui-xs text-muted-foreground"
                onClick={() => {
                  setCategory('all');
                  setSubjectFilter('all');
                }}
              >
                Clear
              </Button>
            </div>
          ) : null}
          {truncated ? (
            <Alert variant="default" className="px-2.5 py-1.5 text-ui-xs">
              <AlertDescription className="text-ui-xs">
                Older events were pruned by retention; showing the newest window.
              </AlertDescription>
            </Alert>
          ) : null}
        </div>
      </PanelHeaderBar>

      <div
        ref={scrollRef}
        data-ui="coordination-activity-scroll"
        className="relative min-h-0 flex-1 overflow-y-auto px-0 pb-3 pt-0"
        onScroll={(event) => {
          const element = event.currentTarget;
          const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 40;
          if (atBottom) {
            setFollow(true);
            setNewCount(0);
          } else if (follow) {
            setFollow(false);
          }
        }}
      >
        {list}
      </div>

      {newCount > 0 ? (
        <div className="pointer-events-none sticky bottom-2 z-20 flex justify-center">
          <Button
            type="button"
            size="xs"
            variant="secondary"
            className="pointer-events-auto shadow-elev-2"
            onClick={scrollToLatest}
          >
            <ArrowDown size={12} aria-hidden="true" />
            <span>{`${newCount} new event${newCount === 1 ? '' : 's'}`}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
