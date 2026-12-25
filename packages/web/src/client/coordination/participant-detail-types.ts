import type {
  CoordCapsDto,
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
  CoordWorkspaceDiffDto,
  CoordWorkspaceDto,
} from '@dirijen/web-sdk/client';
import type { CoordinationEventFormatter } from './registry.ts';
import type { IntegrateStrategy } from './workspace-section.tsx';

export type DetailTab = 'timeline' | 'messages' | 'details';

export interface ParticipantDetailProps {
  readonly participant: CoordParticipantDto;
  readonly workspace: CoordWorkspaceDto | null;
  readonly caps?: CoordCapsDto | undefined;
  readonly participants: readonly CoordParticipantDto[];
  readonly messages: readonly CoordMessageDto[];
  readonly events: readonly CoordJournalEventDto[];
  readonly originSessionId?: string | undefined;
  readonly formatterFor: (type: string) => CoordinationEventFormatter;
  readonly onSendInstruction?:
    | ((input: {
        readonly to: string;
        readonly fromSessionId?: string;
        readonly rootId?: string;
        readonly kind: 'instruction';
        readonly body: string;
      }) => Promise<void>)
    | undefined;
  readonly onReply?: (
    messageId: string,
    payload: { readonly answer?: string; readonly option?: string; readonly detail?: string },
  ) => Promise<void>;
  readonly onCancel: (body: { readonly reason?: string; readonly cascade?: boolean }) => Promise<void>;
  readonly onIntegrate: (
    strategy: IntegrateStrategy,
    opts: { readonly keepConflict?: boolean; readonly keepWorktree?: boolean; readonly dryRun?: boolean },
  ) => Promise<{
    readonly status: 'integrated' | 'discarded' | 'conflict';
    readonly dryRun?: boolean;
    readonly message?: string;
  }>;
  readonly onFetchDiff?:
    | ((participantId: string, opts?: { readonly stat?: boolean }) => Promise<CoordWorkspaceDiffDto | null>)
    | undefined;
  readonly onSelectParticipant?: ((participantId: string) => void) | undefined;
  readonly onOpenSession?: ((sessionId: string) => void) | undefined;
  readonly onOpenSplit?: ((sessionId: string) => void) | undefined;
  readonly onOpenDiff?: (() => void) | undefined;
  readonly onOpenInbox?: (() => void) | undefined;
}
