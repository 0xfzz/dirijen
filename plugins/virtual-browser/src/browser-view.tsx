import { openOverlayPage } from '@dirijen/web-sdk/client';
import {
  Button,
  StandalonePageTemplate,
  StatusBadge,
  WorkbenchAlert,
  WorkbenchMetaBar,
} from '@dirijen/web-sdk/ui';
import { Browser, SpinnerGap } from '@phosphor-icons/react';
import { BrowserAnnotationEditor } from './annotation/editor.tsx';
import { useBrowserAnnotation } from './browser-annotation.ts';
import { BrowserStage } from './browser-stage.tsx';
import { BrowserToolbar } from './browser-toolbar.tsx';
import { PAGE_PATH, PLUGIN_ID } from './shared.ts';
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

  const input = useBrowserInput({
    running,
    annotationOpen,
    viewport: status?.viewport ?? currentViewport,
    apiCall,
  });

  const stateBadge =
    status === null
      ? { label: 'Checking…', tone: 'neutral' as const, pulse: false }
      : status.state === 'running'
        ? { label: 'Running', tone: 'success' as const, pulse: false }
        : status.state === 'starting'
          ? { label: 'Starting…', tone: 'pending' as const, pulse: true }
          : status.state === 'error'
            ? { label: 'Error', tone: 'danger' as const, pulse: false }
            : { label: 'Stopped', tone: 'neutral' as const, pulse: false };

  const isPage = variant === 'page';
  const shownError = error ?? status?.error ?? null;

  const toolbar = (
    <BrowserToolbar
      variant={variant}
      placeholderUrl={settings.defaultUrl}
      running={running}
      busy={busy}
      annotationBusy={annotationBusy}
      canAnnotate={frameSrc !== null}
      canGoBack={status?.canGoBack === true}
      canGoForward={status?.canGoForward === true}
      loading={status?.loading === true}
      address={address}
      onAddressChange={setAddress}
      onAddressFocus={() => setAddressFocused(true)}
      onAddressBlur={() => setAddressFocused(false)}
      onSubmitAddress={submitAddress}
      onBack={goBack}
      onForward={goForward}
      onReload={reload}
      onAnnotate={() => void openAnnotationEditor()}
      onStop={() => {
        closeAnnotation();
        void stopBrowser();
      }}
      onOpenFullPage={onOpenFullPage}
      viewportPreset={presetValue}
      currentViewport={currentViewport}
      onApplyPreset={applyPreset}
    />
  );

  const metaBar = (
    <WorkbenchMetaBar
      className={isPage ? undefined : 'bg-sidebar/95'}
      leading={
        <>
          {!isPage ? (
            <StatusBadge tone={stateBadge.tone} pulse={stateBadge.pulse} size="sm">
              {stateBadge.label}
            </StatusBadge>
          ) : null}
          <span className="min-w-0 truncate">
            {running ? (
              <>
                {status?.title !== undefined && status.title !== '' ? (
                  <span className="font-medium text-foreground">{status.title} · </span>
                ) : null}
                <span>{status?.url}</span>
              </>
            ) : (
              'No page loaded'
            )}
          </span>
        </>
      }
      trailing={
        <>
          {running && status?.loading === true ? (
            <SpinnerGap size={13} className="animate-spin" aria-hidden="true" />
          ) : null}
          <span className="tabular-nums">
            {currentViewport.width}×{currentViewport.height}
          </span>
        </>
      }
    />
  );

  const alertRegion = (
    <WorkbenchAlert
      message={shownError}
      action={
        status?.state === 'error' ? (
          <Button type="button" variant="outline" size="xs" onClick={() => void openBrowser(address)}>
            Retry
          </Button>
        ) : undefined
      }
    />
  );

  const stage = (
    <BrowserStage
      settings={settings}
      running={running}
      busy={busy}
      frameSrc={frameSrc}
      status={status}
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
    return (
      <div
        data-slot={PLUGIN_ID}
        data-variant="panel"
        className="@container/workbench flex min-h-0 flex-1 flex-col overflow-hidden bg-sidebar text-foreground"
      >
        {toolbar}
        {metaBar}
        {alertRegion}
        {stage}
        {annotationDialog}
      </div>
    );
  }

  return (
    <StandalonePageTemplate
      layout="workbench"
      slot={PLUGIN_ID}
      title="Virtual Browser"
      description="Headless Chromium on this host — reaches the host's localhost even when Dirijen is opened remotely."
      icon={<Browser size={18} aria-hidden="true" />}
      onBack={onBack}
      mainId="virtual-browser-main"
      meta={
        <StatusBadge tone={stateBadge.tone} pulse={stateBadge.pulse} size="sm">
          {stateBadge.label}
        </StatusBadge>
      }
      toolbar={toolbar}
    >
      {metaBar}
      {alertRegion}
      {stage}
      {annotationDialog}
    </StandalonePageTemplate>
  );
}
