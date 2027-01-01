import {
  AnimatedCollapsibleContent,
  Button,
  Collapsible,
  CollapsibleTrigger,
  CopyButton,
  StatusDot,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowDown, CaretRight } from '@phosphor-icons/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { stringifySafe } from '../../lib/redaction.ts';

export { stringifySafe } from '../../lib/redaction.ts';

export function rawText(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  try {
    const safe = stringifySafe(value);
    const text = JSON.stringify(safe, null, 2);
    return text ?? String(safe);
  } catch {
    return String(value);
  }
}

/** Attach occurrence-suffixed keys so duplicate positional entries stay distinct. */
export function withOccurrence<T>(
  items: readonly T[],
  base: (item: T) => string,
): Array<{ key: string; item: T; occurrence: number }> {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const stem = base(item);
    const occurrence = seen.get(stem) ?? 0;
    seen.set(stem, occurrence + 1);
    return { key: `${stem}#${occurrence}`, item, occurrence };
  });
}

export function ToolSectionLabel({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="type-overline text-muted-foreground">{children}</span>
      {action}
    </div>
  );
}

export interface ToolTextProps {
  readonly text: string;
  readonly label?: string | undefined;
  readonly maxLines?: number | undefined;
  readonly maxHeightClass?: string | undefined;
  readonly autoFollowTail?: boolean | undefined;
  readonly streaming?: boolean | undefined;
  readonly className?: string | undefined;
  /** The caller draws the box and the copy button; only the text and "show more" remain. */
  readonly bare?: boolean | undefined;
}

const MAX_PREVIEW_CHARS = 24_000;

interface ToolTextSlice {
  readonly shown: string;
  readonly hiddenBefore: number;
  readonly hiddenAfter: number;
  readonly truncatedChars: boolean;
}

function computeToolTextSlice(
  normalized: string,
  lines: readonly string[],
  maxLines: number,
  expanded: boolean,
  streaming: boolean,
): ToolTextSlice {
  if (expanded) {
    return { shown: normalized, hiddenBefore: 0, hiddenAfter: 0, truncatedChars: false };
  }
  if (streaming) {
    if (lines.length > maxLines) {
      const tail = lines.slice(lines.length - maxLines).join('\n');
      const truncatedChars = tail.length > MAX_PREVIEW_CHARS;
      return {
        shown: truncatedChars ? tail.slice(tail.length - MAX_PREVIEW_CHARS) : tail,
        hiddenBefore: lines.length - maxLines,
        hiddenAfter: 0,
        truncatedChars,
      };
    }
    if (normalized.length > MAX_PREVIEW_CHARS) {
      return {
        shown: normalized.slice(normalized.length - MAX_PREVIEW_CHARS),
        hiddenBefore: 0,
        hiddenAfter: 0,
        truncatedChars: true,
      };
    }
    return { shown: normalized, hiddenBefore: 0, hiddenAfter: 0, truncatedChars: false };
  }
  if (normalized.length > MAX_PREVIEW_CHARS) {
    return {
      shown: normalized.slice(0, MAX_PREVIEW_CHARS),
      hiddenBefore: 0,
      hiddenAfter: Math.max(0, lines.length - maxLines),
      truncatedChars: true,
    };
  }
  if (lines.length > maxLines) {
    return {
      shown: lines.slice(0, maxLines).join('\n'),
      hiddenBefore: 0,
      hiddenAfter: lines.length - maxLines,
      truncatedChars: false,
    };
  }
  return { shown: normalized, hiddenBefore: 0, hiddenAfter: 0, truncatedChars: false };
}

function JumpToTailButton({ onClick }: { readonly onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="2xs"
      data-ui="tool-text-jump-tail"
      onClick={onClick}
      className="gap-1 text-foreground"
    >
      <ArrowDown size={11} aria-hidden="true" />
      <span>Jump to tail</span>
    </Button>
  );
}

function ToolTextHeader({
  label,
  normalized,
  streaming,
}: {
  readonly label: string;
  readonly normalized: string;
  readonly streaming: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="type-overline text-muted-foreground">{label}</span>
      <div className="flex items-center gap-1">
        {streaming ? (
          <span className="inline-flex items-center gap-1 type-caption text-info">
            <StatusDot tone="info" pulse size="xs" />
            Live
          </span>
        ) : null}
        <CopyButton text={normalized} label={label} />
      </div>
    </div>
  );
}

