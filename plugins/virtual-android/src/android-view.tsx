import { usePluginApi } from '@dirijen/plugin-annotation';
import { errorMessage } from '@dirijen/web-sdk';
import { openOverlayPage } from '@dirijen/web-sdk/client';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { usePluginStorage } from '@dirijen/web-sdk/client/plugins/react';
import {
  Button,
  IconButton,
  StandalonePageTemplate,
  StatusBadge,
  useToast,
  WorkbenchAlert,
} from '@dirijen/web-sdk/ui';
import { Camera, Play, Stop } from '@phosphor-icons/react';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAndroidAnnotation } from './android-annotation.ts';
import { AndroidDeviceNav } from './android-device-nav.tsx';
import { AndroidPanelState, type AndroidPanelStateKind } from './android-panel-state.tsx';
import { type AndroidLogLine, AndroidSideColumn } from './android-side-column.tsx';
import { AndroidStage, type AndroidStageKind } from './android-stage.tsx';
import { useAndroidStreamMirror } from './android-stream-mirror.ts';
import { AndroidPanelToolbar, AndroidToolbar } from './android-toolbar.tsx';
import { type AndroidStreamMetadata, HANDLED_KEYS, mapCanvasPoint } from './android-view-helpers.ts';
import { AndroidAnnotationEditor } from './annotation/editor.tsx';
import { encodeAndroidInput } from './input-specs.ts';
import {
  ANDROID_CLIENT_TIMING,
  type AndroidDevicesResponse,
  type AndroidInputEvent,
  type AndroidNavAction,
  type AndroidSessionMetadata,
  type AndroidStatus,
  PAGE_PATH,
  PLUGIN_ID,
} from './shared.ts';

const STATUS_POLL_MS = ANDROID_CLIENT_TIMING.statusPollMs;
const MOVE_THROTTLE_MS = ANDROID_CLIENT_TIMING.moveThrottleMs;
const MAX_LOG_LINES = 200;

/** SPA navigation to the plugin's overlay page through the host router. */
export function openVirtualAndroidPage(): void {
  openOverlayPage(PAGE_PATH);
}

export interface AndroidViewProps {
  readonly variant: 'page' | 'panel';
  readonly active?: boolean;
  readonly onBack?: (() => void) | undefined;
  readonly onOpenFullPage?: (() => void) | undefined;
}

