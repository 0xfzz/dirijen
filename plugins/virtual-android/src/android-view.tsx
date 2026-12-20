import { errorMessage } from '@dirijen/web-sdk';
import { openOverlayPage } from '@dirijen/web-sdk/client';
import { usePluginSdk, usePluginStorage } from '@dirijen/web-sdk/client/plugins/react';
import {
  Button,
  StandalonePageTemplate,
  StatusBadge,
  useToast,
  WorkbenchAlert,
  WorkbenchMetaBar,
} from '@dirijen/web-sdk/ui';
import { AndroidLogo } from '@phosphor-icons/react';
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
import { AndroidStage } from './android-stage.tsx';
import { useAndroidStreamMirror } from './android-stream-mirror.ts';
import { AndroidToolbar } from './android-toolbar.tsx';
import { type AndroidStreamMetadata, HANDLED_KEYS, mapCanvasPoint } from './android-view-helpers.ts';
import { AndroidAnnotationEditor } from './annotation/editor.tsx';
import {
  type AndroidDevicesResponse,
  type AndroidInputEvent,
  type AndroidNavAction,
  type AndroidSessionMetadata,
  type AndroidStatus,
  PAGE_PATH,
  PLUGIN_ID,
} from './shared.ts';

const API_BASE = `/api/plugins/${PLUGIN_ID}`;
const STATUS_POLL_MS = 2_500;
const MOVE_THROTTLE_MS = 25;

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

