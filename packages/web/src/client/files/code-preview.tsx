import { languageFromPath, MENTION_OWN_ATTRIBUTE } from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  BracketsCurly,
  CaretDown,
  Check,
  Copy,
  Lightning,
  MagnifyingGlass,
  SlidersHorizontal,
  TextAlignLeft,
} from '@phosphor-icons/react';
import { type CSSProperties, useMemo, useRef, useState } from 'react';
import { useCopyFeedback } from '@/lib/use-copy-feedback.ts';
import { tokenizeCodeLine } from '@/transcript/code-highlight.tsx';
import {
  analyzeCodeText,
  isJsonFilename,
  LINE_HEIGHT_PX,
  MAX_DISPLAY_LINE_CHARS,
  sliceLineForDisplay,
  splitTextLines,
  tryFormatJson,
  WRAPPED_WINDOW_CHUNK,
} from './code-preview-perf.ts';
import { useZoomScale, ZoomToolbarControls } from './previewers/zoom.tsx';
import { SelectionMentionBar } from './selection-mention-bar.tsx';
import { SelectionMentionPill } from './selection-mention-pill.tsx';
import { CodeFindBar, useCodeFind } from './use-code-find.tsx';
import { useCodeLineSelection } from './use-code-line-selection.ts';
import { useVirtualCodeWindow } from './use-virtual-code-window.ts';

interface CodePreviewProps {
  text: string;
  filename: string;
  mentionLabel: string;
  truncated?: boolean | undefined;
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
  const compact = useCompactViewport();
  const containerRef = useRef<HTMLDivElement>(null);
  const pointerSelectedOnDownRef = useRef(false);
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
  const [expandedLongLines, setExpandedLongLines] = useState<ReadonlySet<number>>(() => new Set());
  const { copied: copiedFile, copy: copyText } = useCopyFeedback();

  const useVirtual = !wrap && stats.isLargeLines;
  const useWrappedChunk = wrap && stats.isLargeLines && lines.length > WRAPPED_WINDOW_CHUNK;

  const {
    virtualWindow,
    wrappedOffset,
    setWrappedOffset,
    visibleStart,
    visibleEnd,
    handleScroll,
    scrollToLine,
    resetScroll,
  } = useVirtualCodeWindow({
    containerRef,
    lineCount: lines.length,
    lineHeightPx,
    useVirtual,
    useWrappedChunk,
  });

