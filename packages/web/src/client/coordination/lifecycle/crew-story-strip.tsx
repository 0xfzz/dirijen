/**
 * Surface C — the in-thread chat updates strip. Replaces noisy raw coordination
 * wakeups with a calm human narrative, live agent chips, and a needs-you pulse
 * that opens the focused agent in the sidebar or Glance Card.
 */

import { Badge, Button, Overridable, Slot, StatusDot } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowRight, WarningCircle } from '@phosphor-icons/react';
import { useMemo } from 'react';
import { clearParticipantHover, setParticipantHover } from '../../lib/participant-hover-store.ts';
import { useShellActions } from '../../lib/shell-actions.ts';
import {
  agentsFocusParticipantSignal,
  agentsPanelTabSignal,
  requestCrewGlance,
} from '../../lib/shell-signals.ts';
import { ConnectedAgentAvatar } from '../connected-agent-avatar.tsx';
import { useCoordinationRun } from '../use-coordination-run.ts';
import type { ParsedCoordinationWakeup } from '../wakeup-notice.tsx';
import type { CrewMotion } from './crew-shared.ts';
import { buildCrewStory, type CrewStoryModel, type CrewStoryWorker } from './model.ts';
import { useCrewPreferences } from './preferences.ts';
import { useCrewNow, useReducedMotion } from './use-crew-now.ts';

export interface CrewStoryStripViewProps {
  readonly model: CrewStoryModel;
  readonly mode: 'rich' | 'compact' | 'plain';
  readonly messageId: string;
  readonly motion?: CrewMotion | undefined;
  readonly onOpenDetails: (participantId?: string) => void;
  readonly onReview?: ((participantId: string) => void) | undefined;
  readonly onOpenChat?: ((sessionId: string) => void) | undefined;
}

function avatarAnimation(motion: CrewMotion): 'bounce' | 'idle' | 'none' {
  if (motion === 'still') return 'none';
  if (motion === 'calm') return 'idle';
  return 'bounce';
}

function useStoryHover(participantId: string): {
  readonly onPointerEnter: () => void;
  readonly onPointerLeave: () => void;
  readonly onFocus: () => void;
  readonly onBlur: () => void;
} {
  return {
    onPointerEnter: () => setParticipantHover(participantId, 'story'),
    onPointerLeave: () => clearParticipantHover(participantId),
    onFocus: () => setParticipantHover(participantId, 'story'),
    onBlur: () => clearParticipantHover(participantId),
  };
}

function WorkerChip({
  worker,
  onOpenDetails,
}: {
  readonly worker: CrewStoryWorker;
  readonly onOpenDetails: (participantId?: string) => void;
}) {
  const hover = useStoryHover(worker.id);
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      data-ui="crew-story-worker"
      data-state={worker.state}
      onClick={() => onOpenDetails(worker.id)}
      {...hover}
      className={cn(
        'h-auto min-h-6 max-w-[min(100%,15rem)] gap-1 rounded-full border px-1.5 py-0.5 text-ui-2xs font-normal touch-or-compact:min-h-11',
        worker.needsYou
          ? 'border-warning-border bg-warning-soft text-warning'
          : worker.state === 'completed'
            ? 'border-positive-border/60 bg-positive-soft/60 text-positive'
            : 'border-border/70 bg-muted/35 text-foreground',
      )}
    >
      <ConnectedAgentAvatar id={worker.avatarId} size={16} animation="none" />
      <span className="min-w-0 truncate">{worker.name}</span>
      <span className="shrink-0 text-muted-foreground">·</span>
      <span className="shrink-0">{worker.stateLabel}</span>
      {worker.elapsedLabel !== '' ? (
        <span className="shrink-0 font-mono text-ui-2xs tabular-nums text-muted-foreground/80">
          {worker.elapsedLabel}
        </span>
      ) : null}
    </Button>
  );
}