export function AndroidView({ variant, active = true, onBack, onOpenFullPage }: AndroidViewProps) {
  const sdk = usePluginSdk();
  const toast = useToast();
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
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastMoveAtRef = useRef(0);
  const pointerActiveRef = useRef(false);
  const inputChainRef = useRef<Promise<void>>(Promise.resolve());
  const streamSerial = status?.state === 'running' ? status.serial : null;

  const apiCall = useCallback(
    <T,>(method: string, path: string, body?: unknown): Promise<T> => {
      if (sdk.api === undefined) {
        return Promise.reject(new Error('Plugin API is unavailable in this host.'));
      }
      return sdk.api.call<T>(method, path, body);
    },
    [sdk],
  );

  const {
    annotation,
    annotationBusy,
    annotationError,
    closeAnnotation,
    openAnnotationEditor,
    attachAnnotation,
  } = useAndroidAnnotation({ apiCall, statusState: status?.state, busy });
  const annotationOpen = annotation !== null;

  const loadDevices = useCallback(async (): Promise<void> => {
    try {
      const next = await apiCall<AndroidDevicesResponse>('GET', `${API_BASE}/devices`);
      setDevices(next);
      setSelectedSerial((current) => {
        if (current !== '' && next.devices.some((device) => device.serial === current)) return current;
        const ready = next.devices.find((device) => device.state === 'device');
        return ready?.serial ?? next.devices[0]?.serial ?? '';
      });
    } catch (loadError) {
      setError(`Could not list Android devices: ${errorMessage(loadError)}`);
    }
  }, [apiCall]);

  useEffect(() => {
    if (!active) return;
    void loadDevices();
    void apiCall<AndroidStatus>('GET', `${API_BASE}/status`)
      .then((next) => setStatus(next))
      .catch((statusError: unknown) => setError(errorMessage(statusError)));
  }, [active, apiCall, loadDevices]);

  // Keep status fresh so idle stop, device unplug, and server errors surface.
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      void apiCall<AndroidStatus>('GET', `${API_BASE}/status`)
        .then((next) => setStatus(next))
        .catch(() => undefined);
    }, STATUS_POLL_MS);
    return () => clearInterval(timer);
  }, [active, apiCall]);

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
    openStream: sdk.api?.openStream,
    canvasRef,
    onMetadata: setStreamMetadata,
    onError: setStreamError,
  });

  const sendInput = useCallback(
    (event: AndroidInputEvent): void => {
      if (status === null || status.serial === null || status.state !== 'running') return;
      inputChainRef.current = inputChainRef.current
        .then(() =>
          apiCall('POST', `${API_BASE}/input`, {
            ...event,
            serial: status.serial,
          }),
        )
        .then(() => undefined)
        .catch(() => undefined);
    },
    [apiCall, status],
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
        const next = await apiCall<AndroidStatus>('POST', `${API_BASE}/start`, { serial: trimmed });
        setStatus(next);
        setSelectedSerial(trimmed);
        void setStoredSerial(trimmed).catch(() => undefined);
      } catch (startError) {
        const message = errorMessage(startError);
        setError(message);
        toast.push(`Could not start Android mirror: ${message}`, 'destructive');
      } finally {
        setBusy(false);
      }
    },
    [apiCall, setStoredSerial, toast],
  );

  const stopMirror = useCallback(async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setStreamError(null);
    setStreamMetadata(null);
    try {
      const next = await apiCall<AndroidStatus>('POST', `${API_BASE}/stop`, {});
      setStatus(next);
    } catch (stopError) {
      setError(errorMessage(stopError));
    } finally {
      setBusy(false);
    }
  }, [apiCall]);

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
  const stateBadge =
    status === null
      ? { label: 'Checking…', tone: 'neutral' as const, pulse: false }
      : status.state === 'running'
        ? { label: 'Mirroring', tone: 'success' as const, pulse: false }
        : status.state === 'starting'
          ? { label: 'Starting…', tone: 'pending' as const, pulse: true }
          : status.state === 'error'
            ? { label: 'Error', tone: 'danger' as const, pulse: false }
            : { label: 'Stopped', tone: 'neutral' as const, pulse: false };

  const isPage = variant === 'page';
  const selectedDeviceReady =
    devices?.devices.some((device) => device.serial === selectedSerial && device.state === 'device') === true;

  // One prioritized alert region: action/stream/status errors only. Environment
  // and device-list problems render once inside the stopped stage.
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
    ) : !running && error !== null && selectedDeviceReady ? (
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={busy}
        onClick={() => void startMirror(selectedSerial)}
      >
        Retry
      </Button>
    ) : undefined;

  const metaTitle =
    metadata === null
      ? null
      : [
          metadata.model.trim(),
          metadata.serial.trim(),
          metadata.androidVersion.trim() === '' ? null : `Android ${metadata.androidVersion.trim()}`,
        ]
          .filter((part): part is string => part !== null && part !== '')
          .join(' · ');
  const selectedDevice = devices?.devices.find((device) => device.serial === selectedSerial);
  const idleMetaTitle =
    selectedDevice === undefined
      ? 'No device selected'
      : `${selectedDevice.model ?? selectedDevice.serial} · ${selectedDevice.serial}`;

  const toolbar = (
    <AndroidToolbar
      variant={variant}
      devices={devices}
      selectedSerial={selectedSerial}
      activeSerial={status?.serial ?? null}
      running={running}
      busy={busy}
      annotationBusy={annotationBusy}
      onSelectSerial={selectSerial}
      onStart={() => void startMirror(selectedSerial)}
      onRefresh={() => void loadDevices()}
      onAnnotate={() => void openAnnotationEditor()}
      onReconnect={() => void reconnectMirror()}
      onStop={handleStop}
      onOpenFullPage={onOpenFullPage}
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
          <span className="min-w-0 truncate">{metaTitle ?? idleMetaTitle}</span>
        </>
      }
      trailing={
        metadata !== null ? (
          <span className="tabular-nums">
            {metadata.width}×{metadata.height}
          </span>
        ) : undefined
      }
    />
  );

  const stage = (
    <AndroidStage
      running={running}
      annotationOpen={annotationOpen}
      devices={devices}
      selectedSerial={selectedSerial}
      busy={busy}
      onSelectDevice={selectSerial}
      onRefreshDevices={() => void loadDevices()}
      canvasRef={canvasRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finishPointer}
      onPointerCancel={finishPointer}
      onKeyDown={onCanvasKeyDown}
      onKeyUp={onCanvasKeyUp}
      metadata={metadata}
    />
  );

  const deviceNav = running ? <AndroidDeviceNav disabled={annotationOpen} onNav={sendNav} /> : null;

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
        data-slot="virtual-android"
        data-variant="panel"
        className="@container/workbench flex min-h-0 flex-1 flex-col overflow-hidden bg-sidebar text-foreground"
      >
        {toolbar}
        {metaBar}
        <WorkbenchAlert message={alertMessage} action={alertAction} />
        {stage}
        {deviceNav}
        {annotationDialog}
      </div>
    );
  }

  return (
    <StandalonePageTemplate
      layout="workbench"
      slot="virtual-android"
      title="Virtual Android"
      description="Mirror an authorized Android device through adb + scrcpy. No audio, clipboard, or APK automation."
      icon={<AndroidLogo size={18} aria-hidden="true" />}
      onBack={onBack}
      mainId="virtual-android-main"
      meta={
        <StatusBadge tone={stateBadge.tone} pulse={stateBadge.pulse} size="sm">
          {stateBadge.label}
        </StatusBadge>
      }
      toolbar={toolbar}
    >
      {metaBar}
      <WorkbenchAlert message={alertMessage} action={alertAction} />
      {stage}
      {deviceNav}
      {annotationDialog}
    </StandalonePageTemplate>
  );
}