  const find = useCodeFind({ lines, scrollToLine });
  const selection = useCodeLineSelection({ containerRef, lines, mentionLabel });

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
      resetScroll();
      setWrap(analyzeCodeText(text, splitTextLines(text)).defaultWrap);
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
    setJsonFormatError(null);
    setJsonFormattedText(result.formatted);
    setExpandedLongLines(new Set());
    resetScroll();
    setWrap(analyzeCodeText(result.formatted, formattedLines).defaultWrap);
  };

  const copyFile = (): void => copyText(activeText);

  const visibleLines = useMemo(
    () => lines.slice(visibleStart, visibleEnd),
    [lines, visibleEnd, visibleStart],
  );
  const showPerformanceNotice = stats.isLargeText || stats.hasLongLines || jsonFormattedText !== null;
  // Zoom metrics and virtual-window spacers travel as custom properties, so rows need no inline style.
  // `--ui-leading-code` is the token `type-code` reads for line-height, so zoom rebinds it for the subtree.
  const zoomed = zoom.scale !== 1;
  const codeMetricVars = {
    '--code-pad-top': `${(virtualWindow?.topSpacerPx ?? 0) + 6}px`,
    '--code-pad-bottom': `${(virtualWindow?.bottomSpacerPx ?? 0) + 6}px`,
    ...(zoomed
      ? {
          '--code-font-size': `${codeFontSizePx}px`,
          '--code-line-height': `${lineHeightPx}px`,
          '--ui-leading-code': `${lineHeightPx}px`,
        }
      : {}),
  } as CSSProperties;
  const rowHeightClass = wrap ? null : zoomed ? 'h-(--code-line-height)' : 'h-5';

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-code"
      {...{ [MENTION_OWN_ATTRIBUTE]: '' }}
    >
      {compact ? (
        <div
          data-ui="code-mobile-toolbar"
          className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-2 py-1.5"
        >
          <Button
            type="button"
            variant={wrap ? 'secondary' : 'outline'}
            size="xs"
            aria-pressed={wrap}
            onClick={() => setWrap((prev) => !prev)}
            className="h-8 gap-1.5 px-2.5"
          >
            <TextAlignLeft size={13} aria-hidden="true" />
            <span>Wrap</span>
          </Button>
          <Button
            type="button"
            variant={find.findOpen ? 'secondary' : 'outline'}
            size="xs"
            aria-pressed={find.findOpen}
            data-ui="code-find-toggle"
            onClick={find.toggleFind}
            className="h-8 gap-1.5 px-2.5"
          >
            <MagnifyingGlass size={13} aria-hidden="true" />
            <span>Find</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={copyFile}
            className="ml-auto h-8 gap-1.5 px-2.5"
          >
            {copiedFile ? (
              <Check size={13} className="text-positive" aria-hidden="true" />
            ) : (
              <Copy size={13} aria-hidden="true" />
            )}
            <span>{copiedFile ? 'Copied' : 'Copy'}</span>
          </Button>
        </div>
      ) : (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-1.5">
          <div className="flex items-center gap-2 text-ui-xs text-muted-foreground">
            <Badge variant="outline" size="sm" mono>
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
                  variant={find.findOpen || wrap || jsonFormattedText !== null ? 'secondary' : 'ghost'}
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
                onCloseAutoFocus={find.handleMenuCloseAutoFocus}
              >
                <DropdownMenuItem data-ui="code-find-toggle" onSelect={find.toggleFind}>
                  <MagnifyingGlass size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="flex-1">Find in file</span>
                  {find.findOpen ? <Check size={13} className="text-primary" aria-hidden="true" /> : null}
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
      )}

      {showPerformanceNotice || jsonFormatError !== null ? (
        <div
          data-ui="code-large-file-banner"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/50 px-3 py-1 text-ui-xs text-muted-foreground"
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
                className="h-5 px-1.5 text-ui-xs touch-or-compact:h-9 touch-or-compact:px-2.5"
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
                className="h-5 px-1.5 text-ui-xs touch-or-compact:h-9 touch-or-compact:px-2.5"
              >
                Next {WRAPPED_WINDOW_CHUNK}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {find.findOpen ? (
        <CodeFindBar
          inputRef={find.findInputRef}
          query={find.findQuery}
          matchCount={find.matchLineNumbers.length}
          matchCapped={find.matchCapped}
          safeMatchIdx={find.safeMatchIdx}
          onQueryChange={find.setFindQuery}
          onStepMatch={find.stepMatch}
          onClose={find.closeFind}
        />
      ) : null}

      <div
        ref={zoom.attachContainer}
        onScroll={handleScroll}
        data-no-swipe="true"
        className={cn(
          'min-h-0 flex-1 overflow-auto overscroll-x-contain type-code',
          zoomed && 'text-(length:--code-font-size)',
        )}
        style={codeMetricVars}
        data-ui="code-preview-scroll"
      >
        <div className={cn('pt-(--code-pad-top) pb-(--code-pad-bottom)', wrap ? 'w-full' : 'min-w-max')}>
          {visibleLines.map((line, relIdx) => {
            const lineNum = visibleStart + relIdx + 1;
            const selected =
              selection.selectedRange !== null &&
              lineNum >= selection.selectedRange.start &&
              lineNum <= selection.selectedRange.end;
            const isMatch = find.matchLineSet.has(lineNum);
            const isCurrentMatch = find.activeMatchLine === lineNum;
            const isExpanded = expandedLongLines.has(lineNum);
            const lineSlice = sliceLineForDisplay(line, isExpanded);
            return (
              <div
                key={lineNum}
                data-line-number={lineNum}
                data-selected={selected ? 'true' : undefined}
                className={cn(
                  'group/line flex items-stretch px-2 transition-colors',
                  rowHeightClass,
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
                  data-selected={selected ? 'true' : undefined}
                  onPointerDown={(event) => {
                    if (event.button !== 0 || event.pointerType === 'touch') {
                      pointerSelectedOnDownRef.current = false;
                      return;
                    }
                    event.preventDefault();
                    pointerSelectedOnDownRef.current = true;
                    selection.selectGutterLine(lineNum, event.shiftKey, event.currentTarget);
                  }}
                  onClick={(event) => {
                    if (pointerSelectedOnDownRef.current) {
                      pointerSelectedOnDownRef.current = false;
                      return;
                    }
                    selection.selectGutterLine(lineNum, event.shiftKey, event.currentTarget);
                  }}
                  onPointerEnter={(event) => {
                    selection.extendGutterDrag(lineNum, event.buttons, event.currentTarget);
                  }}
                  className={cn(
                    `sticky left-0 z-10 h-auto min-h-0 shrink-0 justify-end rounded-none border-r px-2 py-0 type-code tabular-nums select-none coarse:before:-inset-y-0 coarse:before:inset-x-0`,
                    lines.length >= 100_000
                      ? 'w-16'
                      : lines.length >= 10_000
                        ? 'w-14'
                        : lines.length >= 1_000
                          ? 'w-12'
                          : 'w-11',
                    selected
                      ? 'border-info-border bg-info-soft font-semibold text-info hover:bg-info-soft'
                      : 'border-border-subtle bg-code text-subtle-foreground hover:bg-accent/60',
                  )}
                >
                  {lineNum}
                </Button>
                <span
                  className={cn(
                    'min-w-0 flex-1 pl-3 pr-3 text-foreground',
                    zoom.scale === 1 ? `type-code` : null,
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
                      className="ml-2 inline-flex h-4 px-1.5 py-0 align-middle type-identifier text-muted-foreground touch-or-compact:h-8 touch-or-compact:px-2.5"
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

      {compact ? (
        <SelectionMentionBar
          reference={selection.mentionReference}
          selectedText={selection.selectedText}
          rangeExtending={selection.rangeExtending}
          onToggleRangeExtend={selection.toggleRangeExtend}
          onClear={selection.clearSelection}
          containerDataUi="code-mention-pill"
        />
      ) : (
        <SelectionMentionPill
          reference={selection.mentionReference}
          anchor={selection.anchor}
          portalTarget={containerRef.current}
          onClear={selection.clearSelection}
          containerDataUi="code-mention-pill"
          clearAriaLabel="Clear line selection"
        />
      )}
    </div>
  );
}