function ToolTextEarlierCue({
  hiddenBefore,
  streaming,
  truncatedChars,
  bare,
}: {
  readonly hiddenBefore: number;
  readonly streaming: boolean;
  readonly truncatedChars: boolean;
  readonly bare: boolean;
}) {
  if (hiddenBefore === 0 && !(streaming && truncatedChars)) return null;
  return (
    <div
      data-slot="tool-text-earlier"
      className={cn('px-2.5 pt-1.5 type-caption text-muted-foreground', !bare && 'px-0 pt-0')}
    >
      {hiddenBefore > 0
        ? `… ${hiddenBefore} earlier ${hiddenBefore === 1 ? 'line' : 'lines'}`
        : '… earlier output omitted'}
    </div>
  );
}

function ToolTextLiveFooter({
  pinnedToTail,
  onJumpToTail,
}: {
  readonly pinnedToTail: boolean;
  readonly onJumpToTail: () => void;
}) {
  return (
    <div
      data-slot="tool-text-live-footer"
      className="flex flex-wrap items-center justify-between gap-2 px-2.5 pt-0.5 pb-1.5 type-caption text-muted-foreground"
    >
      <span className="inline-flex items-center gap-1.5 text-info">
        <StatusDot tone="info" pulse size="xs" />
        <span>Live</span>
      </span>
      {pinnedToTail ? null : <JumpToTailButton onClick={onJumpToTail} />}
    </div>
  );
}

function ToolTextFooter({
  bare,
  streaming,
  autoFollowTail,
  pinnedToTail,
  long,
  expanded,
  hiddenAfter,
  onJumpToTail,
  onToggleExpanded,
}: {
  readonly bare: boolean;
  readonly streaming: boolean;
  readonly autoFollowTail: boolean;
  readonly pinnedToTail: boolean;
  readonly long: boolean;
  readonly expanded: boolean;
  readonly hiddenAfter: number;
  readonly onJumpToTail: () => void;
  readonly onToggleExpanded: () => void;
}) {
  if (bare && streaming && autoFollowTail) {
    return <ToolTextLiveFooter pinnedToTail={pinnedToTail} onJumpToTail={onJumpToTail} />;
  }
  if (!streaming && long) {
    const moreLabel =
      hiddenAfter > 0 ? `${hiddenAfter} more ${hiddenAfter === 1 ? 'line' : 'lines'}` : 'full output';
    return (
      <Button
        type="button"
        variant="ghost"
        size="2xs"
        onClick={onToggleExpanded}
        className="text-muted-foreground"
        aria-expanded={expanded}
      >
        {expanded ? 'Show less' : `Show more (${moreLabel})`}
      </Button>
    );
  }
  if (!bare && streaming && autoFollowTail && !pinnedToTail) {
    return (
      <div className="flex justify-end">
        <JumpToTailButton onClick={onJumpToTail} />
      </div>
    );
  }
  return null;
}

/**
 * Bounded monospace text surface with copy + show-more, optional rolling
 * tail-window and tail-follow for streaming shell output (follows only while
 * the user stays at the bottom).
 */
export function ToolText({
  text,
  label = 'Copy content',
  maxLines = 28,
  maxHeightClass = 'max-h-80',
  autoFollowTail = false,
  streaming = false,
  className,
  bare = false,
}: ToolTextProps) {
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const long = lines.length > maxLines || normalized.length > MAX_PREVIEW_CHARS;
  const [expanded, setExpanded] = useState(false);
  const [pinnedToTail, setPinnedToTail] = useState(true);
  const { shown, hiddenBefore, hiddenAfter, truncatedChars } = computeToolTextSlice(
    normalized,
    lines,
    maxLines,
    expanded,
    streaming,
  );
  const preRef = useRef<HTMLPreElement | null>(null);
  const stickRef = useRef(true);

  useEffect(() => {
    // Reading `shown` retriggers tail-follow whenever streamed output grows.
    void shown;
    if (!autoFollowTail || !stickRef.current) return;
    const node = preRef.current;
    if (node !== null) node.scrollTop = node.scrollHeight;
  }, [autoFollowTail, shown]);

  const jumpToTail = (): void => {
    stickRef.current = true;
    setPinnedToTail(true);
    const node = preRef.current;
    if (node !== null) node.scrollTop = node.scrollHeight;
  };

  if (normalized === '') return null;
  return (
    <div className={cn('min-w-0', !bare && 'space-y-1.5', className)}>
      {bare ? null : <ToolTextHeader label={label} normalized={normalized} streaming={streaming} />}
      <ToolTextEarlierCue
        hiddenBefore={hiddenBefore}
        streaming={streaming}
        truncatedChars={truncatedChars}
        bare={bare}
      />
      <pre
        ref={preRef}
        data-no-swipe="true"
        onScroll={(event) => {
          if (!autoFollowTail) return;
          const node = event.currentTarget;
          const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight <= 24;
          stickRef.current = atBottom;
          if (atBottom !== pinnedToTail) setPinnedToTail(atBottom);
        }}
        className={cn(
          'overflow-auto overscroll-x-contain p-2.5 type-code whitespace-pre-wrap wrap-anywhere',
          !bare && 'rounded-md border border-border bg-code',
          !expanded ? maxHeightClass : 'max-h-96',
        )}
      >
        {shown}
      </pre>
      <ToolTextFooter
        bare={bare}
        streaming={streaming}
        autoFollowTail={autoFollowTail}
        pinnedToTail={pinnedToTail}
        long={long}
        expanded={expanded}
        hiddenAfter={hiddenAfter}
        onJumpToTail={jumpToTail}
        onToggleExpanded={() => setExpanded((prev) => !prev)}
      />
    </div>
  );
}

