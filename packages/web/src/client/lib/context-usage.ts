/**
 * The composer's context-window meter.
 *
 * Two figures, deliberately kept apart:
 *
 *   - **measured** — the live telemetry on the session, updated on every `usage`
 *     event (ACP sends one per chunk) and on compaction/turn completion. The
 *     transcript's newest usage block is only a fallback for sessions whose live
 *     reading has not arrived yet — a bounded log or compaction must never make
 *     the current reading disappear.
 *   - **estimated** — the reply streaming right now, added only when the harness
 *     has not already reported a figure for this turn. The estimate is chars/4,
 *     the same rule core uses, and is never presented as a measurement.
 *
 * Everything is optional. A conversation with nothing in it is 0% of any window;
 * one with history and no reported count is estimated and marked "~"; history
 * with no known window renders as "—", since a percentage would be invented.
 */
import type { Block, Message, Usage } from '@dirijen/web-sdk';

export type ContextLevel = 'normal' | 'warning' | 'critical';

export const WARNING_PERCENT = 80;
export const CRITICAL_PERCENT = 95;

export interface ContextReading {
  /** Tokens the harness reported in the window at the end of a turn. */
  tokens?: number;
  /** The window size, when the harness declared one. */
  contextWindow?: number;
  /** Nothing has been sent yet, so the share is 0 whatever the window is. */
  untouched?: boolean;
  /** `tokens` is our own transcript estimate, not the harness's count. */
  estimated?: boolean;
}

/** Guards that keep transcript history from resurrecting a previous model's reading. */
export interface LiveContextOptions {
  /** The model currently in effect; usage from a different model is stale history. */
  activeModel?: string | undefined;
  /** The live telemetry cleared its window (model switch): never backfill it from the transcript. */
  windowInvalidated?: boolean | undefined;
}

const isEmpty = (reading: ContextReading): boolean =>
  reading.tokens === undefined && reading.contextWindow === undefined;

/**
 * The freshest measured reading, walking backwards, or `null` if the harness has
 * never reported one. Blocks with neither field are skipped rather than treated
 * as "zero tokens", which would read as a comfortably empty window. A completed
 * compaction block with `tokensAfter` updates the token numerator while keeping
 * the window denominator from the newest usage block. A completed compaction
 * WITHOUT counts is a boundary: token readings older than it measure the
 * pre-compaction context and must never be resurrected as the current one
 * (the window size still survives — same model).
 */
export function measuredContext(messages: readonly Message[], activeModel?: string): ContextReading | null {
  let tokens: number | undefined;
  let contextWindow: number | undefined;
  let pastCompaction = false;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const blocks = message?.blocks ?? [];
    // A usage block stamped with another model measured that model's window
    // (and occupancy), not the current one: it is history, never the reading.
    const foreignModel =
      activeModel !== undefined && message?.model !== undefined && message.model !== activeModel;
    for (let at = blocks.length - 1; at >= 0; at -= 1) {
      const block = blocks[at];
      if (block === undefined) continue;
      if (block.type === 'usage') {
        if (foreignModel) continue;
        if (!pastCompaction && tokens === undefined && block.contextTokens !== undefined) {
          tokens = block.contextTokens;
        }
        if (contextWindow === undefined && block.contextWindow !== undefined) {
          contextWindow = block.contextWindow;
        }
      } else if (block.type === 'compaction' && block.status === 'completed') {
        if (tokens === undefined && block.tokensAfter !== undefined) tokens = block.tokensAfter;
        pastCompaction = true;
      }
      if (tokens !== undefined && contextWindow !== undefined) break;
    }
    if (tokens !== undefined && contextWindow !== undefined) break;
  }

  const reading: ContextReading = {
    ...(tokens === undefined ? {} : { tokens }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
  };
  return isEmpty(reading) ? null : reading;
}

/** Map the session's live usage telemetry to a display reading. */
export function readingFromUsage(usage: Usage | null | undefined): ContextReading {
  return {
    ...(usage?.contextTokens === undefined ? {} : { tokens: usage.contextTokens }),
    ...(usage?.contextWindow === undefined ? {} : { contextWindow: usage.contextWindow }),
  };
}

/** The same chars/4 rule core uses for its own token projections. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * What one block costs when it reaches the model. `thinking` carries its prose in
 * `text` (core normalises it that way), so both prose kinds are measured alike.
 */
function blockTokens(block: Block): number {
  if (block.type === 'text' || block.type === 'thinking') return estimateTokens(block.text);
  if (block.type === 'tool_call') {
    return estimateTokens(`${block.name}${JSON.stringify(block.input ?? {})}`);
  }
  // Bookkeeping blocks are not context the model replays.
  if (block.type === 'usage' || block.type === 'notice' || block.type === 'error') return 0;
  return estimateTokens(JSON.stringify(block) ?? '');
}

