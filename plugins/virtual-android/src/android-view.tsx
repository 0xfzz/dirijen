import { errorMessage } from '@dirijen/web-sdk';
import { openOverlayPage } from '@dirijen/web-sdk/client';
import { usePluginSdk, usePluginStorage } from '@dirijen/web-sdk/client/plugins/react';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  EmptyState,
  IconButton,
  Select,
  StatusBadge,
  useToast,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  AndroidLogo,
  ArrowLeft,
  ArrowSquareOut,
  ArrowsClockwise,
  Camera,
  CaretLeft,
  DeviceMobile,
  House,
  Play,
  Power,
  SpinnerGap,
  SquaresFour,
  Stop,
  WarningCircle,
} from '@phosphor-icons/react';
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
import { useAndroidStreamMirror } from './android-stream-mirror.ts';
import { type AndroidStreamMetadata, HANDLED_KEYS, mapCanvasPoint } from './android-view-helpers.ts';
import { AndroidAnnotationEditor } from './annotation/editor.tsx';
import {
  type AndroidDevicesResponse,
  type AndroidInputEvent,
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
  readonly autoOpen?: boolean;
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
    setAnnotation,
    annotationBusy,
    annotationError,
    clearAnnotationError,
    openAnnotationEditor,
    attachAnnotation,
  } = useAndroidAnnotation({ apiCall, statusState: status?.state, busy });
  const annotationOpen = annotation !== null;
  const annotationOpenRef = useRef(annotationOpen);
  annotationOpenRef.current = annotationOpen;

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
      if (status?.serial === null || status === null || status.state !== 'running') return;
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

  const sendNav = useCallback(
    (action: 'back' | 'home' | 'app-switch' | 'power'): void => {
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
  const shownError = error ?? status?.error ?? null;

  return (
    <div data-slot="virtual-android" className="flex h-full min-h-0 flex-col bg-background text-foreground">
      {isPage ? (
        <div className="flex min-h-10 shrink-0 items-center gap-2 border-b border-border bg-background/95 px-3 py-1.5">
          {onBack !== undefined ? (
            <IconButton label="Back to Dirijen" variant="ghost" size="icon-sm" onClick={onBack}>
              <ArrowLeft size={16} aria-hidden="true" />
            </IconButton>
          ) : null}
          <AndroidLogo size={18} aria-hidden="true" className="text-muted-foreground" />
          <span className="text-ui-sm font-medium">Virtual Android</span>
          <StatusBadge tone={stateBadge.tone} pulse={stateBadge.pulse} size="sm">
            {stateBadge.label}
          </StatusBadge>
          <span className="ml-auto hidden max-w-md truncate text-ui-xs text-muted-foreground lg:block">
            Mirror an authorized Android device through adb + scrcpy. No audio, clipboard, or APK automation.
          </span>
        </div>
      ) : null}

      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1.5 border-b border-border bg-background/95 px-3 py-1.5">
        {!isPage ? (
          <StatusBadge tone={stateBadge.tone} pulse={stateBadge.pulse} size="sm" className="mr-1 shrink-0">
            {stateBadge.label}
          </StatusBadge>
        ) : null}
        <div className="w-56 min-w-0 shrink">
          <Select
            value={selectedSerial}
            onValueChange={(next) => {
              setSelectedSerial(next);
              if (next !== '') void setStoredSerial(next).catch(() => undefined);
            }}
            aria-label="Android device"
            options={
              devices?.devices.length
                ? devices.devices.map((device) => ({
                    value: device.serial,
                    label: `${device.model ?? device.serial} · ${device.serial} (${device.state})`,
                  }))
                : [{ value: '', label: 'No devices detected' }]
            }
          />
        </div>
        <Button
          type="button"
          size="xs"
          disabled={busy || selectedSerial === ''}
          onClick={() => void startMirror(selectedSerial)}
        >
          {busy ? (
            <SpinnerGap size={13} className="animate-spin" aria-hidden="true" />
          ) : (
            <Play size={13} aria-hidden="true" />
          )}
          {running ? 'Switch / restart' : 'Start mirror'}
        </Button>
        <IconButton
          label="Refresh Android devices"
          variant="ghost"
          size="icon-sm"
          disabled={busy}
          onClick={() => void loadDevices()}
        >
          <ArrowsClockwise size={15} aria-hidden="true" />
        </IconButton>
        {running ? (
          <>
            <IconButton
              label="Android Back"
              variant="ghost"
              size="icon-sm"
              disabled={annotationOpen}
              onClick={() => sendNav('back')}
            >
              <CaretLeft size={16} aria-hidden="true" />
            </IconButton>
            <IconButton
              label="Android Home"
              variant="ghost"
              size="icon-sm"
              disabled={annotationOpen}
              onClick={() => sendNav('home')}
            >
              <House size={15} aria-hidden="true" />
            </IconButton>
            <IconButton
              label="Android Recents"
              variant="ghost"
              size="icon-sm"
              disabled={annotationOpen}
              onClick={() => sendNav('app-switch')}
            >
              <SquaresFour size={15} aria-hidden="true" />
            </IconButton>
            <IconButton
              label="Android Power"
              variant="ghost"
              size="icon-sm"
              disabled={annotationOpen}
              onClick={() => sendNav('power')}
            >
              <Power size={15} aria-hidden="true" />
            </IconButton>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={busy || annotationBusy}
              onClick={() => void openAnnotationEditor()}
            >
              {annotationBusy ? (
                <SpinnerGap size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <Camera size={13} aria-hidden="true" />
              )}
              Annotate
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={() => void reconnectMirror()}
            >
              Reconnect
            </Button>
            <IconButton
              label="Stop Android mirror"
              variant="ghost"
              size="icon-sm"
              disabled={busy}
              onClick={() => void stopMirror()}
            >
              <Stop size={15} aria-hidden="true" />
            </IconButton>
          </>
        ) : null}
        {onOpenFullPage !== undefined ? (
          <IconButton label="Open full page" variant="ghost" size="icon-sm" onClick={onOpenFullPage}>
            <ArrowSquareOut size={15} aria-hidden="true" />
          </IconButton>
        ) : null}
      </div>

      {metadata !== null ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1 text-ui-xs text-muted-foreground">
          <span className="min-w-0 truncate">
            {metadata.model} · {metadata.serial}
            {metadata.androidVersion !== '' ? ` · Android ${metadata.androidVersion}` : ''}
          </span>
          <span className="shrink-0 font-mono tabular-nums">
            {metadata.width}×{metadata.height}
          </span>
        </div>
      ) : null}

      {shownError !== null ? (
        <div className="p-2 pb-0">
          <Alert variant="destructive" size="compact">
            <WarningCircle size={16} aria-hidden="true" />
            <AlertDescription className="break-words">{shownError}</AlertDescription>
          </Alert>
        </div>
      ) : null}
      {streamError !== null ? (
        <div className="p-2 pb-0">
          <Alert variant="destructive" size="compact">
            <WarningCircle size={16} aria-hidden="true" />
            <AlertDescription className="break-words">{streamError}</AlertDescription>
          </Alert>
        </div>
      ) : null}
      {devices?.error !== null && devices?.error !== undefined && running ? (
        <div className="p-2 pb-0">
          <Alert variant="default" size="compact">
            <WarningCircle size={16} aria-hidden="true" />
            <AlertDescription className="break-words">{devices.error}</AlertDescription>
          </Alert>
        </div>
      ) : null}

      {running ? (
        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted/40 p-2">
          <canvas
            ref={canvasRef}
            tabIndex={annotationOpen ? -1 : 0}
            aria-label="Android device mirror"
            data-slot="virtual-android-canvas"
            className={cn(
              'virtual-android-canvas mx-auto block max-h-full max-w-full rounded-md border border-border bg-background outline-none focus-visible:ring-3 focus-visible:ring-ring/30',
              annotationOpen ? 'pointer-events-none' : 'touch-none',
            )}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={finishPointer}
            onPointerCancel={finishPointer}
            onKeyDown={onCanvasKeyDown}
            onKeyUp={onCanvasKeyUp}
            onContextMenu={(event) => event.preventDefault()}
          />
          <Badge
            variant="secondary"
            size="sm"
            shape="pill"
            className="pointer-events-none absolute bottom-[max(0.5rem,env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 bg-background/85 px-2.5 py-1 text-ui-2xs font-normal text-muted-foreground shadow-elev-1"
          >
            <span className="touch-or-compact:hidden">
              Tap/click to touch · type for the device · wheel scrolls
            </span>
            <span className="hidden touch-or-compact:inline">Tap to touch · type for the device</span>
          </Badge>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-auto p-3">
          {devices !== null && !devices.adbAvailable ? (
            <Alert variant="destructive" size="compact" className="mb-2">
              <WarningCircle size={16} aria-hidden="true" />
              <AlertDescription>{devices.error ?? 'adb is not available.'}</AlertDescription>
            </Alert>
          ) : null}
          {devices?.adbAvailable && !devices.scrcpyServerAvailable ? (
            <Alert variant="destructive" size="compact" className="mb-2">
              <WarningCircle size={16} aria-hidden="true" />
              <AlertDescription>{devices.error ?? 'scrcpy-server is not available.'}</AlertDescription>
            </Alert>
          ) : null}
          {devices === null ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-ui-sm text-muted-foreground">
              <SpinnerGap size={18} className="animate-spin" aria-hidden="true" />
              Checking adb devices…
            </div>
          ) : devices.devices.length === 0 ? (
            <EmptyState
              variant="sheet"
              icon={<DeviceMobile size={28} aria-hidden="true" />}
              title="No Android devices"
              hint="Connect a device or start an emulator, authorize USB debugging, then refresh."
              action={
                <Button type="button" size="sm" onClick={() => void loadDevices()}>
                  <ArrowsClockwise size={14} aria-hidden="true" />
                  Refresh devices
                </Button>
              }
            />
          ) : (
            <div className="mx-auto flex w-full max-w-2xl flex-col gap-2">
              <div className="text-ui-xs text-muted-foreground">
                Select an authorized device, then start the scrcpy mirror.
              </div>
              {devices.devices.map((device) => {
                const ready = device.state === 'device';
                return (
                  <div
                    key={device.serial}
                    className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-2.5"
                  >
                    <DeviceMobile size={18} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-ui-sm font-medium">{device.model ?? device.serial}</div>
                      <div className="truncate font-mono text-ui-xs text-muted-foreground">
                        {device.serial}
                      </div>
                    </div>
                    <StatusBadge
                      tone={ready ? 'success' : device.state === 'unauthorized' ? 'warning' : 'neutral'}
                      size="sm"
                    >
                      {device.state}
                    </StatusBadge>
                    <Button
                      type="button"
                      size="xs"
                      disabled={!ready || busy}
                      onClick={() => void startMirror(device.serial)}
                    >
                      <Play size={13} aria-hidden="true" />
                      Start mirror
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {annotation !== null ? (
        <AndroidAnnotationEditor
          open
          imageSrc={annotation.imageSrc}
          imageSize={annotation.imageSize}
          target={annotation.target}
          busy={annotationBusy}
          error={annotationError}
          onCancel={() => {
            if (annotationBusy) return;
            setAnnotation(null);
            clearAnnotationError();
          }}
          onApply={(input) => attachAnnotation(input)}
        />
      ) : null}
    </div>
  );
}
