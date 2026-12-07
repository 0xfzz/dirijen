import {
  buildPromptReference,
  languageFromPath,
  MENTION_OWN_ATTRIBUTE,
  type MentionLineRange,
  mentionRange,
} from '@dirijen/web-sdk';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
} from '@dirijen/web-sdk/ui';
import { copyToClipboard } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowDown,
  ArrowUp,
  BracketsCurly,
  CaretDown,
  Check,
  Copy,
  Lightning,
  MagnifyingGlass,
  SlidersHorizontal,
  TextAlignLeft,
  X,
} from '@phosphor-icons/react';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { clampFloatingAnchor, type FloatingAnchor } from '@/lib/mention-anchor.ts';
import { useEscapeDismiss } from '@/lib/use-selection-mention.ts';
import { tokenizeCodeLine } from '@/transcript/code-highlight.tsx';
import {
  analyzeCodeText,
  clampMentionSnippet,
  computeVirtualWindow,
  FALLBACK_VIEWPORT_HEIGHT_PX,
  findMatchingLines,
  isJsonFilename,
  LINE_HEIGHT_PX,
  MAX_DISPLAY_LINE_CHARS,
  scrollTopForLine,
  sliceLineForDisplay,
  splitTextLines,
  tryFormatJson,
  WRAPPED_WINDOW_CHUNK,
} from './code-preview-perf.ts';
import { FloatingMentionPill } from './floating-mention-pill.tsx';
import { useZoomScale, ZoomToolbarControls } from './previewers/zoom.tsx';

interface CodePreviewProps {
  text: string;
  filename: string;
  mentionLabel: string;
  truncated?: boolean | undefined;
}

function gutterWidthClass(lineCount: number): string {
  if (lineCount >= 100_000) return 'w-16';
  if (lineCount >= 10_000) return 'w-14';
  if (lineCount >= 1_000) return 'w-12';
  return 'w-11';
}

function lineNumberFromNode(node: Node | null): number | null {
  let el: Element | null = node instanceof Element ? node : (node?.parentElement ?? null);
  while (el !== null) {
    const raw = el.getAttribute('data-line-number');
    if (raw !== null) {
      const parsed = Number(raw);
      return Number.isFinite(parsed) && parsed >= 1 ? parsed : null;
    }
    el = el.parentElement;
  }
  return null;
}

function rangeLines(container: HTMLElement, range: Range): MentionLineRange | null {
  const directStart = lineNumberFromNode(range.startContainer);
  const directEnd = lineNumberFromNode(range.endContainer);
  if (directStart !== null && directEnd !== null) {
    return mentionRange(directStart, directEnd);
  }
  let minLine = Number.POSITIVE_INFINITY;
  let maxLine = 0;
  for (const row of container.querySelectorAll<HTMLElement>('[data-line-number]')) {
    if (!range.intersectsNode(row)) continue;
    const n = Number(row.getAttribute('data-line-number'));
    if (!Number.isFinite(n) || n < 1) continue;
    if (n < minLine) minLine = n;
    if (n > maxLine) maxLine = n;
  }
  return maxLine > 0 ? mentionRange(minLine, maxLine) : null;
}

function anchorFromRect(rect: DOMRect): FloatingAnchor {
  return clampFloatingAnchor(rect, { maxWidth: 280, height: 48 });
}

/**
 * Interactive line-numbered syntax-highlighted code viewer.
 *
 * Users can select lines in two natural ways:
 *   1. Click / Shift+click / drag on line numbers in the gutter.
 *   2. Highlight text directly across code lines with the mouse.
 * Both produce a floating pill to Mention `path:start-end` with the exact snippet.
 */