/**
 * Tokens of the reply being streamed, or 0 when nothing is in flight.
 *
 * Only the LAST message counts. Blocks BEFORE the newest `usage` block are the
 * measured prefix; blocks AFTER it are the post-usage tail the harness has not
 * reported yet — those are what the estimate adds. Once the tail is empty the
 * turn is fully measured, and adding an estimate would count the same text twice.
 */
export function inFlightTokens(messages: readonly Message[]): number {
  const last = messages[messages.length - 1];
  if (last === undefined || last.role !== 'assistant') return 0;
  let tailStart = 0;
  for (let index = last.blocks.length - 1; index >= 0; index -= 1) {
    if (last.blocks[index]?.type === 'usage') {
      tailStart = index + 1;
      break;
    }
  }
  let total = 0;
  for (let index = tailStart; index < last.blocks.length; index += 1) {
    const block = last.blocks[index];
    if (block !== undefined) total += blockTokens(block);
  }
  return total;
}

/**
 * The live reading plus the reply still streaming, clamped to the window.
 *
 * `usage` is the session's event-fed telemetry; it wins over the transcript
 * block because it is both fresher and independent of log retention. Fields the
 * harness has not reported fall back to the newest transcript block.
 */
export function liveContext(
  messages: readonly Message[],
  busy: boolean,
  usage?: Usage | null,
  options?: LiveContextOptions,
): ContextReading | null {
  const reported = readingFromUsage(usage);
  const fromTranscript = measuredContext(messages, options?.activeModel);
  // Transcript backfill fills a field the live report omitted, EXCEPT the window
  // after an explicit invalidation (setModel cleared it): a previous model's
  // denominator in transcript history must never be resurrected.
  const contextWindow =
    reported.contextWindow ??
    (options?.windowInvalidated === true ? undefined : fromTranscript?.contextWindow);
  const tokens = reported.tokens ?? fromTranscript?.tokens;
  const measured: ContextReading = {
    ...(tokens === undefined ? {} : { tokens }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
  };
  if (isEmpty(measured)) return null;
  const flight = busy ? inFlightTokens(messages) : 0;
  if (flight === 0) return measured;
  const total = (measured.tokens ?? 0) + flight;
  return {
    ...measured,
    tokens: measured.contextWindow === undefined ? total : Math.min(measured.contextWindow, total),
  };
}

/** A block's cost in history, where a tool call's result is replayed with it. */
function replayedTokens(block: Block): number {
  const result = block.type === 'tool_call' ? block.result : undefined;
  return blockTokens(block) + (result === undefined ? 0 : estimateTokens(JSON.stringify(result) ?? ''));
}

/** Rough size of what the model still holds: every block since the last compaction. */
export function estimateTranscript(messages: readonly Message[]): number {
  const blocks = messages.flatMap((message) => message.blocks);
  const boundary = blocks.findLastIndex(
    (block) => block.type === 'compaction' && block.status === 'completed',
  );
  return blocks.slice(boundary + 1).reduce((total, block) => total + replayedTokens(block), 0);
}

/**
 * Supply the token count a harness has not reported. An unloaded transcript says
 * nothing yet, so the reading is returned untouched.
 */
export function completeReading(
  reading: ContextReading | null,
  messages: readonly Message[],
  transcriptLoaded: boolean,
): ContextReading | null {
  if (!transcriptLoaded || reading?.tokens !== undefined) return reading;
  if (messages.length === 0) return { ...reading, tokens: 0, untouched: true };
  if (reading?.contextWindow === undefined) return reading;
  return { ...reading, tokens: estimateTranscript(messages), estimated: true };
}

/**
 * Is a compaction running right now?
 *
 * A compaction is a between-turn operation, so the session is `working` with no
 * turn behind it — indistinguishable from a slow turn at the composer. The
 * transcript knows: a compaction block stays `started` until the harness reports
 * how it ended. Reading the indicator from there (rather than from a request the
 * current tab happens to remember) also covers a compaction started elsewhere.
 */
export function compactionInFlight(messages: readonly Message[]): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const blocks = messages[index]?.blocks ?? [];
    for (let at = blocks.length - 1; at >= 0; at -= 1) {
      const block = blocks[at];
      if (block === undefined || block.type !== 'compaction') continue;
      return block.status === 'started';
    }
  }
  return false;
}

export function clampPercent(percent: number): number {
  if (!Number.isFinite(percent)) return 0;
  return Math.min(100, Math.max(0, percent));
}

export function contextLevel(percent: number): ContextLevel {
  const value = clampPercent(percent);
  if (value >= CRITICAL_PERCENT) return 'critical';
  if (value >= WARNING_PERCENT) return 'warning';
  return 'normal';
}

