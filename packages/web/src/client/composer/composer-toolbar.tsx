import { ActionBar, defineSurface, Slot } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { useRef, useState } from 'react';
import { useMcpIssueCount } from '../thread/controls/mcp-servers-list.tsx';
import { useThreadCompact } from '../thread/use-thread-compact.ts';
import { ComposerAddMenu } from './toolbar/composer-add-menu.tsx';
import { ComposerContextMeter, useContextReading } from './toolbar/composer-context-meter.tsx';
import { ComposerFollowUpActions } from './toolbar/composer-follow-up-actions.tsx';
import { ComposerModelPicker } from './toolbar/composer-model-picker.tsx';
import { ComposerSecondaryStatus } from './toolbar/composer-secondary-status.tsx';
import { ComposerSendControls } from './toolbar/composer-send-controls.tsx';
import { ComposerToolbarDialogs, type ToolbarDialogId } from './toolbar/composer-toolbar-dialogs.tsx';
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

export const ComposerToolbar = defineSurface('composer.toolbar', ComposerToolbarView);

function ComposerToolbarView({
  sessionContext,
  submission,
  draftControls: d,
  pill = false,
}: ComposerToolbarProps) {
  const { client, session, adapter, commands } = sessionContext;
  const { busy, sending, hasContent } = submission;
  const [openDialog, setOpenDialog] = useState<ToolbarDialogId | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const compactThread = useThreadCompact(toolbarRef);
  const mcpIssueCount = useMcpIssueCount(client, session);
  // Only a running turn has something to queue behind or steer; idle Enter just sends.
  const showFollowUpActions = busy && (hasContent || sending === 'queue' || sending === 'steer');

  return (
    <div
      ref={toolbarRef}
      data-ui="composer-toolbar"
      className={cn(
        pill
          ? 'contents'
          : 'flex flex-nowrap items-center justify-between gap-1.5 pt-3 pr-2 pb-2 pl-3 touch-or-compact:gap-1.5 touch-or-compact:pt-2 touch-or-compact:pr-3 touch-or-compact:pb-2 @[520px]/thread:gap-2',
      )}
    >
      <div
        data-no-swipe="true"
        className={cn(
          'flex flex-nowrap items-center overflow-x-auto overscroll-x-contain scrollbar-none [&::-webkit-scrollbar]:hidden',
          pill
            ? 'order-first shrink-0 gap-1'
            : 'min-w-9 flex-1 gap-0.5 touch-or-compact:contents @[440px]/thread:gap-1',
        )}
      >
        <ComposerAddMenu
          pill={pill}
          session={session}
          commands={commands}
          sending={sending}
          draftCount={d.draftCount}
          imagesAvail={d.imagesAvail}
          fileInputRef={d.fileInputRef}
          textareaRef={d.textareaRef}
          focusTextareaOnMenuCloseRef={d.focusTextareaOnMenuCloseRef}
          onTriggerMention={d.onTriggerMention}
          onTriggerSlash={d.onTriggerSlash}
          onOpenDialog={setOpenDialog}
          hasDetailsIssue={mcpIssueCount > 0}
          canMentionSession={d.onSelectSessionReference !== undefined}
        />
        {showFollowUpActions ? (
          <ComposerFollowUpActions
            canSubmit={submission.canSubmit}
            sending={sending}
            steer={submission.steer}
            onSend={submission.onSend}
          />
        ) : null}
        {session === undefined ? null : (
          <ComposerToolbarDialogs
            client={client}
            session={session}
            adapter={adapter}
            openDialog={openDialog}
            onOpenDialogChange={setOpenDialog}
            hasDetailsIssue={mcpIssueCount > 0}
            onAddReference={d.onAddReference}
            onSelectSessionReference={d.onSelectSessionReference}
            onSelectPastPrompt={d.onSelectPastPrompt}
            onOpenCatalog={d.onOpenCatalog}
          />
        )}
        <ActionBar location="composer.toolbar.left" scope={composerActionScope(session)} />
        <Slot
          id="composer.actions.left"
          context={{ sessionId: session?.id, session, busy }}
          className="flex items-center gap-1"
        />
      </div>

      <ComposerToolbarRight
        pill={pill}
        sessionContext={sessionContext}
        submission={submission}
        compactThread={compactThread}
        mcpIssueCount={mcpIssueCount}
        showFollowUpActions={showFollowUpActions}
      />
    </div>
  );
}

function ComposerToolbarRight({
  pill,
  sessionContext,
  submission,
  compactThread,
  mcpIssueCount,
  showFollowUpActions,
}: Pick<ComposerToolbarProps, 'sessionContext' | 'submission'> & {
  readonly pill: boolean;
  readonly compactThread: boolean;
  readonly mcpIssueCount: number;
  readonly showFollowUpActions: boolean;
}) {
  const { client, session, adapter, messages } = sessionContext;
  const s = submission;
  const { view: context } = useContextReading(session, messages, s.busy);
  const status =
    session === undefined ? undefined : <ComposerSecondaryStatus session={session} busy={s.busy} />;
  const contextMeter = (
    <ComposerContextMeter
      client={client}
      adapter={adapter}
      session={session}
      messages={messages}
      busy={s.busy}
      compact={s.busy && showFollowUpActions}
      hasIssue={mcpIssueCount > 0}
      status={status}
      compactDetails={compactThread}
    />
  );
  return (
    <div
      className={cn(
        'flex min-w-0 flex-nowrap items-center justify-end gap-1.5 @[480px]/thread:gap-2',
        // Touch: the model chip joins "+" on the left and send keeps the right edge, as in the mobile design.
        pill ? 'shrink-0' : 'shrink touch-or-compact:contents',
      )}
    >
      {pill ? <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border" /> : null}
      {session === undefined ? null : (
        <ComposerModelPicker
          client={client}
          session={session}
          adapter={adapter}
          pill={pill}
          context={context}
          contextMeter={contextMeter}
        />
      )}
      <ComposerSendControls
        busy={s.busy}
        stopping={s.stopping}
        canSubmit={s.canSubmit}
        hasContent={s.hasContent}
        uploadingAny={s.uploadingAny}
        hasAttachmentErrors={s.hasAttachmentErrors}
        sending={s.sending}
        delegationCount={s.delegationCount}
        coordinationBlocked={s.coordinationBlocked}
        onSend={s.onSend}
        onStop={s.onStop}
        compact={pill}
        context={context}
      />
    </div>
  );
}
