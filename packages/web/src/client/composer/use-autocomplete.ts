import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { CompletionMatch, CompletionProvider } from './completion-providers.tsx';

export interface ActiveAutocomplete<TItem> {
  readonly provider: CompletionProvider<TItem>;
  readonly match: CompletionMatch;
  readonly items: readonly TItem[];
  readonly activeIndex: number;
  readonly loading: boolean;
  readonly open: boolean;
  setActiveIndex: (index: number) => void;
  accept: (item: TItem) => void;
  dismiss: () => void;
  reset: () => void;
  handleKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => boolean;
}

function autocompleteNavIndex(key: string, currentIndex: number, length: number): number | null {
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  if (key === 'ArrowDown') return (currentIndex + 1) % length;
  if (key === 'ArrowUp') return (currentIndex - 1 + length) % length;
  return null;
}

function isAutocompleteAcceptKey(key: string, shiftKey: boolean): boolean {
  return key === 'Tab' || (key === 'Enter' && !shiftKey);
}

export function useProviderAutocomplete<TItem>(
  provider: CompletionProvider<TItem>,
  options: {
    readonly text: string;
    readonly cursorPos: number;
    readonly disabled?: boolean;
    readonly hideWhenEmpty?: boolean;
    readonly onApply: (text: string, caret: number) => void;
  },
): ActiveAutocomplete<TItem> {
  const { text, cursorPos, disabled = false, hideWhenEmpty = false, onApply } = options;
  const [dismissed, setDismissed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [items, setItems] = useState<readonly TItem[]>([]);
  const [loading, setLoading] = useState(false);
  const reqSeqRef = useRef(0);

  const match = useMemo(() => {
    if (disabled) return null;
    return provider.match(text, cursorPos);
  }, [cursorPos, disabled, provider, text]);

  const query = match?.query ?? '';
  const matchActive = match !== null && !dismissed;

  useEffect(() => {
    if (!matchActive || match === null) {
      setLoading(false);
      return;
    }

    const reqSeq = ++reqSeqRef.current;
    const debounceMs = query === '' ? 0 : (provider.debounceMs ?? 0);

    const execute = (): void => {
      try {
        const result = provider.loadItems(match);
        if (result instanceof Promise) {
          setLoading(true);
          void result
            .then((resolved) => {
              if (reqSeqRef.current !== reqSeq) return;
              setItems(resolved);
              setActiveIndex(0);
            })
            .catch(() => {
              if (reqSeqRef.current !== reqSeq) return;
              setItems([]);
            })
            .finally(() => {
              if (reqSeqRef.current === reqSeq) setLoading(false);
            });
        } else {
          if (reqSeqRef.current !== reqSeq) return;
          setItems(result);
          setActiveIndex(0);
          setLoading(false);
        }
      } catch {
        if (reqSeqRef.current === reqSeq) {
          setItems([]);
          setLoading(false);
        }
      }
    };

    if (debounceMs <= 0) {
      execute();
      return;
    }

    setLoading(true);
    const timer = setTimeout(execute, debounceMs);
    return () => clearTimeout(timer);
  }, [match, matchActive, provider, query]);

  const open = matchActive && (!hideWhenEmpty || items.length > 0);

  const accept = useCallback(
    (item: TItem): void => {
      if (match === null) return;
      const applied = provider.apply(item, match, text);
      // Providers that must register side state on accept (session chips)
      // hook here so click and Enter/Tab take the same path.
      provider.onAccept?.(item, match);
      setActiveIndex(0);
      setDismissed(true);
      onApply(applied.text, applied.caret);
    },
    [match, onApply, provider, text],
  );

  const dismiss = useCallback((): void => {
    setDismissed(true);
  }, []);

  const reset = useCallback((): void => {
    setActiveIndex(0);
    setDismissed(false);
  }, []);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>): boolean => {
      if (!open || event.nativeEvent.isComposing) return false;
      if (items.length > 0) {
        const nextIndex = autocompleteNavIndex(event.key, activeIndex, items.length);
        if (nextIndex !== null) {
          event.preventDefault();
          setActiveIndex(nextIndex);
          return true;
        }
        if (isAutocompleteAcceptKey(event.key, event.shiftKey)) {
          const picked = items[activeIndex];
          if (
            picked !== undefined &&
            (provider.shouldAcceptTabOrEnter === undefined || provider.shouldAcceptTabOrEnter(picked, text))
          ) {
            event.preventDefault();
            accept(picked);
            return true;
          }
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setDismissed(true);
        return true;
      }
      return false;
    },
    [accept, activeIndex, items, open, provider, text],
  );

  return {
    provider,
    match: match ?? { start: 0, end: 0, query: '' },
    items,
    activeIndex,
    loading,
    open,
    setActiveIndex,
    accept,
    dismiss,
    reset,
    handleKeyDown,
  };
}