/** "999", "8.4k", "200k", "1M", "1.2M" — compact and tabular. */
export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens < 1000) return String(Math.round(tokens));
  if (tokens < 10_000) return `${(tokens / 1000).toFixed(1)}k`;
  if (tokens < 1_000_000) return `${Math.round(tokens / 1000)}k`;
  const millions = (tokens / 1_000_000).toFixed(1);
  return `${millions.endsWith('.0') ? millions.slice(0, -2) : millions}M`;
}

/**
 * One-line token/cost summary of a usage reading: "input 120 · output 30 ·
 * cached 10 · reasoning 12 · context 45k / 200k · $0.0123".
 *
 * Token fields only, labeled as tokens — never quota (that is `quota.ts`)
 * and never presented as a cumulative bill: these are the latest reading's
 * figures. Absent fields are omitted, not zeroed.
 */
export function formatUsageSummary(usage: Usage): string {
  const parts: string[] = [];
  const tokens = (label: string, value: number | undefined): void => {
    if (value !== undefined && Number.isFinite(value)) parts.push(`${label} ${formatTokens(value)}`);
  };
  tokens('input', usage.inputTokens);
  tokens('output', usage.outputTokens);
  tokens('cached', usage.cachedInputTokens);
  tokens('cache write', usage.cacheWriteTokens);
  tokens('reasoning', usage.reasoningTokens);
  if (usage.contextTokens !== undefined && Number.isFinite(usage.contextTokens)) {
    const window =
      usage.contextWindow !== undefined && Number.isFinite(usage.contextWindow) && usage.contextWindow > 0
        ? ` / ${formatTokens(usage.contextWindow)}`
        : '';
    parts.push(`context ${formatTokens(usage.contextTokens)}${window}`);
  }
  if (usage.costUsd !== undefined && Number.isFinite(usage.costUsd)) {
    parts.push(`$${Number(usage.costUsd.toFixed(4))}`);
  }
  return parts.join(' · ');
}

/** Ready-to-display parts, so the component holds no arithmetic. */
export interface ContextDisplay {
  /** "4%", or "—" when either side of the ratio is unknown. */
  percentLabel: string;
  /** "45k" used tokens, or "—". */
  tokensLabel: string;
  /** "1M" window, or "—". */
  maxLabel: string;
  /** "4% / 1M", or "45k used" when only the count is known. */
  compactLabel: string;
  /** 0–100 fill length; 0 when the percentage is unknown. */
  fillPercent: number;
  hasPercent: boolean;
  hasWindow: boolean;
  level: ContextLevel;
}

/** Without a denominator the count stands alone: "45k / —" would look like a bug. */
function compactLabelFor(view: Omit<ContextDisplay, 'compactLabel'>): string {
  if (!view.hasPercent) {
    // With a window but no fresh count — after a compaction that reported none —
    // usage is UNKNOWN, not zero.
    if (view.tokensLabel !== '—') return `${view.tokensLabel} used`;
    return view.hasWindow ? `— / ${view.maxLabel}` : '— / —';
  }
  return view.hasWindow ? `${view.percentLabel} / ${view.maxLabel}` : view.percentLabel;
}

/** The share of the window, or `null` when either side is unknown. */
function percentOfWindow(reading: ContextReading): number | null {
  if (reading.untouched === true) return 0;
  const { tokens, contextWindow } = reading;
  if (contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0) return null;
  if (tokens === undefined || !Number.isFinite(tokens) || tokens < 0) return null;
  return clampPercent((tokens / contextWindow) * 100);
}

export function contextDisplay(reading: ContextReading | null | undefined): ContextDisplay {
  if (reading === null || reading === undefined || isEmpty(reading)) {
    return {
      percentLabel: '—',
      tokensLabel: '—',
      maxLabel: '—',
      compactLabel: '— / —',
      fillPercent: 0,
      hasPercent: false,
      hasWindow: false,
      level: 'normal',
    };
  }

  const window = reading.contextWindow;
  const hasWindow = window !== undefined && Number.isFinite(window) && window > 0;
  const hasTokens = reading.tokens !== undefined && Number.isFinite(reading.tokens) && reading.tokens >= 0;
  const percent = percentOfWindow(reading);
  const approximate = reading.estimated === true ? '~' : '';
  const view = {
    percentLabel: percent === null ? '—' : `${approximate}${Math.round(percent)}%`,
    tokensLabel: hasTokens ? formatTokens(reading.tokens ?? 0) : '—',
    maxLabel: hasWindow ? formatTokens(window) : '—',
    fillPercent: percent ?? 0,
    hasPercent: percent !== null,
    hasWindow,
    level: percent === null ? 'normal' : contextLevel(percent),
  } satisfies Omit<ContextDisplay, 'compactLabel'>;
  return { ...view, compactLabel: compactLabelFor(view) };
}
