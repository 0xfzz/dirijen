/**
 * Participant detail: lifecycle truth, inline human instruction, pending
 * message cards, report, limits, workspace actions, and cancel confirmation.
 */
import { Alert, AlertDescription, Button, Slot } from '@dirijen/web-sdk/ui';
import { WarningCircle } from '@phosphor-icons/react';
import {
  ParticipantCancelDialog,
  ParticipantDependencyBar,
  ParticipantDetailHeader,
  ParticipantDetailTabs,
  ParticipantInstructionDock,
  ParticipantNeedsReply,
  ParticipantReportSection,
} from './participant-detail-parts.tsx';
import type { ParticipantDetailProps } from './participant-detail-types.ts';
import { useParticipantDetail } from './use-participant-detail.ts';
import { WorkspaceSection } from './workspace-section.tsx';

export type { ParticipantDetailProps } from './participant-detail-types.ts';

export function ParticipantDetail(props: ParticipantDetailProps) {
  const {
    participant,
    participants,
    messages,
    events,
    formatterFor,
    onReply,
    onIntegrate,
    onFetchDiff,
    onSelectParticipant,
    onOpenSession,
    onOpenSplit,
    onOpenDiff,
    onOpenInbox,
  } = props;
  const detail = useParticipantDetail(props);
  const openAgentSession = (sessionId: string): void => {
    onOpenSession?.(sessionId);
  };

  return (
    <div className="flex min-h-full min-w-0 flex-col" data-ui="coordination-participant-detail">
      <ParticipantDetailHeader
        participant={participant}
        meta={detail.meta}
        label={detail.label}
        metadata={detail.metadata}
        compact={detail.compact}
        showMenu={detail.showMenu}
        cancellable={detail.cancellable}
        isTerminal={detail.isTerminal}
        canSend={detail.canSend}
        onOpenSession={onOpenSession}
        onOpenSplit={onOpenSplit}
        onSendFollowUp={() => {
          detail.setSendError(null);
          detail.setComposerExpanded(true);
        }}
        onRequestCancel={() => {
          detail.setCancelError(null);
          detail.setCancelOpen(true);
        }}
      />

      <ParticipantDependencyBar
        participant={participant}
        dependencyPeers={detail.dependencyPeers}
        inspectPeers={detail.inspectPeers}
        onSelectParticipant={onSelectParticipant}
      />

      <div className="flex-1 space-y-3 p-3">
        <ParticipantNeedsReply
          needsReplyMessages={detail.needsReplyMessages}
          byAddress={detail.byAddress}
          onReply={onReply}
          onOpenAgentSession={openAgentSession}
          onOpenSession={onOpenSession}
          onOpenInbox={onOpenInbox}
        />

        {participant.state === 'blocked' && detail.needsReplyMessages.length === 0 ? (
          <Alert variant="warning" className="px-2.5 py-2 text-ui-xs">
            <WarningCircle size={13} aria-hidden="true" />
            <AlertDescription className="flex flex-wrap items-center gap-2 text-ui-xs">
              <span>Waiting on an answer before continuing.</span>
              {onOpenInbox !== undefined ? (
                <Button type="button" size="xs" variant="outline" onClick={onOpenInbox}>
                  Answer in Inbox
                </Button>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}

        <ParticipantReportSection participant={participant} />

        <WorkspaceSection
          participant={participant}
          workspace={detail.workspaceResolved}
          participants={participants}
          onSelectParticipant={onSelectParticipant}
          onOpenDiff={onOpenDiff}
          onFetchDiff={onFetchDiff}
          onIntegrate={onIntegrate}
        />

        <Slot
          id="agents.participant.sections"
          context={{ participant, workspace: detail.workspaceResolved }}
        />

        <ParticipantDetailTabs
          activeTab={detail.activeTab}
          onTabChange={detail.setActiveTab}
          timelineCount={detail.timelineCount}
          conversationMessages={detail.conversationMessages}
          participant={participant}
          events={events}
          formatterFor={formatterFor}
          messages={messages}
          participants={participants}
          byAddress={detail.byAddress}
          configurationFacts={detail.configurationFacts}
          identifierFacts={detail.identifierFacts}
          onOpenAgentSession={openAgentSession}
          onOpenSession={onOpenSession}
          onOpenInbox={onOpenInbox}
        />
      </div>

      {detail.canSend ? (
        <ParticipantInstructionDock
          participant={participant}
          label={detail.label}
          compact={detail.compact}
          composerExpanded={detail.composerExpanded}
          setComposerExpanded={detail.setComposerExpanded}
          instruction={detail.instruction}
          setInstruction={detail.setInstruction}
          sending={detail.sending}
          sendError={detail.sendError}
          sendInstruction={detail.sendInstruction}
        />
      ) : null}

      <ParticipantCancelDialog
        open={detail.cancelOpen}
        onOpenChange={(open) => {
          if (!open && !detail.cancelling) detail.setCancelOpen(false);
        }}
        label={detail.label}
        cancelReason={detail.cancelReason}
        setCancelReason={detail.setCancelReason}
        cancelCascade={detail.cancelCascade}
        setCancelCascade={detail.setCancelCascade}
        descendants={detail.descendants}
        cancelError={detail.cancelError}
        cancelling={detail.cancelling}
        confirmCancel={detail.confirmCancel}
      />
    </div>
  );
}
