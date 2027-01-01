import type { AdapterInfo, Command, Message, PromptReference, Session } from '@dirijen/web-sdk';
import type { AdapterApi, CoordinationApi, PluginsApi, SessionApi } from '@dirijen/web-sdk/client';
import type { RefObject } from 'react';
import type { Availability } from '../../thread/controls/capability.ts';
import type { SessionPromptReference } from '../completion-logic.ts';
import type { SessionMentionDialogClient } from '../session-mention-dialog.tsx';
import type { DraftSurfaceTarget } from '../use-prompt-draft-sync.ts';

export type BusyBehaviour = 'queue' | 'steer';

export interface ComposerToolbarSessionContext {
  readonly client: Pick<AdapterApi, 'adapter' | 'adapterModels' | 'adapterQuota'> &
    Pick<SessionApi, 'setModel' | 'setMode' | 'setEffort' | 'mcpServers' | 'promptHistory'> &
    SessionMentionDialogClient & {
      readonly coordinationCatalog?: CoordinationApi['coordinationCatalog'] | undefined;
      readonly coordinationParticipants?: CoordinationApi['coordinationParticipants'] | undefined;
      readonly coordinationRecipes?: CoordinationApi['coordinationRecipes'] | undefined;
      readonly agentToolsPlugins?: PluginsApi['agentToolsPlugins'] | undefined;
    };
  readonly session: Session | undefined;
  readonly adapter: AdapterInfo | undefined;
  readonly messages?: readonly Message[] | undefined;
  readonly commands: readonly Command[];
}

export interface ComposerToolbarSubmission {
  readonly busy: boolean;
  readonly sending: BusyBehaviour | 'send' | null;
  readonly stopping: boolean;
  readonly canSubmit: boolean;
  readonly hasContent: boolean;
  readonly uploadingAny: boolean;
  readonly hasAttachmentErrors: boolean;
  readonly steer: Availability;
  readonly delegationCount?: number | undefined;
  /** The draft is handed to other chats instead of sent to this one. */
  readonly coordinationBlocked?: boolean | undefined;
  readonly onSend: (onBusy?: BusyBehaviour) => void;
  readonly onStop: () => void;
}

export interface ComposerToolbarDraftControls {
  readonly draftCount: number;
  readonly imagesAvail: Availability;
  readonly fileInputRef: RefObject<HTMLInputElement | null>;
  readonly textareaRef: RefObject<DraftSurfaceTarget | null>;
  readonly focusTextareaOnMenuCloseRef: RefObject<boolean>;
  readonly onTriggerMention: () => void;
  readonly onTriggerSlash: () => void;
  readonly onSelectPastPrompt: (text: string) => void;
  readonly onSelectSessionReference?: ((reference: SessionPromptReference) => void) | undefined;
  readonly onAddReference?: ((reference: PromptReference) => void) | undefined;
  readonly onOpenCatalog?: (() => void) | undefined;
}

export interface ComposerToolbarProps {
  readonly sessionContext: ComposerToolbarSessionContext;
  readonly submission: ComposerToolbarSubmission;
  readonly draftControls: ComposerToolbarDraftControls;
  /** Empty-draft single-row layout: the toolbar becomes the row's left and right groups around the editor. */
  readonly pill?: boolean | undefined;
}
