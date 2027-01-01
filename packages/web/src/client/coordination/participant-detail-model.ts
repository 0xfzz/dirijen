/**
 * Pure derived model for the participant detail view: identity/status labels,
 * pending-message and conversation slices, timeline count, report facts, and
 * dependency/inspect peer rows.
 */
import type { Model } from '@dirijen/web-sdk';
import type {
  CoordCapsDto,
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
  CoordWorkspaceDto,
} from '@dirijen/web-sdk/client';
import { modelLabel } from '../lib/live-values.ts';
import { buildParticipantIndex, correlateActivityItems } from './activity-model.ts';
import type { CoordinationEventFormatter } from './registry.ts';
import { countActiveDescendants, selectPendingMessagesForAddress } from './selectors.ts';

export interface ParticipantDetailModelInput {
  readonly participant: CoordParticipantDto;
  readonly workspace: CoordWorkspaceDto | null;
  readonly caps?: CoordCapsDto | undefined;
  readonly participants: readonly CoordParticipantDto[];
  readonly messages: readonly CoordMessageDto[];
  readonly events: readonly CoordJournalEventDto[];
  readonly formatterFor: (type: string) => CoordinationEventFormatter;
  /** The participant harness's catalogue, for the model's display name. */
  readonly models?: readonly Model[] | undefined;
}

export function buildParticipantDetailModel({
  participant,
  workspace,
  caps,
  participants,
  messages,
  events,
  formatterFor,
  models,
}: ParticipantDetailModelInput) {
  const label = participant.name?.trim() || participant.role;
  const cancellable =
    participant.state !== 'completed' && participant.state !== 'failed' && participant.state !== 'cancelled';
  const isTerminal = !cancellable;
  const workspaceResolved = workspace ?? participant.workspace ?? null;

  const participantIndex = buildParticipantIndex(participants);
  const byId = participantIndex.byId;
  const byAddress = participantIndex.byAddress;
  const needsReplyMessages = selectPendingMessagesForAddress(messages, participant.address);
  const pendingIds = new Set(needsReplyMessages.map((message) => message.id));
  const conversationMessages = messages
    .filter(
      (message) =>
        message.kind !== 'report' &&
        !pendingIds.has(message.id) &&
        (message.from === participant.address || message.to === participant.address),
    )
    .sort((a, b) => b.createdAt - a.createdAt);
  const timelineCount = correlateActivityItems(events, participants, messages, { formatterFor }).length;
  const descendants = countActiveDescendants(participant.id, participants);

  const turnSummary =
    participant.caps !== undefined
      ? `${participant.turnCount}/${participant.caps.maxTurnsPerParticipant}`
      : `${participant.turnCount}`;
  const modelDisplay =
    participant.model !== null && participant.model !== undefined
      ? modelLabel(models, participant.model)
      : participant.adapterId !== null
        ? `${participant.adapterId} (default)`
        : '—';
  const metadata = `${participant.role} · ${modelDisplay} · ${turnSummary} turns · ${workspaceResolved !== null ? 'Isolated worktree' : 'Shared folder'}`;
  const configurationFacts = [
    ...(participant.profileId !== undefined ? [{ label: 'Profile', value: participant.profileId }] : []),
    { label: 'Model', value: modelDisplay },
    ...(participant.effort !== undefined ? [{ label: 'Effort', value: participant.effort }] : []),
    ...(participant.costTier !== undefined ? [{ label: 'Cost tier', value: participant.costTier }] : []),
    {
      label: 'Turns limit',
      value: `${participant.caps?.maxTurnsPerParticipant ?? caps?.maxTurnsPerParticipant ?? '—'}`,
    },
    ...(workspaceResolved !== null
      ? [{ label: 'Worktree', value: workspaceResolved.worktreePath, copyable: true }]
      : participant.cwd !== undefined
        ? [{ label: 'Folder', value: participant.cwd, copyable: true }]
        : []),
  ];
  const identifierFacts = [
    { label: 'Address', value: participant.address, copyable: true },
    { label: 'Session', value: participant.sessionId ?? 'none', copyable: participant.sessionId !== null },
    { label: 'Auto-settle', value: participant.autoSettle ?? 'on_turn_end' },
    ...(participant.onDepFailure !== undefined
      ? [{ label: 'On dependency failure', value: participant.onDepFailure }]
      : []),
    ...(participant.meta !== undefined
      ? Object.entries(participant.meta).map(([key, value]) => ({
          label: `Meta · ${key}`,
          value: typeof value === 'string' ? value : JSON.stringify(value),
        }))
      : []),
  ];

  const dependencyPeers = (participant.dependsOn ?? []).map((id) => ({
    id,
    peer: byId.get(id),
  }));
  const inspectPeers = (participant.inspectParticipantIds ?? []).map((id) => ({
    id,
    peer: byId.get(id),
  }));

  return {
    label,
    cancellable,
    isTerminal,
    workspaceResolved,
    byId,
    byAddress,
    needsReplyMessages,
    conversationMessages,
    timelineCount,
    descendants,
    metadata,
    configurationFacts,
    identifierFacts,
    dependencyPeers,
    inspectPeers,
  };
}

export type ParticipantDetailModel = ReturnType<typeof buildParticipantDetailModel>;
