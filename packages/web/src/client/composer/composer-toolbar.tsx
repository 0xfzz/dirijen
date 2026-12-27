import { ActionBar, Slot } from '@dirijen/web-sdk/ui';
import { useRef, useState } from 'react';
import { declaredDefaultMode, liveModeLabel } from '../lib/live-values.ts';
import { useMcpIssueCount } from '../thread/controls/mcp-servers-list.tsx';
import { useThreadCompact } from '../thread/use-thread-compact.ts';
import { ComposerAddMenu } from './toolbar/composer-add-menu.tsx';
import { ComposerContextMeter } from './toolbar/composer-context-meter.tsx';
import { ComposerSecondaryStatus } from './toolbar/composer-secondary-status.tsx';
import { ComposerSendControls } from './toolbar/composer-send-controls.tsx';
import { ComposerToolbarDialogs } from './toolbar/composer-toolbar-dialogs.tsx';
import { composerActionScope } from './toolbar/scope.ts';
import type { ComposerToolbarProps } from './toolbar/types.ts';

export { hasDraggedReferenceType, REFERENCE_DRAG_MIME, readDraggedReferenceId } from './drag-mime.ts';
export { ComposerReferencesBar } from './toolbar/composer-references-bar.tsx';
export type {
  BusyBehaviour,
  ComposerToolbarDraftControls,
  ComposerToolbarSessionContext,
  ComposerToolbarSubmission,
} from './toolbar/types.ts';

export function ComposerToolbar({ sessionContext, submission, draftControls }: ComposerToolbarProps) {
  const { client, session, adapter, messages, commands } = sessionContext;
  const {
    busy,
    sending,
    stopping,
    canSubmit,
    hasContent,
    uploadingAny,
    hasAttachmentErrors,
    steer,
    delegationCount,
    coordinationBlocked,
    onSend,
    onStop,
  } = submission;
  const {
    draftCount,
    mentionMenuOpen,
    imagesAvail,
    fileInputRef,
    textareaRef,
    focusTextareaOnMenuCloseRef,
    onTriggerMention,
    onTriggerSlash,
    onSelectPastPrompt,
    onSelectSessionReference,
    onAddReference,
    onOpenCatalog,
  } = draftControls;

  const [spawnAgentOpen, setSpawnAgentOpen] = useState(false);
  const [delegateSessionOpen, setDelegateSessionOpen] = useState(false);
  const [sessionMentionOpen, setSessionMentionOpen] = useState(false);
  const [pluginMentionOpen, setPluginMentionOpen] = useState(false);
  const [recipeMentionOpen, setRecipeMentionOpen] = useState(false);
  const [pastPromptsOpen, setPastPromptsOpen] = useState(false);
  const [modeDialogOpen, setModeDialogOpen] = useState(false);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const compactThread = useThreadCompact(toolbarRef);
  const mcpIssueCount = useMcpIssueCount(client, session);
  const modeLabel = liveModeLabel(session, declaredDefaultMode(session?.availableModes));
  const showFollowUpActions = hasContent || sending === 'queue' || sending === 'steer';
  const secondaryStatus =
    session === undefined ? undefined : (
      <ComposerSecondaryStatus
        session={session}
        busy={busy}
        showFollowUpActions={showFollowUpActions}
        canSubmit={canSubmit}
        sending={sending}
        steer={steer}
        onSend={onSend}
      />
    );

  return (
    <div
      ref={toolbarRef}
      data-ui="composer-toolbar"
      className="flex flex-nowrap items-center justify-between gap-1.5 px-2 pt-1 pb-2 touch-or-compact:gap-1.5 @[520px]/thread:gap-2 @[520px]/thread:px-2.5"
    >
      <div
        data-no-swipe="true"
        className="flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-x-auto overscroll-x-contain scrollbar-none [&::-webkit-scrollbar]:hidden touch-or-compact:gap-1.5 @[440px]/thread:gap-1"
      >
        <ComposerAddMenu
          session={session}
          commands={commands}
          sending={sending}
          draftCount={draftCount}
          mentionMenuOpen={mentionMenuOpen}
          imagesAvail={imagesAvail}
          fileInputRef={fileInputRef}
          textareaRef={textareaRef}
          focusTextareaOnMenuCloseRef={focusTextareaOnMenuCloseRef}
          modeLabel={modeLabel}
          onTriggerMention={onTriggerMention}
          onTriggerSlash={onTriggerSlash}
          onOpenSpawnAgent={() => setSpawnAgentOpen(true)}
          onOpenDelegateSession={() => setDelegateSessionOpen(true)}
          onOpenSessionMention={() => setSessionMentionOpen(true)}
          onOpenPluginMention={() => setPluginMentionOpen(true)}
          onOpenRecipeMention={() => setRecipeMentionOpen(true)}
          onOpenPastPrompts={() => setPastPromptsOpen(true)}
          onOpenModeDialog={() => setModeDialogOpen(true)}
          canMentionSession={onSelectSessionReference !== undefined}
        />
        {session === undefined ? null : (
          <ComposerToolbarDialogs
            client={client}
            session={session}
            adapter={adapter}
            compactThread={compactThread}
            mcpIssueCount={mcpIssueCount}
            spawnAgentOpen={spawnAgentOpen}
            onSpawnAgentOpenChange={setSpawnAgentOpen}
            delegateSessionOpen={delegateSessionOpen}
            onDelegateSessionOpenChange={setDelegateSessionOpen}
            sessionMentionOpen={sessionMentionOpen}
            onSessionMentionOpenChange={setSessionMentionOpen}
            pluginMentionOpen={pluginMentionOpen}
            onPluginMentionOpenChange={setPluginMentionOpen}
            recipeMentionOpen={recipeMentionOpen}
            onRecipeMentionOpenChange={setRecipeMentionOpen}
            pastPromptsOpen={pastPromptsOpen}
            onPastPromptsOpenChange={setPastPromptsOpen}
            modeDialogOpen={modeDialogOpen}
            onModeDialogOpenChange={setModeDialogOpen}
            onAddReference={onAddReference}
            onSelectSessionReference={onSelectSessionReference}
            onSelectPastPrompt={onSelectPastPrompt}
            onOpenCatalog={onOpenCatalog}
          />
        )}
        <ActionBar location="composer.toolbar.left" scope={composerActionScope(session)} />
        <Slot
          id="composer.actions.left"
          context={{ sessionId: session?.id, session, busy }}
          className="flex items-center gap-1"
        />
      </div>

      <div className="flex min-w-0 shrink-0 flex-nowrap items-center justify-end gap-1.5">
        <ComposerContextMeter
          client={client}
          adapter={adapter}
          session={session}
          messages={messages}
          busy={busy}
          compact={busy && showFollowUpActions}
          hasIssue={mcpIssueCount > 0}
          status={secondaryStatus}
          compactDetails={compactThread}
        />
        <ComposerSendControls
          busy={busy}
          stopping={stopping}
          canSubmit={canSubmit}
          hasContent={hasContent}
          uploadingAny={uploadingAny}
          hasAttachmentErrors={hasAttachmentErrors}
          sending={sending}
          delegationCount={delegationCount}
          coordinationBlocked={coordinationBlocked}
          onSend={onSend}
          onStop={onStop}
        />
      </div>
    </div>
  );
}
