/**
 * Humanized lifecycle timeline for one participant, rendered through the
 * declarative journal formatter registry with correlated protocol steps.
 */

import type { CoordJournalEventDto, CoordMessageDto, CoordParticipantDto } from '@dirijen/web-sdk/client';
import {
  Badge,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  EmptyState,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  CaretRight,
  CheckCircle,
  Clock,
  HandPalm,
  Prohibit,
  WarningCircle,
  XCircle,
} from '@phosphor-icons/react';
import { useMemo } from 'react';
import { type CorrelatedActivityItem, correlateActivityItems } from './activity-model.ts';
import { formatClockTime } from './message-text.ts';
import type { CoordinationEventFormatter, CoordinationTone } from './registry.ts';

function formatValue(value: unknown): string {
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

function timelineIcon(
  item: CorrelatedActivityItem,
  formatterFor: (type: string) => CoordinationEventFormatter,
) {
  if (item.kind === 'completion') {
    if (item.title === 'Cancelled') return Prohibit;
    if (item.tone === 'danger') return XCircle;
    if (item.tone === 'warning') return WarningCircle;
    return CheckCircle;
  }
  if (item.kind === 'escalation') {
    return item.tone === 'success' || item.tone === 'neutral' ? CheckCircle : HandPalm;
  }
  return formatterFor(item.eventType).icon;
}

export function LifecycleTimeline({
  participant,
  events,
  formatterFor,
  messages = [],
  participants,
}: {
  readonly participant: CoordParticipantDto;
  readonly events: readonly CoordJournalEventDto[];
  readonly formatterFor: (type: string) => CoordinationEventFormatter;
  readonly messages?: readonly CoordMessageDto[];
  readonly participants?: readonly CoordParticipantDto[];
}) {
  const items = useMemo(
    () =>
      correlateActivityItems(events, participants ?? [participant], messages, {
        formatterFor,
      }),
    [events, formatterFor, messages, participant, participants],
  );
  const originTs = items[0]?.firstTs ?? 0;

  if (items.length === 0) {
    return (
      <EmptyState
        variant="list"
        icon={<Clock size={16} aria-hidden="true" />}
        title="No lifecycle events yet"
        hint="Events will appear here as this agent starts and completes turns."
      />
    );
  }

  return (
    <ol data-ui="coordination-lifecycle-timeline" className="m-0 list-none">
      {items.map((item, index) => {
        const Icon = timelineIcon(item, formatterFor);
        const isFirst = index === 0;
        const isLast = index === items.length - 1;
        const deltaSeconds = Math.max(0, Math.round((item.at - originTs) / 1000));
        return (
          <li key={item.id} className="relative pl-5">
            {items.length > 1 ? (
              <span
                aria-hidden="true"
                className={cn(
                  'pointer-events-none absolute left-[6px] w-px bg-border/60',
                  isFirst ? 'top-4 bottom-0' : isLast ? 'top-0 bottom-4' : 'top-0 bottom-0',
                )}
              />
            ) : null}
            <span
              className={cn(
                'pointer-events-none absolute top-1.5 left-0 flex size-3.5 items-center justify-center rounded-full bg-sidebar',
                toneClass(item.tone),
              )}
              aria-hidden="true"
            >
              <Icon size={13} />
            </span>
            <Collapsible>
              <CollapsibleTrigger
                className="group/timeline flex w-full min-w-0 items-start gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-muted/35 touch-or-compact:min-h-11"
                aria-label={['Event', item.title, item.summary, formatClockTime(item.at)]
                  .filter((part): part is string => part !== undefined && part !== '')
                  .join(' · ')}
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    <span className="text-ui-xs font-medium text-foreground">{item.title}</span>
                    <span
                      className="ml-auto flex shrink-0 items-center gap-1.5 font-mono text-ui-2xs tabular-nums text-muted-foreground"
                      title={new Date(item.at).toISOString()}
                    >
                      <span>{formatClockTime(item.at)}</span>
                      <span>{`+${deltaSeconds}s`}</span>
                    </span>
                  </span>
                  {item.summary !== undefined && item.summary !== '' ? (
                    <span className="mt-0.5 block line-clamp-2 text-ui-2xs text-muted-foreground">
                      {item.summary}
                    </span>
                  ) : null}
                </span>
                <CaretRight
                  size={10}
                  className="mt-1 shrink-0 text-muted-foreground/60 transition-transform group-data-[state=open]/timeline:rotate-90"
                  aria-hidden="true"
                />
              </CollapsibleTrigger>
              <CollapsibleContent className="ml-1 space-y-1.5 py-1 pl-4">
                {item.events.map((event) => {
                  const entries = Object.entries(event.data).filter(([, value]) => value !== undefined);
                  return (
                    <div key={event.seq} className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" size="sm" className="font-mono text-ui-2xs">
                          {`#${event.seq}`}
                        </Badge>
                        <Badge variant="secondary" size="sm" className="font-mono text-ui-2xs">
                          {event.type}
                        </Badge>
                        <CopyButton
                          text={`${event.type} #${event.seq}`}
                          label="Copy event reference"
                          idleText=""
                          copiedText=""
                          iconSize={11}
                          className="h-5 px-1"
                        />
                        <span
                          className="ml-auto font-mono text-ui-2xs tabular-nums text-muted-foreground"
                          title={new Date(event.ts).toISOString()}
                        >
                          {formatClockTime(event.ts)}
                        </span>
                      </div>
                      {entries.length > 0 ? (
                        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-ui-2xs">
                          {entries.map(([key, value]) => (
                            <div key={key} className="contents">
                              <dt className="font-mono text-muted-foreground">{key}</dt>
                              <dd className="m-0 min-w-0 break-words font-mono text-foreground/90">
                                {formatValue(value)}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      ) : null}
                    </div>
                  );
                })}
              </CollapsibleContent>
            </Collapsible>
          </li>
        );
      })}
    </ol>
  );
}
