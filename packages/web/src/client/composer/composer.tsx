import type { SurfaceProps } from '@dirijen/web-sdk';
import { defineSurface, Slot } from '@dirijen/web-sdk/ui';
import type { ComponentProps } from 'react';
import { PendingArtifactsBar } from '../components/pending-artifacts-bar.tsx';
import { RefusalNotice } from '../thread/controls/refusal.tsx';
import { AutocompletePopover } from './autocomplete-popover.tsx';
import { ComposerPromptSurface } from './composer-prompt-surface.tsx';
import { ComposerShell } from './composer-shell.tsx';
import { ComposerSuggestionCrown } from './crown/composer-suggestions.tsx';
import { DelegateSessionDialog } from './delegate-session-dialog.tsx';
import { MentionPalette } from './mention-palette.tsx';
import { SpawnAgentDialog } from './spawn-agent-dialog.tsx';
import {
  type ComposerClient,
  type ComposerProps,
  useComposerController,
} from './use-composer-controller.tsx';

export type { ComposerClient, ComposerProps };

const ComposerRootSurface = defineSurface('composer.root', ComposerRoot);

export const Composer = defineSurface('composer.dock', ComposerView);

/**
 * The composer card: prompt textarea + drag/drop/paste attachments + pluggable
 * autocomplete (`/` commands, `@` files) + Model/Mode chips + Send / Queue / Steer / Stop.
 */
function ComposerView(props: ComposerProps) {
  const controller = useComposerController(props);
  const {
    client,
    sessionId,
    session,
    busy,
    refusal,
    adapterRefusal,
    overlayAnchorRef,
    overlayMaxHeight,
    slashMenu,
    slashProvider,
    mentionPalette,
    pluginPaletteSources,
    customMenu,
    dragOver,
    sessionDrop,
    handleShellDragEnter,
    handleShellDragOver,
    handleShellDragLeave,
    handleShellDrop,
    topTray,
    openCatalog,
    spawnAgentOpen,
    setSpawnAgentOpen,
    delegateSessionOpen,
    setDelegateSessionOpen,
    addPromptReference,
    pendingArtifacts,
    above,
  } = controller;

  return (
    <div className="relative shrink-0 bg-background pb-[env(safe-area-inset-bottom)] touch-or-compact:border-t touch-or-compact:border-border-subtle">
      <Slot
        id="composer.backdrop"
        context={{ sessionId, session, busy }}
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
      />
      <div className="pointer-events-none relative z-10 mx-auto w-full max-w-(--chat-content-max-width) px-0 pt-1 pb-6 max-compact:px-4 max-compact:pt-2 max-compact:pb-2 [&>*]:pointer-events-auto">
        <RefusalNotice refusal={refusal ?? adapterRefusal} className="mb-2" />
        {/* One context row: where the message goes and which agents are running. */}
        <div
          data-ui="composer-context-row"
          className="flex min-w-0 flex-wrap items-center justify-center gap-2 pb-2 empty:hidden"
        >
          {above}
        </div>

        <div ref={overlayAnchorRef} className="relative">
          <div className="pointer-events-none absolute inset-x-0 bottom-full z-(--z-popover) [&>*]:pointer-events-auto">
            {slashMenu.open ? (
              <AutocompletePopover
                provider={slashProvider}
                items={slashMenu.items}
                activeIndex={slashMenu.activeIndex}
                loading={slashMenu.loading}
                listboxId="composer-slash-listbox"
                maxHeightPx={overlayMaxHeight}
                onHoverIndex={slashMenu.setActiveIndex}
                onSelect={slashMenu.accept}
              />
            ) : null}

            <MentionPalette
              palette={mentionPalette}
              pluginSources={pluginPaletteSources}
              maxHeightPx={overlayMaxHeight}
            />

            {customMenu.open ? (
              <AutocompletePopover
                provider={customMenu.provider}
                items={customMenu.items}
                activeIndex={customMenu.activeIndex}
                loading={customMenu.loading}
                listboxId="composer-custom-listbox"
                maxHeightPx={overlayMaxHeight}
                onHoverIndex={customMenu.setActiveIndex}
                onSelect={customMenu.accept}
              />
            ) : null}
          </div>

          {busy ? null : <ComposerSuggestionCrown suggestions={session?.suggestions} />}
          <PendingArtifactsBar
            items={pendingArtifacts.items}
            currentSessionId={sessionId}
            busyIds={pendingArtifacts.busyIds}
            onAttachOne={(id) => void pendingArtifacts.attachOne(id)}
            onAttachAll={pendingArtifacts.attachAll}
            onDiscardOne={pendingArtifacts.discardOne}
            onDiscardAll={pendingArtifacts.discardAll}
          />
          <Slot id="composer.above" context={{ sessionId, session, busy }} />

          <ComposerRootSurface
            sessionId={sessionId}
            session={session}
            busy={busy}
            controller={controller}
            dragOver={dragOver || sessionDrop.dragging}
            error={controller.hasAttachmentErrors}
            onDragEnter={handleShellDragEnter}
            onDragOver={handleShellDragOver}
            onDragLeave={handleShellDragLeave}
            onDrop={handleShellDrop}
            tray={topTray}
          />
        </div>

        <Slot id="composer.below" context={{ sessionId, session, busy }} />
      </div>
      <SpawnAgentDialog
        open={spawnAgentOpen}
        onOpenChange={setSpawnAgentOpen}
        client={client}
        cwd={session?.cwd}
        onAddReference={addPromptReference}
        {...(openCatalog !== undefined ? { onOpenCatalog: openCatalog } : {})}
      />
      <DelegateSessionDialog
        open={delegateSessionOpen}
        onOpenChange={setDelegateSessionOpen}
        client={client}
        activeSession={session}
        onAddReference={addPromptReference}
      />
    </div>
  );
}

type ComposerRootProps = SurfaceProps['composer.root'] &
  Omit<ComponentProps<typeof ComposerShell>, 'children' | 'trayContext'> & {
    readonly controller: ReturnType<typeof useComposerController>;
  };

function ComposerRoot({ sessionId, session, busy, controller, ...shell }: ComposerRootProps) {
  return (
    <ComposerShell {...shell} trayContext={{ sessionId, session, busy }}>
      <ComposerPromptSurface controller={controller} />
    </ComposerShell>
  );
}
