import { Overridable, Slot } from '@dirijen/web-sdk/ui';
import { LiveCrewLifecycle } from '../coordination/lifecycle/live-crew-lifecycle.tsx';
import { RefusalNotice } from '../thread/controls/refusal.tsx';
import { AutocompletePopover } from './autocomplete-popover.tsx';
import { ComposerPromptSurface } from './composer-prompt-surface.tsx';
import { ComposerShell } from './composer-shell.tsx';
import { DelegateSessionDialog } from './delegate-session-dialog.tsx';
import { MentionPalette } from './mention-palette.tsx';
import { SpawnAgentDialog } from './spawn-agent-dialog.tsx';
import {
  type ComposerClient,
  type ComposerProps,
  useComposerController,
} from './use-composer-controller.tsx';

export type { ComposerClient, ComposerProps };

/**
 * The composer card: prompt textarea + drag/drop/paste attachments + pluggable
 * autocomplete (`/` commands, `@` files) + Model/Mode chips + Send / Queue / Steer / Stop.
 */
export function Composer(props: ComposerProps) {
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
    sessionDragOver,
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
  } = controller;

  return (
    <div className="relative shrink-0 bg-background pb-[env(safe-area-inset-bottom)]">
      <Slot
        id="composer.backdrop"
        context={{ sessionId, session, busy }}
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
      />
      <div className="pointer-events-none relative z-10 mx-auto w-full max-w-(--chat-content-max-width) px-4 pt-1 pb-4 max-compact:px-3 max-compact:pb-2 [&>*]:pointer-events-auto">
        <RefusalNotice refusal={refusal ?? adapterRefusal} className="mb-2" />
        <LiveCrewLifecycle placement="composer" sessionId={sessionId} />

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

          <Slot id="composer.above" context={{ sessionId, session, busy }} />

          <Overridable
            id="composer.root"
            props={{ sessionId, session, busy }}
            fallback={() => (
              <ComposerShell
                dragOver={dragOver || sessionDragOver}
                onDragEnter={handleShellDragEnter}
                onDragOver={handleShellDragOver}
                onDragLeave={handleShellDragLeave}
                onDrop={handleShellDrop}
                tray={topTray}
                trayContext={{ sessionId, session, busy }}
              >
                <ComposerPromptSurface controller={controller} />
              </ComposerShell>
            )}
          />
        </div>

        <Slot id="composer.below" context={{ sessionId, session, busy }} />
      </div>
      <LiveCrewLifecycle placement="float" sessionId={sessionId} />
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
