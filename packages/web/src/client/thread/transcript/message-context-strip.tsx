import type {
  MessageCoordinationTarget,
  MessagePromptReference,
  MessageSessionMention,
} from '@dirijen/web-sdk';
import { CoordinationTargetChips } from '../../coordination/message-target-chips.tsx';
import { PromptReferencesStrip, SessionMentionsStrip } from '../../transcript/message-references.tsx';

/** Strip of non-inline session, file, and coordination target mentions above a user bubble. */
export function MessageContextStrip({
  sessionId,
  sessionMentions,
  promptReferences,
  coordinationTargets,
  resolveAttachmentUrl,
}: {
  readonly sessionId: string;
  readonly sessionMentions: readonly MessageSessionMention[];
  readonly promptReferences: readonly MessagePromptReference[];
  readonly coordinationTargets: readonly MessageCoordinationTarget[];
  readonly resolveAttachmentUrl?: ((url: string) => string) | undefined;
}) {
  return (
    <div
      data-ui="message-context-strip"
      className="flex max-w-full flex-wrap items-center justify-start gap-1.5"
    >
      {sessionMentions.length > 0 ? <SessionMentionsStrip mentions={sessionMentions} /> : null}
      {promptReferences.length > 0 ? (
        <PromptReferencesStrip references={promptReferences} resolveUrl={resolveAttachmentUrl} />
      ) : null}
      {coordinationTargets.length > 0 ? (
        <CoordinationTargetChips sessionId={sessionId} targets={coordinationTargets} />
      ) : null}
    </div>
  );
}
