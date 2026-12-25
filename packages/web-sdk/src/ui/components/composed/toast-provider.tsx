import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { MAX_VISIBLE_TOASTS, TOAST_AUTO_DISMISS_MS } from '../../../client/runtime/client-config.ts';
import { Toast, type ToastAction, ToastViewport } from '../ui/toast.tsx';

export type ToastVariant = 'default' | 'info' | 'success' | 'warning' | 'destructive';

interface ToastEntry {
  id: number;
  key?: string | undefined;
  message: string;
  variant: ToastVariant;
  action?: ToastAction | undefined;
}

export interface ToastPushOptions {
  key?: string | undefined;
}

interface ToastContextValue {
  push: (message: string, variant?: ToastVariant, action?: ToastAction, options?: ToastPushOptions) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastEntry[]>([]);
  const nextId = useRef(1);
  const timers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  const clearTimer = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
  }, []);

  const dismiss = useCallback(
    (id: number) => {
      clearTimer(id);
      setItems((current) => current.filter((item) => item.id !== id));
    },
    [clearTimer],
  );

  const armTimer = useCallback(
    (id: number, variant: ToastVariant) => {
      clearTimer(id);
      // Destructive error toasts persist until the user explicitly dismisses them.
      if (variant === 'destructive') return;
      timers.current.set(
        id,
        setTimeout(() => {
          timers.current.delete(id);
          setItems((current) => current.filter((item) => item.id !== id));
        }, TOAST_AUTO_DISMISS_MS),
      );
    },
    [clearTimer],
  );

  const push = useCallback(
    (
      message: string,
      variant: ToastVariant = 'default',
      action?: ToastAction,
      options?: ToastPushOptions,
    ) => {
      const id = nextId.current++;
      const explicitKey = options?.key;
      setItems((current) => {
        const deduped = current.filter((item) => {
          const isDuplicate =
            explicitKey !== undefined
              ? item.key === explicitKey
              : item.message === message && item.variant === variant;
          if (isDuplicate) {
            const oldTimer = timers.current.get(item.id);
            if (oldTimer !== undefined) {
              clearTimeout(oldTimer);
              timers.current.delete(item.id);
            }
          }
          return !isDuplicate;
        });
        const kept = deduped.slice(-(MAX_VISIBLE_TOASTS - 1));
        for (const dropped of deduped.slice(0, Math.max(0, deduped.length - (MAX_VISIBLE_TOASTS - 1)))) {
          const oldTimer = timers.current.get(dropped.id);
          if (oldTimer !== undefined) {
            clearTimeout(oldTimer);
            timers.current.delete(dropped.id);
          }
        }
        return [...kept, { id, key: explicitKey, message, variant, action }];
      });
      armTimer(id, variant);
    },
    [armTimer],
  );

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const timer of map.values()) clearTimeout(timer);
      map.clear();
    };
  }, []);

  const value = useMemo(() => ({ push }), [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <ToastViewport>
        {items.map((item) => (
          <Toast
            key={item.id}
            variant={item.variant}
            action={item.action}
            onDismiss={() => dismiss(item.id)}
            onMouseEnter={() => clearTimer(item.id)}
            onMouseLeave={() => armTimer(item.id, item.variant)}
            onFocus={() => clearTimer(item.id)}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                armTimer(item.id, item.variant);
            }}
          >
            {item.message}
          </Toast>
        ))}
      </ToastViewport>
    </ToastContext.Provider>
  );
}

/**
 * Push transient confirmations ("Copied", "Renamed", "Model updated") without
 * shifting the layout. Falls back to a no-op outside a provider.
 */
export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (ctx === null) {
    return {
      push: () => {},
    };
  }
  return ctx;
}