export function CodePreview({ text, filename, mentionLabel, truncated = false }: CodePreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const zoom = useZoomScale({
    containerRef,
    minScale: 0.75,
    maxScale: 2.0,
    step: 0.25,
  });
  const lineHeightPx = Math.max(14, Math.round(LINE_HEIGHT_PX * zoom.scale));
  const codeFontSizePx = Math.max(9, Math.round(12 * zoom.scale));
  const canOfferJsonFormat = useMemo(() => isJsonFilename(filename), [filename]);
  const [jsonFormattedText, setJsonFormattedText] = useState<string | null>(null);
  const [jsonFormatError, setJsonFormatError] = useState<string | null>(null);

  const activeText = jsonFormattedText ?? text;
  const lines = useMemo(() => splitTextLines(activeText), [activeText]);
  const stats = useMemo(() => analyzeCodeText(activeText, lines), [activeText, lines]);
  const language = useMemo(() => languageFromPath(filename), [filename]);

  const [wrap, setWrap] = useState<boolean>(() => stats.defaultWrap);
  const [wrappedOffset, setWrappedOffset] = useState(0);
  const [expandedLongLines, setExpandedLongLines] = useState<ReadonlySet<number>>(() => new Set());
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const deferredFindQuery = useDeferredValue(findQuery);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [copiedFile, setCopiedFile] = useState(false);

  const [scrollMetrics, setScrollMetrics] = useState<{ scrollTop: number; viewportHeight: number }>({
    scrollTop: 0,
    viewportHeight: FALLBACK_VIEWPORT_HEIGHT_PX,
  });

  const useVirtual = !wrap && stats.isLargeLines;
  const useWrappedChunk = wrap && stats.isLargeLines && lines.length > WRAPPED_WINDOW_CHUNK;

  const virtualWindow = useMemo(
    () =>
      useVirtual
        ? computeVirtualWindow({
            totalLines: lines.length,
            scrollTop: scrollMetrics.scrollTop,
            viewportHeight: scrollMetrics.viewportHeight,
            lineHeight: lineHeightPx,
          })
        : null,
    [lineHeightPx, lines.length, scrollMetrics.scrollTop, scrollMetrics.viewportHeight, useVirtual],
  );
  const virtualWindowRef = useRef(virtualWindow);
  virtualWindowRef.current = virtualWindow;

  // Track viewport size for accurate virtual scrolling
  useEffect(() => {
    const scroller = containerRef.current;
    if (scroller === null || !useVirtual) return;

    const updateHeight = (): void => {
      const rawHeight = scroller.clientHeight || FALLBACK_VIEWPORT_HEIGHT_PX;
      const cappedHeight = Math.min(
        rawHeight,
        (typeof window !== 'undefined' ? window.innerHeight : rawHeight) || rawHeight,
      );
      const nextHeight = Math.max(LINE_HEIGHT_PX, cappedHeight);
      setScrollMetrics((prev) =>
        Math.abs(nextHeight - prev.viewportHeight) >= LINE_HEIGHT_PX / 2
          ? { scrollTop: scroller.scrollTop, viewportHeight: nextHeight }
          : prev,
      );
    };
    updateHeight();

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateHeight);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [useVirtual]);

  // Line selection via gutter click/drag OR text highlight
  const [selectedRange, setSelectedRange] = useState<MentionLineRange | null>(null);
  const [selectedTextOverride, setSelectedTextOverride] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<FloatingAnchor | null>(null);
  const gutterDragAnchor = useRef<number | null>(null);
  const pointerSelectedOnDownRef = useRef(false);
  const findInputRef = useRef<HTMLInputElement>(null);
  const pendingFocusFindRef = useRef(false);

  const matchResult = useMemo(() => findMatchingLines(lines, deferredFindQuery), [deferredFindQuery, lines]);
  const matchLineNumbers = matchResult.lineNumbers;
  const matchLineSet = useMemo(() => new Set(matchLineNumbers), [matchLineNumbers]);
  const safeMatchIdx =
    matchLineNumbers.length === 0 ? 0 : Math.min(activeMatchIdx, matchLineNumbers.length - 1);
  const activeMatchLine = matchLineNumbers[safeMatchIdx] ?? null;

  useEffect(() => {
    if (activeMatchLine === null) return;
    const scroller = containerRef.current;
    if (scroller === null) return;

    if (useVirtual) {
      const viewportHeight = Math.min(
        scroller.clientHeight || FALLBACK_VIEWPORT_HEIGHT_PX,
        (typeof window !== 'undefined' ? window.innerHeight : FALLBACK_VIEWPORT_HEIGHT_PX) ||
          FALLBACK_VIEWPORT_HEIGHT_PX,
      );
      const targetTop = scrollTopForLine(activeMatchLine, {
        totalLines: lines.length,
        viewportHeight,
        lineHeight: lineHeightPx,
      });
      scroller.scrollTop = targetTop;
      setScrollMetrics({ scrollTop: targetTop, viewportHeight });
      return;
    }

    if (useWrappedChunk) {
      const targetChunk = Math.floor((activeMatchLine - 1) / WRAPPED_WINDOW_CHUNK) * WRAPPED_WINDOW_CHUNK;
      setWrappedOffset(targetChunk);
      requestAnimationFrame(() => {
        const row = containerRef.current?.querySelector<HTMLElement>(
          `[data-line-number="${activeMatchLine}"]`,
        );
        row?.scrollIntoView({ block: 'center', behavior: 'auto' });
      });
      return;
    }

    const row = scroller.querySelector<HTMLElement>(`[data-line-number="${activeMatchLine}"]`);
    row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [activeMatchLine, lineHeightPx, lines.length, useVirtual, useWrappedChunk]);

  const clearSelection = useCallback((): void => {
    setSelectedRange(null);
    setSelectedTextOverride(null);
    setAnchor(null);
    gutterDragAnchor.current = null;
  }, []);

  // End gutter drag on window pointerup
  useEffect(() => {
    const onUp = (): void => {
      gutterDragAnchor.current = null;
    };
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, []);

  // Listen for native text selection inside this code view (plus touch handle release)
  useEffect(() => {
    let frame = 0;
    const onSelectionChange = (): void => {
      if (gutterDragAnchor.current !== null) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const container = containerRef.current;
        const sel = document.getSelection();
        if (container === null || sel === null || sel.isCollapsed || sel.rangeCount === 0) return;
        const range = sel.getRangeAt(0);
        if (!container.contains(range.commonAncestorContainer)) return;
        const selectedStr = range.toString();
        if (selectedStr.trim() === '') return;

        const normalized = rangeLines(container, range);
        if (normalized === null) return;

        const rect = range.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return;
        setSelectedRange(normalized);
        setSelectedTextOverride(selectedStr);
        setAnchor(anchorFromRect(rect));
      });
    };
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('pointerup', onSelectionChange);
    document.addEventListener('pointercancel', onSelectionChange);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('pointerup', onSelectionChange);
      document.removeEventListener('pointercancel', onSelectionChange);
    };
  }, []);

  // Keep pill anchored on scroll while selection stays in view; dismiss on Esc
  useEscapeDismiss(selectedRange !== null, clearSelection);
  useEffect(() => {
    if (selectedRange === null) return;
    const remeasure = (): void => {
      const scroller = containerRef.current;
      if (scroller === null) return;
      const scrollerRect = scroller.getBoundingClientRect();
      let rect: DOMRect | null = null;
      const sel = document.getSelection();
      if (sel !== null && !sel.isCollapsed && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        if (scroller.contains(range.commonAncestorContainer)) {
          const r = range.getBoundingClientRect();
          if (r.width > 0 || r.height > 0) rect = r;
        }
      }
      if (rect === null) {
        const row = scroller.querySelector<HTMLElement>(`[data-line-number="${selectedRange.end}"]`);
        if (row !== null) rect = row.getBoundingClientRect();
      }
      if (rect === null || rect.bottom < scrollerRect.top || rect.top > scrollerRect.bottom) {
        setAnchor(null);
        return;
      }
      const clampedRect = new DOMRect(
        rect.left,
        Math.max(rect.top, scrollerRect.top),
        rect.width,
        Math.max(0, Math.min(rect.bottom, scrollerRect.bottom) - Math.max(rect.top, scrollerRect.top)),
      );
      setAnchor(anchorFromRect(clampedRect));
    };
    const scroller = containerRef.current;
    scroller?.addEventListener('scroll', remeasure, { passive: true });
    window.addEventListener('resize', remeasure);
    return () => {
      scroller?.removeEventListener('scroll', remeasure);
      window.removeEventListener('resize', remeasure);
    };
  }, [selectedRange]);

  const mentionReference = useMemo(() => {
    if (selectedRange === null) return null;
    const rawSnippet =
      selectedTextOverride !== null
        ? selectedTextOverride
        : lines.slice(selectedRange.start - 1, selectedRange.end).join('\n');
    return buildPromptReference({
      kind: 'selection',
      label: mentionLabel,
      range: selectedRange,
      text: clampMentionSnippet(rawSnippet),
    });
  }, [lines, mentionLabel, selectedRange, selectedTextOverride]);

  const selectGutterLine = (lineNum: number, shiftKey: boolean, target: HTMLElement): void => {
    document.getSelection()?.removeAllRanges();
    setSelectedTextOverride(null);
    if (shiftKey && selectedRange !== null) {
      const next = mentionRange(selectedRange.start, lineNum);
      if (next) {
        setSelectedRange(next);
        setAnchor(anchorFromRect(target.getBoundingClientRect()));
      }
      return;
    }
    gutterDragAnchor.current = lineNum;
    setSelectedRange({ start: lineNum, end: lineNum });
    setAnchor(anchorFromRect(target.getBoundingClientRect()));
  };

  const extendGutterDrag = (lineNum: number, buttons: number, target: HTMLElement): void => {
    if (gutterDragAnchor.current === null || buttons !== 1) return;
    const next = mentionRange(gutterDragAnchor.current, lineNum);
    if (next) {
      setSelectedRange(next);
      setAnchor(anchorFromRect(target.getBoundingClientRect()));
    }
  };

  const toggleExpandLongLine = (lineNum: number): void => {
    setExpandedLongLines((prev) => {
      const next = new Set(prev);
      if (next.has(lineNum)) next.delete(lineNum);
      else next.add(lineNum);
      return next;
    });
  };

  const toggleFormatJson = (): void => {
    if (jsonFormattedText !== null) {
      setJsonFormattedText(null);
      setJsonFormatError(null);
      setExpandedLongLines(new Set());
      setWrappedOffset(0);
      setScrollMetrics((prev) => ({ ...prev, scrollTop: 0 }));
      if (containerRef.current !== null) containerRef.current.scrollTop = 0;
      const rawStats = analyzeCodeText(text, splitTextLines(text));
      setWrap(rawStats.defaultWrap);
      return;
    }
    if (truncated) {
      setJsonFormatError('Cannot format a truncated JSON preview.');
      return;
    }
    const result = tryFormatJson(text);
    if (!result.ok) {
      setJsonFormatError(result.reason);
      return;
    }
    const formattedLines = splitTextLines(result.formatted);
    const formattedStats = analyzeCodeText(result.formatted, formattedLines);
    setJsonFormatError(null);
    setJsonFormattedText(result.formatted);
    setExpandedLongLines(new Set());
    setWrappedOffset(0);
    setScrollMetrics((prev) => ({ ...prev, scrollTop: 0 }));
    if (containerRef.current !== null) containerRef.current.scrollTop = 0;
    setWrap(formattedStats.defaultWrap);
  };

  const handleScroll = (): void => {
    if (!useVirtual) return;
    const scroller = containerRef.current;
    if (scroller === null) return;
    const viewportHeight = Math.min(
      scroller.clientHeight || FALLBACK_VIEWPORT_HEIGHT_PX,
      (typeof window !== 'undefined' ? window.innerHeight : FALLBACK_VIEWPORT_HEIGHT_PX) ||
        FALLBACK_VIEWPORT_HEIGHT_PX,
    );
    const nextWindow = computeVirtualWindow({
      totalLines: lines.length,
      scrollTop: scroller.scrollTop,
      viewportHeight,
      lineHeight: lineHeightPx,
    });
    const prev = virtualWindowRef.current;
    if (
      prev === null ||
      nextWindow.startIndex !== prev.startIndex ||
      nextWindow.endIndex !== prev.endIndex ||
      nextWindow.topSpacerPx !== prev.topSpacerPx ||
      nextWindow.bottomSpacerPx !== prev.bottomSpacerPx
    ) {
      setScrollMetrics({ scrollTop: scroller.scrollTop, viewportHeight });
    }
  };

  const copyFile = (): void => {
    void copyToClipboard(activeText).then((ok) => {
      if (!ok) return;
      setCopiedFile(true);
      setTimeout(() => setCopiedFile(false), 1500);
    });
  };

  const visibleStart =
    virtualWindow !== null ? virtualWindow.startIndex : useWrappedChunk ? wrappedOffset : 0;
  const visibleEnd =
    virtualWindow !== null
      ? virtualWindow.endIndex
      : useWrappedChunk
        ? Math.min(lines.length, wrappedOffset + WRAPPED_WINDOW_CHUNK)
        : lines.length;
  const visibleLines = useMemo(
    () => lines.slice(visibleStart, visibleEnd),
    [lines, visibleEnd, visibleStart],
  );
  const lineGutterClass = gutterWidthClass(lines.length);
  const showPerformanceNotice = stats.isLargeText || stats.hasLongLines || jsonFormattedText !== null;

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-code"
      {...{ [MENTION_OWN_ATTRIBUTE]: '' }}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/40 px-3 py-1.5">
        <div className="flex items-center gap-2 text-ui-2xs text-muted-foreground">
          <Badge variant="outline" size="sm" className="font-mono">
            {language}
          </Badge>
          <span className="tabular-nums">{lines.length.toLocaleString()} lines</span>
          <span className="hidden compact:inline text-subtle-foreground">
            {jsonFormattedText !== null
              ? '· Formatted JSON view'
              : '· Select lines or drag line numbers to mention'}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <ZoomToolbarControls zoom={zoom} />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant={findOpen || wrap || jsonFormattedText !== null ? 'secondary' : 'ghost'}
                size="xs"
                aria-label="Code options"
                data-ui="code-preview-options"
                className="shrink-0 gap-1 text-muted-foreground hover:text-foreground"
              >
                <SlidersHorizontal size={12} aria-hidden="true" />
                <span>Options</span>
                <CaretDown size={10} aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-48"
              onCloseAutoFocus={(event) => {
                if (pendingFocusFindRef.current) {
                  event.preventDefault();
                  pendingFocusFindRef.current = false;
                  requestAnimationFrame(() => findInputRef.current?.focus());
                }
              }}
            >
              <DropdownMenuItem
                data-ui="code-find-toggle"
                onSelect={() => {
                  setFindOpen((prev) => {
                    const next = !prev;
                    if (next) {
                      pendingFocusFindRef.current = true;
                    } else {
                      setFindQuery('');
                    }
                    return next;
                  });
                }}
              >
                <MagnifyingGlass size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="flex-1">Find in file</span>
                {findOpen ? <Check size={13} className="text-primary" aria-hidden="true" /> : null}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setWrap((prev) => !prev)}>
                <TextAlignLeft size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="flex-1">Wrap long lines</span>
                {wrap ? <Check size={13} className="text-primary" aria-hidden="true" /> : null}
              </DropdownMenuItem>
              {canOfferJsonFormat ? (
                <DropdownMenuItem
                  data-ui="code-json-format-toggle"
                  disabled={truncated && jsonFormattedText === null}
                  onSelect={toggleFormatJson}
                >
                  <BracketsCurly size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="flex-1">Format JSON</span>
                  {jsonFormattedText !== null ? (
                    <Check size={13} className="text-primary" aria-hidden="true" />
                  ) : null}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={copyFile}>
                {copiedFile ? (
                  <Check size={14} className="shrink-0 text-positive" aria-hidden="true" />
                ) : (
                  <Copy size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                )}
                <span>{copiedFile ? 'Copied file' : 'Copy contents'}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {showPerformanceNotice || jsonFormatError !== null ? (
        <div
          data-ui="code-large-file-banner"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/50 px-3 py-1 text-ui-2xs text-muted-foreground"
        >
          <div className="flex items-center gap-1.5">
            <Lightning size={12} className="shrink-0 text-warning" aria-hidden="true" />
            <span>
              {jsonFormatError !== null
                ? jsonFormatError
                : [
                    useVirtual ? 'Virtualized scrolling active' : null,
                    stats.hasLongLines
                      ? `Long lines trimmed at ${MAX_DISPLAY_LINE_CHARS.toLocaleString()} chars`
                      : null,
                    useWrappedChunk
                      ? `Showing wrapped lines ${(visibleStart + 1).toLocaleString()}–${visibleEnd.toLocaleString()} of ${lines.length.toLocaleString()}`
                      : null,
                    jsonFormattedText !== null ? 'Showing formatted JSON' : null,
                  ]
                    .filter((part) => part !== null)
                    .join(' · ')}
            </span>
          </div>
          {useWrappedChunk ? (
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={wrappedOffset === 0}
                onClick={() => setWrappedOffset((prev) => Math.max(0, prev - WRAPPED_WINDOW_CHUNK))}
                className="h-5 px-1.5 text-ui-2xs"
              >
                Prev {WRAPPED_WINDOW_CHUNK}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={visibleEnd >= lines.length}
                onClick={() =>
                  setWrappedOffset((prev) =>
                    Math.min(Math.max(0, lines.length - WRAPPED_WINDOW_CHUNK), prev + WRAPPED_WINDOW_CHUNK),
                  )
                }
                className="h-5 px-1.5 text-ui-2xs"
              >
                Next {WRAPPED_WINDOW_CHUNK}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {findOpen ? (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-border/70 bg-background/80 px-2.5 py-1.5">
          <Input
            ref={findInputRef}
            value={findQuery}
            onChange={(event) => {
              setFindQuery(event.target.value);
              setActiveMatchIdx(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && matchLineNumbers.length > 0) {
                event.preventDefault();
                setActiveMatchIdx((idx) =>
                  event.shiftKey
                    ? (idx - 1 + matchLineNumbers.length) % matchLineNumbers.length
                    : (idx + 1) % matchLineNumbers.length,
                );
              } else if (event.key === 'Escape') {
                setFindOpen(false);
                setFindQuery('');
              }
            }}
            placeholder="Find text in file…"
            aria-label="Find text in file"
            className="h-7 min-w-0 flex-1 compact:text-ui-xs touch-or-compact:h-8 touch-or-compact:text-base"
          />
          {findQuery.trim() === '' ? null : (
            <span className="shrink-0 text-right font-mono text-ui-2xs tabular-nums text-muted-foreground">
              {matchLineNumbers.length === 0
                ? '0 hits'
                : `${safeMatchIdx + 1}/${matchLineNumbers.length.toLocaleString()}${matchResult.capped ? '+' : ''}`}
            </span>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={matchLineNumbers.length === 0}
            aria-label="Previous match"
            className="size-7 shrink-0"
            onClick={() =>
              setActiveMatchIdx((idx) => (idx - 1 + matchLineNumbers.length) % matchLineNumbers.length)
            }
          >
            <ArrowUp size={12} aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={matchLineNumbers.length === 0}
            aria-label="Next match"
            className="size-7 shrink-0"
            onClick={() => setActiveMatchIdx((idx) => (idx + 1) % matchLineNumbers.length)}
          >
            <ArrowDown size={12} aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Close find"
            className="size-7 shrink-0"
            onClick={() => {
              setFindOpen(false);
              setFindQuery('');
            }}
          >
            <X size={12} aria-hidden="true" />
          </Button>
        </div>
      ) : null}

      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-auto font-mono text-ui-xs leading-5"
        style={
          zoom.scale !== 1 ? { fontSize: `${codeFontSizePx}px`, lineHeight: `${lineHeightPx}px` } : undefined
        }
        data-ui="code-preview-scroll"
      >
        <div
          className={cn('py-1.5', wrap ? 'w-full' : 'min-w-max')}
          style={
            virtualWindow !== null
              ? {
                  paddingTop: virtualWindow.topSpacerPx + 6,
                  paddingBottom: virtualWindow.bottomSpacerPx + 6,
                }
              : undefined
          }
        >
          {visibleLines.map((line, relIdx) => {
            const lineNum = visibleStart + relIdx + 1;
            const selected =
              selectedRange !== null && lineNum >= selectedRange.start && lineNum <= selectedRange.end;
            const isMatch = matchLineSet.has(lineNum);
            const isCurrentMatch = activeMatchLine === lineNum;
            const isExpanded = expandedLongLines.has(lineNum);
            const lineSlice = sliceLineForDisplay(line, isExpanded);
            return (
              <div
                key={lineNum}
                data-line-number={lineNum}
                data-selected={selected ? 'true' : undefined}
                style={!wrap && zoom.scale !== 1 ? { height: `${lineHeightPx}px` } : undefined}
                className={cn(
                  'group/line flex items-stretch px-2 transition-colors',
                  !wrap && zoom.scale === 1 ? 'h-5' : null,
                  selected
                    ? 'bg-info-soft'
                    : isCurrentMatch
                      ? 'bg-warning-soft'
                      : isMatch
                        ? 'bg-warning-soft/50'
                        : 'hover:bg-accent/35',
                )}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label={`Select line ${lineNum}`}
                  onPointerDown={(event) => {
                    if (event.button !== 0 || event.pointerType === 'touch') {
                      pointerSelectedOnDownRef.current = false;
                      return;
                    }
                    event.preventDefault();
                    pointerSelectedOnDownRef.current = true;
                    selectGutterLine(lineNum, event.shiftKey, event.currentTarget);
                  }}
                  onClick={(event) => {
                    if (pointerSelectedOnDownRef.current) {
                      pointerSelectedOnDownRef.current = false;
                      return;
                    }
                    selectGutterLine(lineNum, event.shiftKey, event.currentTarget);
                  }}
                  onPointerEnter={(event) => {
                    extendGutterDrag(lineNum, event.buttons, event.currentTarget);
                  }}
                  className={cn(
                    'h-auto min-h-0 shrink-0 justify-end rounded-none border-r border-border/35 px-2 py-0 font-mono text-ui-2xs leading-5 tabular-nums select-none hover:bg-accent/60',
                    lineGutterClass,
                    selected ? 'font-semibold text-info' : 'text-subtle-foreground',
                  )}
                >
                  {lineNum}
                </Button>
                <span
                  className={cn(
                    'min-w-0 flex-1 pl-3 pr-3 text-foreground',
                    zoom.scale === 1 ? 'leading-5' : null,
                    wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
                  )}
                >
                  {tokenizeCodeLine(lineSlice.displayText, language)}
                  {lineSlice.truncated ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      data-ui="expand-long-line"
                      onClick={() => toggleExpandLongLine(lineNum)}
                      className="ml-2 inline-flex h-4 px-1.5 py-0 align-middle font-mono text-ui-2xs leading-none text-muted-foreground"
                    >
                      {`+${lineSlice.hiddenChars.toLocaleString()} chars · Show full line`}
                    </Button>
                  ) : null}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <FloatingMentionPill
        reference={mentionReference}
        anchor={anchor}
        onClear={clearSelection}
        containerDataUi="code-mention-pill"
        clearAriaLabel="Clear line selection"
      />
    </div>
  );
}
