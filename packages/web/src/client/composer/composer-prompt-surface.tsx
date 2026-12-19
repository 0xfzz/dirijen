import { shouldSubmitPromptOnEnter } from '@dirijen/web-sdk/client';
import { AttachmentStrip, Input } from '@dirijen/web-sdk/ui';
import { ChatCircle, UploadSimple } from '@phosphor-icons/react';
import { DelegationBar } from '../coordination/delegation-bar.tsx';
import { ComposerReferencesBar, ComposerToolbar } from './composer-toolbar.tsx';
import { PromptEditor } from './prompt-editor.tsx';
import type { ComposerController } from './use-composer-controller.tsx';

/**
 * Composer surface inside `ComposerShell`: attachments, orphan references,
 * prompt editor, and toolbar, driven by the extracted controller slice.
 */
export function ComposerPromptSurface({ controller }: { readonly controller: ComposerController }) {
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
    sessionDragOver,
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
  } = controller;

  return (
    <>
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

      {dragOver || sessionDragOver ? (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl border-2 border-dashed border-ring bg-background/85 backdrop-blur-xs">
          <div className="flex items-center gap-2 rounded-full border border-border bg-card px-4 py-2 text-ui-sm font-medium text-foreground shadow-elev-2">
            {sessionDragOver ? (
              <>
                <ChatCircle size={16} aria-hidden="true" />
                <span>Drop session to mention in prompt</span>
              </>
            ) : (
              <>
                <UploadSimple size={16} aria-hidden="true" />
                <span>
                  {imagesAvail.available
                    ? 'Drop images or files to attach'
                    : (imagesAvail.reason ?? 'Attachments are not supported by this harness')}
                </span>
              </>
            )}
          </div>
        </div>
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

      {drafts.length > 0 ? (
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
            onRemove={removeDraft}
          />
        </div>
      ) : null}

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
          draftSync.commitDraftText(nextText);
          draftSync.setCursorPos(nextCaret);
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
          mentionMenuOpen: mentionPalette.open,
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
    </>
  );
}
