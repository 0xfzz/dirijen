/**
 * Activity tab: live, filterable, humanized coordination journal with
 * correlated trace rows, expandable raw details, auto-follow, and history.
 */

import type { CoordJournalEventDto, CoordMessageDto, CoordParticipantDto } from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  Select,
  SelectItem,
  Slot,
} from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  CaretRight,
  CheckCircle,
  HandPalm,
  type Icon,
  Prohibit,
  WarningCircle,
  XCircle,
} from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import {
  type CorrelatedActivityItem,
  type ParticipantIndex,
  resolveEventParticipants,
} from './activity-model.ts';
import { ConnectedAgentAvatar, participantAvatarId } from './connected-agent-avatar.tsx';
import { formatClockTime } from './message-text.ts';
import {
  COORDINATION_EVENT_CATEGORIES,
  type CoordinationEventCategory,
  type CoordinationEventFormatter,
  type CoordinationTone,
} from './registry.ts';

export function dayLabel(ts: number): string {
  const date = new Date(ts);
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

export function relativeDayLabel(ts: number): string {
  const relative = formatRelativeTime(ts);
  return relative === 'now' ? 'just now' : `${relative} ago`;
}

export const activityJsonCache = new WeakMap<object, string>();

export function stringifyActivityData(value: unknown): string {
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

export function formatDataValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function toneClass(tone: CoordinationTone): string {
  if (tone === 'info') return 'text-info';
  if (tone === 'success') return 'text-positive';
  if (tone === 'warning') return 'text-warning';
  if (tone === 'danger') return 'text-destructive';
  return 'text-muted-foreground';
}

export function itemIcon(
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

export interface DayBucket<T> {
  readonly day: string;
  latestTs: number;
  readonly entries: T[];
}

export function groupEntriesByDay<T>(
  entries: readonly T[],
  timestampOf: (entry: T) => number,
): DayBucket<T>[] {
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

export function DayHeader({ day, ts }: { readonly day: string; readonly ts: number }) {
  return (
    <div className="sticky top-0 z-10 border-b border-border-subtle bg-sidebar/95 px-3 py-1.5 text-ui-2xs font-medium text-muted-foreground backdrop-blur-xs">
      {`${day} · ${relativeDayLabel(ts)}`}
    </div>
  );
}

export function ActionButton({ label, onClick }: { readonly label: string; readonly onClick: () => void }) {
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

export function EventDataList({ entries }: { readonly entries: readonly [string, unknown][] }) {
  if (entries.length === 0) return null;
  return (
    <dl className="m-0 grid grid-cols-2 gap-x-2 gap-y-0.5 text-ui-2xs">
      {entries.map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="font-mono text-muted-foreground">{key}</dt>
          <dd className="m-0 min-w-0 break-words font-mono text-foreground/90">{formatDataValue(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function RawEventBlock({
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

export function GroupedActivityRow({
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
          <ConnectedAgentAvatar id={avatarId} role={primary?.role} size={16} animation="none" />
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
        <CollapsibleContent className="space-y-2 border-t border-border-subtle bg-muted/10 px-3 py-2">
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

export function RawActivityRow({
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
            <ConnectedAgentAvatar id={avatarId} role={primary?.role} size={16} animation="none" />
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
        <CollapsibleContent className="border-t border-border-subtle bg-muted/10 px-3 py-2">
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

export function ActivityFilterSelects({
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
      searchable
      searchPlaceholder="Search agents…"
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

export function timestampRowOnDemand(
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
          <span className="min-w-0 flex-1 wrap-anywhere">{loadError}</span>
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