export function AndroidView({ variant, active = true, onBack }: AndroidViewProps) {
  const compact = useCompactViewport();
  const toast = useToast();
  const { apiBase, apiCall, openStream } = usePluginApi(PLUGIN_ID);
  const [storedSerial, setStoredSerial] = usePluginStorage<string>('last-serial', {
    scope: 'global',
    defaultValue: '',
    normalize: (raw) => (typeof raw === 'string' ? raw : undefined),
  });

  const [devices, setDevices] = useState<AndroidDevicesResponse | null>(null);
  const [status, setStatus] = useState<AndroidStatus | null>(null);
  const [selectedSerial, setSelectedSerial] = useState(storedSerial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [streamMetadata, setStreamMetadata] = useState<AndroidStreamMetadata | null>(null);
  // The side column's log is this session's own record of actions, not a device log stream.
  const [logs, setLogs] = useState<readonly AndroidLogLine[]>([]);
  const logSeqRef = useRef(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastMoveAtRef = useRef(0);
  const pointerActiveRef = useRef(false);
  const inputChainRef = useRef<Promise<void>>(Promise.resolve());
  const streamSerial = status?.state === 'running' ? status.serial : null;

  const {
    annotation,
    annotationBusy,
    annotationError,
    closeAnnotation,
    openAnnotationEditor,
    attachAnnotation,
  } = useAndroidAnnotation({ statusState: status?.state, busy });
  const annotationOpen = annotation !== null;

  const appendLog = useCallback((message: string): void => {
    const stamp = new Date().toLocaleTimeString([], { hour12: false });
    logSeqRef.current += 1;
    const line: AndroidLogLine = { id: logSeqRef.current, text: `[${stamp}] ${message}` };
    setLogs((prev) => [...prev.slice(-(MAX_LOG_LINES - 1)), line]);
  }, []);

  const handleStreamError = useCallback(
    (message: string | null): void => {
      setStreamError(message);
      if (message !== null) appendLog(`stream error: ${message}`);
    },
    [appendLog],
  );

  const loadDevices = useCallback(async (): Promise<void> => {
    try {
      const next = await apiCall<AndroidDevicesResponse>('GET', `${apiBase}/devices`);
      setDevices(next);
      setSelectedSerial((current) => {
        if (current !== '' && next.devices.some((device) => device.serial === current)) return current;
        const ready = next.devices.find((device) => device.state === 'device');
        return ready?.serial ?? next.devices[0]?.serial ?? '';
      });
    } catch (loadError) {
      const message = errorMessage(loadError);
      setError(`Could not list Android devices: ${message}`);
      appendLog(`device list failed: ${message}`);
    }
  }, [apiBase, apiCall, appendLog]);

  useEffect(() => {
    if (!active) return;
    void loadDevices();
    void apiCall<AndroidStatus>('GET', `${apiBase}/status`)
      .then((next) => setStatus(next))
      .catch((statusError: unknown) => setError(errorMessage(statusError)));
  }, [active, apiBase, apiCall, loadDevices]);

  // Keep status fresh so idle stop, device unplug, and server errors surface.
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      void apiCall<AndroidStatus>('GET', `${apiBase}/status`)
        .then((next) => setStatus(next))
        .catch(() => undefined);
    }, STATUS_POLL_MS);
    return () => clearInterval(timer);
  }, [active, apiBase, apiCall]);

  const metadataFromStatus = useMemo<AndroidStreamMetadata | null>(() => {
    const meta: AndroidSessionMetadata | null | undefined = status?.metadata;
    if (meta === undefined || meta === null) return null;
    return {
      serial: meta.serial,
      deviceName: meta.deviceName,
      model: meta.model,
      androidVersion: meta.androidVersion,
      width: meta.width,
      height: meta.height,
    };
  }, [status?.metadata]);

  const activeMetadata = streamMetadata ?? metadataFromStatus;

  useAndroidStreamMirror({
    active,
    streamSerial,
    openStream,
    canvasRef,
    onMetadata: setStreamMetadata,
    onError: handleStreamError,
  });

  const sendInput = useCallback(
    (event: AndroidInputEvent): void => {
      if (status === null || status.serial === null || status.state !== 'running') return;
      inputChainRef.current = inputChainRef.current
        .then(() =>
          apiCall('POST', `${apiBase}/input`, {
            ...encodeAndroidInput(event),
            serial: status.serial,
          }),
        )
        .then(() => undefined)
        .catch(() => undefined);
    },
    [apiBase, apiCall, status],
  );

  // Wheel scrolling must not chain into the host page.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null || activeMetadata === null || annotationOpen || streamSerial === null) return;
    const sendScroll = (event: WheelEvent): void => {
      const point = mapCanvasPoint(canvas, activeMetadata, event.clientX, event.clientY);
      if (point === null) return;
      event.preventDefault();
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      sendInput({
        type: 'scroll',
        ...point,
        deltaX: event.deltaX * factor,
        deltaY: event.deltaY * factor,
      });
    };
    canvas.addEventListener('wheel', sendScroll, { passive: false });
    return () => canvas.removeEventListener('wheel', sendScroll);
  }, [activeMetadata, annotationOpen, sendInput, streamSerial]);

  const startMirror = useCallback(
    async (serial: string): Promise<void> => {
      const trimmed = serial.trim();
      if (trimmed === '') return;
      setBusy(true);
      setError(null);
      setStreamError(null);
      setStreamMetadata(null);
      try {
        const next = await apiCall<AndroidStatus>('POST', `${apiBase}/start`, { serial: trimmed });
        setStatus(next);
        setSelectedSerial(trimmed);
        appendLog(`mirror started on ${trimmed}`);
        void setStoredSerial(trimmed).catch(() => undefined);
      } catch (startError) {
        const message = errorMessage(startError);
        setError(message);
        appendLog(`start failed: ${message}`);
        toast.push(`Could not start Android mirror: ${message}`, 'destructive');
      } finally {
        setBusy(false);
      }
    },
    [apiBase, apiCall, appendLog, setStoredSerial, toast],
  );

  const stopMirror = useCallback(async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setStreamError(null);
    setStreamMetadata(null);
    try {
      const next = await apiCall<AndroidStatus>('POST', `${apiBase}/stop`, {});
      setStatus(next);
      appendLog('mirror stopped');
    } catch (stopError) {
      const message = errorMessage(stopError);
      setError(message);
      appendLog(`stop failed: ${message}`);
    } finally {
      setBusy(false);
    }
  }, [apiBase, apiCall, appendLog]);

  const reconnectMirror = useCallback(async (): Promise<void> => {
    const serial = status?.serial;
    if (serial === null || serial === undefined) return;
    await stopMirror();
    await startMirror(serial);
  }, [startMirror, status?.serial, stopMirror]);

  const handleStop = useCallback((): void => {
    closeAnnotation();
    void stopMirror();
  }, [closeAnnotation, stopMirror]);

  const selectSerial = useCallback(
    (next: string): void => {
      setSelectedSerial(next);
      if (next !== '') void setStoredSerial(next).catch(() => undefined);
    },
    [setStoredSerial],
  );

  const sendNav = useCallback(
    (action: AndroidNavAction): void => {
      sendInput({ type: 'nav', action });
    },
    [sendInput],
  );

  const pointForPointer = (event: ReactPointerEvent<HTMLCanvasElement>): { x: number; y: number } | null => {
    if (activeMetadata === null) return null;
    return mapCanvasPoint(event.currentTarget, activeMetadata, event.clientX, event.clientY);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (annotationOpen || activeMetadata === null) return;
    event.currentTarget.focus({ preventScroll: true });
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort.
    }
    const point = pointForPointer(event);
    if (point === null) return;
    pointerActiveRef.current = true;
    sendInput({ type: 'touch', action: 'down', x: point.x, y: point.y, pointerId: event.pointerId });
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (annotationOpen || activeMetadata === null || !pointerActiveRef.current) return;
    const now = Date.now();
    if (now - lastMoveAtRef.current < MOVE_THROTTLE_MS) return;
    lastMoveAtRef.current = now;
    const point = pointForPointer(event);
    if (point === null) return;
    sendInput({ type: 'touch', action: 'move', x: point.x, y: point.y, pointerId: event.pointerId });
  };

  const finishPointer = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (annotationOpen || activeMetadata === null || !pointerActiveRef.current) return;
    pointerActiveRef.current = false;
    const point = pointForPointer(event);
    if (point === null) return;
    sendInput({ type: 'touch', action: 'up', x: point.x, y: point.y, pointerId: event.pointerId });
  };

  const onCanvasKeyDown = (event: ReactKeyboardEvent<HTMLCanvasElement>): void => {
    if (annotationOpen) return;
    const modifiers = {
      ...(event.ctrlKey ? { control: true } : {}),
      ...(event.altKey ? { alt: true } : {}),
      ...(event.metaKey ? { meta: true } : {}),
      ...(event.shiftKey ? { shift: true } : {}),
    };
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      sendInput({ type: 'key', action: 'down', text: event.key, ...modifiers });
      return;
    }
    if (!HANDLED_KEYS.has(event.key)) return;
    event.preventDefault();
    sendInput({ type: 'key', action: 'down', key: event.key, ...modifiers });
  };

  const onCanvasKeyUp = (event: ReactKeyboardEvent<HTMLCanvasElement>): void => {
    if (annotationOpen) return;
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey) return;
    if (!HANDLED_KEYS.has(event.key)) return;
    event.preventDefault();
    sendInput({
      type: 'key',
      action: 'up',
      key: event.key,
      ...(event.ctrlKey ? { control: true } : {}),
      ...(event.altKey ? { alt: true } : {}),
      ...(event.metaKey ? { meta: true } : {}),
      ...(event.shiftKey ? { shift: true } : {}),
    });
  };

  const running = status?.state === 'running';
  const metadata = activeMetadata;
  const isPage = variant === 'page';
  const selectedDeviceReady =
    devices?.devices.some((device) => device.serial === selectedSerial && device.state === 'device') === true;
  const readyCount = devices?.devices.filter((device) => device.state === 'device').length ?? 0;
  const hasDevices = (devices?.devices.length ?? 0) > 0;
  const selectedDevice = devices?.devices.find((device) => device.serial === selectedSerial);
  const deviceLabel =
    selectedDevice === undefined
      ? 'No device selected'
      : `${selectedDevice.model ?? selectedDevice.serial} · ${selectedDevice.serial}`;

  // One prioritized alert region: action/stream/status errors only. Environment
  // and device-list problems render once inside the stage or panel state card.
  const alertMessage = error ?? streamError ?? status?.error ?? (running ? (devices?.error ?? null) : null);
  const alertAction =
    running && streamError !== null ? (
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={busy}
        onClick={() => void reconnectMirror()}
      >
        Reconnect
      </Button>
    ) : !running && error !== null ? (
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={busy}
        onClick={() => {
          if (selectedDeviceReady) {
            void startMirror(selectedSerial);
          } else {
            setError(null);
            void loadDevices();
          }
        }}
      >
        Retry
      </Button>
    ) : undefined;

  const sessionMeta = status?.metadata ?? null;
  const nativeResolution =
    metadata !== null && sessionMeta !== null && sessionMeta.serial === metadata.serial
      ? sessionMeta.nativeResolution
      : undefined;
  const resolutionLabel =
    metadata === null
      ? null
      : nativeResolution !== undefined &&
          (nativeResolution.width !== metadata.width || nativeResolution.height !== metadata.height)
        ? `${metadata.width} × ${metadata.height} (${nativeResolution.width} × ${nativeResolution.height} native)`
        : `${metadata.width} × ${metadata.height}`;

  const pageBadge =
    status === null
      ? { label: 'Checking…', tone: 'neutral' as const, pulse: false }
      : running
        ? { label: 'Connected', tone: 'success' as const, pulse: false }
        : status.state === 'starting'
          ? { label: 'Starting…', tone: 'pending' as const, pulse: true }
          : status.state === 'error'
            ? { label: 'Error', tone: 'danger' as const, pulse: false }
            : readyCount === 0
              ? { label: 'No devices', tone: 'neutral' as const, pulse: false }
              : {
                  label: `Stopped · ${readyCount} device${readyCount === 1 ? '' : 's'} ready`,
                  tone: 'neutral' as const,
                  pulse: false,
                };

  const stageKind: AndroidStageKind = running
    ? 'live'
    : !hasDevices
      ? 'no-device'
      : isPage
        ? 'stopped'
        : 'not-started';

  // Panel-only: the data-state card replaces the device stage while nothing can be mirrored.
  let panelState: AndroidPanelStateKind | null = null;
  if (!isPage && !running) {
    if (busy || status === null || status.state === 'starting') panelState = 'loading';
    else if (error !== null || status.state === 'error') panelState = 'error';
    else if (!hasDevices) panelState = 'empty';
  }
  const retryMirror = (): void => {
    if (selectedDeviceReady) void startMirror(selectedSerial);
    else void loadDevices();
  };

  const annotateAction = (): void => void openAnnotationEditor();

  const stage = (
    <AndroidStage
      bare={compact && !isPage}
      kind={stageKind}
      deviceLabel={deviceLabel}
      readyCount={readyCount}
      busy={busy}
      annotationOpen={annotationOpen}
      canvasRef={canvasRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finishPointer}
      onPointerCancel={finishPointer}
      onKeyDown={onCanvasKeyDown}
      onKeyUp={onCanvasKeyUp}
      onStart={() => void startMirror(selectedSerial)}
      onRefresh={() => void loadDevices()}
      metadata={metadata}
      nav={running ? <AndroidDeviceNav disabled={annotationOpen} onNav={sendNav} /> : undefined}
    />
  );

  const annotationDialog =
    annotation !== null ? (
      <AndroidAnnotationEditor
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
        className="@container/workbench flex min-h-0 flex-1 flex-col overflow-hidden bg-transparent text-foreground"
      >
        {panelState === null ? (
          <>
            <AndroidPanelToolbar
              devices={devices}
              selectedSerial={selectedSerial}
              busy={busy}
              onSelectSerial={selectSerial}
              onRefresh={() => void loadDevices()}
              running={running}
              annotationBusy={annotationBusy}
              onAnnotate={annotateAction}
              onStop={handleStop}
            />
            {compact && running ? null : (
              <div className="flex shrink-0 items-center justify-between gap-2 px-3 pb-2">
                {running ? (
                  <StatusBadge tone="success" size="sm">
                    Connected
                  </StatusBadge>
                ) : (
                  <StatusBadge tone="neutral" size="sm">
                    {selectedDeviceReady ? 'Stopped' : 'Not connected'}
                  </StatusBadge>
                )}
                <div className="flex items-center gap-2">
                  {resolutionLabel === null ? null : (
                    <span className="type-caption tabular-nums text-muted-foreground">{resolutionLabel}</span>
                  )}
                  {running ? (
                    <>
                      <IconButton
                        label="Annotate screenshot"
                        variant="ghost"
                        size="icon-xs"
                        disabled={busy || annotationBusy}
                        onClick={annotateAction}
                      >
                        <Camera size={13} aria-hidden="true" />
                      </IconButton>
                      <IconButton
                        label="Stop mirror"
                        variant="ghost"
                        size="icon-xs"
                        disabled={busy}
                        onClick={handleStop}
                      >
                        <Stop size={13} aria-hidden="true" />
                      </IconButton>
                    </>
                  ) : selectedDeviceReady ? (
                    <Button
                      type="button"
                      size="xs"
                      disabled={busy}
                      onClick={() => void startMirror(selectedSerial)}
                      className="h-8 gap-1.5 px-3 touch-or-compact:h-9"
                    >
                      <Play size={12} aria-hidden="true" />
                      Start
                    </Button>
                  ) : null}
                </div>
              </div>
            )}
            <WorkbenchAlert message={alertMessage} action={alertAction} />
            {stage}
          </>
        ) : (
          <AndroidPanelState kind={panelState} busy={busy} onRetry={retryMirror} compact={compact} />
        )}
        {annotationDialog}
      </div>
    );
  }

  const deviceDetail =
    selectedDevice === undefined
      ? 'Connect USB or launch an emulator.'
      : running
        ? `Resolution: ${resolutionLabel ?? 'pending'} · ADB connected`
        : `${selectedDevice.state === 'device' ? 'ADB connected' : `ADB ${selectedDevice.state}`} · Mirror stopped`;

  return (
    <StandalonePageTemplate
      layout="workbench"
      slot={PLUGIN_ID}
      title="Android Workbench"
      backLabel="Back to workspace"
      onBack={onBack}
      mainId="virtual-android-main"
      meta={
        <StatusBadge tone={pageBadge.tone} pulse={pageBadge.pulse} size="sm">
          {pageBadge.label}
        </StatusBadge>
      }
      actions={
        selectedDevice === undefined ? undefined : (
          <span className="type-caption tabular-nums text-muted-foreground">{selectedDevice.serial}</span>
        )
      }
      toolbar={
        <AndroidToolbar
          devices={devices}
          selectedSerial={selectedSerial}
          deviceReady={selectedDeviceReady}
          running={running}
          busy={busy}
          annotationBusy={annotationBusy}
          onSelectSerial={selectSerial}
          onStart={() => void startMirror(selectedSerial)}
          onRefresh={() => void loadDevices()}
          onAnnotate={annotateAction}
          onStop={handleStop}
        />
      }
    >
      <WorkbenchAlert message={alertMessage} action={alertAction} />
      <div className="flex min-h-0 flex-1">
        {stage}
        <AndroidSideColumn
          deviceTitle={selectedDevice === undefined ? 'No device detected' : deviceLabel}
          deviceDetail={deviceDetail}
          running={running}
          busy={busy}
          annotationBusy={annotationBusy}
          logs={logs}
          onPower={() => sendNav('power')}
          onAnnotate={annotateAction}
        />
      </div>
      {annotationDialog}
    </StandalonePageTemplate>
  );
}
