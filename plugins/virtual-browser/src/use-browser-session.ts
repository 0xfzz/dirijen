import { errorMessage, sleep } from '@dirijen/web-sdk';
import { usePluginSdk, usePluginSettings, usePluginStorage } from '@dirijen/web-sdk/client/plugins/react';
import { useToast } from '@dirijen/web-sdk/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserApiCall } from './browser-annotation.ts';
import {
  type BrowserFrameResponse,
  type BrowserStatus,
  normalizeSettings,
  normalizeTargetUrl,
  PLUGIN_ID,
  pushHistory,
  VIEWPORT_PRESETS,
} from './shared.ts';

const API_BASE = `/api/plugins/${PLUGIN_ID}`;
const FRAME_POLL_TIMEOUT_MS = 12_000;

export type BrowserSettings = ReturnType<typeof normalizeSettings>;

export interface UseBrowserSessionOptions {
  readonly active: boolean;
  readonly autoOpen: boolean;
}

/** Owns browser lifecycle, address state, history, and the frame long-poll loop. */
export function useBrowserSession({ active, autoOpen }: UseBrowserSessionOptions) {
  const sdk = usePluginSdk();
  const toast = useToast();
  const [rawSettings] = usePluginSettings();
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

  const seqRef = useRef(0);
  const addressFocusedRef = useRef(false);
  const addressEditedRef = useRef(false);
  const autoOpenAttemptedRef = useRef(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const apiCall = useCallback<BrowserApiCall>(
    (method, path, body) => {
      if (sdk.api === undefined) {
        return Promise.reject(new Error('Plugin API is unavailable in this host.'));
      }
      return sdk.api.call(method, path, body);
    },
    [sdk],
  );

  const running = status?.state === 'running';

  const setAddressFocused = useCallback((focused: boolean): void => {
    addressFocusedRef.current = focused;
  }, []);

  const editAddress = useCallback((value: string): void => {
    addressEditedRef.current = true;
    setAddress(value);
  }, []);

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
    if (!active) return;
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
  }, [active, apiCall]);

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

  const submitAddress = useCallback(
    (target: string): void => {
      const trimmed = target.trim();
      if (trimmed === '') return;
      if (running) {
        const normalized = normalizeTargetUrl(trimmed);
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
        void openBrowser(trimmed);
      }
    },
    [apiCall, openBrowser, rememberUrl, runAction, running],
  );

  const reload = useCallback((): void => {
    if (!running || busy) return;
    void runAction(() => apiCall<BrowserStatus>('POST', `${API_BASE}/reload`, {}), 'Reload failed');
  }, [apiCall, busy, runAction, running]);

  const goBack = useCallback((): void => {
    if (!running || busy) return;
    void runAction(() => apiCall<BrowserStatus>('POST', `${API_BASE}/back`, {}), 'Back failed');
  }, [apiCall, busy, runAction, running]);

  const goForward = useCallback((): void => {
    if (!running || busy) return;
    void runAction(() => apiCall<BrowserStatus>('POST', `${API_BASE}/forward`, {}), 'Forward failed');
  }, [apiCall, busy, runAction, running]);

  const stopBrowser = useCallback(async (): Promise<void> => {
    setFrameSrc(null);
    await runAction(
      () => apiCall<BrowserStatus>('POST', `${API_BASE}/stop`, {}),
      'Could not stop the browser',
    );
    setFrameSrc(null);
  }, [apiCall, runAction]);

  const applyPreset = useCallback(
    (presetId: string): void => {
      const preset = VIEWPORT_PRESETS.find((entry) => entry.id === presetId);
      if (preset === undefined || !running) return;
      void runAction(
        () =>
          apiCall<BrowserStatus>('POST', `${API_BASE}/viewport`, {
            width: preset.width,
            height: preset.height,
          }),
        'Could not resize the virtual viewport',
      );
    },
    [apiCall, runAction, running],
  );

  const currentViewport = status?.viewport ?? {
    width: settings.viewportWidth,
    height: settings.viewportHeight,
  };
  const presetValue =
    VIEWPORT_PRESETS.find(
      (preset) => preset.width === currentViewport.width && preset.height === currentViewport.height,
    )?.id ?? 'custom';

  return {
    status,
    frameSrc,
    address,
    setAddress: editAddress,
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
  };
}
