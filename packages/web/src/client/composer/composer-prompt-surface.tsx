import { shouldSubmitPromptOnEnter } from '@dirijen/web-sdk/client';
import { AttachmentStrip, Button, defineSurface, Input } from '@dirijen/web-sdk/ui';
import { UploadSimple } from '@phosphor-icons/react';
import { DelegationBar } from '../coordination/delegation-bar.tsx';
import { SessionDropZones } from '../delegation/drop-zones.tsx';
import { SessionReferenceChoices } from '../delegation/session-reference-choices.tsx';
import { ComposerReferencesBar, ComposerToolbar } from './composer-toolbar.tsx';
import { PromptEditor } from './prompt-editor.tsx';
import type { ComposerController } from './use-composer-controller.tsx';
import { composerUsesPill } from './use-composer-layout.ts';

function ComposerDropOverlay({ imagesAvail }: { readonly imagesAvail: ComposerController['imagesAvail'] }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl border-2 border-dashed border-ring bg-background/95">
      <div className="flex items-center gap-2 rounded-full border border-border bg-card px-4 py-2 text-ui-sm font-medium text-foreground shadow-elev-2">
        <UploadSimple size={16} aria-hidden="true" />
        <span>
          {imagesAvail.available
            ? 'Drop images or files to attach'
            : (imagesAvail.reason ?? 'Attachments are not supported by this harness')}
        </span>
      </div>
    </div>
  );
}

function ComposerFailedDraftsBanner({
  failedDrafts,
  onRemove,
}: {
  readonly failedDrafts: ComposerController['drafts'];
  readonly onRemove: ComposerController['removeDraft'];
}) {
  if (failedDrafts.length === 0) return null;
  return (
    <div
      data-ui="composer-attachment-error"
      className="ml-3 mr-2 mt-3 flex items-center justify-between gap-2 rounded-xl border border-destructive-border bg-destructive-soft py-1.75 pr-2 pl-3 text-ui-xs text-destructive"
    >
      <span className="min-w-0 truncate">
        {`${failedDrafts[0]?.name ?? 'Attachment'}: ${failedDrafts[0]?.error?.trim() || 'upload failed'}`}
        {failedDrafts.length > 1 ? ` (+${failedDrafts.length - 1} more)` : ''}
      </span>
      <Button
        type="button"
        size="xs"
        variant="outline"
        shape="pill"
        onClick={() => {
          for (const item of failedDrafts) onRemove(item.key);
        }}
      >
        Remove failed
      </Button>
    </div>
  );
}

function ComposerDraftsStrip({
  drafts,
  client,
  onRemove,
}: {
  readonly drafts: ComposerController['drafts'];
  readonly client: ComposerController['client'];
  readonly onRemove: ComposerController['removeDraft'];
}) {
  if (drafts.length === 0) return null;
  return (
    <div className="border-b border-border-subtle px-3.5 pt-3 pb-2.5">
      <AttachmentStrip
        variant="composer"
        items={drafts.map((item) => ({
          key: item.key,
          name: item.name,
          mediaType: item.mediaType,
          size: item.size,
          previewUrl:
            item.localPreviewUrl ??
            (item.uploaded ? client.attachmentUrl(item.uploaded.previewUrl) : undefined),
          uploading: item.uploading,
          error: item.error,
        }))}
        onRemove={onRemove}
      />
    </div>
  );
}

export const ComposerPromptSurface = defineSurface('composer.prompt', ComposerPromptSurfaceView);

/**
 * Composer surface inside `ComposerShell`: attachments, orphan references,
 * prompt editor, and toolbar, driven by the extracted controller slice.
 */
