/**
 * Interactive creature controls: hover wiring into the sidebar bridge, desktop
 * anchored Glance Card popover, compact tap target, and the 2×2 overflow mosaic.
 */

import type { CoordRunDto } from '@dirijen/web-sdk/client';
import {
  type AgentAvatarExpression,
  type AgentAvatarLook,
  Button,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  StatusBadge,
} from '@dirijen/web-sdk/ui';
import { ArrowLeft } from '@phosphor-icons/react';
import { type KeyboardEvent, useState } from 'react';
import {
  clearParticipantHover,
  setParticipantHover,
  useParticipantHover,
  useParticipantSelection,
} from '../../lib/participant-hover-store.ts';
import { ConnectedAgentAvatar } from '../connected-agent-avatar.tsx';
import { CrewCreature, CrewMosaic } from './crew-creature.tsx';
import { CrewGlanceCard } from './crew-glance-card.tsx';
import type { CrewInteractions, CrewMotion } from './crew-shared.ts';
import type { CrewParticipantView } from './model.ts';

export interface CrewCreatureControlProps {
  readonly view: CrewParticipantView;
  readonly peers?: readonly CrewParticipantView[] | undefined;
  readonly compact: boolean;
  readonly selected: boolean;
  readonly motion: CrewMotion;
  readonly labels: 'hover' | 'active' | 'always';
  readonly roleFlair: boolean;
  readonly showBubble?: boolean | undefined;
  readonly showLabel?: boolean | undefined;
  readonly dimmed?: boolean | undefined;
  readonly thanks?: boolean | undefined;
  readonly connected?: boolean | undefined;
  readonly subtitle?: string | undefined;
  readonly handoffLook?: AgentAvatarLook | undefined;
  readonly expressionOverride?: AgentAvatarExpression | undefined;
  readonly surface?: 'dock' | 'world' | undefined;
  readonly run?: CoordRunDto | null | undefined;
  readonly stateCount?: number | undefined;
  readonly tabIndex?: number | undefined;
  readonly interactions: CrewInteractions;
}

