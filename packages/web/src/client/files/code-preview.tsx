import {
  ArrowDown,
  ArrowUp,
  CaretDown,
  Check,
  Copy,
  MagnifyingGlass,
  SlidersHorizontal,
  TextAlignLeft,
  X,
} from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx';
import { Input } from '@/components/ui/input.tsx';
import { copyToClipboard } from '@/lib/format.ts';
import { clampFloatingAnchor, type FloatingAnchor } from '@/lib/mention-anchor.ts';
import { useEscapeDismiss } from '@/lib/use-selection-mention.ts';
import { cn } from '@/lib/utils.ts';
import { tokenizeCodeLine } from '@/transcript/code-highlight.tsx';
import { languageFromPath } from '../../shared/file-kind.ts';
import {
  buildPromptReference,
  MENTION_OWN_ATTRIBUTE,
  type MentionLineRange,
  mentionRange,
} from '../../shared/prompt-reference.ts';
import { FloatingMentionPill } from './floating-mention-pill.tsx';

interface CodePreviewProps {
  text: string;
  filename: string;
  mentionLabel: string;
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
export function CodePreview({ text, filename, mentionLabel }: CodePreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => {
    const raw = text.replace(/\r\n?/g, '\n').split('\n');
    if (raw.length > 1 && raw[raw.length - 1] === '') raw.pop();
    return raw;
  }, [text]);
  const language = useMemo(() => languageFromPath(filename), [filename]);

  const [wrap, setWrap] = useState(true);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [copiedFile, setCopiedFile] = useState(false);

  // Line selection via gutter click/drag OR text highlight
  const [selectedRange, setSelectedRange] = useState<MentionLineRange | null>(null);
  const [selectedTextOverride, setSelectedTextOverride] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<FloatingAnchor | null>(null);
  const gutterDragAnchor = useRef<number | null>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const pendingFocusFindRef = useRef(false);

  const matchLineNumbers = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (q === '') return [] as number[];
    const hits: number[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      if ((lines[i] ?? '').toLowerCase().includes(q)) hits.push(i + 1);
    }
    return hits;
  }, [findQuery, lines]);

  const matchLineSet = useMemo(() => new Set(matchLineNumbers), [matchLineNumbers]);
  const activeMatchLine = matchLineNumbers[activeMatchIdx] ?? null;

  useEffect(() => {
    if (activeMatchLine === null) return;
    const row = containerRef.current?.querySelector<HTMLElement>(`[data-line-number="${activeMatchLine}"]`);
    row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [activeMatchLine]);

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

  // Listen for native text selection inside this code view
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

        const startLine = lineNumberFromNode(range.startContainer);
        const endLine = lineNumberFromNode(range.endContainer);
        if (startLine === null || endLine === null) return;
        const normalized = mentionRange(startLine, endLine);
        if (normalized === null) return;

        const rect = range.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return;
        setSelectedRange(normalized);
        setSelectedTextOverride(selectedStr);
        setAnchor(anchorFromRect(rect));
      });
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, []);

  // Dismiss floating pill on scroll or Esc
  useEscapeDismiss(selectedRange !== null, clearSelection);
  useEffect(() => {
    if (selectedRange === null) return;
    const onScroll = (): void => {
      setAnchor(null);
    };
    const scroller = containerRef.current;
    scroller?.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller?.removeEventListener('scroll', onScroll);
    };
  }, [selectedRange]);

  const mentionReference = useMemo(() => {
    if (selectedRange === null) return null;
    const snippet =
      selectedTextOverride !== null
        ? selectedTextOverride
        : lines.slice(selectedRange.start - 1, selectedRange.end).join('\n');
    return buildPromptReference({
      kind: 'selection',
      label: mentionLabel,
      range: selectedRange,
      text: snippet,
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

  const copyFile = (): void => {
    void copyToClipboard(text).then((ok) => {
      if (!ok) return;
      setCopiedFile(true);
      setTimeout(() => setCopiedFile(false), 1500);
    });
  };

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-code"
      {...{ [MENTION_OWN_ATTRIBUTE]: '' }}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/40 px-3 py-1.5">
        <div className="flex items-center gap-2 text-ui-2xs text-muted-foreground">
          <Badge variant="outline" size="sm" className="font-mono uppercase">
            {language}
          </Badge>
          <span className="tabular-nums">{lines.length} lines</span>
          <span className="hidden compact:inline text-subtle-foreground">
            · Select lines or drag line numbers to mention
          </span>
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant={findOpen || wrap ? 'secondary' : 'ghost'}
              size="xs"
              aria-label="Code options"
              data-ui="code-preview-options"
              className="shrink-0 gap-1 text-muted-foreground touch-or-compact:min-h-8 hover:text-foreground"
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
            className="h-7 min-w-0 flex-1 text-ui-xs"
          />
          {findQuery.trim() === '' ? null : (
            <span className="shrink-0 text-right font-mono text-ui-2xs tabular-nums text-muted-foreground">
              {matchLineNumbers.length === 0 ? '0 hits' : `${activeMatchIdx + 1}/${matchLineNumbers.length}`}
            </span>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={matchLineNumbers.length === 0}
            aria-label="Previous match"
            className="size-7 shrink-0 touch-or-compact:min-h-8 touch-or-compact:min-w-8"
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
            className="size-7 shrink-0 touch-or-compact:min-h-8 touch-or-compact:min-w-8"
            onClick={() => setActiveMatchIdx((idx) => (idx + 1) % matchLineNumbers.length)}
          >
            <ArrowDown size={12} aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Close find"
            className="size-7 shrink-0 touch-or-compact:min-h-8 touch-or-compact:min-w-8"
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
        className="min-h-0 flex-1 overflow-auto font-mono text-ui-xs leading-5"
        data-ui="code-preview-scroll"
      >
        <div className={cn('py-1.5', wrap ? 'w-full' : 'min-w-max')}>
          {lines.map((line, idx) => {
            const lineNum = idx + 1;
            const selected =
              selectedRange !== null && lineNum >= selectedRange.start && lineNum <= selectedRange.end;
            const isMatch = matchLineSet.has(lineNum);
            const isCurrentMatch = activeMatchLine === lineNum;
            return (
              <div
                key={lineNum}
                data-line-number={lineNum}
                data-selected={selected ? 'true' : undefined}
                className={cn(
                  'group/line flex items-stretch px-2 transition-colors',
                  selected
                    ? 'bg-info-soft'
                    : isCurrentMatch
                      ? 'bg-status-warning-soft'
                      : isMatch
                        ? 'bg-status-warning-soft/50'
                        : 'hover:bg-accent/35',
                )}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label={`Select line ${lineNum}`}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    event.preventDefault();
                    selectGutterLine(lineNum, event.shiftKey, event.currentTarget);
                  }}
                  onPointerEnter={(event) => {
                    extendGutterDrag(lineNum, event.buttons, event.currentTarget);
                  }}
                  className={cn(
                    'h-auto min-h-0 touch-or-compact:min-h-0 touch-or-compact:min-w-0 w-11 shrink-0 justify-end rounded-none border-r border-border/35 px-2 py-0 font-mono text-[10px] leading-5 tabular-nums select-none hover:bg-accent/60',
                    selected ? 'font-semibold text-info' : 'text-muted-foreground/65',
                  )}
                >
                  {lineNum}
                </Button>
                <span
                  className={cn(
                    'min-w-0 flex-1 pl-3 pr-3 leading-5 text-foreground',
                    wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
                  )}
                >
                  {tokenizeCodeLine(line, language)}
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
