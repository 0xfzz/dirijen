/**
 * Transcript mention-intent chips for user prompts. Clicking resolves a target
 * that the coordinator has already prepared via CLI; otherwise it opens Run
 * with an explanatory hint without fabricating a participant.
 */

import type { MessageCoordinationTarget } from '@dirijen/web-sdk';
import { Button } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { UserSwitch } from '@phosphor-icons/react';
import { referenceChipVariants } from '../composer/reference-chip.ts';
import { useOptionalApp } from '../hooks/app-context.tsx';
import { useShellActions } from '../lib/shell-actions.ts';
import {
  agentsFocusParticipantSignal,
  agentsPanelTabSignal,
  agentsRunHintSignal,
} from '../lib/shell-signals.ts';
import { ConnectedAgentAvatar } from './connected-agent-avatar.tsx';

export function CoordinationTargetChips({
  sessionId,
  targets,
}: {
  readonly sessionId: string;
  readonly targets: readonly MessageCoordinationTarget[];
}) {
  const client = useOptionalApp()?.client;
  const shellActions = useShellActions();
  if (targets.length === 0) return null;

  const openMention = async (target: MessageCoordinationTarget): Promise<void> => {
    let matchId: string | undefined;
    if (client !== undefined) {
      try {
        const snapshot = await client.coordinationRun(sessionId);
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

  return (
    <div
      data-ui="message-coordination-targets"
      className="flex max-w-full flex-wrap items-center justify-start gap-1.5"
    >
      {targets.map((target) => {
        const isSpawn = target.kind === 'agent-profile';
        return (
          <Button
            key={target.referenceId}
            type="button"
            variant="outline"
            size="xs"
            data-ui="message-coordination-target"
            data-kind={target.kind}
            title={
              isSpawn
                ? `Spawn ${target.name}${target.adapterId !== undefined ? ` · ${target.adapterId}:${target.model ?? 'fixed'}` : ''}`
                : `Attach ${target.name}${target.sessionId !== undefined ? ` · ${target.sessionId}` : ''}`
            }
            onClick={() => void openMention(target)}
            className={cn(
              referenceChipVariants({ tone: 'neutral', layout: 'bar' }),
              'h-auto min-h-8 rounded-lg bg-card px-2.5 py-1 font-normal shadow-elev-1',
            )}
          >
            {isSpawn ? (
              <ConnectedAgentAvatar id={target.profileId ?? target.name} size={28} animation="bounce" />
            ) : (
              <UserSwitch size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            <span className="max-w-48 truncate font-medium">{target.name}</span>
            <span className="shrink-0 text-ui-xs text-muted-foreground">{isSpawn ? 'Spawn' : 'Attach'}</span>
          </Button>
        );
      })}
    </div>
  );
}