export function CrewCreatureControl({
  view,
  peers,
  compact,
  selected,
  motion,
  labels,
  roleFlair,
  showBubble = false,
  showLabel = true,
  dimmed = false,
  thanks = false,
  connected = true,
  subtitle,
  handoffLook,
  expressionOverride,
  surface = 'dock',
  run = null,
  stateCount,
  tabIndex,
  interactions,
}: CrewCreatureControlProps) {
  const hover = useParticipantHover();
  const selection = useParticipantSelection();
  const sidebarHighlight = hover?.id === view.id && hover.source !== 'stage';
  const sidebarSelected = selection === view.id;
  const visual = (
    <CrewCreature
      view={view}
      size={compact ? 34 : 44}
      motion={motion}
      labels={labels}
      roleFlair={roleFlair}
      showBubble={showBubble}
      showLabel={showLabel}
      dimmed={dimmed}
      sidebarHighlight={sidebarHighlight}
      sidebarSelected={sidebarSelected}
      connected={connected}
      thanks={thanks}
      hovered={selected}
      subtitle={subtitle}
      handoffLook={handoffLook}
      expressionOverride={expressionOverride}
      surface={surface}
      run={run}
      stateCount={stateCount}
    />
  );
  const enter = (): void => setParticipantHover(view.id, 'stage');
  const leave = (): void => clearParticipantHover(view.id);
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === 'Enter' && event.shiftKey) {
      event.preventDefault();
      interactions.onSelect(null);
      interactions.onOpenDetails(view.id);
      return;
    }
    if (event.key === 'Escape' && selected) {
      event.preventDefault();
      interactions.onSelect(null);
    }
  };

  if (compact) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="xs"
        tabIndex={tabIndex}
        data-ui="crew-creature-control"
        data-participant-id={view.id}
        data-state={view.state}
        data-crew-roving-item="true"
        aria-label={`${view.name}, ${view.roleLabel}, ${view.stateLabel}`}
        className="crew-creature-control h-auto min-h-0 min-w-0 shrink-0 rounded-xl bg-transparent p-1 font-normal hover:bg-muted/40 touch-or-compact:min-h-11"
        onClick={() => interactions.onSelect(view.id)}
        onDoubleClick={() => interactions.onOpenDetails(view.id)}
        onKeyDown={handleKeyDown}
        onPointerEnter={enter}
        onPointerLeave={leave}
        onFocus={enter}
        onBlur={leave}
      >
        {visual}
      </Button>
    );
  }

  const stepPeers = peers !== undefined && peers.length > 1 ? peers : [view];
  const currentIndex = stepPeers.findIndex((peer) => peer.id === view.id);
  const pager =
    currentIndex >= 0 && stepPeers.length > 1
      ? {
          index: currentIndex,
          total: stepPeers.length,
          onPrev: () => {
            const previous = stepPeers[(currentIndex - 1 + stepPeers.length) % stepPeers.length];
            if (previous !== undefined) interactions.onSelect(previous.id);
          },
          onNext: () => {
            const next = stepPeers[(currentIndex + 1) % stepPeers.length];
            if (next !== undefined) interactions.onSelect(next.id);
          },
        }
      : undefined;

  return (
    <Popover
      open={selected}
      onOpenChange={(open) => {
        interactions.onSelect(open ? view.id : null);
      }}
    >
      <PopoverTrigger asChild variant="ghost" size="xs">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          tabIndex={tabIndex}
          data-ui="crew-creature-control"
          data-participant-id={view.id}
          data-state={view.state}
          data-crew-roving-item="true"
          aria-label={`${view.name}, ${view.roleLabel}, ${view.stateLabel}`}
          className={cn(
            'crew-creature-control h-auto min-h-0 min-w-0 shrink-0 rounded-xl bg-transparent p-1 font-normal hover:bg-muted/40 aria-[expanded=true]:bg-muted/40 touch-or-compact:min-h-11',
            selected && 'bg-muted/40',
          )}
          onDoubleClick={(event) => {
            event.preventDefault();
            interactions.onSelect(null);
            interactions.onOpenDetails(view.id);
          }}
          onKeyDown={handleKeyDown}
          onPointerEnter={enter}
          onPointerLeave={leave}
          onFocus={enter}
          onBlur={leave}
        >
          {visual}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        className="w-[min(20rem,calc(100vw-16px))] p-2.5"
      >
        <CrewGlanceCard
          key={view.id}
          view={view}
          motion={motion}
          thanks={thanks}
          embedded
          compact={false}
          connected={connected}
          run={run}
          stateCount={stateCount}
          {...(pager !== undefined ? { pager } : {})}
          onReply={interactions.onReply}
          onResponded={interactions.onResponded}
          onOpenChat={(sessionId) => {
            interactions.onSelect(null);
            interactions.onOpenChat(sessionId);
          }}
          onOpenDetails={(participantId) => {
            interactions.onSelect(null);
            interactions.onOpenDetails(participantId);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function OverflowRow({
  view,
  connected,
  onChoose,
}: {
  readonly view: CrewParticipantView;
  readonly connected: boolean;
  readonly onChoose: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      data-ui="crew-overflow-item"
      className="h-auto min-h-10 w-full justify-start gap-2 px-2 py-1.5 text-left font-normal"
      onClick={onChoose}
    >
      <ConnectedAgentAvatar
        id={view.avatarId}
        role={view.role}
        size={20}
        animation="none"
        expression={connected ? 'default' : 'closed'}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui-xs text-foreground">{view.name}</span>
        <span className="block truncate text-ui-2xs text-muted-foreground">{view.roleLabel}</span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-0.5">
        <StatusBadge tone={view.tone} size="sm">
          {view.stateLabel}
        </StatusBadge>
        <span className="font-mono text-ui-2xs tabular-nums text-muted-foreground">{view.elapsedLabel}</span>
      </span>
    </Button>
  );
}

export interface CrewOverflowControlProps {
  readonly views: readonly CrewParticipantView[];
  readonly compact: boolean;
  readonly motion: CrewMotion;
  readonly connected?: boolean | undefined;
  readonly run?: CoordRunDto | null | undefined;
  readonly stateCount?: number | undefined;
  readonly tabIndex?: number | undefined;
  readonly interactions: CrewInteractions;
}

export function CrewOverflowControl({
  views,
  compact,
  motion,
  connected = true,
  run = null,
  stateCount,
  tabIndex,
  interactions,
}: CrewOverflowControlProps) {
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = views.find((view) => view.id === selectedId) ?? null;
  const allDone =
    views.length > 0 && views.every((view) => view.state === 'completed' || view.state === 'failed');
  const label = allDone ? `+${views.length} done` : `+${views.length} agents`;

  const trigger = (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      tabIndex={tabIndex}
      data-ui="crew-overflow-trigger"
      data-crew-roving-item="true"
      aria-label={`Show ${views.length} more agent${views.length === 1 ? '' : 's'}`}
      className="crew-overflow-trigger h-auto min-h-0 shrink-0 flex-col gap-0.5 rounded-xl p-1.5 font-normal touch-or-compact:min-h-11"
    >
      <CrewMosaic views={views} size={30} motion={motion} connected={connected} />
      <span className="text-ui-2xs text-muted-foreground">{label}</span>
    </Button>
  );

  if (compact) {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild variant="ghost" size="xs">
          {trigger}
        </PopoverTrigger>
        <PopoverContent side="top" align="start" className="w-[min(22rem,calc(100vw-16px))] p-2">
          <div className="flex max-h-64 flex-col gap-1 overflow-y-auto overscroll-contain">
            {views.map((view) => (
              <OverflowRow
                key={view.id}
                view={view}
                connected={connected}
                onChoose={() => {
                  setOpen(false);
                  interactions.onSelect(view.id);
                }}
              />
            ))}
          </div>
        </PopoverContent>
      </Popover>
    );
  }

  const selectedIndex = selected !== null ? views.findIndex((view) => view.id === selected.id) : -1;
  const pager =
    selected !== null && selectedIndex >= 0 && views.length > 1
      ? {
          index: selectedIndex,
          total: views.length,
          onPrev: () => {
            const previous = views[(selectedIndex - 1 + views.length) % views.length];
            if (previous !== undefined) setSelectedId(previous.id);
          },
          onNext: () => {
            const next = views[(selectedIndex + 1) % views.length];
            if (next !== undefined) setSelectedId(next.id);
          },
        }
      : undefined;

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setSelectedId(null);
      }}
    >
      <PopoverTrigger asChild variant="ghost" size="xs">
        {trigger}
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-[min(21rem,calc(100vw-16px))] p-2.5">
        {selected !== null ? (
          <div className="space-y-2">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setSelectedId(null)}
              className="h-7 gap-1 px-1.5 text-ui-2xs"
            >
              <ArrowLeft size={11} aria-hidden="true" />
              <span>All agents</span>
            </Button>
            <CrewGlanceCard
              key={selected.id}
              view={selected}
              motion={motion}
              embedded
              compact={false}
              connected={connected}
              run={run}
              stateCount={stateCount}
              {...(pager !== undefined ? { pager } : {})}
              onReply={interactions.onReply}
              onResponded={interactions.onResponded}
              onOpenChat={(sessionId) => {
                setOpen(false);
                interactions.onOpenChat(sessionId);
              }}
              onOpenDetails={(participantId) => {
                setOpen(false);
                interactions.onOpenDetails(participantId);
              }}
            />
          </div>
        ) : (
          <div className="flex max-h-64 flex-col gap-1 overflow-y-auto overscroll-contain">
            {views.map((view) => (
              <OverflowRow
                key={view.id}
                view={view}
                connected={connected}
                onChoose={() => setSelectedId(view.id)}
              />
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
