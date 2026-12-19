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
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  EmptyState,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SearchInput,
  Select,
  SelectItem,
  Slot,
  StatusDot,
} from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowDown,
  CaretRight,
  CheckCircle,
  Clock,
  FunnelSimple,
  HandPalm,
  type Icon,
  Prohibit,
  WarningCircle,
  X,
  XCircle,
} from '@phosphor-icons/react';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  buildParticipantIndex,
  type CorrelatedActivityItem,
  correlateActivityItems,
  eventMatchesParticipant,
  type ParticipantIndex,
  resolveEventParticipants,
} from './activity-model.ts';
import { ConnectedAgentAvatar, participantAvatarId } from './connected-agent-avatar.tsx';
import { coordinationErrorCopy } from './coordination-target-errors.ts';
import { formatClockTime } from './message-text.ts';
import {
  COORDINATION_EVENT_CATEGORIES,
  type CoordinationEventCategory,
  type CoordinationEventFormatter,
  type CoordinationTone,
  coordinationEventFormatterFor,
} from './registry.ts';

function dayLabel(ts: number): string {
  const date = new Date(ts);
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

function relativeDayLabel(ts: number): string {
  const relative = formatRelativeTime(ts);
  return relative === 'now' ? 'just now' : `${relative} ago`;
}

const activityJsonCache = new WeakMap<object, string>();

function stringifyActivityData(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    try {
      return JSON.stringify(value) ?? '';
    } catch {
      return String(value);
    }
  }
  const cached = activityJsonCache.get(value);
  if (cached !== undefined) return cached;
  let text: string;
  try {
    text = JSON.stringify(value) ?? '';
  } catch {
    text = String(value);
  }
  activityJsonCache.set(value, text);
  return text;
}

function formatDataValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function toneClass(tone: CoordinationTone): string {
  if (tone === 'info') return 'text-info';
  if (tone === 'success') return 'text-positive';
  if (tone === 'warning') return 'text-warning';
  if (tone === 'danger') return 'text-destructive';
  return 'text-muted-foreground';
}

function itemIcon(
  item: CorrelatedActivityItem,
  formatterFor: (type: string) => CoordinationEventFormatter,
): Icon {
  if (item.kind === 'completion') {
    if (item.title === 'Cancelled') return Prohibit;
    if (item.tone === 'danger') return XCircle;
    if (item.tone === 'warning') return WarningCircle;
    return CheckCircle;
  }
  if (item.kind === 'escalation') {
    return item.tone === 'success' || item.tone === 'neutral' ? CheckCircle : HandPalm;
  }
  if (item.kind === 'question') {
    return item.tone === 'success' ? CheckCircle : WarningCircle;
  }
  return formatterFor(item.eventType).icon;
}

interface DayBucket<T> {
  readonly day: string;
  latestTs: number;
  readonly entries: T[];
}

function groupEntriesByDay<T>(entries: readonly T[], timestampOf: (entry: T) => number): DayBucket<T>[] {
  const groups: DayBucket<T>[] = [];
  for (const entry of entries) {
    const ts = timestampOf(entry);
    const day = dayLabel(ts);
    const last = groups[groups.length - 1];
    if (last !== undefined && last.day === day) {
      last.entries.push(entry);
      if (ts > last.latestTs) last.latestTs = ts;
    } else {
      groups.push({ day, latestTs: ts, entries: [entry] });
    }
  }
  return groups;
}

function DayHeader({ day, ts }: { readonly day: string; readonly ts: number }) {
  return (
    <div className="sticky top-0 z-10 border-b border-border/50 bg-sidebar/95 px-3 py-1.5 text-ui-2xs font-medium text-muted-foreground backdrop-blur-xs">
      {`${day} · ${relativeDayLabel(ts)}`}
    </div>
  );
}

