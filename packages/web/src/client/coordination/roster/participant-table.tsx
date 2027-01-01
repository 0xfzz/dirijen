/**
 * Expanded Run view: one card row per agent with model, current task, latest
 * log line, duration, status and the action that matches the row's state.
 * Shown when the Agents panel has the width for six columns.
 */

import type { Model } from '@dirijen/web-sdk';
import type { CoordJournalEventDto, CoordMessageDto, CoordParticipantDto } from '@dirijen/web-sdk/client';
import { Badge, Button, defineSurface } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CheckCircle, CircleNotch, WarningCircle } from '@phosphor-icons/react';
import { type CSSProperties, useMemo } from 'react';
import { useModelCatalogue } from '../../hooks/use-model-catalogue.ts';
import { HarnessGlyph } from '../../lib/harness-meta.tsx';
import { modelLabel } from '../../lib/live-values.ts';
import { eventInvolvesParticipant, type ParticipantIndex } from '../activity-model.ts';
import { coordinationEventFormatterFor } from '../registry.ts';
import { selectPendingCountByAddress, toneClass } from '../selectors.ts';
import { type RosterStatusIcon, rosterStatus } from './roster-status.ts';

export interface ParticipantTableProps {
  readonly participants: readonly CoordParticipantDto[];
  readonly messages: readonly CoordMessageDto[];
  readonly events: readonly CoordJournalEventDto[];
  readonly index: ParticipantIndex;
  readonly selectedId: string | null;
  readonly onSelect: (participantId: string) => void;
  readonly onReply: () => void;
  readonly onStop: (participant: CoordParticipantDto) => void;
}

const ACTIVE_STATES = new Set(['queued', 'running', 'waiting', 'blocked']);

/** Column tracks shared by the header and every row so the figures line up. */
const ROSTER_GRID_STYLE = {
  '--roster-cols': '170px 150px minmax(0,1fr) 76px 130px 140px',
} as CSSProperties;

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

function participantModel(participant: CoordParticipantDto, models: readonly Model[] | undefined): string {
  const id = participant.model?.trim();
  if (!id) return participant.adapterId ?? '—';
  const model = modelLabel(models, id);
  return participant.effort ? `${model} · ${participant.effort}` : model;
}

function latestMessageFrom(
  messages: readonly CoordMessageDto[],
  address: string,
): CoordMessageDto | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message?.from === address) return message;
  }
  return undefined;
}

function StatusIconNode({
  icon,
  className,
}: {
  readonly icon: RosterStatusIcon;
  readonly className?: string;
}) {
  if (icon === 'spin') {
    return <CircleNotch size={12} className={cn('animate-spin', className)} aria-hidden="true" />;
  }
  if (icon === 'warning') return <WarningCircle size={13} className={className} aria-hidden="true" />;
  if (icon === 'check') return <CheckCircle size={12.5} className={className} aria-hidden="true" />;
  return null;
}

export const ParticipantTable = defineSurface('agents.participantTable', ParticipantTableView);

function ParticipantTableView({
  participants,
  messages,
  events,
  index,
  selectedId,
  onSelect,
  onReply,
  onStop,
}: ParticipantTableProps) {
  const pendingByAddress = useMemo(() => selectPendingCountByAddress(messages), [messages]);
  const now = Date.now();

  return (
    <div className="flex flex-col gap-2.5 p-3" data-ui="coordination-participant-table">
      <div
        style={ROSTER_GRID_STYLE}
        className="grid grid-cols-(--roster-cols) items-center gap-4 border-b border-border-subtle px-4 pt-1 pb-2 type-dense-table font-semibold text-muted-foreground"
      >
        <span>Agent · Role</span>
        <span>Model</span>
        <span>Current task &amp; latest log</span>
        <span>Duration</span>
        <span>Status</span>
        <span className="text-right">Actions</span>
      </div>
      {participants.map((participant) => (
        <ParticipantRow
          key={participant.id}
          participant={participant}
          messages={messages}
          events={events}
          index={index}
          selected={participant.id === selectedId}
          now={now}
          pendingAsks={pendingByAddress.get(participant.address) ?? 0}
          onSelect={onSelect}
          onReply={onReply}
          onStop={onStop}
        />
      ))}
    </div>
  );
}

