import type { AdapterInfo, PromptReference, Session } from '@dirijen/web-sdk';
import { EffortChip } from '../../thread/controls/effort-control.tsx';
import { ModeDialog } from '../../thread/controls/mode-control.tsx';
import { ModelChip } from '../../thread/controls/model-control.tsx';
import { SessionDetailsPopover } from '../../thread/controls/session-details-popover.tsx';
import type { SessionPromptReference } from '../completion-logic.ts';
import { DelegateSessionDialog } from '../delegate-session-dialog.tsx';
import { PluginMentionDialog } from '../mentions/plugin-mention-dialog.tsx';
import { RecipeMentionDialog } from '../mentions/recipe-mention-dialog.tsx';
import { PastPromptsDialog } from '../past-prompts-popover.tsx';
import { SessionMentionDialog } from '../session-mention-dialog.tsx';
import { SpawnAgentDialog } from '../spawn-agent-dialog.tsx';
import type { ComposerToolbarSessionContext } from './types.ts';

export function ComposerToolbarDialogs({
  client,
  session,
  adapter,
  compactThread,
  mcpIssueCount,
  spawnAgentOpen,
  onSpawnAgentOpenChange,
  delegateSessionOpen,
  onDelegateSessionOpenChange,
  sessionMentionOpen,
  onSessionMentionOpenChange,
  pluginMentionOpen,
  onPluginMentionOpenChange,
  recipeMentionOpen,
  onRecipeMentionOpenChange,
  pastPromptsOpen,
  onPastPromptsOpenChange,
  modeDialogOpen,
  onModeDialogOpenChange,
  onAddReference,
  onSelectSessionReference,
  onSelectPastPrompt,
  onOpenCatalog,
}: {
  readonly client: ComposerToolbarSessionContext['client'];
  readonly session: Session;
  readonly adapter: AdapterInfo | undefined;
  readonly compactThread: boolean;
  readonly mcpIssueCount: number;
  readonly spawnAgentOpen: boolean;
  readonly onSpawnAgentOpenChange: (open: boolean) => void;
  readonly delegateSessionOpen: boolean;
  readonly onDelegateSessionOpenChange: (open: boolean) => void;
  readonly sessionMentionOpen: boolean;
  readonly onSessionMentionOpenChange: (open: boolean) => void;
  readonly pluginMentionOpen: boolean;
  readonly onPluginMentionOpenChange: (open: boolean) => void;
  readonly recipeMentionOpen: boolean;
  readonly onRecipeMentionOpenChange: (open: boolean) => void;
  readonly pastPromptsOpen: boolean;
  readonly onPastPromptsOpenChange: (open: boolean) => void;
  readonly modeDialogOpen: boolean;
  readonly onModeDialogOpenChange: (open: boolean) => void;
  readonly onAddReference?: ((reference: PromptReference) => void) | undefined;
  readonly onSelectSessionReference?: ((reference: SessionPromptReference) => void) | undefined;
  readonly onSelectPastPrompt: (text: string) => void;
  readonly onOpenCatalog?: (() => void) | undefined;
}) {
  return (
    <>
      <SpawnAgentDialog
        open={spawnAgentOpen}
        onOpenChange={onSpawnAgentOpenChange}
        client={client}
        cwd={session.cwd}
        onAddReference={(reference) => onAddReference?.(reference)}
        {...(onOpenCatalog !== undefined ? { onOpenCatalog } : {})}
      />
      <DelegateSessionDialog
        open={delegateSessionOpen}
        onOpenChange={onDelegateSessionOpenChange}
        client={client}
        activeSession={session}
        onAddReference={(reference) => onAddReference?.(reference)}
      />
      <SessionMentionDialog
        open={sessionMentionOpen}
        onOpenChange={onSessionMentionOpenChange}
        client={client}
        activeSession={session}
        onSelectSession={(reference) => {
          onSelectSessionReference?.(reference);
        }}
      />
      <PluginMentionDialog
        open={pluginMentionOpen}
        onOpenChange={onPluginMentionOpenChange}
        client={client}
        onAddReference={(reference) => onAddReference?.(reference)}
      />
      <RecipeMentionDialog
        open={recipeMentionOpen}
        onOpenChange={onRecipeMentionOpenChange}
        client={client}
        cwd={session.cwd}
        onAddReference={(reference) => onAddReference?.(reference)}
      />
      <PastPromptsDialog
        open={pastPromptsOpen}
        onOpenChange={onPastPromptsOpenChange}
        client={client}
        session={session}
        onSelectPrompt={onSelectPastPrompt}
      />
      <ModeDialog
        open={modeDialogOpen}
        onOpenChange={onModeDialogOpenChange}
        client={client}
        session={session}
        adapter={adapter}
      />
      <ModelChip client={client} session={session} adapter={adapter} compactMerged={compactThread} />
      <EffortChip client={client} session={session} adapter={adapter} />
      <SessionDetailsPopover
        client={client}
        session={session}
        adapter={adapter}
        hasIssue={mcpIssueCount > 0}
      />
    </>
  );
}
