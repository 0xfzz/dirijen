import { matchesKeybinding } from '@dirijen/web-sdk/client';
import { defineSurface, IconButton, Input } from '@dirijen/web-sdk/ui';
import { ArrowDown, ArrowUp, X } from '@phosphor-icons/react';
import { type RefObject, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { scheduleFrame } from '../thread/frame-port.ts';
import { createKeyboardPort, type KeyboardPort } from '../thread/keyboard-port.ts';
import { type FindLinesResult, findMatchingLines, findMatchingLinesChunked } from './code-preview-perf.ts';

/** Above this many lines the find scan runs chunked (yielding) instead of sync. */
const CHUNKED_FIND_MIN_LINES = 5_000;
const EMPTY_FIND_RESULT: FindLinesResult = { lineNumbers: [], capped: false };

export function isFindShortcut(event: Parameters<typeof matchesKeybinding>[0]): boolean {
  return matchesKeybinding(event, 'mod+f');
}

/** Bind the shared mod+f chord to an injected keyboard port. */
export function bindCodeFindShortcut(keyboard: KeyboardPort, onOpen: () => void): () => void {
  return keyboard.bindKeydown((event) => {
    if (!isFindShortcut(event)) return;
    event.preventDefault();
    onOpen();
  });
}

/**
 * In-file find state, deferred match computation, and scroll-to-match synchronization.
 */
export function useCodeFind({
  lines,
  scrollToLine,
  keyboard,
}: {
  lines: readonly string[];
  scrollToLine: (lineNum: number) => void;
  keyboard?: KeyboardPort | undefined;
}) {
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const deferredFindQuery = useDeferredValue(findQuery);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const findInputRef = useRef<HTMLInputElement>(null);
  const pendingFocusFindRef = useRef(false);

  const syncResult = useMemo(
    () => (lines.length <= CHUNKED_FIND_MIN_LINES ? findMatchingLines(lines, deferredFindQuery) : null),
    [deferredFindQuery, lines],
  );
  const [chunkedResult, setChunkedResult] = useState<FindLinesResult>(EMPTY_FIND_RESULT);
  useEffect(() => {
    if (lines.length <= CHUNKED_FIND_MIN_LINES) return;
    const controller = new AbortController();
    void findMatchingLinesChunked(lines, deferredFindQuery, { signal: controller.signal }).then((result) => {
      if (result !== null && !controller.signal.aborted) setChunkedResult(result);
    });
    return () => controller.abort();
  }, [deferredFindQuery, lines]);
  const matchResult = syncResult ?? chunkedResult;
  const matchLineNumbers = matchResult.lineNumbers;
  const matchLineSet = useMemo(() => new Set(matchLineNumbers), [matchLineNumbers]);
  const safeMatchIdx =
    matchLineNumbers.length === 0 ? 0 : Math.min(activeMatchIdx, matchLineNumbers.length - 1);
  const activeMatchLine = matchLineNumbers[safeMatchIdx] ?? null;

  useEffect(() => {
    if (findOpen) {
      pendingFocusFindRef.current = false;
      scheduleFrame(() => findInputRef.current?.focus());
    }
  }, [findOpen]);

  useEffect(() => {
    if (activeMatchLine === null) return;
    scrollToLine(activeMatchLine);
  }, [activeMatchLine, scrollToLine]);

  useEffect(() => {
    const keyboardPort = keyboard ?? createKeyboardPort();
    return keyboardPort.bindKeydown((event) => {
      if (!isFindShortcut(event)) return;
      event.preventDefault();
      setFindOpen(true);
      pendingFocusFindRef.current = true;
      scheduleFrame(() => findInputRef.current?.focus());
    });
  }, [keyboard]);

  const toggleFind = useCallback((): void => {
    setFindOpen((prev) => {
      const next = !prev;
      if (next) {
        pendingFocusFindRef.current = true;
      } else {
        setFindQuery('');
      }
      return next;
    });
  }, []);

  const closeFind = useCallback((): void => {
    setFindOpen(false);
    setFindQuery('');
  }, []);

  const stepMatch = useCallback(
    (delta: 1 | -1): void => {
      if (matchLineNumbers.length === 0) return;
      setActiveMatchIdx((idx) => (idx + delta + matchLineNumbers.length) % matchLineNumbers.length);
    },
    [matchLineNumbers.length],
  );

  const handleMenuCloseAutoFocus = useCallback((event: Event): void => {
    if (!pendingFocusFindRef.current) return;
    event.preventDefault();
    pendingFocusFindRef.current = false;
    scheduleFrame(() => findInputRef.current?.focus());
  }, []);

  return {
    findOpen,
    findQuery,
    setFindQuery: (next: string) => {
      setFindQuery(next);
      setActiveMatchIdx(0);
    },
    findInputRef,
    matchLineNumbers,
    matchLineSet,
    matchCapped: matchResult.capped,
    safeMatchIdx,
    activeMatchLine,
    toggleFind,
    closeFind,
    stepMatch,
    handleMenuCloseAutoFocus,
  };
}

export const CodeFindBar = defineSurface('files.findBar', CodeFindBarView);

function CodeFindBarView({
  inputRef,
  query,
  matchCount,
  matchCapped,
  safeMatchIdx,
  onQueryChange,
  onStepMatch,
  onClose,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  matchCount: number;
  matchCapped: boolean;
  safeMatchIdx: number;
  onQueryChange: (next: string) => void;
  onStepMatch: (delta: 1 | -1) => void;
  onClose: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1.5 border-b border-border bg-background/80 px-2.5 py-1.5">
      <Input
        ref={inputRef}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && matchCount > 0) {
            event.preventDefault();
            onStepMatch(event.shiftKey ? -1 : 1);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
        placeholder="Find text in file…"
        aria-label="Find text in file"
        className="h-7 min-w-0 flex-1 text-ui-xs touch-or-compact:h-9 touch-or-compact:text-ui-xl"
      />
      {query.trim() === '' ? null : (
        <span
          role="status"
          aria-live="polite"
          className="shrink-0 text-right text-ui-xs tabular-nums text-muted-foreground"
        >
          {matchCount === 0
            ? '0 hits'
            : `${safeMatchIdx + 1}/${matchCount.toLocaleString()}${matchCapped ? '+' : ''}`}
        </span>
      )}
      <IconButton
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={matchCount === 0}
        label="Previous match"
        className="size-7 shrink-0 touch-or-compact:size-10"
        onClick={() => onStepMatch(-1)}
      >
        <ArrowUp size={12} aria-hidden="true" />
      </IconButton>
      <IconButton
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={matchCount === 0}
        label="Next match"
        className="size-7 shrink-0 touch-or-compact:size-10"
        onClick={() => onStepMatch(1)}
      >
        <ArrowDown size={12} aria-hidden="true" />
      </IconButton>
      <IconButton
        type="button"
        variant="ghost"
        size="icon-sm"
        label="Close find"
        className="size-7 shrink-0 touch-or-compact:size-10"
        onClick={onClose}
      >
        <X size={12} aria-hidden="true" />
      </IconButton>
    </div>
  );
}
