import { openOverlayPage } from '@dirijen/web-sdk/client';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { Button, IconButton, StandalonePageTemplate, StatusBadge, WorkbenchAlert } from '@dirijen/web-sdk/ui';
import { Stop } from '@phosphor-icons/react';
import { BrowserAnnotationEditor } from './annotation/editor.tsx';
import { useBrowserAnnotation } from './browser-annotation.ts';
import { BrowserPanelState, type BrowserPanelStateKind } from './browser-panel-state.tsx';
import { BrowserPanelToolbar } from './browser-panel-toolbar.tsx';
import { BrowserStage, quickPicksFor } from './browser-stage.tsx';
import { BrowserToolbar } from './browser-toolbar.tsx';
import { BrowserViewportBar } from './browser-viewport-bar.tsx';
import { PAGE_PATH, PLUGIN_ID, VIEWPORT_PRESETS } from './shared.ts';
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

  const {
    annotation,
    annotationBusy,
    annotationError,
    openAnnotationEditor,
    attachAnnotation,
    closeAnnotation,
  } = useBrowserAnnotation({ statusState: status?.state, busy });
  const annotationOpen = annotation !== null;
  const viewport = status?.viewport ?? currentViewport;

  const input = useBrowserInput({
    running,
    annotationOpen,
    viewport,
    apiCall,
  });

  const isPage = variant === 'page';
  const shownError = error ?? status?.error ?? null;
  const loading = status?.loading === true;
  const stopBrowserAndAnnotation = (): void => {
    closeAnnotation();
    void stopBrowser();
  };
  const quickPicks = history.length > 0 ? history.slice(0, 5) : quickPicksFor(settings);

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
        onCancel={closeAnnotation}
        onApply={(inputValue) => attachAnnotation(inputValue)}
      />
    ) : null;

  if (!isPage) {
    // The inspector shows the live shell only for a healthy frame; a failed load or a wait gets a state card instead.
    const hasError = shownError !== null || status?.state === 'error';
    const showLiveShell = running && frameSrc !== null && !hasError;
    const panelKind: BrowserPanelStateKind =
      hasError && !loading
        ? 'error'
        : busy || status === null || status.state === 'starting' || running
          ? 'loading'
          : 'empty';
    const presetName =
      VIEWPORT_PRESETS.find((preset) => preset.id === presetValue)?.label.split(' · ')[0] ?? 'Custom';
    return (
      <div
        data-slot={PLUGIN_ID}
        data-variant="panel"
        className="@container/workbench flex min-h-0 flex-1 flex-col overflow-hidden bg-transparent text-foreground"
      >
        {showLiveShell ? (
          <>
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
            {compact ? null : (
              <div className="flex shrink-0 items-center justify-between gap-2 px-3 pb-2">
                <StatusBadge tone="success" size="sm">
                  Live web preview
                </StatusBadge>
                <div className="flex items-center gap-2">
                  <span className="type-caption tabular-nums text-muted-foreground">{`${presetName} · scaled`}</span>
                  <IconButton
                    label="Stop browser"
                    variant="ghost"
                    size="icon-xs"
                    disabled={busy}
                    onClick={stopBrowserAndAnnotation}
                  >
                    <Stop size={13} aria-hidden="true" />
                  </IconButton>
                </div>
              </div>
            )}
            {alertRegion}
            {stage}
          </>
        ) : (
          <BrowserPanelState
            kind={panelKind}
            busy={busy}
            placeholderUrl={settings.defaultUrl}
            picks={quickPicks}
            onQuickPick={(url) => void openBrowser(url)}
            onRetry={() => void openBrowser(address)}
            onOpenFullPage={onOpenFullPage}
          />
        )}
        {annotationDialog}
      </div>
    );
  }

  const toolbar = (
    <BrowserToolbar
      variant="page"
      placeholderUrl={settings.defaultUrl}
      running={running}
      busy={busy}
      annotationBusy={annotationBusy}
      canAnnotate={frameSrc !== null}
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
      onAnnotate={() => void openAnnotationEditor()}
      onStop={stopBrowserAndAnnotation}
      onOpenFullPage={onOpenFullPage}
      viewportPreset={presetValue}
      onApplyPreset={applyPreset}
    />
  );

  // The page badge reads like the FigCraft workbench status: live size, navigating size, or the lifecycle state.
  const pageBadge =
    running && loading
      ? { label: `Navigating · ${viewport.width} × ${viewport.height}`, tone: 'info' as const, pulse: true }
      : running
        ? { label: `Live · ${viewport.width} × ${viewport.height}`, tone: 'success' as const, pulse: false }
        : status === null
          ? { label: 'Checking…', tone: 'neutral' as const, pulse: false }
          : status.state === 'starting'
            ? { label: 'Starting…', tone: 'pending' as const, pulse: true }
            : status.state === 'error'
              ? { label: 'Error', tone: 'danger' as const, pulse: false }
              : { label: 'Stopped', tone: 'neutral' as const, pulse: false };

  return (
    <StandalonePageTemplate
      layout="workbench"
      slot={PLUGIN_ID}
      title="Browser Workbench"
      backLabel="Back to workspace"
      onBack={onBack}
      mainId="virtual-browser-main"
      meta={
        <StatusBadge tone={pageBadge.tone} pulse={pageBadge.pulse} size="sm">
          {pageBadge.label}
        </StatusBadge>
      }
      actions={<span className="type-caption text-muted-foreground">Shared session</span>}
      toolbar={toolbar}
    >
      <BrowserViewportBar
        running={running}
        viewportPreset={presetValue}
        currentViewport={currentViewport}
        onApplyPreset={applyPreset}
      />
      {alertRegion}
      {stage}
      {annotationDialog}
    </StandalonePageTemplate>
  );
}
