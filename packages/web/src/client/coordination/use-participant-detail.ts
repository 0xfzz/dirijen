import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useMemo, useState } from 'react';
import { useModelCatalogue } from '../hooks/use-model-catalogue.ts';
import { coordinationErrorCopy } from '../lib/coordination-target-errors.ts';
import { buildParticipantDetailModel } from './participant-detail-model.ts';
import type { DetailTab, ParticipantDetailProps } from './participant-detail-types.ts';
import { participantStateMeta } from './registry.ts';

/**
 * State/controller hook for ParticipantDetail: derives the model, owns inline
 * instruction and cancel-confirmation state, and runs the mutations.
 */
export function useParticipantDetail({
  participant,
  workspace,
  caps,
  participants,
  messages,
  events,
  originSessionId,
  formatterFor,
  onSendInstruction,
  onCancel,
}: ParticipantDetailProps) {
  const compact = useCompactViewport();
  const meta = participantStateMeta(participant.state);
  const models = useModelCatalogue(participant.adapterId ?? undefined);
  const model = useMemo(
    () =>
      buildParticipantDetailModel({
        participant,
        workspace,
        caps,
        participants,
        messages,
        events,
        formatterFor,
        models,
      }),
    [caps, events, formatterFor, messages, models, participant, participants, workspace],
  );
  const canSend = participant.sessionId !== null && onSendInstruction !== undefined;
  const showMenu = model.cancellable || (model.isTerminal && canSend);

  const [composerExpanded, setComposerExpanded] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelCascade, setCancelCascade] = useState(true);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<DetailTab>('timeline');

  const sendInstruction = async (): Promise<void> => {
    if (!canSend || instruction.trim() === '' || onSendInstruction === undefined) return;
    setSending(true);
    setSendError(null);
    try {
      await onSendInstruction({
        to: participant.address,
        ...(originSessionId !== undefined ? { fromSessionId: originSessionId } : {}),
        rootId: participant.rootId,
        kind: 'instruction',
        body: instruction.trim(),
      });
      setInstruction('');
      setComposerExpanded(false);
    } catch (caught) {
      setSendError(coordinationErrorCopy(caught).message);
    } finally {
      setSending(false);
    }
  };

  const confirmCancel = async (): Promise<void> => {
    setCancelling(true);
    setCancelError(null);
    try {
      await onCancel({
        ...(cancelReason.trim() !== '' ? { reason: cancelReason.trim() } : {}),
        cascade: cancelCascade,
      });
      setCancelOpen(false);
      setCancelReason('');
    } catch (caught) {
      setCancelError(coordinationErrorCopy(caught).message);
    } finally {
      setCancelling(false);
    }
  };

  return {
    ...model,
    compact,
    meta,
    canSend,
    showMenu,
    activeTab,
    setActiveTab,
    composerExpanded,
    setComposerExpanded,
    instruction,
    setInstruction,
    sending,
    sendError,
    setSendError,
    sendInstruction,
    cancelOpen,
    setCancelOpen,
    cancelReason,
    setCancelReason,
    cancelCascade,
    setCancelCascade,
    cancelling,
    cancelError,
    setCancelError,
    confirmCancel,
  };
}

export type ParticipantDetailController = ReturnType<typeof useParticipantDetail>;