interface ParticipantRowProps {
  readonly participant: CoordParticipantDto;
  readonly messages: readonly CoordMessageDto[];
  readonly events: readonly CoordJournalEventDto[];
  readonly index: ParticipantIndex;
  readonly selected: boolean;
  readonly now: number;
  readonly pendingAsks: number;
  readonly onSelect: (participantId: string) => void;
  readonly onReply: () => void;
  readonly onStop: (participant: CoordParticipantDto) => void;
}

function ParticipantRow({
  participant,
  messages,
  events,
  index,
  selected,
  now,
  pendingAsks,
  onSelect,
  onReply,
  onStop,
}: ParticipantRowProps) {
  const models = useModelCatalogue(participant.adapterId ?? undefined);
  const label = participant.name?.trim() || participant.role;
  const status = rosterStatus(participant, { needsYou: pendingAsks > 0, unmetDependencies: 0 });
  const terminal = !ACTIVE_STATES.has(participant.state);
  const latest = [...events].reverse().find((event) => eventInvolvesParticipant(event, participant, index));
  const latestLog = latest
    ? coordinationEventFormatterFor(latest.type).title({ type: latest.type, data: latest.data })
    : `${participant.turnCount} turn${participant.turnCount === 1 ? '' : 's'}`;
  const latestMessage = latestMessageFrom(messages, participant.address);
  const task = participant.report?.summary?.trim() || latestMessage?.body?.trim() || participant.role;
  const duration = formatDuration((terminal ? participant.updatedAt : now) - participant.createdAt);
  const needsReply = status.needsYou;
  return (
    <div
      data-participant-id={participant.id}
      data-state={participant.state}
      data-selected={selected ? 'true' : undefined}
      style={ROSTER_GRID_STYLE}
      className={cn(
        'grid grid-cols-(--roster-cols) items-center gap-4 rounded-xl border bg-card px-4 py-3.5 transition-colors',
        needsReply ? 'border-warning-border' : 'border-border-subtle',
        selected && 'bg-sidebar-accent/40',
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {participant.adapterId !== null ? (
          <HarnessGlyph adapterId={participant.adapterId} size={24} className="shrink-0" />
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-pressed={selected}
          onClick={() => onSelect(participant.id)}
          className="h-auto min-h-0 min-w-0 flex-col items-start gap-0.5 px-0 py-0 text-left font-normal hover:bg-transparent"
        >
          <span className="max-w-full truncate text-ui-xs font-semibold text-foreground">{label}</span>
          <span className="max-w-full truncate type-dense-table text-muted-foreground">
            {participant.role}
          </span>
        </Button>
      </div>
      <div className="min-w-0">
        <Badge variant="secondary" size="sm" className="max-w-full truncate type-dense-table">
          {participantModel(participant, models)}
        </Badge>
      </div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-ui-xs text-foreground">{task}</span>
        <span className="truncate type-identifier text-muted-foreground">{latestLog}</span>
      </div>
      <span className="type-identifier tabular-nums text-muted-foreground">{duration}</span>
      <span className={cn('inline-flex min-w-0 items-center gap-1.5 text-ui-xs', toneClass(status.tone))}>
        <StatusIconNode icon={status.icon} />
        <span className="truncate">{status.label}</span>
      </span>
      <div className="flex items-center justify-end gap-1.5">
        {needsReply ? (
          <Button type="button" size="xs" onClick={onReply}>
            Reply
          </Button>
        ) : null}
        {!terminal && !needsReply ? (
          <Button type="button" size="xs" variant="outline" onClick={() => onStop(participant)}>
            Stop
          </Button>
        ) : null}
        {terminal ? (
          <Button type="button" size="xs" variant="outline" onClick={() => onSelect(participant.id)}>
            View log
          </Button>
        ) : null}
      </div>
    </div>
  );
}