export function FactRows({ facts }: { facts: readonly { label: string; value: string; mono?: boolean }[] }) {
  if (facts.length === 0) return null;
  return (
    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-md border border-border-subtle bg-muted/20 px-2.5 py-2 text-ui-xs">
      {facts.map((fact) => (
        <div key={fact.label} className="contents">
          <dt className="text-muted-foreground">{fact.label}</dt>
          <dd className={cn('min-w-0 break-words text-foreground', fact.mono !== false && 'type-identifier')}>
            {fact.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ToolInputBlock({
  value,
  label = 'Input',
  maxLines = 24,
  className,
}: {
  readonly value: unknown;
  readonly label?: string | undefined;
  readonly maxLines?: number | undefined;
  readonly className?: string | undefined;
}) {
  const formatted = rawText(value);
  if (formatted === '') return null;
  return (
    <ToolText
      text={formatted}
      label={label}
      maxLines={maxLines}
      maxHeightClass="max-h-64"
      className={className}
    />
  );
}

export function ToolParametersDisclosure({
  value,
  label = 'Parameters',
}: {
  readonly value: unknown;
  readonly label?: string | undefined;
}) {
  const formatted = rawText(value);
  if (formatted === '') return null;
  return (
    <Collapsible data-block="tool-parameters" className="min-w-0">
      <CollapsibleTrigger className="group/params inline-flex items-center gap-1 rounded px-1 py-0.5 text-ui-xs text-muted-foreground hover:bg-muted/40 hover:text-foreground">
        <CaretRight
          size={11}
          className="transition-transform group-data-[state=open]/params:rotate-90"
          aria-hidden="true"
        />
        {label}
      </CollapsibleTrigger>
      <AnimatedCollapsibleContent>
        <div className="pt-1.5">
          <ToolText text={formatted} label={label} maxLines={20} maxHeightClass="max-h-56" />
        </div>
      </AnimatedCollapsibleContent>
    </Collapsible>
  );
}

export function RawDisclosure({
  input,
  result,
  output,
}: {
  input?: unknown;
  result?: unknown;
  output?: string | undefined;
}) {
  const entries: Array<{ label: string; value: string }> = [];
  if (output !== undefined && output !== '') entries.push({ label: 'output', value: output });
  if (input !== undefined) entries.push({ label: 'input', value: rawText(input) });
  if (result !== undefined) entries.push({ label: 'result', value: rawText(result) });
  const shown = entries.filter((entry) => entry.value !== '');
  if (shown.length === 0) return null;
  return (
    <Collapsible data-block="tool-raw" className="min-w-0">
      <CollapsibleTrigger className="group/raw inline-flex items-center gap-1 rounded px-1 py-0.5 text-ui-xs text-muted-foreground hover:bg-muted/40 hover:text-foreground">
        <CaretRight
          size={11}
          className="transition-transform group-data-[state=open]/raw:rotate-90"
          aria-hidden="true"
        />
        Raw
      </CollapsibleTrigger>
      <AnimatedCollapsibleContent>
        <div className="space-y-2 pt-1.5">
          {shown.map((entry) => (
            <div key={entry.label} className="space-y-1">
              <ToolSectionLabel>{entry.label}</ToolSectionLabel>
              <pre
                data-no-swipe="true"
                className="max-h-56 overflow-auto overscroll-x-contain rounded-md border border-border bg-code p-2 type-code whitespace-pre-wrap wrap-anywhere"
              >
                {entry.value}
              </pre>
            </div>
          ))}
        </div>
      </AnimatedCollapsibleContent>
    </Collapsible>
  );
}
