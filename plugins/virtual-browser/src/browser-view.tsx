import { openOverlayPage } from '@dirijen/web-sdk/client';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { Button, StandalonePageTemplate, WorkbenchAlert } from '@dirijen/web-sdk/ui';
import { BrowserAnnotationEditor } from './annotation/editor.tsx';
import { useBrowserAnnotation } from './browser-annotation.ts';
import { BrowserPanelState, type BrowserPanelStateKind } from './browser-panel-state.tsx';
import { BrowserPanelToolbar } from './browser-panel-toolbar.tsx';
import { BrowserStage, quickPicksFor } from './browser-stage.tsx';
import { BrowserHeaderActions, BrowserHeaderControls } from './browser-toolbar.tsx';
import { dedupeQuickPicks, PAGE_PATH, PLUGIN_ID } from './shared.ts';
import { useBrowserInput } from './use-browser-input.ts';
import { useBrowserSession } from './use-browser-session.ts';

/** SPA navigation to the plugin's overlay page through the host router. */
export function openVirtualBrowserPage(): void {
  openOverlayPage(PAGE_PATH);
}

export interface BrowserViewProps {
  readonly variant: 'page' | 'panel';
  /** Panel surfaces only poll while the inspector panel is open. */
  readonly active?: boolean;
  /** Full-page surface launches Chromium on arrival; panels wait for Open. */
  readonly autoOpen?: boolean;
  readonly onBack?: (() => void) | undefined;
  readonly onOpenFullPage?: (() => void) | undefined;
}

export function BrowserView({
  variant,
  active = true,
  autoOpen = false,
  onBack,
  onOpenFullPage,
}: BrowserViewProps) {
  const session = useBrowserSession({ active, autoOpen });
  const compact = useCompactViewport();
  const {
    status,
    frameSrc,
    address,
    setAddress,
    setAddressFocused,
    busy,
    error,
    history,
    settings,
    running,
    currentViewport,
    presetValue,
    apiCall,
    openBrowser,
    submitAddress,
    reload,
    goBack,
    goForward,
    stopBrowser,
    applyPreset,
  } = session;

  const isPage = variant === 'page';
  const {
    annotation,
    annotationBusy,
    annotationError,
    attachTargets,
    openAnnotationEditor,
    attachAnnotation,
    closeAnnotation,
  } = useBrowserAnnotation({ statusState: status?.state, busy, mode: isPage ? 'page' : 'panel' });
  const annotationOpen = annotation !== null;
  const viewport = status?.viewport ?? currentViewport;

  const input = useBrowserInput({
    running,
    annotationOpen,
    viewport,
    apiCall,
  });

  const shownError = error ?? status?.error ?? null;
  const loading = status?.loading === true;
  const stopBrowserAndAnnotation = (): void => {
    closeAnnotation();
    void stopBrowser();
  };
  const hasHistory = history.length > 0;
  const quickPicks = dedupeQuickPicks(hasHistory ? history : quickPicksFor(settings), 5);

  const stage = (
    <BrowserStage
      bare={compact && variant === 'panel'}
      variant={variant}
      settings={settings}
      running={running}
      busy={busy}
      frameSrc={frameSrc}
      status={status}
      viewport={viewport}
      history={history}
      annotationOpen={annotationOpen}
      viewportRef={input.viewportRef}
      imageRef={input.imageRef}
      onPointerDown={input.onPointerDown}
      onPointerMove={input.onPointerMove}
      onPointerUp={input.onPointerUp}
      onPointerCancel={input.onPointerCancel}
      onKeyDown={input.onKeyDown}
      onQuickPick={(url) => void openBrowser(url)}
    />
  );

  const alertRegion = (
    <WorkbenchAlert
      message={shownError}
      action={
        error !== null || status?.state === 'error' ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => void openBrowser(address)}
          >
            Retry
          </Button>
        ) : undefined
      }
    />
  );

  const annotationDialog =
    annotation !== null ? (
      <BrowserAnnotationEditor
        open
        imageSrc={annotation.imageSrc}
        imageSize={annotation.imageSize}
        target={annotation.target}
        busy={annotationBusy}
        error={annotationError}
        attachTargets={attachTargets}
        onCancel={closeAnnotation}
        onApply={(inputValue) => attachAnnotation(inputValue)}
      />
    ) : null;

  if (!isPage) {
    // Keep the address bar pinned across every panel state; swap only the canvas area beneath it.
    const hasError = shownError !== null || status?.state === 'error';
    const showLiveShell = running && frameSrc !== null && !hasError;
    const panelKind: BrowserPanelStateKind =
      hasError && !loading
        ? 'error'
        : busy || status === null || status.state === 'starting' || running
          ? 'loading'
          : 'empty';
    return (
      <div
        data-slot={PLUGIN_ID}
        data-variant="panel"
        className="@container/workbench flex min-h-0 flex-1 flex-col overflow-hidden bg-transparent text-foreground"
      >
        <BrowserPanelToolbar
          placeholderUrl={settings.defaultUrl}
          running={running}
          busy={busy}
          loading={loading}
          annotationBusy={annotationBusy}
          canAnnotate={frameSrc !== null}
          address={address}
          onAddressChange={setAddress}
          onAddressFocus={() => setAddressFocused(true)}
          onAddressBlur={() => setAddressFocused(false)}
          onSubmitAddress={submitAddress}
          onReload={reload}
          onAnnotate={() => void openAnnotationEditor()}
          onOpenFullPage={onOpenFullPage}
          onStop={stopBrowserAndAnnotation}
          phonePage={presetValue === 'mobile'}
          onTogglePageSize={() => applyPreset(presetValue === 'mobile' ? 'desktop' : 'mobile')}
        />
        {showLiveShell ? (
          <>
            {alertRegion}
            {stage}
          </>
        ) : (
          <BrowserPanelState
            kind={panelKind}
            busy={busy}
            picks={quickPicks}
            picksLabel={hasHistory ? 'Recent' : 'Local servers'}
            errorMessage={shownError}
            onQuickPick={(url) => void openBrowser(url)}
            onRetry={() => void openBrowser(address)}
          />
        )}
        {annotationDialog}
      </div>
    );
  }

  return (
    <StandalonePageTemplate
      layout="workbench"
      headerMode="inline"
      slot={PLUGIN_ID}
      title="Browser Workbench"
      backLabel="Back"
      onBack={onBack}
      mainId="virtual-browser-main"
      headerContent={
        <BrowserHeaderControls
          placeholderUrl={settings.defaultUrl}
          running={running}
          busy={busy}
          canGoBack={status?.canGoBack === true}
          canGoForward={status?.canGoForward === true}
          loading={loading}
          address={address}
          onAddressChange={setAddress}
          onAddressFocus={() => setAddressFocused(true)}
          onAddressBlur={() => setAddressFocused(false)}
          onSubmitAddress={submitAddress}
          onBack={goBack}
          onForward={goForward}
          onReload={reload}
        />
      }
      actions={
        <BrowserHeaderActions
          running={running}
          busy={busy}
          annotationBusy={annotationBusy}
          canAnnotate={frameSrc !== null}
          viewportPreset={presetValue}
          onAnnotate={() => void openAnnotationEditor()}
          onStop={stopBrowserAndAnnotation}
          onApplyPreset={applyPreset}
        />
      }
      alert={alertRegion}
    >
      {stage}
      {annotationDialog}
    </StandalonePageTemplate>
  );
}