function ActionButton({ label, onClick }: { readonly label: string; readonly onClick: () => void }) {
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      className="h-auto min-h-7 px-1.5 text-ui-2xs touch-or-compact:min-h-11"
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

function EventDataList({ entries }: { readonly entries: readonly [string, unknown][] }) {
  if (entries.length === 0) return null;
  return (
    <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-ui-2xs">
      {entries.map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="font-mono text-muted-foreground">{key}</dt>
          <dd className="m-0 min-w-0 break-words font-mono text-foreground/90">{formatDataValue(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function RawEventBlock({
  event,
  onSelectParticipant,
  onOpenInbox,
  onOpenWorkspace,
  index,
}: {
  readonly event: CoordJournalEventDto;
  readonly onSelectParticipant?: ((participantId: string) => void) | undefined;
  readonly onOpenInbox?: (() => void) | undefined;
  readonly onOpenWorkspace?: ((participantId: string) => void) | undefined;
  readonly index: ParticipantIndex;
}) {
  const entries = Object.entries(event.data).filter(([, value]) => value !== undefined);
  const primary = resolveEventParticipants(event, index).primary;
  const workspaceParticipant = primary?.id ?? event.subjectId;
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="outline" size="sm" className="font-mono text-ui-2xs">
          {`#${event.seq}`}
        </Badge>
        <Badge variant="secondary" size="sm" className="font-mono text-ui-2xs">
          {event.type}
        </Badge>
        <CopyButton
          text={event.type}
          label="Copy event type"
          idleText=""
          copiedText=""
          iconSize={11}
          className="h-auto min-h-7 px-1.5 touch-or-compact:min-h-11"
        />
        <span
          className="ml-auto font-mono text-ui-2xs tabular-nums text-muted-foreground"
          title={new Date(event.ts).toISOString()}
        >
          {formatClockTime(event.ts)}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {primary !== undefined && onSelectParticipant !== undefined ? (
          <ActionButton label="Open agent" onClick={() => onSelectParticipant(primary.id)} />
        ) : null}
        {event.type.startsWith('workspace.') &&
        workspaceParticipant !== undefined &&
        onOpenWorkspace !== undefined ? (
          <ActionButton label="Open workspace" onClick={() => onOpenWorkspace(workspaceParticipant)} />
        ) : null}
        {event.type.startsWith('message.') && onOpenInbox !== undefined ? (
          <ActionButton label="Open Inbox" onClick={onOpenInbox} />
        ) : null}
      </div>
      <Slot id="agents.activity.event.actions" context={{ event }} />
      <EventDataList entries={entries} />
    </div>
  );
}

function GroupedActivityRow({
  item,
  index,
  formatterFor,
  onSelectParticipant,
  onOpenInbox,
  onOpenWorkspace,
}: {
  readonly item: CorrelatedActivityItem;
  readonly index: ParticipantIndex;
  readonly formatterFor: (type: string) => CoordinationEventFormatter;
  readonly onSelectParticipant?: ((participantId: string) => void) | undefined;
  readonly onOpenInbox?: (() => void) | undefined;
  readonly onOpenWorkspace?: ((participantId: string) => void) | undefined;
}) {
  const Icon = itemIcon(item, formatterFor);
  const primary = item.participantId !== undefined ? index.resolve(item.participantId) : undefined;
  const name = primary !== undefined ? primary.name?.trim() || primary.role : undefined;
  const clockLabel = formatClockTime(item.at);
  const ariaLabel = ['Event', name, item.title, item.summary, clockLabel]
    .filter((part): part is string => part !== undefined && part !== '')
    .join(' · ');
  const avatarId =
    primary !== undefined
      ? participantAvatarId(primary)
      : (item.participantId ?? item.events[0]?.subjectId ?? item.id);
  const workspaceEvent = item.events.find((event) => event.type.startsWith('workspace.'));
  const workspaceParticipant =
    workspaceEvent !== undefined
      ? (resolveEventParticipants(workspaceEvent, index).primary?.id ?? workspaceEvent.subjectId)
      : undefined;
  const showInbox =
    onOpenInbox !== undefined &&
    (item.kind === 'escalation' ||
      item.kind === 'question' ||
      item.messageId !== undefined ||
      item.events.some((event) => event.type.startsWith('message.')));

  return (
    <Collapsible>
      <div data-ui="coordination-activity-item" data-kind={item.kind} data-event-type={item.eventType}>
        <CollapsibleTrigger
          className="group flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-muted/35 touch-or-compact:min-h-11"
          aria-label={ariaLabel}
        >
          <span
            className={cn('mt-0.5 flex size-4 shrink-0 items-center justify-center', toneClass(item.tone))}
            aria-hidden="true"
          >
            <Icon size={14} />
          </span>
          <ConnectedAgentAvatar
            id={avatarId}
            role={primary?.role}
            size={16}
            animation={primary?.state === 'running' ? 'bounce' : 'idle'}
          />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              {name !== undefined ? (
                <span className="max-w-28 shrink-0 truncate text-ui-xs font-medium text-foreground">
                  {name}
                </span>
              ) : null}
              <span className="min-w-0 flex-1 truncate text-ui-xs">
                <span className="font-medium text-foreground">{item.title}</span>
                {item.summary !== undefined && item.summary !== '' ? (
                  <span className="text-muted-foreground">{` · ${item.summary}`}</span>
                ) : null}
              </span>
              <span
                className="ml-auto shrink-0 font-mono text-ui-2xs tabular-nums text-muted-foreground"
                title={new Date(item.at).toISOString()}
              >
                {clockLabel}
              </span>
            </span>
          </span>
          <CaretRight
            size={10}
            className="mt-1 shrink-0 text-muted-foreground/60 transition-transform group-data-[state=open]:rotate-90"
            aria-hidden="true"
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-2 border-t border-border/40 bg-muted/10 px-3 py-2">
          {primary !== undefined && onSelectParticipant !== undefined ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <ActionButton label="Open agent" onClick={() => onSelectParticipant(primary.id)} />
              {showInbox ? <ActionButton label="Open Inbox" onClick={() => onOpenInbox?.()} /> : null}
              {workspaceParticipant !== undefined && onOpenWorkspace !== undefined ? (
                <ActionButton label="Open workspace" onClick={() => onOpenWorkspace(workspaceParticipant)} />
              ) : null}
            </div>
          ) : showInbox || (workspaceParticipant !== undefined && onOpenWorkspace !== undefined) ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {showInbox ? <ActionButton label="Open Inbox" onClick={() => onOpenInbox?.()} /> : null}
              {workspaceParticipant !== undefined && onOpenWorkspace !== undefined ? (
                <ActionButton label="Open workspace" onClick={() => onOpenWorkspace(workspaceParticipant)} />
              ) : null}
            </div>
          ) : null}
          <ol className="m-0 list-none space-y-2">
            {item.events.map((event) => (
              <li key={event.seq}>
                <RawEventBlock
                  event={event}
                  onSelectParticipant={onSelectParticipant}
                  onOpenInbox={onOpenInbox}
                  onOpenWorkspace={onOpenWorkspace}
                  index={index}
                />
              </li>
            ))}
          </ol>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

function RawActivityRow({
  event,
  index,
  formatter,
  messageById,
  onSelectParticipant,
  onOpenInbox,
  onOpenWorkspace,
}: {
  readonly event: CoordJournalEventDto;
  readonly index: ParticipantIndex;
  readonly formatter: CoordinationEventFormatter;
  readonly messageById: ReadonlyMap<string, CoordMessageDto>;
  readonly onSelectParticipant?: ((participantId: string) => void) | undefined;
  readonly onOpenInbox?: (() => void) | undefined;
  readonly onOpenWorkspace?: ((participantId: string) => void) | undefined;
}) {
  const Icon = formatter.icon;
  const context = { type: event.type, data: event.data, messageById };
  const title = formatter.title(context);
  const summary = formatter.summary?.(context);
  const primary = resolveEventParticipants(event, index).primary;
  const name = primary !== undefined ? primary.name?.trim() || primary.role : undefined;
  const clockLabel = formatClockTime(event.ts);
  const ariaLabel = ['Event', name, title, summary, clockLabel]
    .filter((part): part is string => part !== undefined && part !== '')
    .join(' · ');
  const avatarId = primary !== undefined ? participantAvatarId(primary) : event.subjectId;
  return (
    <Collapsible>
      <div data-ui="coordination-activity-event" data-event-type={event.type} data-event-seq={event.seq}>
        <CollapsibleTrigger
          className="group flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-muted/35 touch-or-compact:min-h-11"
          aria-label={ariaLabel}
        >
          <span
            className={cn(
              'mt-0.5 flex size-4 shrink-0 items-center justify-center',
              toneClass(formatter.tone),
            )}
            aria-hidden="true"
          >
            <Icon size={14} />
          </span>
          {avatarId !== undefined ? (
            <ConnectedAgentAvatar
              id={avatarId}
              role={primary?.role}
              size={16}
              animation={primary?.state === 'running' ? 'bounce' : 'idle'}
            />
          ) : null}
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              {name !== undefined ? (
                <span className="max-w-28 shrink-0 truncate text-ui-xs font-medium text-foreground">
                  {name}
                </span>
              ) : null}
              <span className="min-w-0 flex-1 truncate text-ui-xs">
                <span className="font-medium text-foreground">{title}</span>
                {summary !== undefined && summary !== '' ? (
                  <span className="text-muted-foreground">{` · ${summary}`}</span>
                ) : null}
              </span>
              <Badge variant="outline" size="sm" className="shrink-0 font-mono text-ui-2xs">
                {`#${event.seq}`}
              </Badge>
              <span
                className="ml-auto shrink-0 font-mono text-ui-2xs tabular-nums text-muted-foreground"
                title={new Date(event.ts).toISOString()}
              >
                {clockLabel}
              </span>
            </span>
          </span>
          <CaretRight
            size={10}
            className="mt-1 shrink-0 text-muted-foreground/60 transition-transform group-data-[state=open]:rotate-90"
            aria-hidden="true"
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="border-t border-border/40 bg-muted/10 px-3 py-2">
          <RawEventBlock
            event={event}
            onSelectParticipant={onSelectParticipant}
            onOpenInbox={onOpenInbox}
            onOpenWorkspace={onOpenWorkspace}
            index={index}
          />
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

function ActivityFilterSelects({
  category,
  onCategoryChange,
  subjectFilter,
  onSubjectFilterChange,
  participants,
  inline = false,
}: {
  readonly category: CoordinationEventCategory;
  readonly onCategoryChange: (next: CoordinationEventCategory) => void;
  readonly subjectFilter: string;
  readonly onSubjectFilterChange: (next: string) => void;
  readonly participants: readonly CoordParticipantDto[];
  readonly inline?: boolean;
}) {
  const selectClassName = inline
    ? 'h-7 min-h-7 w-auto pl-2 pr-1.5 text-ui-xs touch-or-compact:h-9'
    : 'h-8 min-h-8 w-full pl-2 pr-1.5 text-ui-xs touch-or-compact:h-10';
  const categorySelect = (
    <Select
      aria-label="Event category"
      value={category}
      onValueChange={(value) => onCategoryChange(value as CoordinationEventCategory)}
      wrapperClassName={inline ? 'w-auto shrink-0' : 'w-full'}
      className={selectClassName}
    >
      {COORDINATION_EVENT_CATEGORIES.map((entry) => (
        <SelectItem key={entry.id} value={entry.id} label={entry.label}>
          {entry.label}
        </SelectItem>
      ))}
    </Select>
  );
  const agentSelect = (
    <Select
      aria-label="Filter by agent"
      value={subjectFilter}
      onValueChange={onSubjectFilterChange}
      wrapperClassName={inline ? 'w-auto shrink-0' : 'w-full'}
      className={inline ? `${selectClassName} max-w-36` : selectClassName}
    >
      <SelectItem value="all" label="All agents">
        All agents
      </SelectItem>
      {participants.map((participant) => (
        <SelectItem
          key={participant.id}
          value={participant.id}
          label={participant.name?.trim() || participant.role}
        >
          {participant.name?.trim() || participant.role}
        </SelectItem>
      ))}
    </Select>
  );
  if (inline) {
    return (
      <div className="hidden shrink-0 items-center gap-1.5 @[33.75rem]/inspector:flex">
        {categorySelect}
        {agentSelect}
      </div>
    );
  }
  return (
    <div className="space-y-2.5">
      <div className="space-y-1">
        <span className="block text-ui-2xs font-medium text-muted-foreground">Category</span>
        {categorySelect}
      </div>
      <div className="space-y-1">
        <span className="block text-ui-2xs font-medium text-muted-foreground">Agent</span>
        {agentSelect}
      </div>
    </div>
  );
}

export function ActivityView({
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
            <div className="divide-y divide-border/40">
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
            </div>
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
            <div className="divide-y divide-border/40">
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
            </div>
          </div>
        ))}
      </>
    );
  }

  return (
    <div data-ui="coordination-activity-view" className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 space-y-1.5 border-b border-border/60 px-2.5 py-1.5">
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
                  <span className="absolute -top-0.5 -right-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-ui-2xs font-semibold text-warning-foreground">
                    {activeFilterCount}
                  </span>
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
              <span className="inline-flex h-6 items-center gap-0.5 rounded-full border border-border/70 pl-1.5 text-ui-2xs text-foreground">
                <span>{activeCategoryLabel}</span>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Remove ${activeCategoryLabel} filter`}
                  className="size-4 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground hover:text-foreground touch-or-compact:size-8"
                  onClick={() => setCategory('all')}
                >
                  <X size={10} aria-hidden="true" />
                </Button>
              </span>
            ) : null}
            {subjectFilter !== 'all' ? (
              <span className="inline-flex h-6 items-center gap-0.5 rounded-full border border-border/70 pl-1.5 text-ui-2xs text-foreground">
                <span>{selectedSubjectLabel}</span>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Remove ${selectedSubjectLabel} filter`}
                  className="size-4 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground hover:text-foreground touch-or-compact:size-8"
                  onClick={() => setSubjectFilter('all')}
                >
                  <X size={10} aria-hidden="true" />
                </Button>
              </span>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="h-6 px-1.5 text-ui-2xs text-muted-foreground"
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

function timestampRowOnDemand(
  hasMore: boolean,
  loadingOlder: boolean,
  onLoadOlder: (() => Promise<number>) | undefined,
  loadOlder: () => Promise<void>,
  loadError: string | null,
): ReactNode {
  if (onLoadOlder === undefined) return null;
  if (loadError !== null) {
    return (
      <Alert variant="destructive" className="mx-3 mt-2 px-2 py-1.5 text-ui-2xs">
        <WarningCircle size={12} aria-hidden="true" />
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-ui-2xs">
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{loadError}</span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={loadingOlder}
            className="shrink-0 touch-or-compact:min-h-11"
            onClick={() => void loadOlder()}
          >
            {loadingOlder ? 'Retrying…' : 'Retry'}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (!hasMore) {
    return loadingOlder ? (
      <div className="px-3 py-2 text-center text-ui-2xs text-muted-foreground">Loading older events…</div>
    ) : null;
  }
  return (
    <div className="flex justify-center px-3 py-2">
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={loadingOlder}
        className="touch-or-compact:min-h-11"
        onClick={() => void loadOlder()}
      >
        {loadingOlder ? 'Loading…' : 'Load older events'}
      </Button>
    </div>
  );
}
