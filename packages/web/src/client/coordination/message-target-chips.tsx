/**
 * Transcript mention-intent chips for user prompts. Clicking resolves a target
 * that the coordinator has already prepared via CLI; otherwise it opens Run
 * with an explanatory hint without fabricating a participant.
 */

import type { MessageCoordinationTarget } from '@dirijen/web-sdk';
import { Button, defineSurface } from '@dirijen/web-sdk/ui';
import { MENTION_ICON_CLASS } from '../composer/reference-chip.ts';
import { useShellActions } from '../lib/shell-actions.ts';
import {
  agentsFocusParticipantSignal,
  agentsPanelTabSignal,
  agentsRunHintSignal,
} from '../lib/shell-signals.ts';
import { AgentIcon } from './agent-icon.tsx';
import { useCoordinationRun } from './use-coordination-run.ts';

export const CoordinationTargetChips = defineSurface('composer.targetChips', CoordinationTargetChipsView);

function CoordinationTargetChipsView({
  sessionId,
  targets,
}: {
  readonly sessionId: string;
  readonly targets: readonly MessageCoordinationTarget[];
}) {
  if (targets.length === 0) return null;
  return (
    <div
      data-ui="message-coordination-targets"
      className="flex max-w-full flex-wrap items-center justify-start gap-1.5"
    >
      {targets.map((target) => (
        <CoordinationTargetChip key={target.referenceId} sessionId={sessionId} target={target} />
      ))}
    </div>
  );
}

/** One delegation target: a standalone `bar` chip, or `inline` inside prompt prose. */
export const CoordinationTargetChip = defineSurface('transcript.targetChip', CoordinationTargetChipView);

function CoordinationTargetChipView({
  sessionId,
  target,
  layout = 'bar',
}: {
  readonly sessionId: string | undefined;
  readonly target: MessageCoordinationTarget;
  readonly layout?: 'bar' | 'inline';
}) {
  const run = useCoordinationRun(sessionId);
  const shellActions = useShellActions();

  const openMention = async (): Promise<void> => {
    let matchId: string | undefined;
    const store = run.store;
    if (store !== null) {
      try {
        // Read from the shared run store; only trigger a network refresh when
        // the store has never loaded, so target lookup shares the same cache.
        if (!store.getState().hasLoaded) await run.refresh();
        const snapshot = store.getState();
        const match = snapshot.participants.find((participant) => {
          if (target.kind === 'agent-profile') {
            return (
              (target.profileId !== undefined && participant.profileId === target.profileId) ||
              participant.name === target.name ||
              participant.name === target.label
            );
          }
          return (
            (target.sessionId !== undefined && participant.sessionId === target.sessionId) ||
            participant.name === target.name ||
            participant.name === target.label
          );
        });
        matchId = match?.id;
      } catch {
        // Fall through to opening the Agents inspector with explanatory hint.
      }
    }
    agentsPanelTabSignal.emit('run');
    if (matchId !== undefined) {
      agentsFocusParticipantSignal.emit(matchId);
      agentsRunHintSignal.emit(null);
    } else {
      agentsRunHintSignal.emit(
        `The coordinator has not prepared ${target.kind === 'agent-profile' ? `spawn “${target.label}”` : `attach “${target.label}”`} yet. It runs the dirijen-agent CLI after your prompt.`,
      );
    }
    shellActions?.openInspectorPanel('agents');
  };

  const isSpawn = target.kind === 'agent-profile';
  const intent = isSpawn
    ? `Spawn ${target.name}${target.adapterId !== undefined ? ` · ${target.adapterId}:${target.model ?? 'fixed'}` : ''}`
    : `Attach ${target.name}${target.sessionId !== undefined ? ` · ${target.sessionId}` : ''}`;
  const inline = layout === 'inline';
  return (
    <Button
      type="button"
      variant={inline ? 'mention' : 'mention-chip'}
      size={inline ? 'mention' : 'mention-chip'}
      data-ui="message-coordination-target"
      data-kind={target.kind}
      data-layout={layout}
      title={intent}
      aria-label={intent}
      onClick={() => void openMention()}
    >
      <span className={MENTION_ICON_CLASS}>
        <AgentIcon adapterId={target.adapterId} size={14} />
      </span>
      <span className="min-w-0 wrap-anywhere">{target.name}</span>
    </Button>
  );
}
