import { errorMessage, normalizeWorkspaceAttachmentPath, sleep } from '@dirijen/web-sdk';
import { openOverlayPage } from '@dirijen/web-sdk/client';
import { usePluginSdk, usePluginSettings, usePluginStorage } from '@dirijen/web-sdk/client/plugins/react';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ChoiceChipGroup,
  EmptyState,
  IconButton,
  Input,
  Select,
  StatusBadge,
  useToast,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowLeft,
  ArrowRight,
  ArrowSquareOut,
  ArrowsClockwise,
  Browser,
  Camera,
  Power,
  SpinnerGap,
  WarningCircle,
} from '@phosphor-icons/react';
import {
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { BrowserAnnotationEditor } from './annotation/editor.tsx';
import {
  type BrowserAnnotationSnapshot,
  type BrowserAnnotationTarget,
  browserAnnotationFileName,
  buildBrowserAnnotationReference,
} from './annotation/types.ts';
import {
  type BrowserFrameResponse,
  type BrowserInputEvent,
  type BrowserScreenshotResponse,
  type BrowserStatus,
  mapClientPoint,
  normalizeSettings,
  normalizeTargetUrl,
  PAGE_PATH,
  PLUGIN_ID,
  pushHistory,
  VIEWPORT_PRESETS,
  type VirtualBrowserSettings,
} from './shared.ts';

const API_BASE = `/api/plugins/${PLUGIN_ID}`;
const QUICK_PICKS = [
  'http://localhost:3000/',
  'http://localhost:5173/',
  'http://localhost:8080/',
  'http://127.0.0.1:8788/',
] as const;
const FRAME_POLL_TIMEOUT_MS = 12_000;
const MOVE_THROTTLE_MS = 40;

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
  const sdk = usePluginSdk();
  const toast = useToast();
  const [rawSettings] = usePluginSettings<VirtualBrowserSettings>();
  const settings = useMemo(() => normalizeSettings(rawSettings), [rawSettings]);
  const [storedLastUrl, setStoredLastUrl, lastUrlState] = usePluginStorage<string>('last-url', {
    scope: 'global',
    defaultValue: settings.defaultUrl,
    normalize: (raw) => (typeof raw === 'string' ? raw : undefined),
  });
  const [history, setHistory] = usePluginStorage<string[]>('history', {
    scope: 'global',
    defaultValue: [],
    normalize: (raw) =>
      Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string') : undefined,
  });

  const [status, setStatus] = useState<BrowserStatus | null>(null);
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const [address, setAddress] = useState(settings.defaultUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [annotation, setAnnotation] = useState<{
    readonly imageSrc: string;
    readonly imageSize: { readonly width: number; readonly height: number };
    readonly target: BrowserAnnotationTarget;
  } | null>(null);
  const [annotationBusy, setAnnotationBusy] = useState(false);
  const [annotationError, setAnnotationError] = useState<string | null>(null);

  const seqRef = useRef(0);
  const addressFocusedRef = useRef(false);
  const addressEditedRef = useRef(false);
  const autoOpenAttemptedRef = useRef(false);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const lastMoveSentRef = useRef(0);
  const inputChainRef = useRef<Promise<void>>(Promise.resolve());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const apiCall = useCallback(
    <T,>(method: string, path: string, body?: unknown): Promise<T> => {
      if (sdk.api === undefined) {
        return Promise.reject(new Error('Plugin API is unavailable in this host.'));
      }
      return sdk.api.call<T>(method, path, body);
    },
    [sdk],
  );

  const running = status?.state === 'running';
  const annotationOpen = annotation !== null;
  const currentViewport = status?.viewport ?? {
    width: settings.viewportWidth,
    height: settings.viewportHeight,
  };
  const presetValue =
    VIEWPORT_PRESETS.find(
      (preset) => preset.width === currentViewport.width && preset.height === currentViewport.height,
    )?.id ?? 'custom';

  // Address bar mirrors the live page URL unless the user is typing in it.
  const statusUrl = status?.url;
  useEffect(() => {
    if (!addressFocusedRef.current && statusUrl !== undefined && statusUrl !== 'about:blank') {
      setAddress(statusUrl);
      addressEditedRef.current = false;
    }
  }, [statusUrl]);

  // Before anything runs, seed the address bar from the last visited page.
  useEffect(() => {
    if (lastUrlState.loading || running || addressEditedRef.current) return;
    const seeded = normalizeTargetUrl(storedLastUrl) ?? settings.defaultUrl;
    setAddress((current) => (current === settings.defaultUrl ? seeded : current));
  }, [lastUrlState.loading, storedLastUrl, running, settings.defaultUrl]);

  // Initial status snapshot (do not overwrite a newer frame-loop snapshot).
  useEffect(() => {
    let cancelled = false;
    void apiCall<BrowserStatus>('GET', `${API_BASE}/status`)
      .then((next) => {
        if (!cancelled && seqRef.current === 0) setStatus(next);
      })
      .catch((fetchError: unknown) => {
        if (!cancelled)
          setError(`Could not reach the virtual-browser plugin on the server: ${errorMessage(fetchError)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [apiCall]);

  // Long-poll screencast frames. When nothing is running the server answers
  // immediately, so the loop backs off instead of spinning.
  useEffect(() => {
    if (!active || annotationOpen) return;
    let cancelled = false;
    void (async () => {
      while (!cancelled) {
        try {
          const frame = await apiCall<BrowserFrameResponse>(
            'GET',
            `${API_BASE}/frame?after=${seqRef.current}&timeout=${FRAME_POLL_TIMEOUT_MS}`,
          );
          if (cancelled) return;
          seqRef.current = frame.seq;
          setStatus(frame);
          if (frame.dataBase64 !== null && frame.dataBase64 !== '') {
            setFrameSrc(`data:image/jpeg;base64,${frame.dataBase64}`);
          }
          await sleep(frame.state === 'running' ? 100 : 1500);
        } catch {
          if (cancelled) return;
          await sleep(2000);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active, annotationOpen, apiCall]);

  const rememberUrl = useCallback(
    (url: string): void => {
      void setStoredLastUrl(url).catch(() => undefined);
      void setHistory((previous) => pushHistory(previous, url)).catch(() => undefined);
    },
    [setStoredLastUrl, setHistory],
  );

  const runAction = useCallback(
    async (action: () => Promise<BrowserStatus>, failureMessage: string): Promise<void> => {
      setBusy(true);
      setError(null);
      try {
        const next = await action();
        setStatus(next);
        if (next.url !== 'about:blank') rememberUrl(next.url);
      } catch (actionError) {
        const message = errorMessage(actionError);
        setError(message);
        toast.push(`${failureMessage}: ${message}`, 'destructive');
      } finally {
        setBusy(false);
      }
    },
    [rememberUrl, toast],
  );

  const openBrowser = useCallback(
    (target: string): Promise<void> => {
      const normalized = normalizeTargetUrl(target);
      if (normalized === null) {
        setError('Enter a valid http(s) address, e.g. http://localhost:5173');
        return Promise.resolve();
      }
      addressEditedRef.current = false;
      setAddress(normalized);
      rememberUrl(normalized);
      const { viewportWidth, viewportHeight } = settingsRef.current;
      return runAction(
        () =>
          apiCall<BrowserStatus>('POST', `${API_BASE}/open`, {
            url: normalized,
            viewportWidth,
            viewportHeight,
          }),
        'Could not start the virtual browser',
      );
    },
    [apiCall, rememberUrl, runAction],
  );

  // The full page surface opens Chromium on arrival (using the last page);
  // the compact panel stays cold until its own Open button is pressed.
  useEffect(() => {
    if (!autoOpen || autoOpenAttemptedRef.current || !active) return;
    if (status === null || status.state !== 'stopped' || lastUrlState.loading) return;
    autoOpenAttemptedRef.current = true;
    void openBrowser(normalizeTargetUrl(storedLastUrl) ?? settings.defaultUrl);
  }, [active, autoOpen, lastUrlState.loading, openBrowser, settings.defaultUrl, status, storedLastUrl]);

  const submitAddress = (event: FormEvent): void => {
    event.preventDefault();
    const target = address.trim();
    if (target === '') return;
    if (running) {
      const normalized = normalizeTargetUrl(target);
      if (normalized === null) {
        setError('Enter a valid http(s) address, e.g. http://localhost:5173');
        return;
      }
      addressEditedRef.current = false;
      rememberUrl(normalized);
      void runAction(
        () => apiCall<BrowserStatus>('POST', `${API_BASE}/navigate`, { url: normalized }),
        'Navigation failed',
      );
    } else {
      void openBrowser(target);
    }
  };

  const reload = (): void => {
    if (!running || busy) return;
    void runAction(() => apiCall<BrowserStatus>('POST', `${API_BASE}/reload`, {}), 'Reload failed');
  };

  const stopBrowser = (): void => {
    setFrameSrc(null);
    setAnnotation(null);
    setAnnotationError(null);
    void runAction(() => apiCall<BrowserStatus>('POST', `${API_BASE}/stop`, {}), 'Could not stop the browser')
      .then(() => setFrameSrc(null))
      .catch(() => undefined);
  };

  const openAnnotationEditor = useCallback(async (): Promise<void> => {
    if (!running || busy || annotationBusy) return;
    setAnnotationError(null);
    try {
      const shot = await apiCall<BrowserScreenshotResponse>('POST', `${API_BASE}/screenshot`, {});
      const target: BrowserAnnotationTarget = {
        surface: 'virtual-browser',
        url: shot.url,
        title: shot.title,
        viewport: { width: shot.width, height: shot.height },
        capturedAt: shot.capturedAt,
      };
      setAnnotation({
        imageSrc: `data:image/png;base64,${shot.pngBase64}`,
        imageSize: { width: shot.width, height: shot.height },
        target,
      });
    } catch (captureError) {
      const message = errorMessage(captureError);
      setError(message);
      toast.push(`Could not capture screenshot: ${message}`, 'destructive');
    }
  }, [annotationBusy, apiCall, busy, running, toast]);

  const attachAnnotation = useCallback(
    async ({ blob, snapshot }: { blob: Blob; snapshot: BrowserAnnotationSnapshot }): Promise<void> => {
      setAnnotationBusy(true);
      setAnnotationError(null);
      try {
        const result = await sdk.composer.attachArtifact({
          blob,
          fileName: browserAnnotationFileName(snapshot.target),
          mediaType: 'image/png',
          buildReference: (uploaded) => {
            const path =
              uploaded.workspacePath === undefined
                ? null
                : normalizeWorkspaceAttachmentPath(uploaded.workspacePath);
            if (path === null) {
              throw new Error('Server did not return a workspace path for the annotated screenshot.');
            }
            const reference = buildBrowserAnnotationReference(snapshot, {
              id: uploaded.id,
              name: uploaded.name,
              mediaType: uploaded.mediaType,
              size: uploaded.size,
              path,
              uri: uploaded.uri,
              previewUrl: uploaded.previewUrl,
            });
            if (reference === null) {
              throw new Error('Could not build annotation mention context.');
            }
            return reference;
          },
        });
        if (result.status === 'attached') {
          toast.push('Annotated screenshot attached to the composer.', 'success');
        } else {
          toast.push('Annotation queued — open Back to attach it in a conversation.', 'info');
        }
        setAnnotation(null);
      } catch (attachError) {
        const message = errorMessage(attachError);
        setAnnotationError(message);
      } finally {
        setAnnotationBusy(false);
      }
    },
    [sdk, toast],
  );

  const applyPreset = (presetId: string): void => {
    const preset = VIEWPORT_PRESETS.find((entry) => entry.id === presetId);
    if (preset === undefined) return;
    if (running) {
      void runAction(
        () =>
          apiCall<BrowserStatus>('POST', `${API_BASE}/viewport`, {
            width: preset.width,
            height: preset.height,
          }),
        'Could not resize the virtual viewport',
      );
    }
  };

  const sendInput = useCallback(
    (event: BrowserInputEvent): void => {
      // Serialize so down/move/up and key sequences keep their order.
      inputChainRef.current = inputChainRef.current
        .then(() => apiCall('POST', `${API_BASE}/input`, event))
        .then(() => undefined)
        .catch(() => undefined);
    },
    [apiCall],
  );

  const pointFor = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const rect = (imageRef.current ?? viewportRef.current)?.getBoundingClientRect();
      const viewport = status?.viewport ?? {
        width: settingsRef.current.viewportWidth,
        height: settingsRef.current.viewportHeight,
      };
      if (rect === undefined) return { x: 0, y: 0 };
      return mapClientPoint({
        offsetX: clientX - rect.left,
        offsetY: clientY - rect.top,
        rectWidth: rect.width,
        rectHeight: rect.height,
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
      });
    },
    [status?.viewport],
  );

  // Wheel needs a non-passive listener so page scroll does not chain to the host.
  useEffect(() => {
    const element = viewportRef.current;
    if (element === null || !running || annotationOpen) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      const point = pointFor(event.clientX, event.clientY);
      sendInput({ type: 'wheel', ...point, deltaX: event.deltaX * factor, deltaY: event.deltaY * factor });
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [annotationOpen, pointFor, running, sendInput]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!running || annotationOpen) return;
    event.currentTarget.focus({ preventScroll: true });
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Capture is a nicety for drags that leave the frame.
    }
    const point = pointFor(event.clientX, event.clientY);
    sendInput({
      type: 'mouse',
      action: 'down',
      ...point,
      button: event.button === 1 ? 'middle' : event.button === 2 ? 'right' : 'left',
      clickCount: Math.max(1, event.detail),
    });
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!running || annotationOpen) return;
    const now = Date.now();
    if (now - lastMoveSentRef.current < MOVE_THROTTLE_MS) return;
    lastMoveSentRef.current = now;
    const point = pointFor(event.clientX, event.clientY);
    sendInput({
      type: 'mouse',
      action: 'move',
      ...point,
      ...(event.buttons > 0
        ? { button: (event.buttons & 4) !== 0 ? 'middle' : (event.buttons & 2) !== 0 ? 'right' : 'left' }
        : {}),
    });
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!running || annotationOpen) return;
    const point = pointFor(event.clientX, event.clientY);
    sendInput({
      type: 'mouse',
      action: 'up',
      ...point,
      button: event.button === 1 ? 'middle' : event.button === 2 ? 'right' : 'left',
      clickCount: Math.max(1, event.detail),
    });
  };

  const lastEscapeAtRef = useRef<number>(0);

  const onViewportKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (!running || annotationOpen) return;
    const key = event.key === 'Spacebar' ? ' ' : event.key;
    if (key === 'Tab') {
      return;
    }
    if (key === 'Escape') {
      const now = Date.now();
      if (now - lastEscapeAtRef.current < 800) {
        lastEscapeAtRef.current = 0;
        event.currentTarget.blur();
        return;
      }
      lastEscapeAtRef.current = now;
    }
    const handled =
      key.length === 1 ||
      [
        'Enter',
        'Backspace',
        'Escape',
        'Delete',
        'ArrowLeft',
        'ArrowUp',
        'ArrowRight',
        'ArrowDown',
        'Home',
        'End',
        'PageUp',
        'PageDown',
        ' ',
      ].includes(key) ||
      /^F\d{1,2}$/.test(key);
    if (!handled) return;
    event.preventDefault();
    sendInput({
      type: 'key',
      key,
      ...(event.ctrlKey ? { control: true } : {}),
      ...(event.altKey ? { alt: true } : {}),
      ...(event.metaKey ? { meta: true } : {}),
      ...(event.shiftKey ? { shift: true } : {}),
    });
  };

  const shownError = error ?? status?.error ?? null;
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

  return (
    <div data-slot="virtual-browser" className="flex h-full min-h-0 flex-col bg-background text-foreground">
      {isPage ? (
        <div className="min-h-10 shrink-0 border-b border-border bg-background/95 px-3 py-1.5 flex items-center gap-2">
          {onBack !== undefined ? (
            <IconButton label="Back to Dirijen" variant="ghost" size="icon-sm" onClick={onBack}>
              <ArrowLeft size={16} aria-hidden="true" />
            </IconButton>
          ) : null}
          <Browser size={18} aria-hidden="true" className="text-muted-foreground" />
          <span className="text-ui-sm font-medium">Virtual Browser</span>
          <StatusBadge tone={stateBadge.tone} pulse={stateBadge.pulse} size="sm">
            {stateBadge.label}
          </StatusBadge>
          <span className="ml-auto hidden max-w-md truncate text-ui-xs text-muted-foreground lg:block">
            Headless Chromium on this host — reaches the host&apos;s localhost even when Dirijen is opened
            remotely.
          </span>
        </div>
      ) : null}

      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1 border-b border-border bg-background/95 px-3 py-1.5">
        {!isPage ? (
          <StatusBadge tone={stateBadge.tone} pulse={stateBadge.pulse} size="sm" className="mr-1 shrink-0">
            {stateBadge.label}
          </StatusBadge>
        ) : null}
        <IconButton
          label="Back"
          variant="ghost"
          size="icon-sm"
          disabled={status?.canGoBack !== true}
          onClick={() =>
            void runAction(() => apiCall<BrowserStatus>('POST', `${API_BASE}/back`, {}), 'Back failed')
          }
        >
          <ArrowLeft size={15} aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Forward"
          variant="ghost"
          size="icon-sm"
          disabled={status?.canGoForward !== true}
          onClick={() =>
            void runAction(() => apiCall<BrowserStatus>('POST', `${API_BASE}/forward`, {}), 'Forward failed')
          }
        >
          <ArrowRight size={15} aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Reload"
          variant="ghost"
          size="icon-sm"
          disabled={!running || busy}
          onClick={reload}
        >
          {status?.loading === true ? (
            <SpinnerGap size={15} aria-hidden="true" className="animate-spin" />
          ) : (
            <ArrowsClockwise size={15} aria-hidden="true" />
          )}
        </IconButton>

        <form onSubmit={submitAddress} className="flex min-w-0 flex-1 items-center gap-1">
          <Input
            value={address}
            onChange={(event) => {
              addressEditedRef.current = true;
              setAddress(event.target.value);
            }}
            onFocus={() => {
              addressFocusedRef.current = true;
            }}
            onBlur={() => {
              addressFocusedRef.current = false;
            }}
            placeholder="http://localhost:5173"
            aria-label="Address"
            size="sm"
            spellCheck={false}
          />
          <Button type="submit" size="xs" disabled={busy}>
            {running ? 'Go' : 'Open'}
          </Button>
        </form>

        {isPage ? (
          <div className="w-40 shrink-0 sm:w-44">
            <Select
              value={presetValue}
              onValueChange={applyPreset}
              aria-label="Viewport size"
              options={[
                ...VIEWPORT_PRESETS.map((preset) => ({ value: preset.id, label: preset.label })),
                ...(presetValue === 'custom'
                  ? [
                      {
                        value: 'custom',
                        label: `Custom · ${currentViewport.width}×${currentViewport.height}`,
                      },
                    ]
                  : []),
              ]}
            />
          </div>
        ) : null}

        {running ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy || annotationBusy || frameSrc === null}
            onClick={() => void openAnnotationEditor()}
          >
            {annotationBusy ? (
              <SpinnerGap size={13} className="animate-spin" aria-hidden="true" />
            ) : (
              <Camera size={13} aria-hidden="true" />
            )}
            <span>Annotate</span>
          </Button>
        ) : null}
        {onOpenFullPage !== undefined ? (
          <IconButton label="Open full page" variant="ghost" size="icon-sm" onClick={onOpenFullPage}>
            <ArrowSquareOut size={15} aria-hidden="true" />
          </IconButton>
        ) : null}
        {running ? (
          <IconButton
            label="Stop browser"
            variant="ghost"
            size="icon-sm"
            disabled={busy}
            onClick={stopBrowser}
          >
            <Power size={15} aria-hidden="true" />
          </IconButton>
        ) : null}
      </div>

      {running ? (
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1 text-ui-xs text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">
            {status.title !== '' ? (
              <span className="font-medium text-foreground">{status.title} · </span>
            ) : null}
            <span>{status.url}</span>
          </span>
          <span className="shrink-0 font-mono tabular-nums">
            {currentViewport.width}×{currentViewport.height}
          </span>
        </div>
      ) : null}

      {shownError !== null ? (
        <div className="p-2 pb-0">
          <Alert
            variant="destructive"
            size="compact"
            action={
              status?.state === 'error' ? (
                <Button type="button" variant="outline" size="xs" onClick={() => void openBrowser(address)}>
                  Retry
                </Button>
              ) : undefined
            }
          >
            <WarningCircle size={16} aria-hidden="true" />
            <AlertDescription className="break-words">{shownError}</AlertDescription>
          </Alert>
        </div>
      ) : null}

      <div
        ref={viewportRef}
        tabIndex={running ? 0 : -1}
        role="application"
        aria-label="Virtual browser viewport. Click the page to interact; keystrokes go to the page."
        data-slot="virtual-browser-viewport"
        data-running={running ? 'true' : 'false'}
        className={cn(
          'virtual-browser-viewport relative flex min-h-0 flex-1 items-center justify-center bg-muted/40 outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/30',
          running ? 'touch-none overflow-hidden' : 'overflow-auto',
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onViewportKeyDown}
        onContextMenu={(event) => event.preventDefault()}
      >
        {status?.loading === true && running ? (
          <div className="absolute inset-x-0 top-0 z-10 h-0.5 animate-pulse bg-primary" aria-hidden="true" />
        ) : null}

        {running && frameSrc !== null ? (
          <img
            ref={imageRef}
            src={frameSrc}
            alt={status.title !== '' ? `Virtual browser showing ${status.title}` : 'Virtual browser viewport'}
            draggable={false}
            className="max-h-full max-w-full cursor-pointer object-contain"
          />
        ) : (
          <EmptyState
            variant="sheet"
            icon={<Browser size={28} aria-hidden="true" />}
            title={busy ? 'Starting Chromium…' : 'No browser running'}
            hint={
              busy
                ? 'Launching headless Chromium on the Dirijen host.'
                : 'Open a page from this host — including its localhost dev servers — right here. Chromium stops again when closed or idle, so it costs nothing while away.'
            }
            action={
              busy ? (
                <SpinnerGap size={20} aria-hidden="true" className="animate-spin text-muted-foreground" />
              ) : (
                <div className="flex flex-col items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    className="max-w-full"
                    onClick={() => void openBrowser(address)}
                  >
                    <span className="truncate">Open {address === '' ? 'browser' : address}</span>
                  </Button>
                  <ChoiceChipGroup
                    tone="outline"
                    density="compact"
                    aria-label="Quick browser picks"
                    selectedId=""
                    onSelect={(url) => void openBrowser(url)}
                    items={(history.length > 0 ? history.slice(0, 5) : QUICK_PICKS).map((quickPick) => ({
                      id: quickPick,
                      label: quickPick.replace(/^https?:\/\//, '').replace(/\/$/, ''),
                    }))}
                  />
                </div>
              )
            }
          />
        )}

        {running && frameSrc !== null ? (
          <Badge
            variant="secondary"
            size="sm"
            shape="pill"
            className="pointer-events-none absolute bottom-[max(0.5rem,env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 bg-background/85 px-2.5 py-1 text-ui-2xs font-normal text-muted-foreground shadow-elev-1"
          >
            <span className="touch-or-compact:hidden">
              Click to interact · type for the page · wheel scrolls
            </span>
            <span className="hidden touch-or-compact:inline">Tap to interact · type for the page</span>
          </Badge>
        ) : null}
      </div>

      {annotation !== null ? (
        <BrowserAnnotationEditor
          open
          imageSrc={annotation.imageSrc}
          imageSize={annotation.imageSize}
          target={annotation.target}
          busy={annotationBusy}
          error={annotationError}
          onCancel={() => {
            if (annotationBusy) return;
            setAnnotation(null);
            setAnnotationError(null);
          }}
          onApply={(input) => attachAnnotation(input)}
        />
      ) : null}
    </div>
  );
}