export function CrewStoryStripView({
  model,
  mode,
  messageId,
  motion = 'lively',
  onOpenDetails,
  onReview,
  onOpenChat,
}: CrewStoryStripViewProps) {
  const needsWorker = model.workers.find((worker) => worker.needsYou);
  const leadAnimation = avatarAnimation(motion);
  const reviewNeeds = (): void => {
    if (needsWorker === undefined) return;
    if (onReview !== undefined) onReview(needsWorker.id);
    else onOpenDetails(needsWorker.id);
  };

  if (mode === 'plain') {
    const plain = (
      <div
        data-ui="crew-story-strip"
        data-mode="plain"
        data-message-id={messageId}
        className="flex min-w-0 items-center gap-2 py-0.5 text-ui-xs text-muted-foreground"
      >
        <StatusDot tone={needsWorker !== undefined ? 'warning' : 'neutral'} size="xs" />
        <span className="min-w-0 flex-1 truncate">{model.title}</span>
        {model.meta !== null ? (
          <span className="hidden shrink-0 truncate text-ui-2xs text-muted-foreground/80 @[520px]/thread:inline">
            {model.meta}
          </span>
        ) : null}
        {needsWorker !== undefined ? (
          <WarningCircle size={12} className="shrink-0 text-warning" aria-hidden="true" />
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-ui="crew-story-details"
          onClick={reviewNeeds}
          className="h-6 shrink-0 gap-1 px-1.5 text-ui-2xs text-muted-foreground hover:text-foreground touch-or-compact:min-h-11"
        >
          <span>View details</span>
          <ArrowRight size={10} aria-hidden="true" />
        </Button>
      </div>
    );
    return (
      <Overridable id="coordination.crew.story" props={{ model, mode, messageId }} fallback={() => plain} />
    );
  }

  if (mode === 'compact') {
    const compact = (
      <div
        data-ui="crew-story-strip"
        data-mode="compact"
        data-message-id={messageId}
        className="flex min-w-0 items-center gap-2 rounded-lg border border-border/70 bg-card/60 px-2.5 py-1.5 text-ui-xs"
      >
        <ConnectedAgentAvatar
          id={model.leadAvatarId}
          size={18}
          animation={leadAnimation}
          label={model.leadName}
        />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{model.title}</span>
        {model.meta !== null ? (
          <span className="hidden shrink-0 truncate text-ui-2xs text-muted-foreground @[520px]/thread:inline">
            {model.meta}
          </span>
        ) : null}
        {needsWorker !== undefined ? (
          <WarningCircle size={12} className="shrink-0 text-warning" aria-hidden="true" />
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-ui="crew-story-details"
          onClick={reviewNeeds}
          className="h-6 shrink-0 gap-1 px-1.5 text-ui-2xs text-muted-foreground hover:text-foreground touch-or-compact:min-h-11"
        >
          <span>View details</span>
          <ArrowRight size={10} aria-hidden="true" />
        </Button>
      </div>
    );
    return (
      <Overridable id="coordination.crew.story" props={{ model, mode, messageId }} fallback={() => compact} />
    );
  }

  const rich = (
    <div
      data-ui="crew-story-strip"
      data-mode="rich"
      data-message-id={messageId}
      className={cn(
        'w-full rounded-xl border px-3 py-2 text-ui-xs',
        model.needsCount > 0 ? 'border-warning-border bg-warning-soft/60' : 'border-border/70 bg-card/60',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <ConnectedAgentAvatar
            id={model.leadAvatarId}
            size={24}
            animation={leadAnimation}
            label={model.leadName}
          />
          <span className="min-w-0 truncate font-medium text-foreground">{model.title}</span>
          {model.meta !== null ? (
            <span className="hidden min-w-0 max-w-[12rem] shrink-0 truncate text-ui-2xs text-muted-foreground @[520px]/thread:inline">
              {model.meta}
            </span>
          ) : null}
          {model.needsCount > 0 ? (
            <Badge variant="warning-subtle" size="sm">
              {`${model.needsCount} needs you`}
            </Badge>
          ) : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-ui="crew-story-details"
          onClick={() => onOpenDetails(needsWorker?.id)}
          className="h-6 shrink-0 gap-1 px-1.5 text-ui-2xs text-muted-foreground hover:text-foreground touch-or-compact:min-h-11"
        >
          <span>View details</span>
          <ArrowRight size={10} aria-hidden="true" />
        </Button>
      </div>

      {model.workers.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {model.workers.map((worker) => (
            <WorkerChip key={worker.id} worker={worker} onOpenDetails={onOpenDetails} />
          ))}
        </div>
      ) : null}

      {needsWorker !== undefined ? (
        <NeedsStrip worker={needsWorker} onReview={reviewNeeds} onOpenChat={onOpenChat} />
      ) : null}

      <Slot id="coordination.crew.story.actions" context={{ model, messageId }} />
    </div>
  );

  return (
    <Overridable id="coordination.crew.story" props={{ model, mode, messageId }} fallback={() => rich} />
  );
}

function NeedsStrip({
  worker,
  onReview,
  onOpenChat,
}: {
  readonly worker: CrewStoryWorker;
  readonly onReview: () => void;
  readonly onOpenChat?: ((sessionId: string) => void) | undefined;
}) {
  const hover = useStoryHover(worker.id);
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      <Button
        type="button"
        variant="outline"
        size="xs"
        data-ui="crew-story-needs"
        onClick={onReview}
        {...hover}
        className="h-auto min-h-7 gap-1 rounded-full border-warning-border bg-card/80 px-2.5 py-1 text-ui-2xs text-foreground touch-or-compact:min-h-11"
      >
        <WarningCircle size={11} className="text-warning" aria-hidden="true" />
        <span>{`${worker.name} · ${worker.stateLabel}`}</span>
        <span className="text-muted-foreground">Review</span>
        <ArrowRight size={10} aria-hidden="true" />
      </Button>
      {worker.sessionId !== null && onOpenChat !== undefined ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => onOpenChat(worker.sessionId as string)}
          className="h-7 px-1.5 text-ui-2xs touch-or-compact:min-h-11"
        >
          <span>Open chat</span>
        </Button>
      ) : null}
    </div>
  );
}

export interface CoordinationStoryStripConnectedProps {
  readonly messageId: string;
  readonly wakeup: ParsedCoordinationWakeup;
  readonly at?: number | undefined;
  readonly sessionId: string;
}

/** Run-connected adapter used inside transcript message rows. */
export function CoordinationStoryStripConnected({
  messageId,
  wakeup,
  at,
  sessionId,
}: CoordinationStoryStripConnectedProps) {
  const prefs = useCrewPreferences();
  const run = useCoordinationRun(sessionId);
  const shellActions = useShellActions();
  const reducedMotion = useReducedMotion();
  // Historical wakeup rows display fixed story state; skip per-row 1s timers.
  const now = useCrewNow(1000, false);
  const motion: CrewMotion = reducedMotion || prefs.motion === 'still' ? 'still' : prefs.motion;

  const model = useMemo(
    () =>
      buildCrewStory({
        participants: run.participants,
        messages: run.messages,
        events: run.events,
        selfParticipant: run.selfParticipant,
        run: run.run,
        stateEntries: run.stateEntries,
        caps: run.caps,
        now,
        wakeup,
        ...(at !== undefined ? { at } : {}),
      }),
    [
      at,
      now,
      run.caps,
      run.events,
      run.messages,
      run.participants,
      run.run,
      run.selfParticipant,
      run.stateEntries,
      wakeup,
    ],
  );

  if (prefs.storyStrip === 'hidden' || model === null) return null;

  const openDetails = (participantId?: string): void => {
    agentsPanelTabSignal.emit('run');
    if (participantId !== undefined) agentsFocusParticipantSignal.request(participantId);
    shellActions?.openInspectorPanel('agents');
  };
  const reviewAgent = (participantId: string): void => {
    if (!requestCrewGlance(participantId)) openDetails(participantId);
  };
  const openChat = (targetSessionId: string): void => {
    shellActions?.openSessions([targetSessionId]);
  };

  return (
    <CrewStoryStripView
      model={model}
      mode={prefs.storyStrip === 'compact' ? 'compact' : prefs.storyStrip === 'plain' ? 'plain' : 'rich'}
      messageId={messageId}
      motion={motion}
      onOpenDetails={openDetails}
      onReview={reviewAgent}
      onOpenChat={openChat}
    />
  );
}