function ComposerPromptSurfaceView({ controller }: { readonly controller: ComposerController }) {
  const {
    client,
    session,
    busy,
    adapter,
    messages,
    commands,
    draftSync,
    touchOrCompact,
    textareaRef,
    fileInputRef,
    focusTextareaOnMenuCloseRef,
    stageFiles,
    drafts,
    dragOver,
    sessionDrop,
    imagesAvail,
    removeDraft,
    orphanReferences,
    references,
    preflightIssues,
    openCatalog,
    placeholder,
    anyOverlayOpen,
    comboControls,
    comboActiveDescendant,
    handlePaste,
    dropSessionPayloadAt,
    pruneMissingReferences,
    slashMenu,
    mentionPalette,
    customMenu,
    resetCustomMenu,
    updatePromptReference,
    removePromptReference,
    reorderPromptReferences,
    stepPromptReference,
    placePromptReferenceInText,
    removeReferenceTokenFromText,
    sendWithGuard,
    sending,
    stopping,
    canSubmit,
    hasContent,
    uploadingAny,
    hasAttachmentErrors,
    steer,
    targetCount,
    coordinationBlocked,
    stop,
    triggerMentionAtCursor,
    triggerSlashMenu,
    addPromptReference,
    insertReferenceAt,
    delegationPlan,
    handOverRefused,
    sessionId,
  } = controller;
  const failedDrafts = drafts.filter((item) => item.error !== undefined);
  const pill = composerUsesPill({
    touchOrCompact,
    hasContent,
    draftCount: drafts.length,
  });

  return (
    <fieldset
      data-ui="composer-body"
      data-layout={pill ? 'pill' : 'expanded'}
      className={pill ? 'flex h-12.5 min-w-0 items-center gap-2 px-2' : 'min-w-0'}
    >
      <Input
        ref={fileInputRef}
        type="file"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
        onChange={(event) => {
          if (event.target.files) stageFiles(event.target.files);
          event.target.value = '';
        }}
      />

      {sessionDrop.dragging ? (
        <SessionDropZones
          actions={sessionDrop.actions}
          source={sessionDrop.source}
          onDropAction={(action, event) => sessionDrop.drop(event, action)}
        />
      ) : dragOver ? (
        <ComposerDropOverlay imagesAvail={imagesAvail} />
      ) : null}

      {orphanReferences.length > 0 ? (
        <ComposerReferencesBar
          references={orphanReferences}
          cwd={session?.cwd}
          promptText={draftSync.text}
          onRemove={removePromptReference}
          onUpdateReference={updatePromptReference}
          onReorder={reorderPromptReferences}
          onMoveStep={stepPromptReference}
          onPlaceInText={placePromptReferenceInText}
          onRemoveFromText={removeReferenceTokenFromText}
        />
      ) : null}

      <ComposerFailedDraftsBanner failedDrafts={failedDrafts} onRemove={removeDraft} />

      <ComposerDraftsStrip drafts={drafts} client={client} onRemove={removeDraft} />

      <SessionReferenceChoices
        references={references}
        currentSessionId={sessionId}
        cwd={session?.cwd}
        text={draftSync.text}
        plan={delegationPlan}
        handOverRefused={handOverRefused}
        onUpdate={updatePromptReference}
        onRemove={removePromptReference}
        onInsert={insertReferenceAt}
      />

      <DelegationBar
        references={references}
        issues={preflightIssues}
        promptText={draftSync.text}
        onUpdateReference={updatePromptReference}
        onRemoveReference={removePromptReference}
        {...(openCatalog !== undefined ? { onOpenCatalog: openCatalog } : {})}
      />

      <PromptEditor
        ref={textareaRef}
        text={draftSync.text}
        references={references}
        cwd={session?.cwd}
        placeholder={placeholder}
        ariaLabel="Prompt"
        enterKeyHint={touchOrCompact ? 'enter' : 'send'}
        comboboxExpanded={anyOverlayOpen}
        comboboxControls={comboControls}
        comboboxActiveDescendant={comboActiveDescendant}
        layout={pill ? 'pill' : 'expanded'}
        onPaste={handlePaste}
        onCursorChange={draftSync.setCursorPos}
        onMoveReference={placePromptReferenceInText}
        onRemoveReference={removePromptReference}
        onRemoveFromText={removeReferenceTokenFromText}
        onUpdateReference={updatePromptReference}
        onDropSession={(event, caret) => {
          void dropSessionPayloadAt(event, caret);
        }}
        onTextAndReferencesChange={(nextText, nextCaret, survivingIds) => {
          draftSync.commitDraftText(nextText, nextCaret);
          if (survivingIds !== undefined) {
            pruneMissingReferences(nextText, survivingIds);
          }
          slashMenu.reset();
          mentionPalette.reset();
          resetCustomMenu();
        }}
        onKeyDown={(event) => {
          if (slashMenu.handleKeyDown(event)) return;
          if (mentionPalette.handleKeyDown(event)) return;
          if (customMenu.handleKeyDown(event)) return;
          if (draftSync.handleHistoryKeyDown(event)) return;
          if (
            shouldSubmitPromptOnEnter(
              {
                key: event.key,
                shiftKey: event.shiftKey,
                metaKey: event.metaKey,
                ctrlKey: event.ctrlKey,
                isComposing: event.nativeEvent.isComposing,
              },
              touchOrCompact,
            )
          ) {
            event.preventDefault();
            sendWithGuard(busy ? 'queue' : undefined);
          }
        }}
      />

      <ComposerToolbar
        pill={pill}
        sessionContext={{ client, session, adapter, messages, commands }}
        submission={{
          busy,
          sending,
          stopping,
          canSubmit,
          hasContent,
          uploadingAny,
          hasAttachmentErrors,
          steer,
          delegationCount: targetCount,
          coordinationBlocked,
          onSend: sendWithGuard,
          onStop: stop,
        }}
        draftControls={{
          draftCount: drafts.length,
          imagesAvail,
          fileInputRef,
          textareaRef,
          focusTextareaOnMenuCloseRef,
          onTriggerMention: triggerMentionAtCursor,
          onTriggerSlash: triggerSlashMenu,
          onSelectPastPrompt: (chosenText) => draftSync.focusWithCaret(chosenText, chosenText.length),
          onSelectSessionReference: addPromptReference,
          onAddReference: addPromptReference,
          ...(openCatalog !== undefined ? { onOpenCatalog: openCatalog } : {}),
        }}
      />
    </fieldset>
  );
}
